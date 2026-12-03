"use strict";
/* Stats view. Uses helpers from app.js: $, esc, api, money, priceOf, state, FINISH_LABEL. */

const statsState = { data: null, setSort: load("setSort", "completion"), openSet: null, missing: {} };

const COLOR_GROUPS = [
  ["W", "White"], ["U", "Blue"], ["B", "Black"], ["R", "Red"], ["G", "Green"],
  ["M", "Multicolor"], ["C", "Colorless"],
];
const TYPE_ORDER = ["Creature", "Planeswalker", "Battle", "Instant", "Sorcery", "Artifact", "Enchantment", "Land", "Other"];
const RARITY_ORDER = ["mythic", "rare", "uncommon", "common", "special", "bonus"];
const PRICE_BUCKETS = [[0, 0.5, "under 0.50"], [0.5, 1, "0.50 – 1"], [1, 5, "1 – 5"], [5, 20, "5 – 20"], [20, 100, "20 – 100"], [100, Infinity, "100 +"]];
const BULK_LIMIT = 1; // below this a card is usually sold as bulk, not as a single

function colorGroup(colors) {
  if (colors == null) return null;
  if (colors === "") return "C";
  return colors.length > 1 ? "M" : colors;
}
function mainType(typeLine) {
  if (!typeLine) return null;
  const front = typeLine.split(" // ")[0];
  for (const t of ["Creature", "Planeswalker", "Battle", "Instant", "Sorcery", "Land", "Artifact", "Enchantment"])
    if (front.includes(t)) return t;
  return "Other";
}
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

/** Group rows; returns [{key, count, value}] where value only counts priced, non-proxy cards. */
function groupBy(rows, keyFn) {
  const m = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    if (k == null) continue;
    const g = m.get(k) || { key: k, count: 0, value: 0 };
    g.count += r.quantity;
    g.value += (priceOf(r) ?? 0) * r.quantity;
    m.set(k, g);
  }
  return m;
}

// ---------------------------------------------------------------- building blocks
function tile(label, value, sub = "") {
  return `<div class="tile"><div class="tile-v">${value}</div><div class="tile-l">${label}</div>${sub ? `<div class="tile-s">${sub}</div>` : ""}</div>`;
}

/** Horizontal bars, one hue: label · bar · amount · count. Bars scale by `by` (value or count). */
function barList(items, by = "value") {
  const max = Math.max(...items.map((i) => i[by]), 0) || 1;
  return `<div class="bars">${items.map((i) => {
    const tip = `${i.label}: ${money(i.value)} · ${plural(i.count, "card")}`;
    return `<div class="bar-row" data-tip="${esc(tip)}">
      <span class="bar-label">${i.labelHtml ?? esc(i.label)}</span>
      <span class="bar-track"><span class="bar" style="width:${Math.max(i[by] ? 2 : 0, (i[by] / max) * 100)}%"></span></span>
      <span class="bar-num">${by === "value" ? money(i.value) : i.count.toLocaleString()}</span>
      <span class="bar-sub">${by === "value" ? plural(i.count, "card") : money(i.value)}</span>
    </div>`;
  }).join("")}</div>`;
}

function section(title, body, note = "") {
  return `<section class="stat-card"><h3>${title}</h3>${note ? `<p class="hint">${note}</p>` : ""}${body}</section>`;
}

function cardLine(r, right) {
  return `<li class="card-line" data-img="${esc(r.image || "")}">
    ${r.image_small ? `<img src="${esc(r.image_small)}" alt="" loading="lazy">` : ""}
    <span class="cl-name">${esc(r.name)}<small>${esc(r.set_code.toUpperCase())} #${esc(r.collector_number)}${r.finish !== "nonfoil" ? " · " + FINISH_LABEL[r.finish] : ""}</small></span>
    <span class="cl-right">${right}</span></li>`;
}

// ---------------------------------------------------------------- render
function renderStats() {
  const box = $("#statsBody");
  const d = statsState.data;
  if (!d) { box.innerHTML = `<p class="hint">Loading…</p>`; return; }
  const rows = d.rows;
  if (!rows.length) { box.innerHTML = `<p class="empty-coll">Add some cards first – stats appear here.</p>`; return; }

  const real = rows.filter((r) => !r.proxy);
  const qty = (list) => list.reduce((s, r) => s + r.quantity, 0);
  const val = (list) => list.reduce((s, r) => s + (priceOf(r) ?? 0) * r.quantity, 0);
  const total = val(real), cards = qty(real), proxies = qty(rows) - cards;
  const names = new Set(real.map((r) => r.name)).size;
  const priced = real.filter((r) => priceOf(r) != null);
  const singles = priced.filter((r) => priceOf(r) >= BULK_LIMIT);
  const foils = qty(real.filter((r) => r.finish !== "nonfoil"));

  // value concentration: how much of the value sits in the 10 most valuable cards (copies counted singly)
  const copies = priced.flatMap((r) => Array(r.quantity).fill(priceOf(r))).sort((a, b) => b - a);
  const top10 = copies.slice(0, 10).reduce((s, v) => s + v, 0);

  let html = `<div class="tiles">
    ${tile("collection value", money(total), proxies ? `${proxies} proxies not counted` : "")}
    ${tile("cards", cards.toLocaleString(), plural(names, "different card"))}
    ${tile("average per card", money(cards ? total / cards : 0), `median ${money(copies.length ? copies[Math.floor(copies.length / 2)] : 0)}`)}
    ${tile("worth selling as singles", qty(singles).toLocaleString(), `${money(val(singles))} · cards ≥ ${money(BULK_LIMIT)}`)}
    ${tile("bulk", (cards - qty(singles)).toLocaleString(), `${money(total - val(singles))} · under ${money(BULK_LIMIT)}`)}
    ${tile("top 10 cards", `${pct(top10, total)}%`, `of the value (${money(top10)})`)}
    ${tile("sets", d.sets.length.toLocaleString(), plural(foils, "foil"))}
  </div>`;

  if (!d.has_card_facts)
    html += `<p class="banner">Colour, type and mana value stats need the new card data – it is being downloaded in the background and this page refreshes when it's done.</p>`;

  // --- value by colour / type / rarity
  const byColor = groupBy(real, (r) => colorGroup(r.colors));
  const colorItems = COLOR_GROUPS.filter(([k]) => byColor.has(k)).map(([k, label]) => ({
    ...byColor.get(k), label, labelHtml: `<span class="pip pip-${k}" aria-hidden="true"></span>${label}`,
  })).sort((a, b) => b.value - a.value);
  const byType = groupBy(real, (r) => mainType(r.type_line));
  const typeItems = TYPE_ORDER.filter((t) => byType.has(t)).map((t) => ({ ...byType.get(t), label: t })).sort((a, b) => b.value - a.value);
  const byRarity = groupBy(real, (r) => r.rarity);
  const rarityItems = [...byRarity.values()].map((g) => ({ ...g, label: cap(g.key) }))
    .sort((a, b) => RARITY_ORDER.indexOf(a.key) - RARITY_ORDER.indexOf(b.key));

  // --- price buckets (sales view)
  const bucketItems = PRICE_BUCKETS.map(([lo, hi, label]) => {
    const inB = priced.filter((r) => priceOf(r) >= lo && priceOf(r) < hi);
    return { label: label.replace(/[\d.]+/g, (n) => money(+n).replace(/[.,]00(?=\D*$)/, "")), count: qty(inB), value: val(inB) };
  });
  const unpriced = qty(real) - qty(priced);

  // --- mana curve (non-land spells)
  const curve = Array.from({ length: 8 }, () => 0);
  for (const r of real) {
    if (r.cmc == null || mainType(r.type_line) === "Land") continue;
    curve[Math.min(7, Math.floor(r.cmc))] += r.quantity;
  }
  const curveMax = Math.max(...curve) || 1;
  const curveHtml = `<div class="curve">${curve.map((n, i) => `
    <div class="curve-col" data-tip="Mana value ${i === 7 ? "7+" : i}: ${plural(n, "card")}">
      <span class="curve-n">${n || ""}</span>
      <span class="curve-bar" style="height:${(n / curveMax) * 100}%"></span>
      <span class="curve-x">${i === 7 ? "7+" : i}</span>
    </div>`).join("")}</div>`;

  // --- finish & condition
  const finishItems = [...groupBy(real, (r) => r.finish).values()].map((g) => ({ ...g, label: FINISH_LABEL[g.key] }));
  const condItems = ["NM", "LP", "MP", "HP", "DMG"].map((c) => groupBy(real, (r) => r.condition).get(c)).filter(Boolean)
    .map((g) => ({ ...g, label: g.key }));

  const hasFacts = colorItems.length > 0;
  html += `<div class="stat-grid">
    ${section("Value by colour", hasFacts ? barList(colorItems) : `<p class="hint">Waiting for card data…</p>`)}
    ${section("Value by card type", typeItems.length ? barList(typeItems) : `<p class="hint">Waiting for card data…</p>`)}
    ${section("Value by rarity", barList(rarityItems))}
    ${section("Cards by price", barList(bucketItems, "count"), `How many cards fall in each price range – the basis for deciding what to sell as singles.${unpriced ? ` ${unpriced} cards have no price.` : ""}`)}
    ${section("Mana curve", hasFacts ? curveHtml : `<p class="hint">Waiting for card data…</p>`, "Non-land cards by mana value.")}
    ${section("Finish & condition", barList(finishItems) + `<div style="height:10px"></div>` + barList(condItems))}
  </div>`;

  // --- top cards & fun facts
  const topCards = [...priced].sort((a, b) => priceOf(b) - priceOf(a)).slice(0, 10);
  const mostCopies = [...real].sort((a, b) => b.quantity - a.quantity).slice(0, 5);
  const dated = real.filter((r) => r.released_at).sort((a, b) => a.released_at.localeCompare(b.released_at));
  const recent = [...rows].sort((a, b) => b.added_at.localeCompare(a.added_at));
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
  const addedWeek = qty(rows.filter((r) => r.added_at >= weekAgo));
  html += `<div class="stat-grid">
    ${section("Most valuable cards", `<ol class="card-list">${topCards.map((r) =>
      cardLine(r, `<b>${money(priceOf(r))}</b>${r.quantity > 1 ? `<small>${r.quantity}× = ${money(priceOf(r) * r.quantity)}</small>` : ""}`)).join("")}</ol>`)}
    ${section("Most copies", `<ol class="card-list">${mostCopies.map((r) => cardLine(r, `<b>${r.quantity}×</b>`)).join("")}</ol>`)}
    ${section("Facts", `<ul class="facts">
      ${dated.length ? `<li>Oldest card: <b>${esc(dated[0].name)}</b> <span class="hint">${esc(dated[0].set_name)}, ${dated[0].released_at.slice(0, 4)}</span></li>
      <li>Newest card: <b>${esc(dated.at(-1).name)}</b> <span class="hint">${esc(dated.at(-1).set_name)}, ${dated.at(-1).released_at.slice(0, 4)}</span></li>` : ""}
      <li>Added in the last 7 days: <b>${addedWeek.toLocaleString()}</b> cards</li>
      <li>Last added: <b>${esc(recent[0].name)}</b> <span class="hint">${new Date(recent[0].added_at).toLocaleString()}</span></li>
      <li>Foil share: <b>${pct(foils, cards)}%</b> of your cards</li>
      <li>Near Mint share: <b>${pct(qty(real.filter((r) => r.condition === "NM")), cards)}%</b></li>
    </ul>`)}
  </div>`;

  // --- sets & completion
  const setVal = groupBy(real, (r) => r.set_code.toLowerCase());
  const sets = d.sets.map((s) => ({ ...s, value: setVal.get(s.code)?.value ?? 0, count: setVal.get(s.code)?.count ?? 0,
    completion: s.regular_names ? s.owned_names / s.regular_names : 0 }));
  const sorters = {
    completion: (a, b) => b.completion - a.completion || b.owned_names - a.owned_names,
    value: (a, b) => b.value - a.value,
    newest: (a, b) => (b.released_at || "").localeCompare(a.released_at || ""),
    name: (a, b) => a.name.localeCompare(b.name),
  };
  sets.sort(sorters[statsState.setSort] || sorters.completion);
  html += `<section class="stat-card sets-card">
    <div class="sets-head"><h3>Sets &amp; completion</h3>
      <label class="hint">Sort <select id="setSort">
        ${[["completion", "Completion"], ["value", "Value"], ["newest", "Newest"], ["name", "Name"]].map(([k, l]) =>
          `<option value="${k}" ${k === statsState.setSort ? "selected" : ""}>${l}</option>`).join("")}
      </select></label></div>
    <p class="hint">Completion counts the different cards of a set you own (any version, real cards only).
      Showcase, borderless and promo versions are counted separately under “printings”. Click a set to see what's missing.</p>
    <div class="sets">${sets.map((s) => `
      <div class="set-row ${statsState.openSet === s.code ? "open" : ""}" data-set="${esc(s.code)}" tabindex="0" role="button" aria-expanded="${statsState.openSet === s.code}">
        <span class="set-name">${esc(s.name)} <small>${esc(s.code.toUpperCase())}${s.released_at ? " · " + s.released_at.slice(0, 4) : ""}</small></span>
        <span class="set-meter" data-tip="${esc(`${s.name}: ${s.owned_names} of ${s.regular_names} cards`)}"><span style="width:${s.completion * 100}%"></span></span>
        <span class="set-pct">${s.regular_names ? Math.floor(s.completion * 100) + "%" : "–"}</span>
        <span class="set-of">${s.owned_names} / ${s.regular_names} <small>· ${s.owned_printings} / ${s.printings} printings</small></span>
        <span class="set-val">${money(s.value)}</span>
      </div>
      ${statsState.openSet === s.code ? `<div class="missing">${missingHtml(s.code)}</div>` : ""}`).join("")}
    </div></section>`;

  box.innerHTML = html;
}

function missingHtml(code) {
  const m = statsState.missing[code];
  if (!m) return `<p class="hint">Loading…</p>`;
  if (m.error) return `<p class="hint">${esc(m.error)}</p>`;
  if (!m.length) return `<p class="ok">Complete – you own every card of this set. 🎉</p>`;
  const cost = m.reduce((s, c) => s + (+(c.prices[state.currency] || 0)), 0);
  return `<p class="hint">${m.length} missing · about ${money(cost)} to complete (cheapest regular version, non-foil)</p>
    <ul class="missing-list">${m.map((c) => `<li data-img="${esc(c.image || "")}">
      <span class="mn">#${esc(c.collector_number)}</span> ${esc(c.name)}
      <span class="rarity ${esc(c.rarity)}" title="${esc(c.rarity)}"></span>
      <span class="mp">${c.prices[state.currency] ? money(+c.prices[state.currency]) : ""}</span></li>`).join("")}</ul>`;
}

async function toggleSet(code) {
  statsState.openSet = statsState.openSet === code ? null : code;
  renderStats();
  if (statsState.openSet && !statsState.missing[code]) {
    try { statsState.missing[code] = await api(`/api/stats/missing?set=${encodeURIComponent(code)}`); }
    catch (e) { statsState.missing[code] = { error: e.message }; }
    renderStats();
  }
}

async function loadStats() {
  loadHistory(); // static/pricehist.js
  try {
    statsState.data = await api("/api/stats");
    statsState.missing = {};
  } catch (e) {
    $("#statsBody").innerHTML = `<p class="hint">${esc(e.message)}</p>`;
    return;
  }
  renderStats();
}

// called from app.js whenever the collection changes or card data finished updating
function refreshStatsIfVisible() { if (!$("#statsView").hidden) loadStats(); }

// ---------------------------------------------------------------- view switching & events
function showView(view) {
  $("#collectionView").hidden = view !== "collection";
  $("#statsView").hidden = view !== "stats";
  $("#huntView").hidden = view !== "hunt";
  document.querySelectorAll(".views button").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  save("view", view);
  if (view === "stats") loadStats();
  if (view === "hunt") loadHunt();
}

document.querySelectorAll(".views button").forEach((b) => b.addEventListener("click", () => showView(b.dataset.view)));
$("#statsBody").addEventListener("change", (e) => {
  if (e.target.id === "setSort") { statsState.setSort = e.target.value; save("setSort", e.target.value); renderStats(); }
});
$("#statsBody").addEventListener("click", (e) => {
  const row = e.target.closest(".set-row");
  if (row) toggleSet(row.dataset.set);
});
$("#statsBody").addEventListener("keydown", (e) => {
  const row = e.target.closest(".set-row");
  if (row && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggleSet(row.dataset.set); }
});
$("#currency").addEventListener("change", () => { if (!$("#statsView").hidden) renderStats(); });

// one floating tooltip for every [data-tip] mark
(() => {
  const tip = $("#tip");
  document.addEventListener("mouseover", (e) => {
    const t = e.target.closest("[data-tip]");
    if (!t) { tip.hidden = true; return; }
    tip.textContent = t.dataset.tip; tip.hidden = false;
  });
  document.addEventListener("mousemove", (e) => {
    if (tip.hidden) return;
    const w = tip.offsetWidth;
    tip.style.left = Math.min(e.clientX + 14, innerWidth - w - 8) + "px";
    tip.style.top = e.clientY + 16 + "px";
  });
})();

document.addEventListener("DOMContentLoaded", () => showView(load("view", "collection")));
