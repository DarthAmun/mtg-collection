"use strict";
/**
 * Price history of the cards you own.
 *
 * Two sources fill one table (price per printing, finish and day):
 *  - "scryfall": a snapshot of today's prices, taken whenever the card data is updated (and at start-up).
 *  - "mtgjson":  a one-time import of the last ~90 days from MTGJSON (Cardmarket EUR, TCGplayer USD).
 *    Both are kept; per card the MTGJSON curve is scaled to meet Scryfall's price where they overlap,
 *    because the two often quote different price levels for the same card.
 *
 * Collection value over time = today's collection (real cards, no proxies) valued at each day's prices.
 */
const fs = require("node:fs");
const path = require("node:path");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const zlib = require("node:zlib");
const readline = require("node:readline");
const { priceFor } = require("./catalog");

const MTGJSON = "https://mtgjson.com/api/v5";
const UA = { "User-Agent": "MTGCollectionRecorder/1.0" };
const FINISHES = ["nonfoil", "foil", "etched"];
const MTGJSON_FINISH = { nonfoil: "normal", foil: "foil", etched: "etched" };
const DAY = 86400000;
const CACHE_DAYS = 14; // the saved MTGJSON files are reused for newly added cards until they are this old

const SCHEMA = `
CREATE TABLE IF NOT EXISTS price_hist (
  scryfall_id TEXT NOT NULL,
  finish      TEXT NOT NULL,
  day         TEXT NOT NULL,  -- YYYY-MM-DD
  source      TEXT NOT NULL,  -- scryfall | mtgjson (both kept, see summary())
  eur         REAL,
  usd         REAL,
  PRIMARY KEY (scryfall_id, finish, day, source)
) WITHOUT ROWID;
-- printings already looked up at MTGJSON (found or not), so they aren't searched again
CREATE TABLE IF NOT EXISTS history_checked (scryfall_id TEXT PRIMARY KEY, file_date TEXT)`;

/**
 * Streams MTGJSON's AllPrices file (one ~1.3 GB line of JSON) and hands back only the entries in `wanted`
 * without ever holding the whole file: a byte scanner tracks nesting and copies just the wanted objects.
 */
class PriceScanner {
  constructor(wanted, onEntry) {
    this.wanted = wanted; this.onEntry = onEntry;
    this.depth = 0; this.inStr = false; this.esc = false;
    this.key = null; this.keyParts = null; // key string being read at depth 2 (the card uuid)
    this.capture = null; this.capDepth = 0; // parts of a wanted object being copied
  }
  push(buf) {
    let capStart = this.capture ? 0 : -1, keyStart = this.keyParts ? 0 : -1;
    for (let i = 0; i < buf.length; i++) {
      const c = buf[i];
      if (this.inStr) {
        if (this.esc) this.esc = false;
        else if (c === 92) this.esc = true; // backslash
        else if (c === 34) { // closing quote
          this.inStr = false;
          if (keyStart >= 0) {
            this.keyParts.push(buf.toString("latin1", keyStart, i));
            this.key = this.keyParts.join(""); this.keyParts = null; keyStart = -1;
          }
        }
        continue;
      }
      if (c === 34) {
        this.inStr = true;
        if (this.depth === 2 && !this.capture) { this.keyParts = []; keyStart = i + 1; }
      } else if (c === 123 || c === 91) { // { [
        this.depth++;
        if (this.depth === 3 && this.key && this.wanted.has(this.key)) { this.capture = []; capStart = i; this.capDepth = 3; }
      } else if (c === 125 || c === 93) { // } ]
        if (this.capture && this.depth === this.capDepth) {
          this.capture.push(buf.subarray(capStart, i + 1));
          const text = Buffer.concat(this.capture).toString("utf8");
          this.capture = null; capStart = -1;
          try { this.onEntry(this.key, JSON.parse(text)); } catch { /* skip a broken entry */ }
        }
        this.depth--;
      }
    }
    if (this.capture && capStart >= 0) this.capture.push(Buffer.from(buf.subarray(capStart)));
    if (this.keyParts && keyStart >= 0) this.keyParts.push(buf.toString("latin1", keyStart));
  }
}

function dayOf(iso) { return String(iso).slice(0, 10); }
function addDays(day, n) { return new Date(Date.parse(day + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10); }

class PriceHistory {
  constructor(db, catalog, cacheDir) {
    this.db = db; this.catalog = catalog; this.cacheDir = cacheDir;
    this.db.exec(SCHEMA);
    this.version = 0; // bumped whenever prices or the collection change (summary cache)
    this.cache = new Map();
    this.fillTimer = null;
    this.running = false;
    this.status = { state: "idle", phase: "", progress: 0, error: null, message: "" };
  }

  owned() {
    return this.db.prepare(`SELECT scryfall_id, finish, SUM(quantity) AS qty, MIN(name) AS name, MIN(set_code) AS set_code,
      MIN(collector_number) AS collector_number, MIN(image) AS image, MIN(image_small) AS image_small,
      MIN(price_eur) AS price_eur, MIN(price_usd) AS price_usd
      FROM cards WHERE proxy = 0 GROUP BY scryfall_id, finish`).all();
  }

  /** Store today's Scryfall prices of every owned printing (all finishes). Safe to call repeatedly. */
  snapshot() {
    if (!this.catalog.usable()) return 0;
    const day = dayOf(this.catalog.meta("updated_at") || new Date().toISOString());
    const ids = new Set(this.db.prepare("SELECT DISTINCT scryfall_id FROM cards").all().map((r) => r.scryfall_id));
    const cards = this.catalog.byIds(ids);
    const ins = this.db.prepare(`INSERT OR REPLACE INTO price_hist (scryfall_id, finish, day, eur, usd, source)
      VALUES (?, ?, ?, ?, ?, 'scryfall')`);
    let n = 0;
    this.db.exec("BEGIN");
    for (const c of cards.values()) for (const f of c.finishes.filter((f) => FINISHES.includes(f))) {
      const eur = priceFor(c.prices, f, "eur"), usd = priceFor(c.prices, f, "usd");
      if (eur == null && usd == null) continue;
      ins.run(c.id, f, day, eur, usd); n++;
    }
    this.db.exec("COMMIT");
    this.version++;
    return n;
  }

  info() {
    const r = this.db.prepare(`SELECT MIN(day) AS first, MAX(day) AS last, COUNT(DISTINCT day) AS days FROM price_hist`).get();
    const imported = !!this.db.prepare("SELECT 1 FROM history_checked LIMIT 1").get();
    return { ...this.status, running: this.running, first: r.first, last: r.last, days: r.days, imported };
  }

  /** Owned printings that were never looked up at MTGJSON. */
  unchecked() {
    return this.db.prepare(`SELECT DISTINCT scryfall_id FROM cards
      WHERE scryfall_id NOT IN (SELECT scryfall_id FROM history_checked)`).all().map((r) => r.scryfall_id);
  }

  // ------------------------------------------------------------------ MTGJSON import
  /** Full import (button): fresh download, every owned card. */
  startImport() {
    if (this.running) return false;
    this.running = true;
    this._import(null, true).finally(() => { this.running = false; });
    return true;
  }

  /**
   * Cards added after the import get their history from the saved files, in the background.
   * Only once the full import was done (the person chose to download it).
   */
  fillNewCardsSoon(delay = 4000) {
    clearTimeout(this.fillTimer);
    this.fillTimer = setTimeout(() => {
      if (this.running || !this.info().imported) return;
      const ids = this.unchecked();
      if (!ids.length) return;
      this.running = true;
      this._import(ids, false).finally(() => { this.running = false; });
    }, delay);
  }

  /** A gunzip stream of an MTGJSON file, saved in the data folder and reused while fresh. */
  async _file(name, fresh, onProgress) {
    fs.mkdirSync(this.cacheDir, { recursive: true });
    const file = path.join(this.cacheDir, path.basename(name));
    const age = fs.existsSync(file) ? Date.now() - fs.statSync(file).mtimeMs : Infinity;
    if (fresh || age > CACHE_DAYS * DAY) {
      const res = await fetch(`${MTGJSON}/${name}`, { headers: UA });
      if (!res.ok) throw new Error(`MTGJSON answered ${res.status}`);
      const total = Number(res.headers.get("content-length")) || 0;
      let got = 0;
      const counter = new Transform({ transform: (c, _e, cb) => { got += c.length; onProgress(got, total, true); cb(null, c); } });
      await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(file + ".part"));
      fs.renameSync(file + ".part", file);
    }
    const total = fs.statSync(file).size;
    let got = 0;
    const counter = new Transform({ transform: (c, _e, cb) => { got += c.length; onProgress(got, total, false); cb(null, c); } });
    return { stream: fs.createReadStream(file).pipe(counter).pipe(zlib.createGunzip()),
      date: new Date(fs.statSync(file).mtimeMs).toISOString().slice(0, 10) };
  }

  _set(kw) { Object.assign(this.status, kw); }

  async _import(only, fresh) {
    const label = only ? `Adding price history for ${only.length} new card${only.length === 1 ? "" : "s"}…` : "";
    this._set({ state: "running", phase: label || "Matching your cards…", progress: 0, error: null, message: "" });
    try {
      const want = new Set(only || this.db.prepare("SELECT DISTINCT scryfall_id FROM cards").all().map((r) => r.scryfall_id));
      if (!want.size) throw new Error("your collection is empty");
      const mb = (n) => Math.round(n / 1e6);

      // 1) MTGJSON card id -> Scryfall id, for the cards wanted (~15 MB)
      const toScryfall = new Map();
      const { stream: ids } = await this._file("csv/cardIdentifiers.csv.gz", fresh, (g, t, dl) =>
        this._set({ progress: t ? 0.08 * (g / t) : 0, phase: label || (dl ? `Downloading card ids… ${mb(g)} of ${mb(t)} MB` : "Matching your cards…") }));
      let header = null, col = -1;
      for await (const line of readline.createInterface({ input: ids, crlfDelay: Infinity })) {
        const parts = line.split(",", 3);
        if (!header) { header = line.split(","); col = header.indexOf("scryfallId"); if (col < 0) throw new Error("unexpected MTGJSON format"); continue; }
        const sid = line.split(",", col + 1)[col];
        if (want.has(sid)) toScryfall.set(parts[0], sid);
      }
      if (!toScryfall.size && !only) throw new Error("none of your cards were found at MTGJSON");

      // 2) stream the price file (~150 MB) and keep only those cards
      const ins = this.db.prepare(`INSERT OR REPLACE INTO price_hist (scryfall_id, finish, day, eur, usd, source)
        VALUES (?, ?, ?, ?, ?, 'mtgjson')`);
      let cards = 0, rows = 0;
      const pending = [];
      const scanner = new PriceScanner(new Set(toScryfall.keys()), (uuid, entry) => {
        const sid = toScryfall.get(uuid);
        const cm = entry.paper?.cardmarket?.retail || {}, tcg = entry.paper?.tcgplayer?.retail || {};
        for (const f of FINISHES) {
          const k = MTGJSON_FINISH[f];
          const eur = cm[k] || (f === "etched" ? cm.foil : null) || {}, usd = tcg[k] || {};
          for (const day of new Set([...Object.keys(eur), ...Object.keys(usd)]))
            pending.push([sid, f, day, eur[day] ?? null, usd[day] ?? null]);
        }
        cards++;
      });
      const flush = () => {
        if (!pending.length) return;
        this.db.exec("BEGIN");
        for (const p of pending) ins.run(...p);
        this.db.exec("COMMIT");
        rows += pending.length; pending.length = 0;
        this.version++;
      };
      // downloading and reading are two passes over the same file, each half of the bar
      const { stream, date } = await this._file("AllPrices.json.gz", fresh, (g, t, dl) => this._set({
        progress: 0.08 + (t ? 0.46 * (g / t) : 0) + (dl ? 0 : 0.46),
        phase: label || (dl ? `Downloading price history… ${mb(g)} of ${mb(t)} MB` : "Reading price history…") }));
      if (toScryfall.size) for await (const chunk of stream) {
        scanner.push(chunk);
        if (pending.length > 5000) flush();
      } else stream.destroy();
      flush();
      const mark = this.db.prepare("INSERT OR REPLACE INTO history_checked VALUES (?, ?)");
      this.db.exec("BEGIN");
      for (const id of want) mark.run(id, date);
      this.db.exec("COMMIT");
      this.snapshot(); // today's Scryfall prices stay the reference for the newest day
      this._set({ state: "done", phase: "", progress: 1,
        message: only ? `Added price history for ${cards} new printing${cards === 1 ? "" : "s"}.`
          : `Loaded price history for ${cards.toLocaleString("en")} of your printings.` });
    } catch (e) {
      try { if (this.db.isTransaction) this.db.exec("ROLLBACK"); } catch {}
      const msg = e.cause?.code ? `no connection to MTGJSON (${e.cause.code})` : e.message;
      this._set({ state: "error", phase: "", progress: 0, error: `Loading the price history failed: ${msg}` });
    }
  }

  // ------------------------------------------------------------------ reading
  /**
   * Value of today's collection on every recorded day, plus the cards that moved most over 7 / 30 / 90 days.
   * A card's price is carried forward over gaps and backward before its first record (so adding a card
   * never shows up as a jump in value).
   */
  summary(currency = "eur") {
    const cur = currency === "usd" ? "usd" : "eur";
    const hit = this.cache.get(cur);
    if (hit && hit.version === this.version) return { ...hit.data, info: this.info() };
    const data = this._summary(cur);
    this.cache.set(cur, { version: this.version, data });
    return { ...data, info: this.info() };
  }

  _summary(cur) {
    const owned = this.owned();
    const byKey = new Map(owned.map((o) => [o.scryfall_id + "|" + o.finish, { ...o, scry: new Map(), mtg: new Map(), pts: new Map() }]));
    let days = new Set();
    for (const r of this.db.prepare(`SELECT scryfall_id, finish, day, source, ${cur} AS p FROM price_hist WHERE ${cur} > 0`).all()) {
      const o = byKey.get(r.scryfall_id + "|" + r.finish);
      if (!o) continue;
      (r.source === "scryfall" ? o.scry : o.mtg).set(r.day, r.p); days.add(r.day);
    }
    days = [...days].sort();
    // one curve per card: Scryfall where recorded, otherwise MTGJSON scaled to meet Scryfall's level
    for (const o of byKey.values()) {
      let ratio = 1;
      const sDays = [...o.scry.keys()].sort(), mDays = [...o.mtg.keys()].sort();
      if (sDays.length && mDays.length) {
        const d = sDays[0];
        const md = mDays.filter((x) => x <= d).at(-1) ?? mDays[0];
        ratio = o.scry.get(d) / o.mtg.get(md);
      }
      for (const [d, p] of o.mtg) o.pts.set(d, p * ratio);
      for (const [d, p] of o.scry) o.pts.set(d, p);
    }
    // fill calendar gaps so the time axis is even
    if (days.length > 1) {
      const full = [];
      for (let d = days[0]; d <= days.at(-1); d = addDays(d, 1)) full.push(d);
      days = full;
    }
    const total = new Array(days.length).fill(0);
    const series = [];
    for (const o of byKey.values()) {
      const fallback = cur === "usd" ? o.price_usd : o.price_eur;
      let first = null;
      for (const d of days) if (o.pts.has(d)) { first = o.pts.get(d); break; }
      if (first == null && fallback == null) continue;
      let last = first ?? fallback;
      const s = days.map((d) => { if (o.pts.has(d)) last = o.pts.get(d); return last; });
      s.forEach((p, i) => { total[i] += p * o.qty; });
      series.push({ o, s });
    }

    const movers = {};
    for (const win of [7, 30, 90]) {
      if (days.length < 2) { movers[win] = { up: [], down: [] }; continue; }
      const from = addDays(days.at(-1), -win);
      const i0 = Math.max(0, days.findIndex((d) => d >= from));
      const list = series.map(({ o, s }) => {
        const a = s[i0], b = s.at(-1);
        return { name: o.name, set_code: o.set_code, collector_number: o.collector_number, finish: o.finish,
          image: o.image, image_small: o.image_small, qty: o.qty, start: a, end: b,
          change: (b - a) * o.qty, pct: a ? (b - a) / a : null, spark: s.slice(i0) };
      }).filter((m) => Math.abs(m.end - m.start) >= 0.01);
      const up = list.filter((m) => m.change > 0).sort((a, b) => b.change - a.change).slice(0, 10);
      const down = list.filter((m) => m.change < 0).sort((a, b) => a.change - b.change).slice(0, 10);
      movers[win] = { up, down };
    }
    return { currency: cur, days, total: total.map((v) => Math.round(v * 100) / 100), movers };
  }
}

module.exports = { PriceHistory, PriceScanner };
