// Reads DTEK's shutdowns pages in a real browser and writes each region's schedule as
// data/<region>.json, in the outage-data-ua file format (schema 1.x: `fact`, `preset`,
// `lastUpdateStatus`, `meta`), so a reader of that format reads these files unchanged, plus
// `page`: when the page was read, whether it was the real one, and DTEK's popup as HTML.
//
// DTEK embeds both objects in the page as `DisconSchedule.fact = {...}` and
// `DisconSchedule.preset = {...}`, plain JSON. They are parsed with JSON.parse and
// never evaluated. A region whose page or objects are missing keeps its previous file:
// a failed read never replaces a good schedule with an empty one.
//
// Two things still move when DTEK gives no schedule (29.12). In an emergency DTEK takes the
// schedule off a page that otherwise loads: `page` is published with the previous schedule,
// whose stamps stay as they were. And others who read DTEK after us lend their schedule, day by
// day, with their own stamp: two mirrors and, for Київщина, Світлобот's open data and last the
// Telegram channel єСвітло (`fromBackups` has the order and why).
//
// Two stamps, and they answer different questions. `lastUpdated` is when the schedule itself was
// last taken from DTEK. `lastUpdateStatus.at` is when this job last looked and could have learnt of a
// change: DTEK's schedule was read, or a backup that is still publishing was. A reader that asks "has
// this stopped?" wants the second: with DTEK's page shut the first moves only when the hours do, and
// an evening with no new hours read as a stopped job (30.12).
//
// Usage: node scrape.mjs <out dir>. Exit 0 when at least one region was written.

import { execFile } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright";

const SOURCES = {
  "kyiv-region": "https://www.dtek-krem.com.ua/ua/shutdowns",
  kyiv: "https://www.dtek-kem.com.ua/ua/shutdowns",
  dnipro: "https://www.dtek-dnem.com.ua/ua/shutdowns",
};
// The same format, read by other people's jobs. The first stamps its files only when a schedule
// changes, the second on every good read; the newest wins, so the order does not matter.
const MIRRORS = [
  "https://raw.githubusercontent.com/uapowerguardkit/outage-data-ua/main/data",
  "https://raw.githubusercontent.com/osinniy/outage-data-ua-clean/main/data",
];
// Світлобот's timetables (CC BY 4.0, credited in the README), one file a queue: the one public
// copy that still had DTEK's hours after its firewall shut the others out (29.12). Its README names
// outage-data-ua as the source, which had stopped by then, so where these came from is not known.
const SVITLOBOT = {
  repo: "Svitlobot-official/timetables",
  regions: { "kyiv-region": "kyiv_oblast" },
  slots: ["yes", "no", "first", "second"], // 0-3: on, off, off the first half hour, off the second
};
// «єСвітло Київська область», an unofficial Telegram channel that retypes DTEK's schedule, with no
// GitHub job behind it. Against DTEK's own page, 2-29.12: the hours still ahead were right 66% of the
// time, Світлобот's 91%, because the channel skips about half of DTEK's changes. But a schedule that
// has stopped moving loses to a post made after it: `lead` is how much newer the post has to be, and
// 15 to 60 minutes scored alike.
const CHANNEL = {
  region: "kyiv-region",
  url: "https://t.me/s/esvitlo_kyiv_oblast",
  source: "https://t.me/esvitlo_kyiv_oblast",
  title: /<meta property="og:title" content="[^"]*Київська область/i,
  pages: 3, // 20 posts each: December had up to 50 between two schedules for today
  lead: 30 * 60_000,
};
// A backup nobody updates any more still answers every read, so reading one counts as a look only
// while it has published hours within this long: Світлобот for any of its regions, the channel for
// ours. Світлобот's longest gap in eight days was 6 h 20 min, every one over two hours at night.
const PUBLISHING = 8 * 3_600_000;
const QUEUES = ["1.1", "1.2", "2.1", "2.2", "3.1", "3.2", "4.1", "4.2", "5.1", "5.2", "6.1", "6.2"];
const TRIES = 3;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

/** The object literal after `DisconSchedule.<key> =`, string-aware, parsed as JSON. */
function extract(html, key) {
  const marker = `DisconSchedule.${key} =`;
  const at = html.indexOf(marker);
  if (at < 0) throw new Error(`no DisconSchedule.${key}`);
  let i = at + marker.length;
  while (i < html.length && /\s/.test(html[i])) i++;
  if (html[i] !== "{") throw new Error(`DisconSchedule.${key} is not an object`);
  const start = i;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (; i < html.length; i++) {
    const c = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) return JSON.parse(html.slice(start, i + 1));
    }
  }
  throw new Error(`DisconSchedule.${key} is unbalanced`);
}

/** The checks a reader relies on: days keyed by epoch seconds, a DTEK stamp. */
function check(fact, preset) {
  const days = Array.isArray(fact.data) && fact.data.length === 0 ? {} : fact.data;
  if (!days || typeof days !== "object" || Array.isArray(days)) throw new Error("fact.data is not an object");
  for (const k of Object.keys(days)) if (!/^\d{9,11}$/.test(k)) throw new Error(`fact.data key ${k.slice(0, 20)}`);
  if (typeof fact.update !== "string") throw new Error("fact.update missing");
  if (!preset.data || typeof preset.data !== "object") throw new Error("preset.data missing");
}

/** No schedule after every try. `page` is set when DTEK's own page loaded without one. */
class NoScheduleError extends Error {
  constructor(message, page) {
    super(message);
    this.page = page;
  }
}

/**
 * What DTEK's firewall (Imperva) says, or null when this is not its page. The real page carries
 * an `_Incapsula_Resource` script too, so the size decides: ~1 KB against tens. The words are in
 * an iframe.
 */
async function blockedReason(page, html, status) {
  if (html.length > 5_000 || !html.includes("_Incapsula_Resource")) return null;
  let text = "";
  for (const f of page.frames()) text += ` ${await f.innerText("body", { timeout: 5_000 }).catch(() => "")}`;
  const said = /[^.\n]*blocked by our security policy/i.exec(text)?.[0].trim();
  const error = /Error \d+/i.exec(text)?.[0];
  return `DTEK's firewall, HTTP ${status}: ${[error, said].filter(Boolean).join(", ") || "no reason given"}`;
}

/** Kyiv's wall clock at `ms`: {year, month, day, hour, minute}, two digits each but the year. */
function kyivParts(ms) {
  const f = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Kyiv",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  return Object.fromEntries(f.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
}

/** Kyiv's day at `ms`, "2026-12-30". */
function kyivDay(ms) {
  const p = kyivParts(ms);
  return `${p.year}-${p.month}-${p.day}`;
}

/** `ms` as DTEK writes its «оновлено», "30.12.2026 00:52". */
function kyivStamp(ms) {
  const p = kyivParts(ms);
  return `${p.day}.${p.month}.${p.year} ${p.hour}:${p.minute}`;
}

/** "2026-12-30" as DTEK keys a day: the epoch seconds of Kyiv's midnight, at UTC+2 or +3. */
function kyivMidnight(date) {
  for (const h of [2, 3]) {
    const ms = Date.parse(`${date}T00:00:00Z`) - h * 3_600_000;
    const p = kyivParts(ms);
    if (`${p.year}-${p.month}-${p.day}T${p.hour}` === `${date}T00`) return ms / 1000;
  }
  throw new Error(`no Kyiv midnight for ${String(date).slice(0, 20)}`);
}

async function get(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

const getJson = async (url) => (await get(url)).json();

/** Whether a source that last published at `ms` is still publishing. A time ahead of ours is not believed. */
const publishing = (ms) => ms <= Date.now() + 5 * 60_000 && Date.now() - ms <= PUBLISHING;

/**
 * Світлобот's hours from today on, in DTEK's shape, or null for a region it is not asked about.
 * A day counts only when every queue has it and at least one queue has an outage: before a day is
 * published Світлобот writes it as "no outages" (30.12 at 00:01), and a missing day is the safe
 * mistake. It has no weekly template and no «оновлено» of DTEK's: `fact.update` is Світлобот's
 * `source_updated_at`.
 */
async function fromSvitlobot(region) {
  const folder = SVITLOBOT.regions[region];
  if (!folder) return null;
  // Every file from one commit: the branch's copies are cached apart, and could mix two editions.
  const git = ["ls-remote", `https://github.com/${SVITLOBOT.repo}`, "refs/heads/main"];
  const sha = (await promisify(execFile)("git", git, { timeout: 20_000 })).stdout.slice(0, 40);
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("no commit on main");
  const root = `https://raw.githubusercontent.com/${SVITLOBOT.repo}/${sha}`;
  const files = await Promise.all(QUEUES.map((q) => getJson(`${root}/${folder}/${q}.json`)));
  // Its index stamps every queue of every region: the newest is when it last published anything. An
  // index that cannot be read costs the look (0), never the hours.
  const published = await getJson(`${root}/index.json`)
    .then(({ groups }) => Math.max(0, ...groups.map((g) => Date.parse(g.updated_at)).filter(Number.isFinite)))
    .catch((err) => {
      console.log(`${region}: backup ${SVITLOBOT.repo}: index: ${String(err).slice(0, 150)}`);
      return 0;
    });
  const today = kyivDay(Date.now());
  const byDay = {};
  let ms = 0;
  files.forEach((file, i) => {
    const queue = QUEUES[i];
    if (file.region !== folder || file.group !== queue) throw new Error(`${queue}.json is not ${folder} ${queue}`);
    const at = Date.parse(file.source_updated_at);
    if (!Number.isFinite(at)) throw new Error(`${queue}: no source_updated_at`);
    ms = Math.max(ms, at);
    for (const { date, slots } of file.days) {
      if (!(date >= today) || slots === null) continue;
      const hours = Array.isArray(slots) ? slots.map((v) => SVITLOBOT.slots[v]) : [];
      if (hours.length !== 24 || hours.includes(undefined)) throw new Error(`${queue} ${date}: unknown slots`);
      byDay[date] ??= {};
      byDay[date][`GPV${queue}`] = Object.fromEntries(hours.map((v, h) => [String(h + 1), v]));
    }
  });
  const data = {};
  for (const [date, queues] of Object.entries(byDay)) {
    const all = Object.values(queues);
    if (all.length < files.length || all.every((h) => Object.values(h).every((v) => v === "yes"))) continue;
    data[kyivMidnight(date)] = queues;
  }
  // No day of ours in it is no schedule to lend, and still a look: a day without outages reads so.
  if (Object.keys(data).length === 0) return { fact: null, published };
  return { fact: { data, update: kyivStamp(ms) }, lastUpdated: new Date(ms).toISOString(), published };
}

/** The posts on a channel's public page, oldest first: {id, ms, text}. */
function channelPosts(html) {
  return html
    .split(/(?=data-post=")/)
    .slice(1)
    .map((post) => ({
      id: Number(/^data-post="[^"/]+\/(\d+)"/.exec(post)?.[1]),
      ms: Date.parse(/<time datetime="([^"]+)"/.exec(post)?.[1]),
      text: (/ js-message_text[^>]*>([\s\S]*?)<\/div>/.exec(post)?.[1] ?? "")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<[^>]+>/g, ""),
    }));
}

/**
 * The schedule in a post, {key, groups} in DTEK's shape, or null for a post that is not one. Typed
 * by people, so anything short of all twelve queues, each with whole half-hours in order or «Без
 * відключень», under a date that fits «на сьогодні» or «на завтра», is refused.
 */
function scheduleIn({ ms, text }) {
  const which = /графік відключення світла на (сьогодні|завтра)/i.exec(text)?.[1].toLowerCase();
  if (!which) return null;
  const [, d, m, y] = /(\d\d)\.(\d\d)\.(\d{4})/.exec(text) ?? [];
  const posted = kyivMidnight(kyivDay(ms));
  // 30 hours past a midnight is the next day whether the clocks change or not.
  const key = which === "завтра" ? kyivMidnight(kyivDay((posted + 30 * 3600) * 1000)) : posted;
  if (kyivDay(key * 1000) !== `${y}-${m}-${d}`) throw new Error(`«на ${which}» dated ${d}.${m}.${y}`);
  const parts = text.split(/Підгрупа\s+(\d\.\d)/i).slice(1);
  const names = parts.filter((_, i) => i % 2 === 0);
  if ([...names].sort().join() !== QUEUES.join()) throw new Error(`queues ${names.join(" ").slice(0, 60)}`);
  const groups = {};
  names.forEach((queue, i) => {
    const body = parts[2 * i + 1];
    const spans = [...body.matchAll(/з\s+(\d\d):([03]0)\s+до\s+(\d\d):([03]0)/gi)];
    const none = /без відключень/i.test(body);
    if (spans.length * 2 !== (body.match(/\d:\d/g) ?? []).length || none === spans.length > 0)
      throw new Error(`queue ${queue} is not clear`);
    const off = Array(48).fill(false);
    let end = 0;
    for (const [, h1, m1, h2, m2] of spans) {
      const from = 2 * h1 + (m1 === "30");
      const to = 2 * h2 + (m2 === "30");
      if (from < end || to <= from || to > 48) throw new Error(`queue ${queue}: ${h1}:${m1}-${h2}:${m2}`);
      off.fill(true, from, to);
      end = to;
    }
    const hour = (h) => (off[2 * h] ? (off[2 * h + 1] ? "no" : "first") : off[2 * h + 1] ? "second" : "yes");
    groups[`GPV${queue}`] = Object.fromEntries(Array.from({ length: 24 }, (_, h) => [String(h + 1), hour(h)]));
  });
  return { key, groups };
}

/** The channel's newest schedule for each day from `today` on. */
async function fromChannel(today) {
  const found = {};
  let url = CHANNEL.url;
  for (let n = 0; n < CHANNEL.pages && !found[today]; n++) {
    const html = await (await get(url)).text();
    if (!CHANNEL.title.test(html)) throw new Error("not the channel's page");
    const posts = channelPosts(html);
    if (posts.length === 0) break;
    for (const post of posts.toReversed()) {
      try {
        const got = scheduleIn(post);
        if (!got || got.key < today || found[got.key]) continue;
        found[got.key] = { ...got, ms: post.ms, update: kyivStamp(post.ms), source: `${CHANNEL.source}/${post.id}` };
      } catch (err) {
        console.log(`${CHANNEL.region}: post ${post.id} not used: ${String(err).slice(0, 150)}`);
      }
    }
    url = `${CHANNEL.url}?before=${posts[0].id}`;
  }
  return Object.values(found);
}

/** A file's days with where each came from: `meta.days`, or the file's own stamp and source. */
function daysOf({ fact, lastUpdated, meta }, source = meta?.source) {
  return Object.entries(fact.data).map(([key, groups]) => {
    const from = meta?.days?.[key] ?? { source, at: lastUpdated, update: fact.update };
    return { key: Number(key), groups, ms: Date.parse(from.at) || 0, source: from.source, update: from.update };
  });
}

/**
 * What to publish when DTEK gives no schedule: {lent, looked}. `lent` is the schedule, or null when
 * that is what is published already; `looked` is whether a backup that is still publishing was read,
 * so that "nothing new" is an answer and not a silence.
 *
 * Each day on its own, from today on: the newest among ours, the mirrors' and Світлобот's, which all
 * copy DTEK's data by machine; the channel's when none has the day, or when its post is newer by more
 * than `CHANNEL.lead`. The channel often leaves out the hours before the post, so those stay as they were.
 */
async function fromBackups(region, prev) {
  const today = kyivMidnight(kyivDay(Date.now()));
  const ours = prev ? daysOf(prev).filter((d) => d.key >= today) : [];
  const typed = ({ source }) => String(source).startsWith(CHANNEL.source);
  const best = {};
  const take = (d) => {
    if (d.key >= today && !(best[d.key]?.ms >= d.ms)) best[d.key] = d;
  };
  for (const d of ours) if (!typed(d)) take(d);
  const read = { ms: Date.parse(prev?.lastUpdated) || 0, source: prev?.meta?.source, update: prev?.fact.update };
  // A whole read counts even with no day in it: that is DTEK with nothing planned.
  const reads = prev && !typed(read) ? [read] : [];
  let preset = prev?.preset;
  let presetMs = read.ms;
  let looked = false;

  const readers = MIRRORS.map((base) => {
    const source = `${base}/${region}.json`;
    return { source, load: () => getJson(source) };
  });
  readers.push({ source: `https://github.com/${SVITLOBOT.repo}`, load: () => fromSvitlobot(region) });
  for (const { source, load } of readers) {
    try {
      const got = await load();
      if (!got) continue;
      if (got.published) {
        if (publishing(got.published)) looked = true;
        else console.log(`${region}: backup ${source}: nothing published since ${kyivStamp(got.published)}`);
      }
      if (!got.fact) {
        console.log(`${region}: backup ${source}: no hours for today or later`);
        continue;
      }
      check(got.fact, got.preset ?? prev?.preset ?? {});
      const ms = Date.parse(got.lastUpdated);
      // A stamp from the future would stay the newest for good.
      if (!(ms <= Date.now() + 5 * 60_000)) throw new Error(`lastUpdated ${String(got.lastUpdated).slice(0, 30)}`);
      for (const d of daysOf({ fact: got.fact, lastUpdated: got.lastUpdated }, source)) take(d);
      reads.push({ ms, source, update: got.fact.update });
      if (got.preset && ms > presetMs) {
        preset = got.preset;
        presetMs = ms;
      }
    } catch (err) {
      console.log(`${region}: backup ${source}: ${String(err).slice(0, 150)}`);
    }
  }

  if (region === CHANNEL.region) {
    // The post published before stands in for a channel that cannot be read now.
    const told = Object.fromEntries(ours.filter(typed).map((d) => [d.key, d]));
    try {
      for (const post of await fromChannel(today)) {
        if (publishing(post.ms)) looked = true;
        const was = [best[post.key], ours.find((d) => d.key === post.key)].filter(Boolean).sort((a, b) => b.ms - a.ms)[0];
        const past = kyivMidnight(kyivDay(post.ms)) === post.key ? Number(kyivParts(post.ms).hour) : 0;
        for (const [queue, hours] of Object.entries(post.groups))
          for (let h = 1; h <= past; h++) hours[h] = was?.groups[queue]?.[h] ?? hours[h];
        told[post.key] = post;
      }
    } catch (err) {
      console.log(`${region}: backup ${CHANNEL.source}: ${String(err).slice(0, 150)}`);
    }
    for (const post of Object.values(told))
      if (!best[post.key] || post.ms > best[post.key].ms + CHANNEL.lead) best[post.key] = post;
  }

  const days = Object.values(best).sort((a, b) => a.key - b.key);
  const newest = [...days, ...reads].sort((a, b) => b.ms - a.ms)[0];
  if (!newest || !preset) return { lent: null, looked };
  const at = new Date(newest.ms).toISOString();
  const data = Object.fromEntries(days.map((d) => [d.key, d.groups]));
  const had = Object.fromEntries(ours.map((d) => [d.key, d.groups]));
  if (at === prev?.lastUpdated && JSON.stringify(data) === JSON.stringify(had)) return { lent: null, looked };
  const from = days.map((d) => [d.key, { source: d.source, at: new Date(d.ms).toISOString(), update: d.update }]);
  const fact = { data, update: newest.update ?? kyivStamp(newest.ms), today };
  return { lent: { fact, preset, at, source: newest.source, days: Object.fromEntries(from) }, looked };
}

async function readRegion(ctx, region, url) {
  let last = "";
  let seen = null;
  for (let t = 1; t <= TRIES; t++) {
    const page = await ctx.newPage();
    try {
      const res = await page.goto(t === 1 ? url : `${url}?try=${Date.now()}`, { waitUntil: "networkidle", timeout: 90_000 });
      await page.waitForTimeout(500);
      const html = await page.content();
      const blocked = await blockedReason(page, html, res?.status());
      if (blocked) {
        last = blocked;
        console.log(`${region}: try ${t}: ${last}`);
        // A refusal by country is final for this machine; the firewall's other pages can pass.
        if (/country/i.test(blocked)) break;
        await new Promise((r) => setTimeout(r, 3_000 * t));
        continue;
      }
      // DTEK's popup (emergency or stabilisation notices), as the page shows it: a reader
      // that cannot load DTEK itself reads it from here. `form` says the page was the real one.
      const popup = await page.evaluate(() => document.querySelector("#modal-attention")?.outerHTML ?? null);
      const read = { at: new Date().toISOString(), form: html.includes('id="discon_form"'), popup };
      // Before the schedule is looked for: in an emergency the notice is all the page has.
      if (read.form || popup !== null) seen = read;
      const fact = extract(html, "fact");
      const preset = extract(html, "preset");
      check(fact, preset);
      return { fact, preset, page: read };
    } catch (err) {
      last = String(err).slice(0, 200);
      console.log(`${region}: try ${t}: ${last}`);
      await new Promise((r) => setTimeout(r, 3_000 * t));
    } finally {
      await page.close();
    }
  }
  throw new NoScheduleError(last, seen);
}

/** Written whole or not at all: a reader never sees half a file. */
async function save(path, file) {
  await writeFile(`${path}.tmp`, `${JSON.stringify(file)}\n`);
  await rename(`${path}.tmp`, path);
}

const out = process.argv[2];
if (!out) throw new Error("usage: node scrape.mjs <out dir>");
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ userAgent: UA, locale: "uk-UA", timezoneId: "Europe/Kyiv" });
let wrote = 0;
for (const [region, url] of Object.entries(SOURCES)) {
  const path = join(out, `${region}.json`);
  const status = (at) => ({ status: "parsed", ok: true, code: 200, message: null, at });
  const build = (fact, preset, page, at, source, days, lookedAt = at) => ({
    regionId: region,
    lastUpdated: at,
    fact,
    preset,
    lastUpdateStatus: status(lookedAt),
    page,
    meta: { schemaVersion: "1.0.0", source, days },
  });
  try {
    const { fact, preset, page } = await readRegion(ctx, region, url);
    await save(path, build(fact, preset, page, new Date().toISOString(), url));
    console.log(`${region}: ok, DTEK update ${fact.update}, ${Object.keys(fact.data).length} day(s)`);
    wrote++;
  } catch (err) {
    console.log(`${region}: no schedule from DTEK: ${String(err).slice(0, 300)}`);
    const seen = err instanceof NoScheduleError ? err.page : null;
    const prev = await readFile(path, "utf8").then(JSON.parse).catch(() => null);
    const { lent, looked } = await fromBackups(region, prev);
    const page = seen ?? prev?.page ?? null;
    // DTEK's page without a schedule is no look: an emergency and a changed markup read the same.
    const lookedAt = looked ? new Date().toISOString() : null;
    if (lent) {
      await save(path, build(lent.fact, lent.preset, page, lent.at, lent.source, lent.days, lookedAt ?? lent.at));
      const from = Object.entries(lent.days).map(([key, d]) => `${kyivDay(key * 1000)} from ${d.source}, ${d.at}`);
      console.log(`${region}: schedule taken: ${from.join("; ") || `no days, ${lent.source}, ${lent.at}`}`);
      wrote++;
    } else if (prev && (seen || lookedAt)) {
      await save(path, { ...prev, page, ...(lookedAt ? { lastUpdateStatus: status(lookedAt) } : {}) });
      const notice = seen ? `DTEK's notice published (form ${seen.form})` : "no newer hours in the backups";
      console.log(`${region}: previous schedule kept, ${notice}, looked ${lookedAt ?? "no"}`);
      wrote++;
    } else console.log(`${region}: FAILED, previous file kept`);
  }
}
await browser.close();
process.exit(wrote > 0 ? 0 : 1);
