"use strict";
/*
 * Bulk hunter: for the sets you own cards from, list the commons / uncommons (or any rarity)
 * worth more than a chosen price, so you know what to dig out of a bulk pile.
 * Uses helpers from app.js: $, esc, api, money, state, load, save, defaults, toast, reload.
 */

const hunt = {
  cards: [],
  owned: {},
  token: 0,
  limit: 300, // tiles drawn at once; "Show more" adds the rest
  rarities: new Set(load("huntRar", "common,uncommon").split(",").filter(Boolean)),
};

const RARITY_WORD = { common: "commons", uncommon: "uncommons", rare: "rares", mythic: "mythics" };

// prices in the card data: eur, usd, eur_foil, usd_foil, usd_etched…
function cardPrice(c, finish) {
  const p = c.prices, cur = state.currency;
  if (finish === "nonfoil") return p[cur] ? parseFloat(p[cur]) : null;
  const vals = [p[`${cur}_foil`], p[`${cur}_etched`]].filter(Boolean).map(parseFloat);
  return vals.length ? Math.max(...vals) : null;
}

function huntPrices(c) {
  const normal = c.finishes.includes("nonfoil") ? cardPrice(c, "nonfoil") : null;
  const foil = c.finishes.some((f) => f !== "nonfoil") ? cardPrice(c, "foil") : null;
  const best = $("#huntFoil").checked ? Math.max(normal ?? -1, foil ?? -1) : normal ?? -1;
  return { normal, foil, best };
}

// ---------------------------------------------------------------- set list (sets you own cards from)
function fillHuntSets() {
  const sel = $("#huntSet");
  const sets = new Map();
  for (const r of state.rows) {
    const k = r.set_code.toLowerCase();
    const s = sets.get(k) || { code: k, name: r.set_name, n: 0 };
    s.n += r.quantity;
    sets.set(k, s);
  }
  const want = sel.value || load("huntSet", "");
  sel.innerHTML = `<option value="">All my sets (${sets.size})</option>` +
    [...sets.values()].sort((a, b) => a.name.localeCompare(b.name))
      .map((s) => `<option value="${esc(s.code)}">${esc(s.name)} · ${esc(s.code.toUpperCase())} (${s.n.toLocaleString()} owned)</option>`).join("");
  sel.value = sets.has(want) ? want : "";
}

// ---------------------------------------------------------------- loading & drawing
async function loadHunt() {
  fillHuntSets();
  document.querySelectorAll("#huntRarity button").forEach((b) => b.classList.toggle("active", hunt.rarities.has(b.dataset.r)));
  if (!state.rows.length) {
    hunt.cards = [];
    $("#huntGrid").innerHTML = "";
    $("#huntSummary").textContent = "Add some cards first – the hunter looks through the sets you already own cards from.";
    return;
  }
  const token = ++hunt.token;
  $("#huntSummary").textContent = "Looking through the card data…";
  try {
    const qs = new URLSearchParams({ sets: $("#huntSet").value, rarities: [...hunt.rarities].join(",") });
    const res = await api("/api/hunt?" + qs);
    if (token !== hunt.token) return; // a newer request is on its way
    hunt.cards = res.cards;
    hunt.owned = res.owned;
  } catch (e) {
    if (token === hunt.token) $("#huntSummary").textContent = e.message;
    return;
  }
  drawHunt();
}

function huntList() {
  const min = Number($("#huntMin").value), hide = $("#huntHideOwned").checked, variants = $("#huntVariants").checked;
  hunt.hiddenVariants = 0;
  const f = $("#huntFilter").value.trim().toLowerCase();
  const out = [];
  for (const c of hunt.cards) {
    const pr = huntPrices(c);
    if (pr.best < min) continue;
    if (hide && hunt.owned[c.id]) continue;
    if (c.variant && !variants) { hunt.hiddenVariants++; continue; }
    if (f && !c.name.toLowerCase().includes(f)) continue;
    out.push({ c, pr });
  }
  const num = (c) => parseInt(c.collector_number, 10) || 0;
  const sort = $("#huntSort").value;
  out.sort(sort === "price" ? (a, b) => b.pr.best - a.pr.best || a.c.name.localeCompare(b.c.name)
    : sort === "name" ? (a, b) => a.c.name.localeCompare(b.c.name) || a.c.set.localeCompare(b.c.set)
    : (a, b) => a.c.set_name.localeCompare(b.c.set_name) || num(a.c) - num(b.c) || a.c.collector_number.localeCompare(b.c.collector_number));
  return out;
}

function huntTile({ c, pr }) {
  const have = hunt.owned[c.id] || 0;
  const min = Number($("#huntMin").value);
  const foilHot = $("#huntFoil").checked && pr.foil != null && pr.foil >= min && !(pr.normal >= min);
  const canNormal = c.finishes.includes("nonfoil"), canFoil = c.finishes.some((f) => f !== "nonfoil");
  return `<div class="h-card${have ? " owned" : ""}">
    <div class="h-img${foilHot ? " foil-hot" : ""}">
      ${c.image ? `<img loading="lazy" src="${esc(c.image)}" alt="">` : `<div class="noimg">${esc(c.name)}</div>`}
      ${have ? `<span class="h-have">Have ${have}</span>` : ""}
      ${c.variant ? `<span class="h-var" title="Promo, showcase, borderless or other special printing">variant</span>` : ""}
    </div>
    <div class="h-meta">
      <b title="${esc(c.name)}">${esc(c.name)}</b>
      <span class="dim"><i class="rarity ${esc(c.rarity)}"></i>${esc(c.set.toUpperCase())} · #${esc(c.collector_number)}</span>
      <div class="h-price">
        <span class="${pr.normal >= min ? "hit" : "dim"}">${pr.normal != null ? money(pr.normal) : "–"}</span>
        ${pr.foil != null ? `<span class="foilp ${foilHot || pr.foil >= min ? "hit" : ""}" title="Foil price">✦ ${money(pr.foil)}</span>` : ""}
      </div>
      <div class="h-add">
        ${canNormal ? `<button data-add="${esc(c.id)}" data-f="nonfoil" title="Add one to your collection">+ Add</button>` : ""}
        ${canFoil ? `<button data-add="${esc(c.id)}" data-f="${c.finishes.includes("foil") ? "foil" : "etched"}" title="Add a foil copy">+ Foil</button>` : ""}
      </div>
    </div>
  </div>`;
}

function drawHunt() {
  const items = huntList();
  const grid = $("#huntGrid");
  const shown = items.slice(0, hunt.limit);
  grid.innerHTML = shown.map(huntTile).join("") +
    (items.length > shown.length ? `<button class="more" id="huntMore">Show ${(items.length - shown.length).toLocaleString()} more</button>` : "");

  const set = $("#huntSet").selectedOptions[0];
  const where = $("#huntSet").value ? set.textContent.replace(/ \(.*$/, "") : "your sets";
  const rar = ["common", "uncommon", "rare", "mythic"].filter((r) => hunt.rarities.has(r)).map((r) => RARITY_WORD[r]);
  const rarText = rar.length === 4 ? "all rarities" : rar.length > 1 ? rar.slice(0, -1).join(", ") + " & " + rar.at(-1) : rar[0] || "no rarity selected";
  const have = items.filter((it) => hunt.owned[it.c.id]).length;
  const min = money(Number($("#huntMin").value));
  $("#huntSummary").innerHTML = items.length
    ? `<b>${items.length.toLocaleString()}</b> ${rarText} worth ${min} or more in ${esc(where)}` +
      (have ? ` · you already have ${have.toLocaleString()} of them` : "") +
      (hunt.hiddenVariants ? ` <span class="dim">· ${hunt.hiddenVariants.toLocaleString()} special printings hidden</span>` : "")
    : `No ${rarText} worth ${min} or more in ${esc(where)}.`;
  $("#huntCopy").disabled = !items.length;
}

function refreshHuntIfVisible() { if (!$("#huntView").hidden) loadHunt(); }

async function huntAdd(btn) {
  const card = hunt.cards.find((c) => c.id === btn.dataset.add); if (!card) return;
  const d = { ...defaults(), finish: btn.dataset.f };
  btn.disabled = true;
  try {
    const row = await api("/api/collection", { method: "POST", body: { scryfall_id: card.id, ...d } });
    state.recent.unshift({ row, qty: d.quantity });
    toast(`Added ${d.quantity}× ${card.name} (${card.set.toUpperCase()})${d.finish !== "nonfoil" ? " foil" : ""}${d.proxy ? " as PROXY" : ""}`);
    await reload(); // also refreshes this view
    if (typeof renderRecent === "function") renderRecent();
  } catch (e) { toast(e.message); btn.disabled = false; }
}

async function copyHunt() {
  const text = huntList().map(({ c, pr }) =>
    `${c.name} (${c.set.toUpperCase()}) ${c.collector_number} – ${pr.normal != null ? money(pr.normal) : "–"}` +
    (pr.foil != null ? `, foil ${money(pr.foil)}` : "") + (hunt.owned[c.id] ? `  [have ${hunt.owned[c.id]}]` : "")).join("\n");
  try { await navigator.clipboard.writeText(text + "\n"); toast("List copied – paste it anywhere"); }
  catch { toast("Couldn't access the clipboard"); }
}

// ---------------------------------------------------------------- events
(() => {
  for (const [id, key] of [["huntMin", "huntMin"], ["huntSort", "huntSort"]]) $("#" + id).value = load(key, $("#" + id).value);
  for (const id of ["huntFoil", "huntHideOwned", "huntVariants"]) $("#" + id).checked = load(id, "0") === "1";

  $("#huntSet").addEventListener("change", (e) => { save("huntSet", e.target.value); hunt.limit = 300; loadHunt(); });
  $("#huntRarity").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-r]"); if (!b) return;
    if (hunt.rarities.has(b.dataset.r)) hunt.rarities.delete(b.dataset.r); else hunt.rarities.add(b.dataset.r);
    save("huntRar", [...hunt.rarities].join(","));
    loadHunt();
  });
  for (const id of ["huntMin", "huntSort"]) $("#" + id).addEventListener("change", (e) => { save(id, e.target.value); drawHunt(); });
  for (const id of ["huntFoil", "huntHideOwned", "huntVariants"]) $("#" + id).addEventListener("change", (e) => { save(id, e.target.checked ? "1" : "0"); drawHunt(); });
  let t;
  $("#huntFilter").addEventListener("input", () => { clearTimeout(t); t = setTimeout(drawHunt, 120); });
  $("#huntCopy").addEventListener("click", copyHunt);
  $("#huntGrid").addEventListener("click", (e) => {
    const add = e.target.closest("[data-add]");
    if (add) return huntAdd(add);
    if (e.target.id === "huntMore") { hunt.limit += 300; drawHunt(); }
  });
  // runs before app.js has stored the new currency, so draw right after it
  $("#currency").addEventListener("change", () => setTimeout(() => { if (!$("#huntView").hidden) drawHunt(); }));
})();
