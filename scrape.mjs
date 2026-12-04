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
// Usage: node scrape.mjs <out dir>. Exit 0 when at least one region was written.

import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";

const SOURCES = {
  "kyiv-region": "https://www.dtek-krem.com.ua/ua/shutdowns",
  kyiv: "https://www.dtek-kem.com.ua/ua/shutdowns",
  dnipro: "https://www.dtek-dnem.com.ua/ua/shutdowns",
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

async function readRegion(ctx, region, url) {
  let last = "";
  for (let t = 1; t <= TRIES; t++) {
    const page = await ctx.newPage();
    try {
      await page.goto(t === 1 ? url : `${url}?try=${Date.now()}`, { waitUntil: "networkidle", timeout: 90_000 });
      await page.waitForTimeout(500);
      const html = await page.content();
      const fact = extract(html, "fact");
      const preset = extract(html, "preset");
      check(fact, preset);
      // DTEK's popup (emergency or stabilisation notices), as the page shows it: a reader
      // that cannot load DTEK itself reads it from here. `form` says the page was the real one.
      const popup = await page.evaluate(() => document.querySelector("#modal-attention")?.outerHTML ?? null);
      const read = { at: new Date().toISOString(), form: html.includes('id="discon_form"'), popup };
      return { fact, preset, page: read };
    } catch (err) {
      last = String(err).slice(0, 200);
      console.log(`${region}: try ${t}: ${last}`);
      await new Promise((r) => setTimeout(r, 3_000 * t));
    } finally {
      await page.close();
    }
  }
  throw new Error(last);
}

const out = process.argv[2];
if (!out) throw new Error("usage: node scrape.mjs <out dir>");
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ userAgent: UA, locale: "uk-UA", timezoneId: "Europe/Kyiv" });
let wrote = 0;
for (const [region, url] of Object.entries(SOURCES)) {
  try {
    const { fact, preset, page } = await readRegion(ctx, region, url);
    const at = new Date().toISOString();
    const file = {
      regionId: region,
      lastUpdated: at,
      fact,
      preset,
      lastUpdateStatus: { status: "parsed", ok: true, code: 200, message: null, at },
      page,
      meta: { schemaVersion: "1.0.0", source: url },
    };
    const path = join(out, `${region}.json`);
    await writeFile(`${path}.tmp`, `${JSON.stringify(file)}\n`);
    await rename(`${path}.tmp`, path);
    console.log(`${region}: ok, DTEK update ${fact.update}, ${Object.keys(fact.data).length} day(s)`);
    wrote++;
  } catch (err) {
    console.log(`${region}: FAILED, previous file kept: ${String(err).slice(0, 200)}`);
  }
}
await browser.close();
process.exit(wrote > 0 ? 0 : 1);
