// One-time USD bills from PDFs, Kos or manual entry. Card statements use the standalone Bills page.
(function () {
  const dialog = document.getElementById("bills");
  if (!dialog) return;
  const main = document.getElementById("billsMain");

  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = c => (c < 0 ? "−" : "") + "$" + (Math.abs(c ?? 0) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const parse = d => new Date(d + "T00:00:00Z");
  const iso = t => t.toISOString().slice(0, 10);
  const addDays = (d, n) => iso(new Date(parse(d).getTime() + n * 864e5));
  const day = d => `${MON[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
  const dayYear = d => `${day(d)}, ${d.slice(0, 4)}`;
  const longDay = d => `${DOW[parse(d).getUTCDay()]}, ${dayYear(d)}`;
  const RANGES = [[7, "7 days"], [14, "14 days"], [30, "30 days"], [90, "90 days"]];
  const STATUS = { paid: "Paid", partial: "Partly paid", unpaid: "Not paid yet", overdue: "Overdue", nothing_due: "Nothing due", unknown: "Can't tell yet" };
  const ICON = { paid: "✓", nothing_due: "✓", partial: "◐", overdue: "!", unknown: "?", unpaid: "" };
  let users = [], data = null, range = 30, selected = null;
  let editing = null;                              // bill id being edited, or "new"
  let review = null;                               // PDFs read, waiting to be saved
  let folder = null;                               // the remembered folder: { handle, name, state, note }

  // Reading PDFs and the remembered folder (shared with BAM): public/pdf-read.js, loaded on demand.
  const canRemember = typeof window.showDirectoryPicker === "function";
  let pdfRead = null;
  const lib = () => (pdfRead ??= import(new URL("pdf-read.js", document.baseURI).href));

  async function load() {
    try {
      const [u, r] = await Promise.all([fetch("/users"), fetch("/household-bills")]);
      if (u.ok) users = await u.json();
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.status);
      data = await r.json();
    } catch (e) {
      main.innerHTML = `<div class="abc-msg abc-err">Couldn't load bills: ${esc(e.message)}</div>`;
      return;
    }
    selected ??= data.today;
    render();
  }

  const person = k => users.length > 1 ? esc(users.find(u => u.key === k)?.label ?? k) : "";

  /** Everything on the calendar between `from` and `to`, by date. */
  function events(from, to) {
    const out = [];
    for (const b of data.bills) {
      if (b.due_date >= from && b.due_date <= to) {
        out.push({ kind: "due", date: b.due_date, bill: b, name: esc(b.biller), sub: "Bill due", status: b.status, attention: b.attention, amount: b.amount_cents, who: b.owner });
      }
    }
    return out;
  }

  function attentionList() {
    const items = [
      ...data.bills.filter(b => b.attention).map(b => ({ date: b.due_date, html: `${esc(b.biller)} · ${money(b.amount_cents)} ${b.status === "overdue" ? "overdue" : `due ${dueIn(b.days_left)}`}` })),
    ].sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
    if (!items.length) return "";
    return `<div class="bill-attention" role="group" aria-label="Needs attention"><strong>Needs attention</strong>` +
      items.map(i => `<button type="button" class="bill-att" data-day="${esc(i.date)}">${i.html}</button>`).join("") +
      `<span class="bill-hint">Not paid, and due within ${data.attention_days} days or overdue.</span></div>`;
  }
  const dueIn = n => n === 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`;

  function render() {
    const today = data.today, end = addDays(today, range);
    const start = addDays(today, -parse(today).getUTCDay());                 // the Sunday of this week
    const last = addDays(end, 6 - parse(end).getUTCDay());                   // the Saturday of the end's week
    const evs = events(start, last);
    const byDay = new Map();
    for (const e of evs) (byDay.get(e.date) ?? byDay.set(e.date, []).get(e.date)).push(e);
    const ahead = evs.filter(e => e.date >= today && e.date <= end);
    const nDue = ahead.length;

    let html = `<div class="bill-top">
      <div class="bill-sum">Today through ${dayYear(end)} · ${nDue} due date${nDue === 1 ? "" : "s"}</div>
      <div class="bill-actions">
        <button type="button" class="pill" data-act="add">+ Add a bill</button>
        <button type="button" class="pill" data-act="pdf">Add from PDFs</button>
        <button type="button" class="pill bill-folder" data-act="folder">${folder ? "Change folder" : "Add a folder"}</button>
        <a class="pill" href="/kos/#/bills" title="Forward bills to your Gmail with +bills: Kos reads them and adds them here">From Gmail…</a>
      </div>
    </div>${folderHtml()}
    <div class="bill-controls">
      <div class="bill-ranges" role="group" aria-label="How far ahead">` +
        RANGES.map(([n, l]) => `<button type="button" data-range="${n}" aria-pressed="${n === range}">${l}</button>`).join("") + `</div>
    </div>`;
    html += attentionList();
    if (review) html += reviewHtml();
    html += `<div class="cal" role="grid" aria-label="Invoice due dates">` + DOW.map(d => `<div class="cal-dow" role="columnheader">${d}</div>`).join("");
    for (let d = start; d <= last; d = addDays(d, 1)) {
      const items = byDay.get(d) ?? [];
      const past = d < today, out = d > end;
      const label = d === today || d.endsWith("-01") || d === start ? ` <span class="cal-mon">${MON[Number(d.slice(5, 7)) - 1]}</span>` : "";
      html += `<button type="button" role="gridcell" class="cal-day${d === today ? " today" : ""}${d === selected ? " sel" : ""}${past ? " past" : ""}${out ? " out" : ""}" data-day="${d}" aria-label="${longDay(d)}: ${items.length} item${items.length === 1 ? "" : "s"}">
        <span class="cal-n">${Number(d.slice(8, 10))}${label}</span>` +
        items.slice(0, 3).map(e => `<span class="cal-ev ${e.kind}${e.attention ? " attention" : ""}"><b>${ICON[e.status] ? `<i class="cal-ic ${esc(e.status)}">${ICON[e.status]}</i>` : ""}${e.name}</b><small>${e.sub}</small></span>`).join("") +
        (items.length > 3 ? `<span class="cal-more">+${items.length - 3} more</span>` : "") +
        `<span class="cal-dots" aria-hidden="true">${items.map(e => `<i class="${e.kind}${e.attention ? " attention" : ""}"></i>`).join("")}</span>
      </button>`;
    }
    html += `</div>`;
    html += detailsHtml(byDay.get(selected) ?? events(selected, selected), selected);
    const outside = data.bills.filter(b => b.due_date < start || b.due_date > last);
    if (outside.length) html += `<details><summary>Other dates (${outside.length})</summary>${outside.map(b => `<button type="button" class="pill" data-day="${esc(b.due_date)}">${dayYear(b.due_date)} · ${esc(b.biller)}</button>`).join(" ")}</details>`;
    html += `<p class="bill-fine">A payment match is an estimate based on the name, amount and date. Marking paid only saves a note.</p>`;
    html += `<input type="file" id="billPdfs" accept="application/pdf,.pdf" multiple hidden><input type="file" id="billFolder" webkitdirectory multiple hidden>`;
    main.innerHTML = html;
  }

  function detailsHtml(items, d) {
    if (!d) return "";
    let html = `<section class="bill-day" aria-label="${longDay(d)}"><h3>${longDay(d)}</h3>`;
    if (!items.length) html += `<p class="bill-hint">Nothing on this day.</p>`;
    for (const e of items) {
      const b = e.bill;
      if (editing === b.id) { html += formHtml(b); continue; }
      const how = b.paid_how === "matched" ? `Possible match ${day(b.matched.date)}: ${esc(b.matched.name)} ${money(b.matched.amount_cents)}` : b.paid_how === "marked" ? "Marked paid" : STATUS[b.status] ?? b.status;
      html += `<div class="bill due${b.attention ? " attention" : ""}"><div class="bill-main"><div class="bill-name">${esc(b.biller)}<span class="bill-where">${person(b.owner)}${b.account_hint ? ` · account ••${esc(b.account_hint)}` : ""}</span></div>
        <div class="bill-meta">Bill due: ${money(b.amount_cents)}${b.statement_date ? `. Billed ${day(b.statement_date)}` : ""}${b.source === "pdf" ? " (from a PDF)" : ""}.</div>
        <div class="bill-row-actions">
          ${b.paid_how !== "matched" ? `<button type="button" data-paid="${b.id}" data-to="${b.paid_at ? "false" : "true"}">${b.paid_at ? "Mark not paid" : "Mark paid"}</button>` : ""}
          <button type="button" data-edit="${b.id}">Edit</button>
          <button type="button" data-del="${b.id}">Delete</button>
        </div></div>
        <span class="bill-chip ${esc(b.status)}">${esc(how)}</span></div>`;
    }
    html += editing === "new" ? formHtml(null) : `<button type="button" class="bill-add" data-act="add">+ Add a bill due this day</button>`;
    return html + `</section>`;
  }

  const personSelect = (name, value) => users.length > 1
    ? `<label>Person<select name="${name}">${users.map(u => `<option value="${esc(u.key)}" ${u.key === value ? "selected" : ""}>${esc(u.label)}</option>`).join("")}</select></label>` : "";

  function formHtml(b) {
    const v = b ?? { biller: "", amount_cents: null, due_date: selected, statement_date: "", owner: users[0]?.key, match_name: "" };
    return `<form class="bill-form" data-form="${b ? b.id : "new"}">
      <h4>${b ? "Edit bill" : "Add a bill"}</h4>
      <label>Biller<input name="biller" required maxlength="80" value="${esc(v.biller)}" placeholder="PG&amp;E"></label>
      <label>Amount<input name="amount" required inputmode="decimal" value="${v.amount_cents === null ? "" : (v.amount_cents / 100).toFixed(2)}" placeholder="0.00"></label>
      <label>Due date<input name="due_date" type="date" required value="${esc(v.due_date)}"></label>
      <label>Bill date<input name="statement_date" type="date" value="${esc(v.statement_date ?? "")}"></label>
      ${personSelect("owner", v.owner)}
      <label class="wide">Its payment is called <input name="match_name" maxlength="40" value="${esc(v.match_name)}" placeholder="the biller's first word, e.g. PG&amp;E"></label>
      <p class="bill-err" role="status"></p>
      <div class="bill-form-actions"><button type="submit" class="pill solid">Save</button><button type="button" class="pill" data-act="cancel">Cancel</button></div>
    </form>`;
  }

  function folderHtml() {
    if (!folder) return "";
    const name = `<b>${esc(folder.name)}</b>`;
    const line = folder.state === "granted"
      ? `Your statements folder ${name}: ${esc(folder.note || "")} <button type="button" data-act="rescan">Check now</button>`
      : folder.state === "prompt"
        ? `Your statements folder ${name}. <button type="button" data-act="allow">Check for new bills</button> <span class="bill-tip">(choose “Allow on every visit” and Minty checks it each time you open Invoices)</span>`
        : `Minty can no longer read your statements folder ${name}. <button type="button" data-act="folder">Pick it again</button>`;
    return `<div class="bill-folderline">${line} <button type="button" data-act="forget">Forget this folder</button> <span class="bill-tip">(BAM uses it too)</span></div>`;
  }

  function reviewHtml() {
    const rows = review.rows;
    return `<section class="bill-review" aria-label="Bills read from PDFs"><h3>From your PDFs</h3>
      <p class="bill-hint">Check each one, then save. The PDFs stay on this device; only these fields are saved.</p>
      <table><thead><tr><th></th><th>File</th><th>Biller</th><th>Amount</th><th>Due</th><th>Bill date</th>${users.length > 1 ? "<th>Person</th>" : ""}</tr></thead><tbody>` +
      rows.map((r, i) => `<tr class="${r.known ? "known" : ""}${r.error ? " err" : ""}" data-row="${i}">
        <td><input type="checkbox" name="on" ${r.on ? "checked" : ""} ${r.known || r.error ? "disabled" : ""} aria-label="Save ${esc(r.file)}"></td>
        <td class="file">${esc(r.file)}${r.known ? "<small>Already added</small>" : r.error ? `<small>${esc(r.error)}</small>` : ""}</td>
        <td><input name="biller" value="${esc(r.biller ?? "")}" maxlength="80"></td>
        <td><input name="amount" inputmode="decimal" value="${r.amount_cents == null ? "" : (r.amount_cents / 100).toFixed(2)}" size="7"></td>
        <td><input name="due_date" type="date" value="${esc(r.due_date ?? "")}"></td>
        <td><input name="statement_date" type="date" value="${esc(r.statement_date ?? "")}"></td>
        ${users.length > 1 ? `<td><select name="owner">${users.map(u => `<option value="${esc(u.key)}">${esc(u.label)}</option>`).join("")}</select></td>` : ""}
      </tr>`).join("") + `</tbody></table>
      <p class="bill-err" role="status"></p>
      <div class="bill-form-actions"><button type="button" class="pill solid" data-act="save-review">Save ${rows.filter(r => r.on).length || ""} bill${rows.filter(r => r.on).length === 1 ? "" : "s"}</button><button type="button" class="pill" data-act="cancel-review">Cancel</button></div>
    </section>`;
  }

  const cents = s => { const n = Number(String(s).replace(/[$,\s]/g, "")); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null; };
  async function api(method, path, body) {
    const r = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || `HTTP ${r.status}`);
    return r.json();
  }

  /** Reads bills from PDFs into the review: only the ones Minty doesn't have yet are read.
   * `fromFolder`: a check of the remembered folder, which shows only new PDFs (none: no review),
   * leaving out the ones skipped before. Returns how many are new. */
  async function readPdfs(files, fromFolder = false) {
    const pdfs = [...files].filter(f => /\.pdf$/i.test(f.name) || f.type === "application/pdf");
    if (!pdfs.length) { if (!fromFolder) alert("No PDFs there."); return 0; }
    if (!fromFolder) {
      review = { rows: pdfs.slice(0, 50).map(f => ({ file: f.name, on: false, biller: "Reading…", amount_cents: null, due_date: null, statement_date: null })) };
      render();
    }
    const base = document.baseURI;
    const [pr, { parseBill }, { parsePoints }] = await Promise.all([lib(), import(new URL("bill-parse.js", base).href), import(new URL("points-parse.js", base).href)]);
    // A card statement (one with a points box) isn't one of your own bills: Bills shows card
    // statements from your bank. From the shared folder it's set aside for Bills; picked by hand,
    // it's shown unticked, saying why.
    let { rows } = await pr.readPdfs(pdfs, { view: "bills", fromFolder, parse: text => ({ ...parseBill(text), card: parsePoints(text).program !== null }),
                                             known: async sha256 => (await api("POST", "/household-bills/known", { sha256 })).known });
    const cards = rows.filter(r => r.card && !r.known);
    if (fromFolder) {
      await pr.skip("bills", cards.map(r => r.sha));
      rows = rows.filter(r => !cards.includes(r));
    } else {
      for (const r of cards) Object.assign(r, { on: false, error: "A card statement: Bills shows those from your bank" });
    }
    if (fromFolder && !rows.length) return 0;
    review = { rows, fromFolder };
    render();
    return rows.length;
  }

  async function loadFolder() {
    folder = canRemember ? await (await lib()).rememberedFolder() : null;
  }

  async function scanFolder() {
    if (!folder || folder.state !== "granted" || review) { if (data) render(); return; }
    folder.note = "checking for new bills…";
    render();
    try {
      const n = await readPdfs(await (await lib()).folderPdfs(folder.handle), true);
      folder.note = n ? `${n} new PDF${n === 1 ? "" : "s"} below.` : "no new bills.";
    } catch {
      folder.state = "denied";                     // moved, deleted, or access taken back
    }
    render();
  }

  async function pickFolder() {
    const picked = await (await lib()).pickFolder();
    if (!picked) return;                           // cancelled
    folder = picked;
    review = null;
    scanFolder();
  }

  /** PDFs from a folder check that weren't saved aren't offered again (on this device). */
  async function skip(rows) {
    await (await lib()).skip("bills", rows.filter(r => r.sha && !r.known).map(r => r.sha));
  }

  main.addEventListener("click", async e => {
    const t = e.target;
    const dayBtn = t.closest("[data-day]");
    if (dayBtn) { selected = dayBtn.dataset.day; editing = null; render(); main.querySelector(".bill-day")?.scrollIntoView({ block: "nearest", behavior: "smooth" }); return; }
    const r = t.closest("[data-range]"); if (r) { range = Number(r.dataset.range); render(); return; }
    const act = t.closest("[data-act]")?.dataset.act;
    if (act === "add") { editing = "new"; render(); main.querySelector('.bill-form input[name="biller"]')?.focus(); return; }
    if (act === "cancel") { editing = null; render(); return; }
    if (act === "pdf") { main.querySelector("#billPdfs").click(); return; }
    if (act === "folder") { if (canRemember) pickFolder(); else main.querySelector("#billFolder").click(); return; }
    if (act === "rescan") { review = null; scanFolder(); return; }
    if (act === "allow") {
      folder.state = await (await lib()).askAgain(folder);
      scanFolder(); return;
    }
    if (act === "forget") {
      if (!confirm("Forget this folder? BAM uses it too.")) return;
      await (await lib()).forgetFolder(); folder = null; render(); return;
    }
    if (act === "cancel-review") { if (review.fromFolder) { await skip(review.rows); folder && (folder.note = "nothing new to add."); } review = null; render(); return; }
    if (act === "save-review") return saveReview();
    const edit = t.closest("[data-edit]"); if (edit) { editing = Number(edit.dataset.edit); render(); return; }
    const paid = t.closest("[data-paid]");
    if (paid) { try { await api("POST", `/household-bills/${paid.dataset.paid}/paid`, { paid: paid.dataset.to === "true" }); } catch (err) { alert(err.message); } return load(); }
    const del = t.closest("[data-del]");
    if (del && confirm("Delete this bill?")) { try { await api("DELETE", `/household-bills/${del.dataset.del}`); } catch (err) { alert(err.message); } return load(); }
  });

  main.addEventListener("change", e => {
    if (e.target.id === "billPdfs" || e.target.id === "billFolder") { readPdfs(e.target.files); e.target.value = ""; return; }
    const row = e.target.closest("tr[data-row]");
    if (row && review) {
      const r = review.rows[Number(row.dataset.row)], f = e.target;
      if (f.name === "on") r.on = f.checked;
      else if (f.name === "amount") r.amount_cents = cents(f.value);
      else r[f.name] = f.value;
      if (f.name === "on") render();
    }
  });

  main.addEventListener("submit", async e => {
    const form = e.target.closest("form.bill-form");
    if (!form) return;
    e.preventDefault();
    const f = Object.fromEntries(new FormData(form));
    const body = { biller: f.biller, amount_cents: cents(f.amount), due_date: f.due_date, statement_date: f.statement_date || null,
                   ...(f.owner ? { owner: f.owner } : {}), ...(f.match_name ? { match_name: f.match_name } : {}) };
    try {
      if (form.dataset.form === "new") await api("POST", "/household-bills", body);
      else await api("PUT", `/household-bills/${form.dataset.form}`, body);
      editing = null; selected = body.due_date;
      load();
    } catch (err) { form.querySelector(".bill-err").textContent = err.message; }
  });

  async function saveReview() {
    const box = main.querySelector(".bill-review .bill-err");
    const rows = review.rows.filter(r => r.on);
    const bad = rows.find(r => !r.biller || r.amount_cents === null || !r.due_date);
    if (bad) { box.textContent = `${bad.file}: fill in the biller, amount and due date (or untick it).`; return; }
    let saved = 0;
    for (const r of rows) {
      try {
        await api("POST", "/household-bills", { biller: r.biller, amount_cents: r.amount_cents, due_date: r.due_date, statement_date: r.statement_date || null,
                                      account_hint: r.account_hint || null, source: "pdf", file_sha256: r.sha, ...(r.owner ? { owner: r.owner } : {}) });
        saved++; r.on = false; r.known = true;
      } catch (err) { box.textContent = `${r.file}: ${err.message}`; render(); return; }
    }
    if (review.fromFolder) { await skip(review.rows.filter(r => !r.known)); if (folder) folder.note = "up to date."; }
    review = null;
    if (rows[0]) selected = rows[0].due_date;
    await load();
    main.querySelector(".bill-sum")?.insertAdjacentHTML("beforeend", ` · <b>${saved} bill${saved === 1 ? "" : "s"} saved</b>`);
  }

  async function open() {
    if (!dialog.open) dialog.showModal();
    await Promise.all([load(), loadFolder()]);
    if (data) scanFolder();
  }
  document.addEventListener("click", e => {
    if (e.target.closest("[data-open-bills]")) { e.preventDefault(); open(); }
  });
  dialog.addEventListener("click", e => { if (e.target === dialog) dialog.close(); });   // a click on the backdrop
  if (new URLSearchParams(location.search).has("bills")) open();
})();
