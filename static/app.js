"use strict";

const $ = (s) => document.querySelector(s);
const LANGS = {
  en: "English", de: "German", fr: "French", it: "Italian", es: "Spanish", pt: "Portuguese",
  ja: "Japanese", ko: "Korean", ru: "Russian", zhs: "Chinese (S)", zht: "Chinese (T)", ph: "Phyrexian",
};
const CONDS = ["NM", "LP", "MP", "HP", "DMG"];
const FINISH_LABEL = { nonfoil: "Non-foil", foil: "Foil", etched: "Etched" };

const state = {
  rows: [],
  sort: { key: "name", desc: false },
  filter: "",
  currency: load("currency", "eur"),
  recent: [],
};

// ---------------------------------------------------------------- helpers
function load(k, d) { try { return localStorage.getItem("mtg." + k) ?? d; } catch { return d; } }
function save(k, v) { try { localStorage.setItem("mtg." + k, v); } catch {} }
function esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function money(v) {
  if (v == null) return "–";
  return new Intl.NumberFormat(undefined, { style: "currency", currency: state.currency.toUpperCase() }).format(v);
}
// proxies have no resale value, so they never count towards prices / totals
function priceOf(r) { return r.proxy ? null : state.currency === "eur" ? r.price_eur : r.price_usd; }
const PROXY_BADGE = `<span class="badge-proxy" title="Proxy – not a real card">PROXY</span>`;

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: opts.body ? { "Content-Type": "application/json" } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

let toastTimer;
function toast(msg, onClick) {
  const t = $("#toast");
  t.textContent = msg; t.hidden = false;
  t.onclick = onClick ? () => { t.hidden = true; onClick(); } : null;
  t.style.cursor = onClick ? "pointer" : "";
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), onClick ? 6000 : 2600);
}

function defaults() {
  return {
    quantity: Math.max(1, parseInt($("#dQty").value, 10) || 1),
    finish: $("#dFinish").value,
    condition: $("#dCond").value,
    language: $("#dLang").value,
    proxy: $("#dProxy").checked,
  };
}

// ---------------------------------------------------------------- setup
function initControls() {
  $("#dLang").innerHTML = Object.entries(LANGS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
  for (const id of ["dFinish", "dCond", "dLang", "dQty"]) {
    const el = $("#" + id);
    el.value = load(id, el.value);
    el.addEventListener("change", () => save(id, el.value));
  }
  $("#setCode").value = load("setCode", "");

  // proxy default: stays on until switched off, so make it impossible to miss
  const proxy = $("#dProxy");
  const showProxy = () => {
    $(".defaults").classList.toggle("proxy-on", proxy.checked);
    $(".defaults legend").textContent = proxy.checked
      ? "Applied to every card you add – adding PROXIES"
      : "Applied to every card you add";
  };
  proxy.checked = load("dProxy", "0") === "1";
  proxy.addEventListener("change", () => { save("dProxy", proxy.checked ? "1" : "0"); showProxy(); });
  showProxy();

  // export: proxies option is appended to every export link
  const ep = $("#exportProxies");
  ep.value = load("exportProxies", "exclude");
  ep.addEventListener("change", () => save("exportProxies", ep.value));
  document.querySelectorAll("[data-export]").forEach((b) => b.addEventListener("click", async () => {
    $("#exportMenu").hidden = true;
    try {
      const { saved } = await window.desktop.saveExport(b.dataset.export, ep.value);
      if (saved) toast(`Saved ${saved.split(/[\\/]/).pop()} – click to show it`, () => window.desktop.showInFolder(saved));
    } catch (e) { toast("Export failed: " + e.message); }
  }));
  $("#dataFolderBtn").addEventListener("click", () => { $("#exportMenu").hidden = true; window.desktop.openDataFolder(); });

  $("#currency").value = state.currency;
  $("#currency").addEventListener("change", (e) => {
    state.currency = e.target.value; save("currency", state.currency); render();
  });

  // tabs
  document.querySelectorAll(".tabs button").forEach((b) =>
    b.addEventListener("click", () => switchTab(b.dataset.tab)));
  switchTab(load("tab", "set"));

  // export menu
  $("#exportBtn").addEventListener("click", (e) => { e.stopPropagation(); $("#exportMenu").hidden = !$("#exportMenu").hidden; });
  document.addEventListener("click", (e) => { if (!e.target.closest(".menu")) $("#exportMenu").hidden = true; });
  $("#importFile").addEventListener("change", importBackup);

  $("#updateBtn").addEventListener("click", updateCatalog);
  $("#filter").addEventListener("input", (e) => { state.filter = e.target.value.toLowerCase(); render(); });
  document.querySelectorAll("th[data-sort]").forEach((th) =>
    th.addEventListener("click", () => {
      const k = th.dataset.sort;
      state.sort = { key: k, desc: state.sort.key === k ? !state.sort.desc : false };
      render();
    }));

  initSetForm();
  initNameSearch();
  initHover();
}

function switchTab(tab) {
  document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  $("#tab-set").hidden = tab !== "set";
  $("#tab-name").hidden = tab !== "name";
  save("tab", tab);
  (tab === "set" ? ($("#setCode").value ? $("#setNum") : $("#setCode")) : $("#nameInput")).focus();
}

// ---------------------------------------------------------------- adding
async function addCard(card) {
  const d = defaults();
  const finishes = card.finishes || ["nonfoil"];
  if (!finishes.includes(d.finish)) {
    showLast(card, `This printing has no ${FINISH_LABEL[d.finish].toLowerCase()} version (only: ${finishes.map((f) => FINISH_LABEL[f]).join(", ")}). Change "Finish" above.`, true);
    return false;
  }
  try {
    const row = await api("/api/collection", { method: "POST", body: { scryfall_id: card.id, ...d } });
    state.recent.unshift({ row, qty: d.quantity });
    state.recent = state.recent.slice(0, 30);
    showLast(card, `Added ${d.quantity}× · now ${row.quantity} in collection`, false, row);
    await reload();
    return true;
  } catch (e) {
    showLast(card, e.message, true);
    return false;
  }
}

// price of the card just added, shown big so you can sort out valuable cards while entering
function priceLine(row, qty) {
  if (row.proxy) return `<div class="added-price muted">Proxy – no value</div>`;
  const p = priceOf(row);
  if (p == null) return `<div class="added-price muted">No price available</div>`;
  return `<div class="added-price ${p >= 10 ? "hot" : ""}">${money(p)}${qty > 1 ? ` <small>each · ${money(p * qty)} total</small>` : ""}</div>`;
}

function showLast(card, msg, isErr = false, row = null) {
  const el = $("#lastAdded");
  el.hidden = false;
  el.classList.toggle("err", isErr);
  const d = defaults();
  el.innerHTML = `
    ${card && card.image_small ? `<img src="${esc(card.image_small)}" alt="">` : ""}
    <div>
      ${card ? `<div><b>${esc(card.name)}</b></div>
      <div class="hint" style="margin:2px 0 6px">${esc(card.set_name || "")} · ${esc((card.set || "").toUpperCase())} #${esc(card.collector_number || "")}
        ${isErr ? "" : `· ${FINISH_LABEL[d.finish]} · ${d.condition} · ${LANGS[d.language]}${d.proxy ? " " + PROXY_BADGE : ""}`}</div>` : ""}
      ${row ? priceLine(row, d.quantity) : ""}
      <div class="${isErr ? "msg" : "ok"}">${esc(msg)}</div>
    </div>`;
  renderRecent();
}

function renderRecent() {
  const ul = $("#recent");
  if (!state.recent.length) { ul.innerHTML = `<li class="empty">Nothing yet.</li>`; return; }
  ul.innerHTML = state.recent.map((r, i) => `
    <li>
      <span class="t">${r.qty}× ${esc(r.row.name)} <span class="hint">${esc(r.row.set_code.toUpperCase())} #${esc(r.row.collector_number)}
        ${r.row.finish !== "nonfoil" ? `<span class="badge-foil">${FINISH_LABEL[r.row.finish]}</span>` : ""}${r.row.proxy ? PROXY_BADGE : ""}</span></span>
      <span class="recent-price">${r.row.proxy ? "" : money(priceOf(r.row))}</span>
      <button data-undo="${i}" ${r.undone ? "disabled" : ""}>${r.undone ? "undone" : "Undo"}</button>
    </li>`).join("");
  ul.querySelectorAll("[data-undo]").forEach((b) => b.addEventListener("click", () => undo(+b.dataset.undo)));
}

async function undo(i) {
  const entry = state.recent[i];
  if (!entry || entry.undone) return;
  const cur = state.rows.find((r) => r.id === entry.row.id);
  if (!cur) { entry.undone = true; renderRecent(); return; }
  try {
    await api(`/api/collection/${cur.id}`, { method: "PATCH", body: { quantity: cur.quantity - entry.qty } });
    entry.undone = true;
    toast(`Removed ${entry.qty}× ${cur.name}`);
    await reload();
    renderRecent();
  } catch (e) { toast(e.message); }
}

// ---- set + number
function initSetForm() {
  const form = $("#setForm"), code = $("#setCode"), num = $("#setNum");
  code.addEventListener("input", () => save("setCode", code.value.trim()));
  // "mh3 123" or "mh3/123" typed into the number field also works
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    let s = code.value.trim(), n = num.value.trim();
    const m = n.match(/^([a-z0-9]{2,6})[\s/#-]+(\S+)$/i);
    if (m) { s = m[1]; n = m[2]; code.value = s; save("setCode", s); }
    if (!s) { code.focus(); return; }
    if (!n) { num.focus(); return; }
    const btn = form.querySelector("button");
    btn.disabled = true;
    let added = false;
    try {
      const card = await api(`/api/lookup?set=${encodeURIComponent(s)}&num=${encodeURIComponent(n)}`);
      added = await addCard(card);
    } catch (err) {
      showLast(null, `${s.toUpperCase()} #${n}: ${err.message}`, true);
    } finally {
      btn.disabled = false;
    }
    if (added) {
      // back to the set field, all selected: type a new set to replace it, or Enter to keep it
      num.value = "";
      code.focus();
      code.select();
    } else {
      num.focus();
      num.select(); // most likely a typo in the number
    }
  });
  // Enter in the set field with an empty number just moves on to the number
  code.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !num.value.trim() && code.value.trim()) { e.preventDefault(); num.focus(); }
  });
}

// ---- name search
function initNameSearch() {
  const input = $("#nameInput"), list = $("#suggest");
  let timer, items = [], sel = -1, seq = 0;

  const close = () => { list.hidden = true; sel = -1; };
  const draw = () => {
    list.innerHTML = items.map((n, i) => `<li data-i="${i}" class="${i === sel ? "sel" : ""}">${esc(n)}</li>`).join("");
    list.hidden = !items.length;
  };

  input.addEventListener("input", () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) { items = []; close(); return; }
    timer = setTimeout(async () => {
      const my = ++seq;
      const res = await api(`/api/autocomplete?q=${encodeURIComponent(q)}`).catch(() => []);
      if (my !== seq) return;
      items = res.slice(0, 12); sel = -1; draw();
    }, 180);
  });
  input.addEventListener("keydown", (e) => {
    if (list.hidden) { if (e.key === "Enter" && input.value.trim()) loadPrints(input.value.trim()); return; }
    if (e.key === "ArrowDown") { sel = Math.min(items.length - 1, sel + 1); draw(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { sel = Math.max(0, sel - 1); draw(); e.preventDefault(); }
    else if (e.key === "Enter") { e.preventDefault(); pick(items[sel >= 0 ? sel : 0]); }
    else if (e.key === "Escape") close();
  });
  list.addEventListener("mousedown", (e) => {
    const li = e.target.closest("li"); if (li) { e.preventDefault(); pick(items[+li.dataset.i]); }
  });
  input.addEventListener("blur", () => setTimeout(close, 100));

  function pick(name) { if (!name) return; input.value = name; close(); loadPrints(name); }

  $("#printFilter").addEventListener("input", drawPrints);
}

let prints = [];
async function loadPrints(name) {
  const box = $("#prints");
  box.innerHTML = `<p class="hint">Loading printings…</p>`;
  try {
    prints = await api(`/api/prints?name=${encodeURIComponent(name)}`);
    $("#printFilter").hidden = prints.length < 6;
    $("#printFilter").value = "";
    drawPrints();
  } catch (e) {
    prints = [];
    box.innerHTML = `<p class="hint">${esc(e.message)}</p>`;
  }
}

function drawPrints() {
  const f = $("#printFilter").value.trim().toLowerCase();
  const finish = $("#dFinish").value;
  const list = prints.filter((p) => !f || p.set.includes(f) || p.set_name.toLowerCase().includes(f));
  const box = $("#prints");
  box.innerHTML = list.length ? "" : `<p class="hint">No printing matches.</p>`;
  for (const p of list) {
    const ok = p.finishes.includes(finish);
    const key = finish === "nonfoil" ? state.currency : `${state.currency}_${finish}`;
    const price = p.prices[key];
    const b = document.createElement("button");
    b.className = "print" + (ok ? "" : " unavailable");
    b.title = ok ? `Add ${p.name} from ${p.set_name}` : `No ${FINISH_LABEL[finish].toLowerCase()} version of this printing`;
    b.innerHTML = `
      <img loading="lazy" src="${esc(p.image_small || "")}" alt="">
      <span class="meta"><b>${esc(p.set.toUpperCase())}</b> #${esc(p.collector_number)}<br>
        ${esc(p.set_name)}<br>${price ? money(+price) : "no price"}</span>`;
    b.addEventListener("click", () => addCard(p));
    box.appendChild(b);
  }
}
document.addEventListener("change", (e) => { if (e.target.id === "dFinish" && prints.length) drawPrints(); });

// ---------------------------------------------------------------- collection
async function reload() {
  state.rows = await api("/api/collection");
  render();
  if (typeof refreshStatsIfVisible === "function") refreshStatsIfVisible();
}

function sortVal(r, k) {
  if (k === "price") return priceOf(r) ?? -1;
  if (k === "total") return (priceOf(r) ?? -1) * r.quantity;
  if (k === "collector_number") return parseInt(r.collector_number, 10) || 0;
  const v = r[k];
  return typeof v === "string" ? v.toLowerCase() : v;
}

function render() {
  const { key, desc } = state.sort;
  document.querySelectorAll("th[data-sort]").forEach((th) => {
    th.classList.toggle("sorted", th.dataset.sort === key);
    th.classList.toggle("desc", th.dataset.sort === key && desc);
  });

  const f = state.filter;
  const rows = state.rows
    .filter((r) => !f || `${r.name} ${r.set_code} ${r.set_name} ${r.notes} ${r.proxy ? "proxy" : ""}`.toLowerCase().includes(f))
    .sort((a, b) => {
      const x = sortVal(a, key), y = sortVal(b, key);
      return (x < y ? -1 : x > y ? 1 : 0) * (desc ? -1 : 1) || a.name.localeCompare(b.name);
    });

  $("#rows").innerHTML = rows.map((r) => {
    const p = priceOf(r);
    return `<tr data-id="${r.id}" class="${r.proxy ? "is-proxy" : ""}">
      <td class="name" data-img="${esc(r.image || "")}"><span class="rarity ${esc(r.rarity)}" title="${esc(r.rarity)}"></span>${esc(r.name)}${r.proxy ? PROXY_BADGE : ""}</td>
      <td title="${esc(r.set_name)}">${esc(r.set_code.toUpperCase())}</td>
      <td>${esc(r.collector_number)}</td>
      <td>${r.finish === "nonfoil" ? "–" : `<span class="badge-foil">${FINISH_LABEL[r.finish]}</span>`}</td>
      <td><select data-f="condition">${CONDS.map((c) => `<option ${c === r.condition ? "selected" : ""}>${c}</option>`).join("")}</select></td>
      <td><select data-f="language">${Object.entries(LANGS).map(([k, v]) => `<option value="${k}" ${k === r.language ? "selected" : ""}>${k.toUpperCase()}</option>`).join("")}</select></td>
      <td><input type="checkbox" data-f="proxy" ${r.proxy ? "checked" : ""} aria-label="Proxy"></td>
      <td class="num"><span class="qty"><button data-q="-1" aria-label="One less">−</button><span>${r.quantity}</span><button data-q="1" aria-label="One more">+</button></span></td>
      <td class="num">${money(p)}</td>
      <td class="num">${p == null ? "–" : money(p * r.quantity)}</td>
      <td><input class="notes" data-f="notes" value="${esc(r.notes)}" placeholder="—"></td>
      <td><button class="del" title="Remove entry">✕</button></td>
    </tr>`;
  }).join("");
  $("#emptyColl").hidden = state.rows.length > 0;
  if (state.rows.length && !rows.length) { $("#emptyColl").hidden = false; $("#emptyColl").textContent = "No cards match the filter."; }
  else $("#emptyColl").textContent = "Your collection is empty. Add your first card on the left.";

  const total = state.rows.reduce((s, r) => s + r.quantity, 0);
  const value = state.rows.reduce((s, r) => s + (priceOf(r) ?? 0) * r.quantity, 0);
  const proxies = state.rows.reduce((s, r) => s + (r.proxy ? r.quantity : 0), 0);
  $("#statCards").textContent = total.toLocaleString();
  $("#statCardsLabel").textContent = proxies ? `cards · ${proxies} proxies` : "cards";
  $("#statUnique").textContent = state.rows.length.toLocaleString();
  $("#statValue").textContent = state.rows.length ? money(value) : "–";
}

async function patchRow(id, body) {
  try {
    const res = await api(`/api/collection/${id}`, { method: "PATCH", body });
    if (res.deleted) toast("Entry removed");
    if (res.merged) toast(`Merged with an identical entry – now ${res.quantity}×`);
  } catch (e) { toast(e.message); }
  await reload();
}

$("#rows").addEventListener("click", async (e) => {
  const tr = e.target.closest("tr"); if (!tr) return;
  const id = +tr.dataset.id, row = state.rows.find((r) => r.id === id);
  const q = e.target.closest("[data-q]");
  if (q) return patchRow(id, { quantity: row.quantity + +q.dataset.q });
  if (e.target.closest(".del")) {
    if (confirm(`Remove all ${row.quantity}× ${row.name} (${row.set_code.toUpperCase()})?`)) {
      await api(`/api/collection/${id}`, { method: "DELETE" });
      toast("Entry removed");
      reload();
    }
  }
});
$("#rows").addEventListener("change", (e) => {
  const f = e.target.dataset.f; if (!f) return;
  const val = e.target.type === "checkbox" ? e.target.checked : e.target.value;
  patchRow(+e.target.closest("tr").dataset.id, { [f]: val });
});

// ---------------------------------------------------------------- misc actions
// ---- local card database (Scryfall bulk data) status
let catTimer, catWasBusy = false;

async function updateCatalog() {
  try {
    const r = await api("/api/catalog/update", { method: "POST" });
    if (!r.started) toast("An update is already running");
  } catch (e) { toast(e.message); }
  pollCatalog();
}

async function pollCatalog() {
  clearTimeout(catTimer);
  let s;
  try { s = await api("/api/catalog"); } catch { catTimer = setTimeout(pollCatalog, 3000); return; }
  const busy = s.state === "downloading" || s.state === "updating";
  const banner = $("#catBanner"), btn = $("#updateBtn");

  btn.disabled = busy;
  btn.textContent = busy ? "Updating…" : "Update card data";
  btn.title = s.data_from
    ? `Card data from ${new Date(s.data_from).toLocaleString()} (${s.cards.toLocaleString()} printings). Click to download the latest prices and sets.`
    : "Download card data from Scryfall";

  banner.classList.toggle("err", !!s.error);
  $("#catProg").hidden = !busy;
  if (busy) {
    banner.hidden = false;
    $("#catText").textContent = s.state === "downloading"
      ? `First start: downloading the card database from Scryfall (one time, ~80 MB). ${s.phase} ${Math.round(s.progress * 100)}%`
      : `Updating card data in the background – you can keep working. ${s.phase} ${Math.round(s.progress * 100)}%`;
    $("#catProg").value = s.progress;
  } else if (s.error) {
    banner.hidden = false;
    $("#catText").textContent = s.error + (s.usable ? " – using the card data you already have." : " – click “Update card data” to try again.");
  } else if (catWasBusy && s.message) {
    banner.hidden = true;
    toast(s.message + " Prices in your collection were updated.");
  } else {
    banner.hidden = true;
  }
  if (!busy && catWasBusy) await reload();
  catWasBusy = busy;

  $("#statDataDate").textContent = s.data_from ? new Date(s.data_from).toLocaleDateString() : "–";
  if (busy) catTimer = setTimeout(pollCatalog, 1000);
}

async function importBackup(e) {
  const file = e.target.files[0]; if (!file) return;
  $("#exportMenu").hidden = true;
  try {
    const data = JSON.parse(await file.text());
    const r = await api("/api/import", { method: "POST", body: data });
    toast(`Restored ${r.imported} entries (quantities merged)`);
    await reload();
  } catch (err) { toast("Import failed: " + err.message); }
  e.target.value = "";
}

function initHover() {
  const img = $("#hoverImg");
  document.addEventListener("mouseover", (e) => {
    const td = e.target.closest("[data-img]");
    if (!td || !td.dataset.img) { img.hidden = true; return; }
    img.src = td.dataset.img; img.hidden = false;
  });
  document.addEventListener("mousemove", (e) => {
    if (img.hidden) return;
    const x = e.clientX + 260 > innerWidth ? e.clientX - 260 : e.clientX + 20;
    const y = Math.min(e.clientY - 40, innerHeight - 345);
    img.style.left = x + "px"; img.style.top = Math.max(10, y) + "px";
  });
}

initControls();
reload();
pollCatalog();
