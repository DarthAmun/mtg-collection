"use strict";
/*
 * Price history on the Stats page: collection value over time, biggest risers / fallers,
 * plus the daily automatic price update. Uses helpers from app.js: $, esc, api, money, state, load, save, toast.
 */

const ph = { data: null, win: load("histWin", "30"), timer: null, wasRunning: false };
const WINDOWS = [["7", "1W"], ["30", "1M"], ["90", "3M"], ["all", "All"]];

async function loadHistory() {
  try { ph.data = await api(`/api/history?currency=${state.currency}`); }
  catch (e) { $("#historyBody").innerHTML = `<p class="hint">${esc(e.message)}</p>`; return; }
  renderHistory();
  pollHistory();
}

// while an import runs: show progress, then reload once it's done
async function pollHistory() {
  clearTimeout(ph.timer);
  if (!ph.data) return;
  let info;
  try { info = await api("/api/history/status"); } catch { return; }
  ph.data.info = info;
  if (info.running) {
    ph.wasRunning = true;
    renderHistoryStatus();
    ph.timer = setTimeout(pollHistory, 1000);
  } else if (ph.wasRunning) {
    ph.wasRunning = false;
    if (info.message) toast(info.message);
    if ($("#statsView").hidden) ph.data = null; else loadHistory();
  }
}

async function startHistoryImport() {
  try { await api("/api/history/import", { method: "POST" }); } catch (e) { toast(e.message); return; }
  ph.data.info.running = true;
  renderHistory();
  pollHistory();
}

// ---------------------------------------------------------------- drawing
function fmtDay(d, long) {
  return new Date(d + "T12:00:00").toLocaleDateString(undefined, long ? { day: "numeric", month: "long", year: "numeric" } : { day: "numeric", month: "short" });
}

function changeHtml(diff, base, big = false) {
  if (!diff || Math.abs(diff) < 0.005) return `<span class="chg flat">±${money(0)}</span>`;
  const up = diff > 0, p = base ? ` (${up ? "+" : "−"}${Math.abs((diff / base) * 100).toFixed(1)} %)` : "";
  return `<span class="chg ${up ? "up" : "down"}${big ? " big" : ""}">${up ? "▲ +" : "▼ −"}${money(Math.abs(diff))}${p}</span>`;
}

function windowSlice() {
  const d = ph.data;
  if (ph.win === "all" || d.days.length < 2) return { days: d.days, total: d.total };
  const last = Date.parse(d.days.at(-1));
  const i0 = Math.max(0, d.days.findIndex((x) => Date.parse(x) >= last - ph.win * 86400000));
  return { days: d.days.slice(i0), total: d.total.slice(i0) };
}

/** Line + soft area, one series; y axis with 4 rounded ticks; dates along the bottom. */
function chartSvg(days, vals, w, h) {
  const padL = 64, padR = 12, padT = 10, padB = 24;
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo < 1) { lo -= 1; hi += 1; }
  const span = hi - lo; lo -= span * 0.08; hi += span * 0.08;
  const step = niceStep((hi - lo) / 4);
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
  const x = (i) => padL + (vals.length > 1 ? (i / (vals.length - 1)) * (w - padL - padR) : (w - padL - padR) / 2);
  const y = (v) => padT + (1 - (v - lo) / (hi - lo)) * (h - padT - padB);
  const pts = vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  const grid = [];
  for (let v = lo; v <= hi + step / 2; v += step)
    grid.push(`<line x1="${padL}" x2="${w - padR}" y1="${y(v)}" y2="${y(v)}" class="grid"/>
      <text x="${padL - 8}" y="${y(v) + 4}" class="ylab">${esc(money(v).replace(/[.,]00(?=\D*$)/, ""))}</text>`);
  const nLab = Math.min(days.length, Math.max(2, Math.floor((w - padL) / 90)));
  const labs = [];
  for (let k = 0; k < nLab; k++) {
    const i = Math.round((k / (nLab - 1 || 1)) * (days.length - 1));
    labs.push(`<text x="${x(i)}" y="${h - 6}" class="xlab" text-anchor="${k === 0 ? "start" : k === nLab - 1 ? "end" : "middle"}">${esc(fmtDay(days[i]))}</text>`);
  }
  return `<svg class="hist-svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img"
      aria-label="Collection value from ${esc(fmtDay(days[0], true))} to ${esc(fmtDay(days.at(-1), true))}">
    ${grid.join("")}${labs.join("")}
    <polygon class="area" points="${x(0)},${h - padB} ${pts.join(" ")} ${x(vals.length - 1)},${h - padB}"/>
    <polyline class="line" points="${pts.join(" ")}"/>
    <line class="cross" y1="${padT}" y2="${h - padB}" x1="-10" x2="-10"/>
    <circle class="dot" r="4.5" cx="-10" cy="-10"/>
    <rect class="hit" x="${padL}" y="0" width="${w - padL - padR}" height="${h}" data-padl="${padL}" data-padr="${padR}"/>
  </svg>`;
}

function niceStep(raw) {
  const p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  for (const m of [1, 2, 2.5, 5, 10]) if (raw <= m * p) return m * p;
  return 10 * p;
}

function spark(vals) {
  if (!vals || vals.length < 2) return "";
  const w = 64, h = 20, lo = Math.min(...vals), hi = Math.max(...vals), r = hi - lo || 1;
  const pts = vals.map((v, i) => `${((i / (vals.length - 1)) * w).toFixed(1)},${(h - 2 - ((v - lo) / r) * (h - 4)).toFixed(1)}`);
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><polyline points="${pts.join(" ")}"/></svg>`;
}

function moverLine(m) {
  const tip = `${m.name}: ${money(m.start)} → ${money(m.end)} each${m.qty > 1 ? ` · you have ${m.qty}` : ""}`;
  return `<li class="card-line" data-img="${esc(m.image || "")}" data-tip="${esc(tip)}">
    ${m.image_small ? `<img src="${esc(m.image_small)}" alt="" loading="lazy">` : ""}
    <span class="cl-name">${esc(m.name)}<small>${esc(m.set_code.toUpperCase())} #${esc(m.collector_number)}${m.finish !== "nonfoil" ? " · " + FINISH_LABEL[m.finish] : ""}${m.qty > 1 ? ` · ${m.qty}×` : ""}</small></span>
    ${spark(m.spark)}
    <span class="cl-right">${changeHtml(m.change, m.start * m.qty)}<small>${money(m.start)} → ${money(m.end)}</small></span></li>`;
}

function importBlock(info) {
  if (info.running)
    return `<div class="hist-import"><p class="hint" id="histPhase">${esc(info.phase || "Working…")}</p>
      <progress id="histProg" max="1" value="${info.progress || 0}"></progress></div>`;
  return `<div class="hist-import">
    ${info.error ? `<p class="hint err">${esc(info.error)}</p>` : ""}
    <p class="hint">Fill in the <b>last 90 days</b> from MTGJSON (Cardmarket prices in €, TCGplayer in $). One download of about
      165 MB; it is kept in your data folder so cards you add later get their history too, without downloading again.</p>
    <button class="primary" id="histImport">Load 90-day price history</button></div>`;
}

function renderHistoryStatus() {
  const info = ph.data.info;
  if (!$("#histPhase")) { renderHistory(); return; }
  $("#histPhase").textContent = info.phase || "Working…";
  $("#histProg").value = info.progress || 0;
}

function renderHistory() {
  const box = $("#historyBody"), d = ph.data;
  if (!d) { box.innerHTML = ""; return; }
  const info = d.info;
  const head = (withWindows) => `<div class="hist-head"><h3>Collection value over time</h3>
    ${withWindows ? `<div class="seg" id="histWin">${WINDOWS.map(([k, l]) => `<button data-win="${k}" class="${ph.win === k ? "active" : ""}">${l}</button>`).join("")}</div>` : ""}</div>`;

  if (d.days.length < 2) {
    box.innerHTML = `<section class="stat-card hist">${head(false)}
      <p class="hint">Prices are recorded every time the card data is updated, so the chart fills up day by day.</p>
      ${importBlock(info)}</section>`;
    return;
  }

  const { days, total } = windowSlice();
  const now = total.at(-1), start = total[0];
  const winText = ph.win === "all" ? `since ${fmtDay(days[0], true)}` : `in the last ${ph.win === "7" ? "week" : ph.win === "30" ? "month" : "3 months"}`;
  const mv = d.movers[ph.win === "all" ? "90" : ph.win] || { up: [], down: [] };
  const list = (items, empty) => items.length ? `<ul class="card-list">${items.map(moverLine).join("")}</ul>` : `<p class="hint">${empty}</p>`;

  box.innerHTML = `<section class="stat-card hist">${head(true)}
    <div class="hist-now"><span class="hist-val">${money(now)}</span>${changeHtml(now - start, start, true)} <span class="dim">${winText}</span></div>
    <div class="hist-chart" id="histChart"></div>
    <p class="hint hist-note">Today's collection valued at each day's prices${info.imported ? " · earlier days from MTGJSON (Cardmarket / TCGplayer), recent days from Scryfall, so small jumps between the two are possible" : ""}.
      Proxies don't count.</p>
    ${info.imported || info.running ? (info.running ? importBlock(info) : "") : importBlock(info)}
  </section>
  <div class="stat-grid hist-movers">
    ${section(`Biggest risers <small class="dim">${winText}</small>`, list(mv.up, "Nothing went up."))}
    ${section(`Biggest fallers <small class="dim">${winText}</small>`, list(mv.down, "Nothing went down."))}
  </div>`;
  drawChart();
}

function drawChart() {
  const el = $("#histChart"); if (!el || !ph.data) return;
  const { days, total } = windowSlice();
  const w = Math.max(320, el.clientWidth), h = 230;
  el.innerHTML = chartSvg(days, total, w, h) + `<div class="hist-tip" hidden></div>`;
  const svg = el.querySelector("svg"), hit = svg.querySelector(".hit"), tip = el.querySelector(".hist-tip");
  const padL = +hit.dataset.padl, padR = +hit.dataset.padr;
  const pts = svg.querySelector(".line").getAttribute("points").split(" ").map((p) => p.split(",").map(Number));
  const move = (e) => {
    const r = svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * w;
    const i = Math.max(0, Math.min(days.length - 1, Math.round(((px - padL) / (w - padL - padR)) * (days.length - 1))));
    const [cx, cy] = pts[i];
    const cross = svg.querySelector(".cross"), dot = svg.querySelector(".dot");
    cross.setAttribute("x1", cx); cross.setAttribute("x2", cx);
    dot.setAttribute("cx", cx); dot.setAttribute("cy", cy);
    tip.hidden = false; el.classList.add("hover");
    tip.innerHTML = `<b>${money(total[i])}</b><small>${esc(fmtDay(days[i], true))}</small>${i ? changeHtml(total[i] - total[0], total[0]) : ""}`;
    const tx = (cx / w) * r.width;
    tip.style.left = Math.min(Math.max(tx - tip.offsetWidth / 2, 0), r.width - tip.offsetWidth) + "px";
  };
  hit.addEventListener("pointermove", move);
  hit.addEventListener("pointerleave", () => {
    tip.hidden = true; el.classList.remove("hover");
  });
}

// ---------------------------------------------------------------- daily price update
// Scryfall publishes new prices once a day; with this on, the app fetches them when they are older than a day.
function checkDailyUpdate() {
  if (!$("#autoUpdate").checked) return;
  api("/api/catalog").then((s) => {
    const busy = s.state === "downloading" || s.state === "updating";
    if (s.usable && !busy && s.data_from && Date.now() - Date.parse(s.data_from) > 24 * 3600 * 1000) updateCatalog();
  }).catch(() => {});
}

// ---------------------------------------------------------------- events
(() => {
  $("#historyBody").addEventListener("click", (e) => {
    const b = e.target.closest("[data-win]");
    if (b) { ph.win = b.dataset.win; save("histWin", ph.win); renderHistory(); return; }
    if (e.target.id === "histImport") startHistoryImport();
  });
  $("#currency").addEventListener("change", () => setTimeout(() => { if (!$("#statsView").hidden) loadHistory(); }));
  new ResizeObserver(() => { if (!$("#statsView").hidden) drawChart(); }).observe($("#historyBody"));

  const auto = $("#autoUpdate");
  auto.checked = load("autoUpdate", "1") === "1";
  auto.addEventListener("change", () => { save("autoUpdate", auto.checked ? "1" : "0"); checkDailyUpdate(); });
  document.addEventListener("DOMContentLoaded", () => setTimeout(checkDailyUpdate, 3000));
  setInterval(checkDailyUpdate, 3 * 3600 * 1000);
})();
