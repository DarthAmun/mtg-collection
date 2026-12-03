"use strict";
/*
 * "Import a list" dialog: paste text or choose a file → check (server parses and matches every line)
 * → review → import. Uses helpers from app.js: $, esc, api, money, state, LANGS, FINISH_LABEL, defaults, toast, reload.
 */

const imp = { items: [], view: "all" };

function openImport() {
  const d = defaults();
  $("#impLang").innerHTML = Object.entries(LANGS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
  $("#impFinish").value = d.finish; $("#impCond").value = d.condition; $("#impLang").value = d.language;
  $("#impProxy").checked = d.proxy;
  $("#impPick").value = load("impPick", "cheapest");
  showImpStep(1);
  updateImpCount();
  $("#importDlg").showModal();
  $("#impText").focus();
}

function showImpStep(n) {
  $("#impStep1").hidden = n !== 1;
  $("#impStep2").hidden = n !== 2;
}

function updateImpCount() {
  const n = $("#impText").value.split(/\r?\n/).filter((l) => l.trim()).length;
  $("#impCount").textContent = n ? `${n.toLocaleString()} line${n === 1 ? "" : "s"}` : "";
  $("#impCheck").disabled = !n;
}

async function checkImport() {
  const btn = $("#impCheck");
  btn.disabled = true; btn.textContent = "Checking…";
  try {
    const r = await api("/api/import/preview", { method: "POST", body: {
      text: $("#impText").value,
      pick: $("#impPick").value,
      defaults: { finish: $("#impFinish").value, condition: $("#impCond").value, language: $("#impLang").value, proxy: $("#impProxy").checked },
    } });
    imp.items = r.items.map((it) => ({ ...it, on: !it.error }));
    imp.format = r.format;
    imp.view = imp.items.some((it) => it.error || it.note) && imp.items.length > 30 ? "issues" : "all";
    showImpStep(2);
    renderImport();
  } catch (e) { toast(e.message); }
  finally { btn.disabled = false; btn.textContent = "Check list"; }
}

const impPrice = (it) => (it.proxy ? null : state.currency === "usd" ? it.card.price_usd : it.card.price_eur);

function renderImport() {
  const ok = imp.items.filter((it) => !it.error), bad = imp.items.filter((it) => it.error);
  const chosen = ok.filter((it) => it.on);
  const cards = chosen.reduce((s, it) => s + it.quantity, 0);
  const value = chosen.reduce((s, it) => s + (impPrice(it) ?? 0) * it.quantity, 0);
  const notes = ok.filter((it) => it.note).length;
  $("#impSummary").innerHTML = `
    <div><b>${ok.length.toLocaleString()}</b> of ${imp.items.length.toLocaleString()} lines recognised${imp.format === "csv" ? " (CSV)" : ""}</div>
    ${bad.length ? `<div class="bad">✗ ${bad.length.toLocaleString()} not recognised – they are skipped</div>` : ""}
    ${notes ? `<div class="warn">! ${notes.toLocaleString()} with a note (e.g. a printing was picked) – check them below</div>` : ""}
    <div class="dim">Importing <b>${cards.toLocaleString()}</b> cards worth about <b>${money(value)}</b>. Identical entries are merged by raising the quantity.</div>`;
  document.querySelectorAll("#impView button").forEach((b) => b.classList.toggle("active", b.dataset.v === imp.view));
  $("#impCopyBad").hidden = !bad.length;
  $("#impAll").checked = ok.length > 0 && ok.every((it) => it.on);

  const rows = imp.items.map((it, i) => ({ it, i })).filter(({ it }) => imp.view === "all" || it.error || it.note);
  $("#impRows").innerHTML = rows.length ? rows.map(({ it, i }) => {
    if (it.error) return `<tr class="err"><td></td><td class="num">${Number.isFinite(it.quantity) ? it.quantity : ""}</td>
      <td colspan="5"><span class="raw">${esc(it.raw)}</span><small>✗ ${esc(it.error)} · line ${it.line}</small></td></tr>`;
    const c = it.card, p = impPrice(it);
    return `<tr class="${it.on ? "" : "off"}${it.note ? " noted" : ""}">
      <td><input type="checkbox" data-i="${i}" ${it.on ? "checked" : ""}></td>
      <td class="num">${it.quantity}</td>
      <td><span class="rarity ${esc(c.rarity || "")}"></span>${esc(c.name)}${it.proxy ? " " + PROXY_BADGE : ""}
        ${it.note ? `<small class="note">! ${esc(it.note)}</small>` : ""}</td>
      <td title="${esc(c.set_name)}">${esc(c.set.toUpperCase())} #${esc(c.collector_number)}</td>
      <td>${it.finish === "nonfoil" ? `<span class="dim">–</span>` : `<span class="badge-foil">${FINISH_LABEL[it.finish]}</span>`}</td>
      <td>${esc(it.condition)} · ${esc(it.language.toUpperCase())}</td>
      <td class="num">${money(p)}</td></tr>`;
  }).join("") : `<tr><td colspan="7" class="dim center">Nothing needs a look. 👍</td></tr>`;

  const go = $("#impGo");
  go.disabled = !chosen.length;
  go.textContent = chosen.length ? `Import ${cards.toLocaleString()} card${cards === 1 ? "" : "s"}` : "Import";
}

async function runImport() {
  const items = imp.items.filter((it) => it.on && !it.error).map((it) => ({
    scryfall_id: it.card.id, name: it.card.name, quantity: it.quantity, finish: it.finish,
    condition: it.condition, language: it.language, proxy: it.proxy, notes: it.notes }));
  const go = $("#impGo");
  go.disabled = true; go.textContent = "Importing…";
  try {
    const r = await api("/api/import/list", { method: "POST", body: { items } });
    $("#importDlg").close();
    $("#impText").value = ""; $("#impFileName").textContent = "";
    toast(`Imported ${r.cards.toLocaleString()} cards (${r.entries.toLocaleString()} lines)` + (r.failed.length ? ` – ${r.failed.length} failed` : ""));
    if (r.failed.length) console.warn("Import failures:", r.failed);
    await reload();
  } catch (e) { toast(e.message); renderImport(); }
}

// ---------------------------------------------------------------- events
(() => {
  $("#importListBtn").addEventListener("click", openImport);
  $("#importListBtn2").addEventListener("click", openImport);
  $("#impClose").addEventListener("click", () => $("#importDlg").close());
  $("#impText").addEventListener("input", updateImpCount);
  $("#impPick").addEventListener("change", (e) => save("impPick", e.target.value));
  $("#impFile").addEventListener("change", async (e) => {
    const f = e.target.files[0]; if (!f) return;
    $("#impText").value = await f.text();
    $("#impFileName").textContent = f.name;
    e.target.value = "";
    updateImpCount();
  });
  // dropping a file anywhere on the dialog
  const dlg = $("#importDlg");
  dlg.addEventListener("dragover", (e) => { e.preventDefault(); dlg.classList.add("drop"); });
  dlg.addEventListener("dragleave", (e) => { if (e.target === dlg) dlg.classList.remove("drop"); });
  dlg.addEventListener("drop", async (e) => {
    e.preventDefault(); dlg.classList.remove("drop");
    const f = e.dataTransfer.files[0]; if (!f) return;
    $("#impText").value = await f.text(); $("#impFileName").textContent = f.name;
    showImpStep(1); updateImpCount();
  });
  $("#impCheck").addEventListener("click", checkImport);
  $("#impBack").addEventListener("click", () => showImpStep(1));
  $("#impGo").addEventListener("click", runImport);
  $("#impView").addEventListener("click", (e) => {
    const b = e.target.closest("[data-v]"); if (!b) return;
    imp.view = b.dataset.v; renderImport();
  });
  $("#impRows").addEventListener("change", (e) => {
    const i = e.target.dataset.i; if (i == null) return;
    imp.items[i].on = e.target.checked; renderImport();
  });
  $("#impAll").addEventListener("change", (e) => {
    for (const it of imp.items) if (!it.error) it.on = e.target.checked;
    renderImport();
  });
  $("#impCopyBad").addEventListener("click", async () => {
    const text = imp.items.filter((it) => it.error).map((it) => it.raw).join("\n");
    try { await navigator.clipboard.writeText(text + "\n"); toast("Unrecognised lines copied"); } catch { toast("Couldn't access the clipboard"); }
  });
})();
