"use strict";
/** Your collection (SQLite), the API the UI talks to, and the export formats. */
const { DatabaseSync } = require("node:sqlite");
const { priceFor } = require("./catalog");
const { PriceHistory } = require("./history");
const importer = require("./importer");

const CONDITIONS = { NM: "Near Mint", LP: "Lightly Played", MP: "Moderately Played", HP: "Heavily Played", DMG: "Damaged" };
const LANGUAGES = {
  en: "English", de: "German", fr: "French", it: "Italian", es: "Spanish", pt: "Portuguese",
  ja: "Japanese", ko: "Korean", ru: "Russian", zhs: "Chinese Simplified", zht: "Chinese Traditional", ph: "Phyrexian",
};
const FINISHES = ["nonfoil", "foil", "etched"];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS cards (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  scryfall_id      TEXT NOT NULL,
  name             TEXT NOT NULL,
  set_code         TEXT NOT NULL,
  set_name         TEXT NOT NULL,
  collector_number TEXT NOT NULL,
  rarity           TEXT,
  finish           TEXT NOT NULL DEFAULT 'nonfoil',
  condition        TEXT NOT NULL DEFAULT 'NM',
  language         TEXT NOT NULL DEFAULT 'en',
  quantity         INTEGER NOT NULL DEFAULT 1,
  price_eur        REAL,
  price_usd        REAL,
  image            TEXT,
  image_small      TEXT,
  notes            TEXT NOT NULL DEFAULT '',
  proxy            INTEGER NOT NULL DEFAULT 0,
  added_at         TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  UNIQUE (scryfall_id, finish, condition, language, notes, proxy)
)`;
// Identical entries are merged by raising the quantity; these fields tell entries apart.
const ENTRY_KEY = "scryfall_id=? AND finish=? AND condition=? AND language=? AND notes=? AND proxy=?";
const INSERT_COLS = ["scryfall_id", "name", "set_code", "set_name", "collector_number", "rarity", "finish",
  "condition", "language", "quantity", "price_eur", "price_usd", "image", "image_small", "notes", "proxy",
  "added_at", "updated_at"];
const INSERT = `INSERT INTO cards (${INSERT_COLS.join(",")}) VALUES (${INSERT_COLS.map(() => "?").join(",")})`;

const now = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

class Collection {
  constructor(path, catalog) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode=WAL");
    this.db.exec(SCHEMA);
    this.catalog = catalog;
    this.history = new PriceHistory(this.db, catalog, require("node:path").join(require("node:path").dirname(path), "mtgjson"));
  }

  all() {
    return this.db.prepare("SELECT * FROM cards ORDER BY name COLLATE NOCASE, set_code, collector_number").all();
  }
  get(id) { return this.db.prepare("SELECT * FROM cards WHERE id = ?").get(id) ?? null; }
  findEntry(k) {
    return this.db.prepare("SELECT id FROM cards WHERE " + ENTRY_KEY)
      .get(k.scryfall_id, k.finish, k.condition, k.language, k.notes, k.proxy) ?? null;
  }

  needCatalog() {
    if (!this.catalog.usable())
      throw new HttpError(503, "The card database hasn't been downloaded yet. Wait for the download to finish (progress is shown at the top).");
  }

  /** Copy current prices/images from the card data onto every collection entry. */
  syncPrices() {
    const rows = this.all();
    const cards = this.catalog.byIds(new Set(rows.map((r) => r.scryfall_id)));
    const upd = this.db.prepare("UPDATE cards SET price_eur=?, price_usd=?, image=?, image_small=? WHERE id=?");
    this.db.exec("BEGIN");
    for (const r of rows) {
      const c = cards.get(r.scryfall_id);
      if (c) upd.run(priceFor(c.prices, r.finish, "eur"), priceFor(c.prices, r.finish, "usd"), c.image, c.image_small, r.id);
    }
    this.db.exec("COMMIT");
  }

  // ------------------------------------------------------------------ API
  /** Route one API call. Returns a JSON-able value, or throws HttpError. */
  handle(method, path, qs, body) {
    const cat = this.catalog;
    if (method === "GET") {
      if (path === "/api/catalog") return cat.info();
      if (path === "/api/autocomplete") return cat.usable() ? cat.autocomplete(qs.get("q")) : [];
      if (path === "/api/prints") {
        this.needCatalog();
        const cards = cat.prints((qs.get("name") || "").trim());
        if (!cards.length) throw new HttpError(404, "No printings found");
        return cards;
      }
      if (path === "/api/lookup") {
        const s = (qs.get("set") || "").trim(), n = (qs.get("num") || "").trim();
        if (!s || !n) throw new HttpError(400, "Set code and collector number required");
        this.needCatalog();
        const card = cat.bySetNumber(s, n);
        if (!card) throw new HttpError(404, "No card with this set code and collector number");
        return card;
      }
      if (path === "/api/collection") return this.all();
      if (path === "/api/stats") return this.stats();
      if (path === "/api/history") return this.history.summary(qs.get("currency"));
      if (path === "/api/history/status") return this.history.info();
      if (path === "/api/hunt") return this.hunt(qs.get("sets") || "", qs.get("rarities") || "common,uncommon");
      if (path === "/api/stats/missing") return this.missing((qs.get("set") || "").trim());
    }
    // everything below may change the collection: the price history summary must be recomputed
    this.history.version++;
    if (method === "POST") {
      if (path === "/api/collection") { this.history.fillNewCardsSoon(); return this.add(body); }
      if (path === "/api/catalog/update") return { started: cat.startUpdate(!!body.force), ...cat.info() };
      if (path === "/api/import/preview") {
        this.needCatalog();
        return importer.preview(this.catalog, body.text, body.defaults || {}, body.pick === "newest" ? "newest" : "cheapest");
      }
      if (path === "/api/import/list") { this.history.fillNewCardsSoon(); return this.importList(body.items); }
      if (path === "/api/import") { this.history.fillNewCardsSoon(); return this.importBackup(body); }
      if (path === "/api/history/import") return { started: this.history.startImport(), ...this.history.info() };
    }
    const m = path.match(/^\/api\/collection\/(\d+)$/);
    if (m && method === "PATCH") return this.patch(+m[1], body);
    if (m && method === "DELETE") { this.db.prepare("DELETE FROM cards WHERE id = ?").run(+m[1]); return { ok: true }; }
    throw new HttpError(404, "Not found");
  }

  add(b) {
    if (!b.scryfall_id) throw new HttpError(400, "scryfall_id required");
    this.needCatalog();
    const card = this.catalog.byId(b.scryfall_id);
    if (!card) throw new HttpError(404, "Card not found in the card database");
    const finish = FINISHES.includes(b.finish) ? b.finish : "nonfoil";
    if (!card.finishes.includes(finish))
      throw new HttpError(400, `${card.name} (${card.set.toUpperCase()}) has no ${finish} version`);
    const e = {
      scryfall_id: card.id, finish,
      condition: CONDITIONS[b.condition] ? b.condition : "NM",
      language: LANGUAGES[b.language] ? b.language : "en",
      notes: String(b.notes ?? "").slice(0, 500),
      proxy: b.proxy ? 1 : 0,
    };
    const qty = Math.max(1, parseInt(b.quantity, 10) || 1);
    const ts = now();
    const existing = this.findEntry(e);
    let id;
    if (existing) {
      this.db.prepare("UPDATE cards SET quantity = quantity + ?, updated_at = ? WHERE id = ?").run(qty, ts, existing.id);
      id = existing.id;
    } else {
      id = Number(this.db.prepare(INSERT).run(
        card.id, card.name, card.set, card.set_name, card.collector_number, card.rarity, finish,
        e.condition, e.language, qty, priceFor(card.prices, finish, "eur"), priceFor(card.prices, finish, "usd"),
        card.image, card.image_small, e.notes, e.proxy, ts, ts).lastInsertRowid);
    }
    return { ...this.get(id), added: qty };
  }

  patch(id, b) {
    const row = this.get(id);
    if (!row) throw new HttpError(404, "Not found");
    const f = {};
    if ("quantity" in b) {
      const qty = parseInt(b.quantity, 10);
      if (!(qty > 0)) { this.db.prepare("DELETE FROM cards WHERE id = ?").run(id); return { deleted: id }; }
      f.quantity = qty;
    }
    if (CONDITIONS[b.condition]) f.condition = b.condition;
    if (LANGUAGES[b.language]) f.language = b.language;
    if (FINISHES.includes(b.finish)) f.finish = b.finish;
    if ("notes" in b) f.notes = String(b.notes).slice(0, 500);
    if ("proxy" in b) f.proxy = b.proxy ? 1 : 0;
    if (!Object.keys(f).length) return row;
    f.updated_at = now();
    const next = { ...row, ...f };
    const other = this.findEntry(next);
    if (other && other.id !== id) { // edit makes it identical to another entry -> merge them
      this.db.prepare("UPDATE cards SET quantity = quantity + ?, updated_at = ? WHERE id = ?").run(next.quantity, f.updated_at, other.id);
      this.db.prepare("DELETE FROM cards WHERE id = ?").run(id);
      return { ...this.get(other.id), merged: true };
    }
    const keys = Object.keys(f);
    this.db.prepare(`UPDATE cards SET ${keys.map((k) => k + " = ?").join(", ")} WHERE id = ?`).run(...keys.map((k) => f[k]), id);
    return this.get(id);
  }

  /** Add checked list items ({scryfall_id, quantity, finish, condition, language, proxy, notes}) in one go. */
  importList(items) {
    if (!Array.isArray(items) || !items.length) throw new HttpError(400, "Nothing to import");
    this.needCatalog();
    let entries = 0, cards = 0;
    const failed = [];
    this.db.exec("BEGIN");
    try {
      for (const it of items) {
        try { const r = this.add(it); entries++; cards += r.added; }
        catch (e) { failed.push(`${it.name || it.scryfall_id}: ${e.message}`); }
      }
      this.db.exec("COMMIT");
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
    return { entries, cards, failed };
  }

  importBackup(rows) {
    if (!Array.isArray(rows)) throw new HttpError(400, "Expected a JSON list (use a file from 'Export → JSON backup')");
    let n = 0;
    this.db.exec("BEGIN");
    for (const r of rows) {
      try {
        const e = { scryfall_id: r.scryfall_id, finish: r.finish, condition: r.condition, language: r.language,
          notes: r.notes ?? "", proxy: r.proxy ? 1 : 0 };
        const qty = parseInt(r.quantity, 10);
        if (!e.scryfall_id || !r.name || !(qty > 0)) continue;
        const ex = this.findEntry(e);
        if (ex) this.db.prepare("UPDATE cards SET quantity = quantity + ? WHERE id = ?").run(qty, ex.id);
        else this.db.prepare(INSERT).run(e.scryfall_id, r.name, r.set_code, r.set_name, r.collector_number,
          r.rarity ?? null, e.finish, e.condition, e.language, qty, r.price_eur ?? null, r.price_usd ?? null,
          r.image ?? null, r.image_small ?? null, e.notes, e.proxy, r.added_at || now(), now());
        n++;
      } catch { /* skip malformed rows */ }
    }
    this.db.exec("COMMIT");
    if (this.catalog.usable()) this.syncPrices();
    return { imported: n };
  }

  // ------------------------------------------------------------------ stats
  /**
   * Collection rows enriched with card facts (colors, type, mana value…) plus per-set completion.
   * Money is summed in the UI so the EUR/USD switch works without another request.
   * Completion counts real cards only - proxies don't complete a set.
   */
  stats() {
    const rows = this.all();
    const cards = this.catalog.byIds(new Set(rows.map((r) => r.scryfall_id)));
    const enriched = rows.map((r) => {
      const c = cards.get(r.scryfall_id) || {};
      return { ...r, colors: c.colors ?? null, type_line: c.type_line ?? null, cmc: c.cmc ?? null,
        variant: c.variant ?? null, released_at: c.released_at ?? null };
    });

    const codes = [...new Set(rows.map((r) => r.set_code.toLowerCase()))];
    const totals = this.catalog.setTotals(codes);
    const regular = this.catalog.regularNames(codes);
    const sets = codes.map((code) => {
      const t = totals.get(code) || {};
      const real = rows.filter((r) => r.set_code.toLowerCase() === code && !r.proxy);
      const names = regular.get(code) || new Set();
      return {
        code, name: t.set_name ?? code.toUpperCase(), released_at: t.released_at ?? null, set_type: t.set_type ?? null,
        regular_names: t.regular_names ?? 0,
        owned_names: new Set(real.map((r) => r.name).filter((n) => names.has(n))).size,
        printings: t.printings ?? 0,
        owned_printings: new Set(real.map((r) => r.scryfall_id)).size,
      };
    });
    return { rows: enriched, sets, has_card_facts: enriched.every((r) => r.colors !== null || !cards.has(r.scryfall_id)) };
  }

  /** Regular cards of a set you don't own yet (real copies only). */
  missing(code) {
    if (!code) throw new HttpError(400, "Set code required");
    this.needCatalog();
    const owned = new Set(this.db.prepare("SELECT DISTINCT name FROM cards WHERE set_code = ? COLLATE NOCASE AND proxy = 0")
      .all(code).map((r) => r.name));
    return this.catalog.setCards(code).filter((c) => !owned.has(c.name));
  }

  // ------------------------------------------------------------------ hunt
  /**
   * Valuable cards of the given rarities in sets you own cards from (sets="" = all of them),
   * plus how many real copies of each printing you already have.
   */
  hunt(sets, rarities) {
    this.needCatalog();
    const mine = this.db.prepare("SELECT DISTINCT lower(set_code) AS c FROM cards").all().map((r) => r.c);
    const want = sets.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    const codes = want.length ? want : mine;
    const rar = rarities.split(",").filter((r) => ["common", "uncommon", "rare", "mythic"].includes(r));
    const owned = {};
    for (const r of this.db.prepare("SELECT scryfall_id, SUM(quantity) AS q FROM cards WHERE proxy = 0 GROUP BY scryfall_id").all())
      owned[r.scryfall_id] = r.q;
    return { cards: this.catalog.huntCards(codes, rar), owned };
  }

  // ------------------------------------------------------------------ exports
  /**
   * Returns { filename, text }. proxies: "exclude" | "all" | "only".
   * minPrice > 0 keeps only cards worth at least that much each (in `currency`); a JSON backup is always complete.
   */
  exportAs(format, proxies = "exclude", minPrice = 0, currency = "eur") {
    let rows = this.all();
    if (proxies === "exclude") rows = rows.filter((r) => !r.proxy);
    else if (proxies === "only") rows = rows.filter((r) => r.proxy);
    const min = format === "json" ? 0 : Number(minPrice) || 0;
    if (min > 0) rows = rows.filter((r) => !r.proxy && (currency === "usd" ? r.price_usd : r.price_eur) >= min);
    const stamp = new Date().toISOString().slice(0, 10);
    const tag = min > 0 ? `-over-${min}${currency === "usd" ? "usd" : "eur"}` : "";

    if (format === "json")
      return { filename: `mtg-collection-${stamp}.json`, text: JSON.stringify(rows, null, 2) };

    if (format === "text") {
      const lines = rows.map((r) => `${r.quantity} ${r.name} (${r.set_code.toUpperCase()}) ${r.collector_number}` +
        (r.finish === "foil" ? " *F*" : r.finish === "etched" ? " *E*" : "") + (r.proxy ? " *PROXY*" : ""));
      return { filename: `mtg-collection${tag}-${stamp}.txt`, text: lines.join("\n") + "\n" };
    }

    const out = [];
    const money = (v) => (v == null ? "" : v.toFixed(2));
    if (format === "moxfield") { // Moxfield collection import (also read by Archidekt and others)
      out.push(["Count", "Tradelist Count", "Name", "Edition", "Condition", "Language", "Foil", "Tags",
        "Last Modified", "Collector Number", "Alter", "Proxy", "Purchase Price"]);
      for (const r of rows) out.push([r.quantity, r.proxy ? 0 : r.quantity, r.name, r.set_code,
        CONDITIONS[r.condition] ?? r.condition, LANGUAGES[r.language] ?? r.language,
        r.finish === "nonfoil" ? "" : r.finish, "", r.updated_at.replace("T", " ").slice(0, 19),
        r.collector_number, "False", r.proxy ? "True" : "False", ""]);
    } else { // full detail - spreadsheets and buyers
      out.push(["Quantity", "Name", "Set Code", "Set Name", "Collector Number", "Rarity", "Finish", "Condition",
        "Language", "Price EUR (each)", "Price USD (each)", "Total EUR", "Total USD", "Proxy", "Notes", "Scryfall ID"]);
      for (const r of rows) {
        // a proxy has no resale value - never show the real card's price next to it
        const pe = r.proxy ? null : r.price_eur, pu = r.proxy ? null : r.price_usd;
        out.push([r.quantity, r.name, r.set_code.toUpperCase(), r.set_name, r.collector_number, r.rarity ?? "",
          r.finish, r.condition, LANGUAGES[r.language] ?? r.language, money(pe), money(pu),
          money(pe == null ? null : pe * r.quantity), money(pu == null ? null : pu * r.quantity),
          r.proxy ? "yes" : "", r.notes, r.scryfall_id]);
      }
    }
    const cell = (v) => { const s = String(v ?? ""); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    // BOM so Excel opens UTF-8 (accents, Japanese names) correctly
    const text = "﻿" + out.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
    return { filename: `mtg-collection${format === "moxfield" ? "-moxfield" : ""}${tag}-${stamp}.csv`, text };
  }
}

module.exports = { Collection, HttpError };
