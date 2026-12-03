"use strict";
/**
 * Import a card list: plain text (deck lists, Arena / Moxfield / Archidekt exports, "MH3 123" lines)
 * or CSV exports (Moxfield, Archidekt, ManaBox, Deckbox, Dragon Shield, this app …).
 * parse() turns the text into wanted lines, resolve() finds each card in the local card data.
 */
const { priceFor } = require("./catalog");

const CONDITION_WORDS = [
  [/^(m|mint|nm|near ?mint|nm\/?m)$/i, "NM"],
  [/^(lp|lightly ?played|ex|excellent|sp|slightly ?played|gd|good)$/i, "LP"],
  [/^(mp|moderately ?played|pl|played|vg|very ?good)$/i, "MP"],
  [/^(hp|heavily ?played|po|poor)$/i, "HP"],
  [/^(dmg|damaged)$/i, "DMG"],
];
const LANGUAGE_WORDS = {
  en: ["en", "english"], de: ["de", "german", "deutsch"], fr: ["fr", "french", "français", "francais"],
  it: ["it", "italian", "italiano"], es: ["es", "sp", "spanish", "español", "espanol"],
  pt: ["pt", "portuguese", "português", "portugues"], ja: ["ja", "jp", "japanese"], ko: ["ko", "kr", "korean"],
  ru: ["ru", "russian"], zhs: ["zhs", "zh", "cs", "chinese simplified", "simplified chinese", "chinese"],
  zht: ["zht", "ct", "chinese traditional", "traditional chinese"], ph: ["ph", "phyrexian"],
};

function condition(v) {
  v = String(v ?? "").replace(/[_-]/g, " ").trim();
  const inner = v.match(/\(([^)]+)\)/)?.[1]; // Deckbox: "Good (Lightly Played)"
  for (const t of [inner, v, v.replace(/\s*\(.*$/, "")].filter(Boolean))
    for (const [re, c] of CONDITION_WORDS) if (re.test(t.trim())) return c;
  return null;
}
function language(v) {
  v = String(v ?? "").trim().toLowerCase();
  if (!v) return null;
  for (const [code, words] of Object.entries(LANGUAGE_WORDS)) if (words.includes(v)) return code;
  return null;
}
function finishOf(v) {
  v = String(v ?? "").trim().toLowerCase();
  if (!v || ["0", "no", "false", "normal", "nonfoil", "non-foil", "regular"].includes(v)) return v ? "nonfoil" : null;
  if (v.includes("etched")) return "etched";
  return "foil"; // "foil", "yes", "true", "1", "foil (traditional)"…
}
const yes = (v) => /^(1|yes|true|y|x|proxy)$/i.test(String(v ?? "").trim());

// ------------------------------------------------------------------ CSV
function splitCsv(text) {
  const first = text.slice(0, text.indexOf("\n") + 1 || undefined);
  const delim = [",", ";", "\t"].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = [];
  let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

// header name -> field; first match wins, so the more specific names come first
const COLUMNS = {
  scryfall_id: ["scryfall id", "scryfall_id", "scryfallid"],
  name: ["name", "card name", "card", "cardname", "card_name"],
  qty: ["quantity", "count", "qty", "amount", "number of copies", "copies", "have"],
  set: ["set code", "set_code", "setcode", "edition code", "set", "edition", "set name", "expansion"],
  set_name: ["set name", "edition name", "expansion name"],
  num: ["collector number", "collector_number", "card number", "collector #", "number", "cn", "no.", "nr"],
  finish: ["finish", "foil", "printing", "foil/etched", "is foil"],
  condition: ["condition", "cond", "cond."],
  language: ["language", "lang"],
  proxy: ["proxy"],
  notes: ["notes", "note", "comment", "comments"],
};

function looksLikeCsv(text) {
  const first = (text.split(/\r?\n/).find((l) => l.trim()) || "").toLowerCase();
  const cells = first.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, ""));
  return cells.length >= 2 && (cells.includes("name") || cells.includes("card name")) &&
    cells.some((c) => COLUMNS.qty.includes(c) || COLUMNS.set.includes(c) || COLUMNS.scryfall_id.includes(c));
}

function parseCsv(text) {
  const rows = splitCsv(text);
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = {};
  for (const [field, names] of Object.entries(COLUMNS))
    for (const n of names) { const i = head.indexOf(n); if (i >= 0 && !Object.values(col).includes(i)) { col[field] = i; break; } }
  const get = (r, f) => (col[f] == null ? "" : (r[col[f]] ?? "").trim());
  return rows.slice(1).map((r, i) => {
    const qty = parseInt(get(r, "qty"), 10);
    let set = get(r, "set");
    const setName = get(r, "set_name");
    return {
      line: i + 2, raw: r.join(", "),
      qty: col.qty == null ? 1 : qty, name: get(r, "name"), scryfall_id: get(r, "scryfall_id"),
      set: set.length <= 6 && !/\s/.test(set) ? set : "", set_name: setName || (set.length > 6 || /\s/.test(set) ? set : ""),
      num: get(r, "num"), finish: finishOf(get(r, "finish")), condition: condition(get(r, "condition")),
      language: language(get(r, "language")), proxy: col.proxy == null ? null : yes(get(r, "proxy")), notes: get(r, "notes"),
    };
  }).filter((e) => e.name || e.scryfall_id);
}

// ------------------------------------------------------------------ text lists
const HEADERS = /^(deck|main ?deck|mainboard|sideboard|commander|companion|maybeboard|considering|tokens?|about|name .*)\s*:?\s*(\(\d+\))?$/i;

function parseLine(raw, lineNo) {
  let s = raw.trim();
  if (!s || s.startsWith("//") || s.startsWith("#") || HEADERS.test(s)) return null;
  const e = { line: lineNo, raw, qty: 1, name: "", set: "", set_name: "", num: "", finish: null,
    condition: null, language: null, proxy: null, notes: "" };
  // markers: *F* *E* *PROXY*, (foil), [foil], "foil" at the end
  s = s.replace(/\s\*(F|FOIL)\*/gi, () => { e.finish = "foil"; return ""; })
    .replace(/\s\*(E|ETCHED)\*/gi, () => { e.finish = "etched"; return ""; })
    .replace(/\s\*PROXY\*/gi, () => { e.proxy = true; return ""; })
    .replace(/\s[\(\[](foil|etched)[\)\]]/gi, (_m, f) => { e.finish = f.toLowerCase(); return ""; })
    .replace(/\s\^[^^]*\^/g, "") // Archidekt tags ^tag^
    .trim();
  const q = s.match(/^(\d+)\s*x?\s+/i);
  if (q) { e.qty = parseInt(q[1], 10); s = s.slice(q[0].length); }
  // "MH3 123" (set code + collector number, as printed bottom-left of the card)
  const sn = s.match(/^([A-Za-z0-9]{2,6})\s+#?([0-9]+[a-z★†s]?)$/);
  if (sn && /\d/.test(sn[2])) { e.set = sn[1]; e.num = sn[2]; e.maybeSetNum = true; }
  // "Name (SET) 123", "Name [SET] 123", "Name (SET)", Archidekt "Name (set) 123 [Category]"
  const m = s.match(/^(.+?)\s+[\(\[]([A-Za-z0-9]{2,6})[\)\]](?:\s+#?([^\s\[\]()]+))?(?:\s+\[[^\]]*\])*\s*$/);
  if (m) { e.name = m[1].trim(); e.set = m[2]; e.num = m[3] || ""; }
  else e.name = s.replace(/\s+\[[^\]]*\]\s*$/, "").trim();
  if (sn) e.altName = s;
  return e;
}

/** Returns { format, entries } */
function parse(text) {
  text = String(text || "").replace(/^\uFEFF/, "").replace(/^"?sep=.?"?\r?\n/i, ""); // Dragon Shield starts with "sep=,"
  if (looksLikeCsv(text)) return { format: "csv", entries: parseCsv(text) };
  const entries = [];
  text.split(/\r?\n/).forEach((l, i) => { const e = parseLine(l, i + 1); if (e) entries.push(e); });
  return { format: "text", entries };
}

// ------------------------------------------------------------------ matching
class Resolver {
  constructor(catalog, pick = "cheapest") {
    this.cat = catalog; this.pick = pick;
    this.setNames = new Map(catalog.db.prepare("SELECT DISTINCT lower(set_name) AS n, set_code FROM catalog").all().map((r) => [r.n, r.set_code]));
    this.printsCache = new Map();
  }

  prints(name) {
    const k = name.toLowerCase();
    if (!this.printsCache.has(k)) {
      let p = this.cat.prints(name);
      if (!p.length && name.includes("/")) p = this.cat.prints(name.split(/\s*\/\/?\s*/)[0]); // "Fire/Ice", front face only
      this.printsCache.set(k, p);
    }
    return this.printsCache.get(k);
  }

  choose(list, finish) {
    const fits = list.filter((c) => !finish || c.finishes.includes(finish));
    const pool = fits.length ? fits : list;
    const regular = pool.filter((c) => !c.variant);
    const cands = regular.length ? regular : pool;
    if (this.pick === "newest") return cands[0]; // prints() is newest first
    const price = (c) => priceFor(c.prices, finish || "nonfoil", "eur") ?? priceFor(c.prices, finish || "nonfoil", "usd") ?? Infinity;
    return cands.reduce((best, c) => (price(c) < price(best) ? c : best), cands[0]);
  }

  /** { card, guessed } for one parsed line, or { error } */
  find(e) {
    if (e.scryfall_id) { const c = this.cat.byId(e.scryfall_id); if (c) return { card: c }; }
    const set = e.set || (e.set_name && this.setNames.get(e.set_name.toLowerCase())) || "";
    if (set && e.num) {
      const c = this.cat.bySetNumber(set, e.num);
      if (c && (e.maybeSetNum || !e.name || c.name.toLowerCase().startsWith(e.name.toLowerCase().split(" // ")[0]))) return { card: c };
    }
    const name = e.maybeSetNum ? e.altName : e.name;
    if (!name) return { error: e.maybeSetNum ? `No card ${e.set.toUpperCase()} ${e.num}` : "No card name" };
    const all = this.prints(name);
    if (!all.length) return { error: e.maybeSetNum ? `No card ${e.set.toUpperCase()} ${e.num}` : `Unknown card “${name}”` };
    if (set) {
      const inSet = all.filter((c) => c.set.toLowerCase() === set.toLowerCase());
      if (inSet.length) {
        const exact = e.num && inSet.find((c) => c.collector_number.toLowerCase() === e.num.toLowerCase());
        if (exact) return { card: exact };
        return { card: this.choose(inSet, e.finish), note: e.num ? `no. ${e.num} not found in ${set.toUpperCase()} – picked another printing of that set` : "" };
      }
    }
    return { card: this.choose(all, e.finish), guessed: true }; // no (matching) set given: a printing was picked
  }
}

/**
 * Parse + match. `defaults` (finish, condition, language, proxy) fill in what the list doesn't say.
 * Returns { format, items: [{ line, raw, quantity, finish, condition, language, proxy, notes, card?, error?, note? }] }
 */
function preview(catalog, text, defaults = {}, pick = "cheapest") {
  const { format, entries } = parse(text);
  const r = new Resolver(catalog, pick);
  const items = entries.map((e) => {
    const out = { line: e.line, raw: e.raw.trim(), quantity: e.qty > 0 ? e.qty : NaN,
      condition: e.condition || defaults.condition || "NM", language: e.language || defaults.language || "en",
      proxy: e.proxy ?? !!defaults.proxy, notes: e.notes || "" };
    if (!(out.quantity > 0)) return { ...out, error: "Quantity missing or 0" };
    const found = r.find(e);
    if (found.error) return { ...out, error: found.error };
    const c = found.card;
    let finish = e.finish || defaults.finish || "nonfoil";
    let note = found.note || (found.guessed ? (e.set || e.set_name ? `${(e.set || e.set_name).toUpperCase()} not found – picked another printing` : "no set given – printing picked") : "");
    if (!c.finishes.includes(finish)) {
      note = [note, `no ${finish} version – added as ${c.finishes[0]}`].filter(Boolean).join(" · ");
      finish = c.finishes[0];
    }
    return { ...out, finish, note, card: { id: c.id, name: c.name, set: c.set, set_name: c.set_name,
      collector_number: c.collector_number, rarity: c.rarity, image: c.image, image_small: c.image_small,
      price_eur: priceFor(c.prices, finish, "eur"), price_usd: priceFor(c.prices, finish, "usd") } };
  });
  return { format, items };
}

module.exports = { preview, parse };
