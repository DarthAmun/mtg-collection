"use strict";
/* The collection list: a table or a card gallery, optionally grouped by card name.
   Both layouts are virtualised – only the rows/tiles near the visible area exist in the page –
   so thousands of entries open and scroll instantly. Uses helpers from app.js. */

const list = {
  mode: load("listMode", "table"),          // "table" | "gallery"
  group: load("listGroup", "0") === "1",    // all versions of a card name as one entry
  open: new Set(),                          // expanded groups (lower-case name)
  items: [],                                // what is shown, in order: {row, child?} or {g}
  rowH: 37,                                 // table row height, measured from the real rows
  measured: false,
  caches: { table: new Map(), gallery: new Map() }, // key -> {html, el}: unchanged rows keep their DOM node
};
const OVERSCAN = 8;
const META_H = 50; // gallery: text below the card image
const GAP = 14, MIN_TILE = 170;
const tableWrap = $("#tableWrap"), galleryWrap = $("#galleryWrap");
const spacerTop = document.createElement("tr"), spacerBot = document.createElement("tr");
spacerTop.className = spacerBot.className = "spacer";
spacerTop.innerHTML = spacerBot.innerHTML = `<td colspan="12"></td>`;

// ---------------------------------------------------------------- data → display items
const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);

function makeGroup(key, rows) {
  const priced = rows.filter((r) => priceOf(r) != null);
  const prices = priced.map(priceOf);
  const uniq = (f) => [...new Set(rows.map(f))];
  return {
    key, name: rows[0].name, rows,
    quantity: rows.reduce((s, r) => s + r.quantity, 0),
    value: priced.reduce((s, r) => s + priceOf(r) * r.quantity, 0),
    priced: priced.length > 0,
    min: prices.length ? Math.min(...prices) : null,
    max: prices.length ? Math.max(...prices) : null,
    finish: rows.find((r) => r.finish !== "nonfoil")?.finish || "nonfoil",
    proxies: rows.reduce((s, r) => s + (r.proxy ? r.quantity : 0), 0),
    sets: uniq((r) => r.set_code.toUpperCase()),
    conds: uniq((r) => r.condition),
    langs: uniq((r) => r.language),
    // the most valuable version stands for the group (its picture is shown in the gallery)
    cover: [...rows].sort((a, b) => (priceOf(b) ?? -1) - (priceOf(a) ?? -1))[0],
  };
}

function groupSortVal(g, k) {
  if (k === "quantity") return g.quantity;
  if (k === "total") return g.priced ? g.value : -1;
  if (k === "price") return g.max ?? -1;
  if (k === "added_at") return g.rows.reduce((m, r) => (r.added_at > m ? r.added_at : m), "");
  if (k === "rarity" || k === "proxy") return Math.max(...g.rows.map((r) => sortVal(r, k)));
  return sortVal(g.cover, k);
}

function buildItems() {
  const { key, desc } = state.sort, dir = desc ? -1 : 1, f = state.filter, min = state.minPrice;
  const rows = state.rows
    .filter((r) => !min || priceOf(r) >= min)
    .filter((r) => !f || `${r.name} ${r.set_code} ${r.set_name} ${r.notes} ${r.proxy ? "proxy" : ""}`.toLowerCase().includes(f))
    .sort((a, b) => cmp(sortVal(a, key), sortVal(b, key)) * dir || a.name.localeCompare(b.name));
  if (!list.group) return { items: rows.map((row) => ({ row })), rows, names: null };

  const byName = new Map();
  for (const r of rows) {
    const k = r.name.toLowerCase();
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push(r);
  }
  const entries = [...byName].map(([k, rs]) => (rs.length > 1 ? { g: makeGroup(k, rs) } : { row: rs[0] }));
  const val = (e) => (e.g ? groupSortVal(e.g, key) : sortVal(e.row, key));
  const nm = (e) => (e.g ? e.g.name : e.row.name);
  entries.sort((a, b) => cmp(val(a), val(b)) * dir || nm(a).localeCompare(nm(b)));

  const items = [];
  for (const e of entries) {
    items.push(e);
    if (e.g && list.open.has(e.g.key)) for (const row of e.g.rows) items.push({ row, child: true });
  }
  return { items, rows, names: entries.length };
}

const itemKey = (it) => (it.g ? "g:" + it.g.key : "r:" + it.row.id);

// ---------------------------------------------------------------- table
function rowHtml(r, child) {
  const p = priceOf(r);
  return `<tr data-id="${r.id}" class="${r.proxy ? "is-proxy" : ""}${child ? " child" : ""}">
    <td class="name" data-img="${esc(r.image || "")}"><span class="rarity ${esc(r.rarity)}" title="${esc(r.rarity)}"></span>${esc(r.name)}${r.proxy ? PROXY_BADGE : ""}</td>
    <td title="${esc(r.set_name)}">${esc(r.set_code.toUpperCase())}</td>
    <td>${esc(r.collector_number)}</td>
    <td>${r.finish === "nonfoil" ? `<span class="dim">–</span>` : `<span class="badge-foil">${FINISH_LABEL[r.finish]}</span>`}</td>
    <td><select data-f="condition">${CONDS.map((c) => `<option ${c === r.condition ? "selected" : ""}>${c}</option>`).join("")}</select></td>
    <td><select data-f="language">${Object.keys(LANGS).map((k) => `<option value="${k}" ${k === r.language ? "selected" : ""}>${k.toUpperCase()}</option>`).join("")}</select></td>
    <td><input type="checkbox" data-f="proxy" ${r.proxy ? "checked" : ""} aria-label="Proxy"></td>
    <td class="num"><span class="qty"><button data-q="-1" aria-label="One less">−</button><span>${r.quantity}</span><button data-q="1" aria-label="One more">+</button></span></td>
    <td class="num">${money(p)}</td>
    <td class="num">${p == null ? `<span class="dim">–</span>` : money(p * r.quantity)}</td>
    <td><input class="notes" data-f="notes" value="${esc(r.notes)}" placeholder="—"></td>
    <td><button class="del" title="Remove entry" aria-label="Remove entry">✕</button></td>
  </tr>`;
}

function groupHtml(g) {
  const open = list.open.has(g.key);
  const one = (arr) => (arr.length === 1 ? esc(arr[0].toUpperCase()) : `<span class="dim">mixed</span>`);
  const sets = g.sets.length === 1 ? g.sets[0] : `${g.sets.length} sets`;
  const each = g.min == null ? `<span class="dim">–</span>`
    : g.min === g.max ? money(g.min) : `<span class="dim" title="Most valuable version">≤</span> ${money(g.max)}`;
  return `<tr data-g="${esc(g.key)}" class="grp${open ? " open" : ""}" aria-expanded="${open}">
    <td class="name" data-img="${esc(g.cover.image || "")}"><div class="cell"><span class="caret">›</span><span class="nm">${esc(g.name)}</span><span class="versions">${g.rows.length} versions</span>${g.proxies ? PROXY_BADGE : ""}</div></td>
    <td title="${esc(g.sets.join(", "))}">${esc(sets)}</td>
    <td><span class="dim">–</span></td>
    <td>${g.finish === "nonfoil" ? `<span class="dim">–</span>` : `<span class="badge-foil">${FINISH_LABEL[g.finish]}</span>`}</td>
    <td>${one(g.conds)}</td>
    <td>${one(g.langs)}</td>
    <td></td>
    <td class="num"><b>${g.quantity}</b></td>
    <td class="num">${each}</td>
    <td class="num">${g.priced ? money(g.value) : `<span class="dim">–</span>`}</td>
    <td></td><td></td>
  </tr>`;
}

const tableHtml = (it) => (it.g ? groupHtml(it.g) : rowHtml(it.row, it.child));

// ---------------------------------------------------------------- gallery
function tileHtml(it) {
  const g = it.g, r = g ? g.cover : it.row;
  const finish = g ? g.finish : r.finish;
  const qty = g ? g.quantity : r.quantity;
  const fx = finish === "nonfoil" ? "" : ` fx fx-${finish}`;
  const proxy = g ? g.proxies === g.quantity : r.proxy;
  let price;
  if (g) price = g.priced ? money(g.value) : "–";
  else price = r.proxy ? "Proxy" : money(priceOf(r) == null ? null : priceOf(r) * r.quantity);
  const sub = g ? `${g.rows.length} versions · ${esc(g.sets.slice(0, 3).join(", "))}${g.sets.length > 3 ? " …" : ""}`
    : `${esc(r.set_code.toUpperCase())} #${esc(r.collector_number)}${r.finish !== "nonfoil" ? " · " + FINISH_LABEL[r.finish] : ""} · ${esc(r.condition)}`;
  return `<div class="g-card${fx}${g ? " stack" : ""}${it.child ? " child" : ""}${proxy ? " is-proxy" : ""}${g && list.open.has(g.key) ? " open" : ""}"
      ${g ? `data-g="${esc(g.key)}" tabindex="0" title="Show all versions"` : `data-id="${r.id}"`}>
    <div class="g-img">
      ${r.image ? `<img src="${esc(r.image)}" alt="${esc(r.name)}" loading="lazy" decoding="async" draggable="false">`
        : `<span class="g-noimg">${esc(r.name)}</span>`}
      ${fx ? `<span class="foil-layer"><span></span></span><span class="glare"></span>` : ""}
      <span class="g-qty">${qty}×</span>
      ${g ? `<span class="g-ver">${g.rows.length} versions</span>` : ""}
      ${proxy ? `<span class="g-proxy">PROXY</span>` : ""}
      ${g ? "" : `<span class="g-step"><button data-q="-1" aria-label="One less">−</button><button data-q="1" aria-label="One more">+</button></span>`}
    </div>
    <div class="g-meta">
      <div class="g-name"><span class="rarity ${esc(r.rarity)}"></span>${esc(g ? g.name : r.name)}</div>
      <div class="g-sub"><span>${sub}</span><b>${price}</b></div>
    </div>
  </div>`;
}

// ---------------------------------------------------------------- virtual rendering
const tpl = document.createElement("template");
function nodeFor(cache, used, it, htmlFn) {
  const key = itemKey(it) + (it.child ? ":c" : ""), html = htmlFn(it);
  let c = cache.get(key);
  if (!c || c.html !== html) {
    tpl.innerHTML = html.trim();
    c = { html, el: tpl.content.firstElementChild };
    cache.set(key, c);
  }
  used.add(key);
  return c.el;
}

/** Put `els` between `before` and `after`, touching only nodes that changed (keeps focus and loaded images). */
function patchChildren(parent, els, before = null, after = null) {
  const want = new Set(els);
  for (let n = before ? before.nextSibling : parent.firstChild; n && n !== after;) {
    const next = n.nextSibling;
    if (!want.has(n)) n.remove();
    n = next;
  }
  let ref = before ? before.nextSibling : parent.firstChild;
  for (const el of els) {
    if (el === ref) ref = ref.nextSibling;
    else parent.insertBefore(el, ref);
  }
}

function prune(cache, used) { for (const k of cache.keys()) if (!used.has(k)) cache.delete(k); }

function renderTable() {
  const tbody = $("#rows"), n = list.items.length;
  if (spacerTop.parentNode !== tbody) tbody.replaceChildren(spacerTop, spacerBot);
  const h = list.rowH;
  const top = Math.max(0, tableWrap.scrollTop - tableWrap.querySelector("thead").offsetHeight);
  const start = Math.max(0, Math.floor(top / h) - OVERSCAN);
  const end = Math.min(n, Math.ceil((top + tableWrap.clientHeight) / h) + OVERSCAN);
  const used = new Set(), cache = list.caches.table;
  const els = [];
  for (let i = start; i < end; i++) els.push(nodeFor(cache, used, list.items[i], tableHtml));
  patchChildren(tbody, els, spacerTop, spacerBot);
  spacerTop.style.height = start * h + "px";
  spacerBot.style.height = (n - end) * h + "px";
  prune(cache, used);
  if (!list.measured && els.length && tableWrap.offsetParent) {
    list.measured = true;
    const real = els[0].getBoundingClientRect().height;
    if (real > 0 && Math.abs(real - h) > 0.5) { list.rowH = real; renderTable(); }
  }
}

function renderGallery() {
  const sizer = $("#gallerySizer"), grid = $("#gallery"), n = list.items.length;
  const w = sizer.clientWidth;
  if (!w) return;
  const cols = Math.max(1, Math.floor((w + GAP) / (MIN_TILE + GAP)));
  const tileW = (w - GAP * (cols - 1)) / cols;
  const tileH = Math.round(tileW * (680 / 488) + META_H);
  const rowH = tileH + GAP;
  const rows = Math.ceil(n / cols);
  sizer.style.height = Math.max(0, rows * rowH - GAP) + "px";
  const st = galleryWrap.scrollTop;
  const startRow = Math.max(0, Math.floor(st / rowH) - 2);
  const endRow = Math.min(rows, Math.ceil((st + galleryWrap.clientHeight) / rowH) + 2);
  grid.style.transform = `translateY(${startRow * rowH}px)`;
  grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  grid.style.setProperty("--tile-h", tileH + "px");
  const used = new Set(), cache = list.caches.gallery, els = [];
  for (let i = startRow * cols; i < Math.min(n, endRow * cols); i++) els.push(nodeFor(cache, used, list.items[i], tileHtml));
  patchChildren(grid, els);
  prune(cache, used);
}

function renderVisible() { if (list.mode === "table") renderTable(); else renderGallery(); }

function renderList() {
  const { key, desc } = state.sort;
  document.querySelectorAll("th[data-sort]").forEach((th) => {
    th.classList.toggle("sorted", th.dataset.sort === key);
    th.classList.toggle("desc", th.dataset.sort === key && desc);
  });
  const sel = $("#sortKey");
  if (![...sel.options].some((o) => o.value === key)) {
    const th = document.querySelector(`th[data-sort="${key}"]`);
    sel.add(new Option(th ? th.textContent : key, key));
  }
  sel.value = key;
  $("#sortDir").textContent = desc ? "↓" : "↑";
  $("#sortDir").title = desc ? "Descending – click for ascending" : "Ascending – click for descending";

  const { items, rows, names } = buildItems();
  list.items = items;
  const empty = !items.length;
  $("#emptyColl").hidden = !empty;
  $("#emptyColl").textContent = state.rows.length ? "No cards match the filter." : "Your collection is empty. Add your first card on the left.";
  $("#listCount").textContent = !state.rows.length ? ""
    : names != null ? `${names.toLocaleString()} cards · ${rows.length.toLocaleString()} entries`
    : `${rows.length.toLocaleString()} ${rows.length === 1 ? "entry" : "entries"}`;

  tableWrap.hidden = list.mode !== "table" || empty;
  galleryWrap.hidden = list.mode !== "gallery" || empty;
  document.querySelectorAll("[data-mode]").forEach((b) => b.classList.toggle("active", b.dataset.mode === list.mode));
  $("#groupToggle").checked = list.group;
  renderVisible();
}

// ---------------------------------------------------------------- events
let rafPending = false;
function onScroll() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => { rafPending = false; renderVisible(); });
}
tableWrap.addEventListener("scroll", onScroll, { passive: true });
galleryWrap.addEventListener("scroll", onScroll, { passive: true });
new ResizeObserver(onScroll).observe(tableWrap);
new ResizeObserver(onScroll).observe(galleryWrap);

function toTop() { tableWrap.scrollTop = 0; galleryWrap.scrollTop = 0; }
function setSort(key, desc) {
  state.sort = { key, desc };
  save("sortKey", key); save("sortDesc", desc ? "1" : "0");
  toTop(); render();
}
// money columns start with the most valuable, text columns with A
const DESC_FIRST = new Set(["total", "price", "quantity", "rarity", "added_at"]);

$("#filter").addEventListener("input", (e) => { state.filter = e.target.value.toLowerCase(); toTop(); render(); });
$("#sortKey").addEventListener("change", (e) => setSort(e.target.value, DESC_FIRST.has(e.target.value)));
$("#sortDir").addEventListener("click", () => setSort(state.sort.key, !state.sort.desc));
document.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
  const k = th.dataset.sort;
  setSort(k, state.sort.key === k ? !state.sort.desc : DESC_FIRST.has(k));
}));
$("#groupToggle").addEventListener("change", (e) => {
  list.group = e.target.checked; save("listGroup", list.group ? "1" : "0");
  list.open.clear(); toTop(); render();
});
document.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => {
  list.mode = b.dataset.mode; save("listMode", list.mode);
  $("#hoverImg").hidden = true;
  render();
}));

function toggleGroup(key) {
  if (list.open.has(key)) list.open.delete(key); else list.open.add(key);
  render();
}

function onListClick(e) {
  const q = e.target.closest("[data-q]");
  const holder = e.target.closest("[data-id],[data-g]");
  if (!holder) return;
  if (holder.dataset.g != null) return toggleGroup(holder.dataset.g);
  const id = +holder.dataset.id, row = state.rows.find((r) => r.id === id);
  if (!row) return;
  if (q) return patchRow(id, { quantity: row.quantity + +q.dataset.q });
  if (e.target.closest(".del")) return deleteRow(id);
}
$("#rows").addEventListener("click", onListClick);
$("#gallery").addEventListener("click", onListClick);
$("#gallery").addEventListener("keydown", (e) => {
  const t = e.target.closest("[data-g]");
  if (t && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggleGroup(t.dataset.g); }
});
$("#rows").addEventListener("change", (e) => {
  const f = e.target.dataset.f; if (!f) return;
  const val = e.target.type === "checkbox" ? e.target.checked : e.target.value;
  patchRow(+e.target.closest("tr").dataset.id, { [f]: val });
});

// foil cards catch the light: the shine follows the mouse and the card tilts a little
let tilted = null;
function untilt() { if (tilted) { tilted.classList.remove("tilt"); tilted.style.cssText = ""; tilted = null; } }
$("#gallery").addEventListener("pointermove", (e) => {
  const card = e.target.closest(".g-card.fx");
  if (card !== tilted) untilt();
  if (!card) return;
  const img = card.querySelector(".g-img"), b = img.getBoundingClientRect();
  const x = Math.min(1, Math.max(0, (e.clientX - b.left) / b.width));
  const y = Math.min(1, Math.max(0, (e.clientY - b.top) / b.height));
  card.style.setProperty("--mx", (x * 100).toFixed(1) + "%");
  card.style.setProperty("--my", (y * 100).toFixed(1) + "%");
  card.style.setProperty("--rx", ((0.5 - y) * 10).toFixed(2) + "deg");
  card.style.setProperty("--ry", ((x - 0.5) * 12).toFixed(2) + "deg");
  card.classList.add("tilt");
  tilted = card;
});
$("#gallery").addEventListener("pointerleave", untilt);
