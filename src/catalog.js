"use strict";
/**
 * Local copy of Scryfall's card database.
 *
 * Downloads Scryfall's "Default Cards" bulk file once (every printing, ~80 MB gzipped, JSON Lines)
 * and keeps the fields this app needs in a SQLite file. All lookups then run locally; afterwards
 * the only network traffic is card images and an explicit "Update card data".
 */
const { DatabaseSync } = require("node:sqlite");
const { Readable, Transform } = require("node:stream");
const zlib = require("node:zlib");
const readline = require("node:readline");

const SCRYFALL = "https://api.scryfall.com";
const HEADERS = { "User-Agent": "MTGCollectionRecorder/1.0", Accept: "application/json" };
const SKIP_LAYOUTS = ["art_series"]; // art cards share real card names and only clutter search

const tableDDL = (t) => `
CREATE TABLE IF NOT EXISTS ${t} (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL COLLATE NOCASE,
  set_code         TEXT NOT NULL COLLATE NOCASE,
  set_name         TEXT NOT NULL,
  collector_number TEXT NOT NULL COLLATE NOCASE,
  rarity           TEXT,
  lang             TEXT,
  released_at      TEXT,
  layout           TEXT,
  finishes         TEXT,  -- JSON list
  image            TEXT,
  image_small      TEXT,
  prices           TEXT,  -- JSON object
  colors           TEXT,  -- e.g. "WU", "" = colorless (front face for double-faced cards)
  type_line        TEXT,
  cmc              REAL,
  set_type         TEXT,
  variant          INTEGER -- 1 = promo / showcase / borderless / alt-art printing, 0 = regular set card
)`;
// columns added after the first release; older databases get them via ALTER + a one-time refresh
const NEW_COLUMNS = { colors: "TEXT", type_line: "TEXT", cmc: "REAL", set_type: "TEXT", variant: "INTEGER" };
const INDEXES = `
CREATE INDEX IF NOT EXISTS catalog_name ON catalog (name);
CREATE INDEX IF NOT EXISTS catalog_setnum ON catalog (set_code, collector_number);`;
const COLUMNS = ["id", "name", "set_code", "set_name", "collector_number", "rarity", "lang",
  "released_at", "layout", "finishes", "image", "image_small", "prices",
  "colors", "type_line", "cmc", "set_type", "variant"];
const WUBRG = "WUBRG";
const VARIANT_FRAMES = ["showcase", "extendedart", "inverted", "etched"];

function isVariant(c) {
  return c.promo || c.variation || c.full_art || c.border_color === "borderless" ||
    (c.frame_effects || []).some((f) => VARIANT_FRAMES.includes(f)) ? 1 : 0;
}

function colorsOf(c) {
  const cols = c.colors ?? (c.card_faces || [])[0]?.colors ?? [];
  return [...cols].sort((a, b) => WUBRG.indexOf(a) - WUBRG.indexOf(b)).join("");
}

function imageOf(card, size = "normal") {
  if (card.image_uris) return card.image_uris[size] ?? null;
  const face = (card.card_faces || [])[0];
  return face && face.image_uris ? face.image_uris[size] ?? null : null;
}

function priceFor(prices, finish, currency) {
  let val = prices[finish === "nonfoil" ? currency : `${currency}_${finish}`];
  if (val == null && finish === "etched" && currency === "eur") val = prices.eur_foil;
  return val ? parseFloat(val) : null;
}

function rowToCard(r) {
  return {
    id: r.id, name: r.name, set: r.set_code, set_name: r.set_name,
    collector_number: r.collector_number, rarity: r.rarity, lang: r.lang,
    released_at: r.released_at, finishes: JSON.parse(r.finishes || '["nonfoil"]'),
    image: r.image, image_small: r.image_small, prices: JSON.parse(r.prices || "{}"),
    colors: r.colors, type_line: r.type_line, cmc: r.cmc, set_type: r.set_type, variant: r.variant,
  };
}

class Catalog {
  constructor(path) {
    this.path = path;
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode=WAL");
    this.db.exec(tableDDL("catalog") + ";" + INDEXES +
      "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);");
    const have = this.db.prepare("PRAGMA table_info(catalog)").all().map((c) => c.name);
    const missing = Object.keys(NEW_COLUMNS).filter((c) => !have.includes(c));
    for (const c of missing) this.db.exec(`ALTER TABLE catalog ADD COLUMN ${c} ${NEW_COLUMNS[c]}`);
    this.cards = this.db.prepare("SELECT COUNT(*) AS n FROM catalog").get().n;
    // card data from an older version lacks the new fields: refetch once (the old data keeps working meanwhile)
    this.needsRefresh = this.cards > 0 && missing.length > 0;
    this.onUpdated = null;
    this.running = false;
    this.status = { state: this.cards ? "ready" : "missing", phase: "", progress: 0, error: null, message: "" };
  }

  usable() { return this.cards > 0; }

  meta(key) {
    const r = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
    return r ? r.value : null;
  }

  info() {
    return { ...this.status, cards: this.cards, usable: this.usable(),
      data_from: this.meta("updated_at"), downloaded_at: this.meta("downloaded_at") };
  }

  // ------------------------------------------------------------------ reads
  autocomplete(q, limit = 15) {
    q = (q || "").trim();
    if (q.length < 2) return [];
    const like = q.replace(/[\\%_]/g, (c) => "\\" + c);
    const skip = SKIP_LAYOUTS.map(() => "?").join(",");
    const base = `SELECT DISTINCT name FROM catalog WHERE layout NOT IN (${skip}) AND name LIKE ? ESCAPE '\\'`;
    const names = this.db.prepare(base + " ORDER BY name LIMIT ?")
      .all(...SKIP_LAYOUTS, like + "%", limit).map((r) => r.name);
    if (names.length < limit) { // then anywhere in the name (back faces, "bolt" -> "Lightning Bolt")
      for (const r of this.db.prepare(base + " ORDER BY length(name), name LIMIT ?")
        .all(...SKIP_LAYOUTS, "%" + like + "%", limit * 2)) {
        if (!names.includes(r.name)) names.push(r.name);
        if (names.length >= limit) break;
      }
    }
    return names;
  }

  prints(name) {
    const order = " ORDER BY released_at DESC, set_code, length(collector_number), collector_number";
    let rows = this.db.prepare("SELECT * FROM catalog WHERE name = ?" + order).all(name);
    if (!rows.length) rows = this.db.prepare("SELECT * FROM catalog WHERE name LIKE ?" + order).all(name + " // %");
    return rows.map(rowToCard);
  }

  bySetNumber(set, num) {
    const r = this.db.prepare("SELECT * FROM catalog WHERE set_code = ? AND collector_number = ?")
      .get(set.trim(), num.trim());
    return r ? rowToCard(r) : null;
  }

  byId(id) {
    const r = this.db.prepare("SELECT * FROM catalog WHERE id = ?").get(id);
    return r ? rowToCard(r) : null;
  }

  byIds(ids) {
    ids = [...ids];
    const out = new Map();
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      for (const r of this.db.prepare(`SELECT * FROM catalog WHERE id IN (${chunk.map(() => "?").join(",")})`).all(...chunk))
        out.set(r.id, rowToCard(r));
    }
    return out;
  }

  /** Per set: number of distinct regular card names and all printings (for completion). */
  setTotals(codes) {
    if (!codes.length) return new Map();
    const rows = this.db.prepare(`
      SELECT set_code, MIN(set_name) AS set_name, MIN(released_at) AS released_at, MIN(set_type) AS set_type,
             COUNT(DISTINCT CASE WHEN variant = 0 THEN name END) AS regular_names,
             COUNT(*) AS printings
      FROM catalog WHERE set_code IN (${codes.map(() => "?").join(",")}) GROUP BY set_code`).all(...codes);
    return new Map(rows.map((r) => [r.set_code.toLowerCase(), r]));
  }

  /** Map set code -> Set of regular card names in that set. */
  regularNames(codes) {
    const out = new Map(codes.map((c) => [c.toLowerCase(), new Set()]));
    if (!codes.length) return out;
    for (const r of this.db.prepare(`SELECT DISTINCT set_code, name FROM catalog
        WHERE variant = 0 AND set_code IN (${codes.map(() => "?").join(",")})`).all(...codes))
      out.get(r.set_code.toLowerCase())?.add(r.name);
    return out;
  }

  /** Regular cards of a set, one row per name (lowest collector number). */
  setCards(code) {
    return this.db.prepare(`
      SELECT * FROM catalog WHERE set_code = ? AND variant = 0
      ORDER BY length(collector_number), collector_number`).all(code)
      .filter((r, i, all) => all.findIndex((x) => x.name === r.name) === i)
      .map(rowToCard);
  }

  /**
   * Every printing of the given rarities in these sets whose best price (any finish/currency)
   * reaches `floor` - the UI then filters by the exact threshold, finish and currency.
   */
  huntCards(codes, rarities, floor = 0.25) {
    if (!codes.length || !rarities.length) return [];
    const q = (a) => a.map(() => "?").join(",");
    return this.db.prepare(`SELECT * FROM catalog WHERE set_code IN (${q(codes)}) AND rarity IN (${q(rarities)})
      ORDER BY set_code, length(collector_number), collector_number`).all(...codes, ...rarities)
      .map(rowToCard)
      .filter((c) => Object.values(c.prices).some((v) => parseFloat(v) >= floor));
  }

  // ------------------------------------------------------------------ update
  startUpdate(force = false) {
    if (this.running) return false;
    this.running = true;
    this._update(force).finally(() => { this.running = false; });
    return true;
  }

  _set(kw) { Object.assign(this.status, kw); }

  async _update(force) {
    const hadData = this.cards > 0;
    this._set({ state: hadData ? "updating" : "downloading", phase: "Checking Scryfall…",
      progress: 0, error: null, message: "" });
    let conn = null;
    try {
      const metaRes = await fetch(`${SCRYFALL}/bulk-data/default-cards`, { headers: HEADERS });
      if (!metaRes.ok) throw new Error(`Scryfall answered ${metaRes.status}`);
      const bulk = await metaRes.json();
      if (!force && hadData && bulk.updated_at === this.meta("updated_at")) {
        this._set({ state: "ready", phase: "", progress: 1, message: "Card data is already up to date." });
        return;
      }

      const res = await fetch(bulk.jsonl_download_uri, { headers: { "User-Agent": HEADERS["User-Agent"] } });
      if (!res.ok) throw new Error(`Download failed (${res.status})`);
      const total = bulk.compressed_size || Number(res.headers.get("content-length")) || 0;
      let got = 0;
      const counter = new Transform({
        transform: (chunk, _enc, cb) => {
          got += chunk.length;
          if (total) this.status.progress = Math.min(0.99, got / total);
          cb(null, chunk);
        },
      });
      const lines = readline.createInterface({
        input: Readable.fromWeb(res.body).pipe(counter).pipe(zlib.createGunzip()),
        crlfDelay: Infinity,
      });

      conn = new DatabaseSync(this.path);
      conn.exec("DROP TABLE IF EXISTS catalog_new");
      conn.exec(tableDDL("catalog_new"));
      const insert = conn.prepare(`INSERT OR REPLACE INTO catalog_new (${COLUMNS.join(",")}) VALUES (${COLUMNS.map(() => "?").join(",")})`);
      let n = 0, batch = [];
      const flush = () => {
        conn.exec("BEGIN");
        for (const b of batch) insert.run(...b);
        conn.exec("COMMIT");
        n += batch.length;
        batch = [];
        this._set({ phase: `Downloading card data… ${n.toLocaleString("en")} cards` });
      };
      for await (let line of lines) {
        line = line.trim().replace(/,$/, "");
        if (!line || line === "[" || line === "]") continue;
        const c = JSON.parse(line);
        if (c.digital || SKIP_LAYOUTS.includes(c.layout)) continue; // Arena/MTGO-only cards aren't paper
        const prices = Object.fromEntries(Object.entries(c.prices || {}).filter(([, v]) => v));
        batch.push([c.id, c.name, c.set, c.set_name, c.collector_number, c.rarity ?? null,
          c.lang ?? null, c.released_at ?? null, c.layout ?? null, JSON.stringify(c.finishes || ["nonfoil"]),
          imageOf(c), imageOf(c, "small"), JSON.stringify(prices),
          colorsOf(c), c.type_line ?? c.card_faces?.[0]?.type_line ?? null, c.cmc ?? null,
          c.set_type ?? null, isVariant(c)]);
        if (batch.length >= 2000) flush(); // keeps the UI responsive between batches
      }
      if (batch.length) flush();
      if (n < 10000) throw new Error(`download looks incomplete (${n} cards), keeping the old data`);

      this._set({ phase: "Building search index…", progress: 0.99 });
      conn.exec("BEGIN IMMEDIATE");
      conn.exec("DROP TABLE IF EXISTS catalog; ALTER TABLE catalog_new RENAME TO catalog;" + INDEXES);
      conn.prepare("INSERT OR REPLACE INTO meta VALUES ('updated_at', ?)").run(bulk.updated_at);
      conn.prepare("INSERT OR REPLACE INTO meta VALUES ('downloaded_at', ?)").run(new Date().toISOString());
      conn.exec("COMMIT");
      this.cards = n;
      this.needsRefresh = false;
      conn.exec("VACUUM");
      if (this.onUpdated) this.onUpdated();
      this._set({ state: "ready", phase: "", progress: 1, message: `Loaded ${n.toLocaleString("en")} cards.` });
    } catch (e) {
      if (conn) {
        try { if (conn.isTransaction) conn.exec("ROLLBACK"); conn.exec("DROP TABLE IF EXISTS catalog_new"); } catch {}
      }
      const msg = e.cause?.code ? `no connection to Scryfall (${e.cause.code})` : e.message;
      this._set({ state: hadData ? "ready" : "error", phase: "", progress: 0, error: `Card data update failed: ${msg}` });
    } finally {
      if (conn) conn.close();
    }
  }
}

module.exports = { Catalog, priceFor };
