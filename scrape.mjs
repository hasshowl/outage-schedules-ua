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
// whose stamps stay as they were. And a volunteer's mirror that read DTEK after us lends its
// schedule, with its own stamp. For Київщина Світлобот's open data is asked as well.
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
  queues: ["1.1", "1.2", "2.1", "2.2", "3.1", "3.2", "4.1", "4.2", "5.1", "5.2", "6.1", "6.2"],
  slots: ["yes", "no", "first", "second"], // 0-3: on, off, off the first half hour, off the second
};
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

/** "2026-12-30" as DTEK keys a day: the epoch seconds of Kyiv's midnight, at UTC+2 or +3. */
function kyivMidnight(date) {
  for (const h of [2, 3]) {
    const ms = Date.parse(`${date}T00:00:00Z`) - h * 3_600_000;
    const p = kyivParts(ms);
    if (`${p.year}-${p.month}-${p.day}T${p.hour}` === `${date}T00`) return ms / 1000;
  }
  throw new Error(`no Kyiv midnight for ${String(date).slice(0, 20)}`);
}

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * Світлобот's hours from today on, in DTEK's shape, or null for a region it is not asked about.
 * A day counts only when every queue has it and at least one queue has an outage: before a day is
 * published Світлобот writes it as "no outages" (30.12 at 00:01), and a missing day is the safe
 * mistake. It has no weekly template, so the caller's stays, and no «оновлено» of DTEK's:
 * `fact.update` is Світлобот's `source_updated_at`.
 */
async function fromSvitlobot(region, preset) {
  const folder = SVITLOBOT.regions[region];
  if (!folder) return null;
  // Every file from one commit: the branch's copies are cached apart, and could mix two editions.
  const git = ["ls-remote", `https://github.com/${SVITLOBOT.repo}`, "refs/heads/main"];
  const sha = (await promisify(execFile)("git", git, { timeout: 20_000 })).stdout.slice(0, 40);
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("no commit on main");
  const base = `https://raw.githubusercontent.com/${SVITLOBOT.repo}/${sha}/${folder}`;
  const files = await Promise.all(SVITLOBOT.queues.map((q) => getJson(`${base}/${q}.json`)));
  const now = kyivParts(Date.now());
  const today = `${now.year}-${now.month}-${now.day}`;
  const byDay = {};
  let ms = 0;
  files.forEach((file, i) => {
    const queue = SVITLOBOT.queues[i];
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
  if (Object.keys(data).length === 0) throw new Error("no hours for today or later");
  const p = kyivParts(ms);
  const fact = { data, update: `${p.day}.${p.month}.${p.year} ${p.hour}:${p.minute}`, today: kyivMidnight(today) };
  return { fact, preset, lastUpdated: new Date(ms).toISOString() };
}

/** The newest schedule another reader of DTEK has after `since` (ms), or null. Checked as DTEK's own is. */
async function fromMirrors(region, since, preset) {
  let best = null;
  const readers = MIRRORS.map((base) => {
    const source = `${base}/${region}.json`;
    return { source, read: () => getJson(source) };
  });
  readers.push({ source: `https://github.com/${SVITLOBOT.repo}`, read: () => fromSvitlobot(region, preset) });
  for (const { source, read } of readers) {
    try {
      const got = await read();
      if (!got) continue;
      const { fact, preset, lastUpdated } = got;
      check(fact, preset);
      const ms = Date.parse(lastUpdated);
      // A stamp from the future would stay the newest for good.
      if (!(ms <= Date.now() + 5 * 60_000)) throw new Error(`lastUpdated ${String(lastUpdated).slice(0, 30)}`);
      if (ms > (best?.ms ?? since)) best = { ms, fact, preset, at: new Date(ms).toISOString(), source };
    } catch (err) {
      console.log(`${region}: mirror ${source}: ${String(err).slice(0, 150)}`);
    }
  }
  return best;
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
  const build = (fact, preset, page, at, source) => ({
    regionId: region,
    lastUpdated: at,
    fact,
    preset,
    lastUpdateStatus: { status: "parsed", ok: true, code: 200, message: null, at },
    page,
    meta: { schemaVersion: "1.0.0", source },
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
    const lent = await fromMirrors(region, Date.parse(prev?.lastUpdated) || 0, prev?.preset);
    const page = seen ?? prev?.page ?? null;
    if (lent) {
      await save(path, build(lent.fact, lent.preset, page, lent.at, lent.source));
      console.log(`${region}: schedule of ${lent.at} taken from ${lent.source}`);
      wrote++;
    } else if (seen && prev) {
      await save(path, { ...prev, page: seen });
      console.log(`${region}: previous schedule kept, DTEK's notice published (form ${seen.form})`);
      wrote++;
    } else console.log(`${region}: FAILED, previous file kept`);
  }
}
await browser.close();
process.exit(wrote > 0 ? 0 : 1);
