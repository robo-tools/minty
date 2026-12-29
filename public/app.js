// People come from /users (MINTY_USERS order sets their colour). The offline preview
// falls back to the two people in SAMPLE.
let USERS = [{ key: "me", label: "Alex" }, { key: "sam", label: "Sam" }];   // offline preview only (SAMPLE's two people)
const colorOf = k => { const i = USERS.findIndex(u => u.key === k); return i < 0 ? "var(--muted)" : `var(--u${i % 6})`; };
const labelOf = k => USERS.find(u => u.key === k)?.label ?? k;
// cards: card members picked on multi-card accounts, as "<account_id>:<member>" ("" member = none)
// trips: Kos trip ids ticked in the Tags menu's Trips group (any of them; docs/trips.md §41)
let state = { owner: "all", q: "", start: "", end: "", tags: [], tagMode: "any", categories: [], banks: [], accounts: [], cards: [], trips: [] };
let TRIPS = [];                    // Kos trips from /trips/list, newest first: labels, the Trips filter, "Add to trip"
let ITEMS = null;                  // linked bank logins from /items (null until loaded)
let ACCOUNTS = null;               // their accounts and cards from /accounts (null until loaded)
let openRows = new Set();          // plaid_txn_id of expanded rows (survives re-render)
let current = new Map();           // plaid_txn_id -> txn object (for tag edits)
let selecting = false;             // Select mode: rows have checkboxes, and the bar tags them all
let selected = new Set();          // transaction ids (numbers) selected
let allTags = [];
let offline = false;
let refused = null;                    // the API refused this sign-in (403): its reason, shown instead of sample data

const fmt = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" });
// Plaid: POSITIVE amount = money OUT. Flip for display (spending negative/red, income positive/green).
function displayAmount(a) { return -Number(a ?? 0); }

async function loadUsers() {
  try { const r = await fetch("/users"); if (r.ok) USERS = await r.json(); } catch {}
  renderOwnerSeg();
}

function renderOwnerSeg() {
  const seg = document.getElementById("ownerSeg");
  seg.hidden = USERS.length < 2;                 // one person: nothing to switch between
  if (seg.hidden) { seg.innerHTML = ""; state.owner = "all"; return; }
  const n = USERS.length;
  const stops = USERS.map((u, i) => `${colorOf(u.key)} ${i * 100 / n}% ${(i + 1) * 100 / n}%`).join(", ");
  const btn = (key, label, bg) => `<button data-owner="${escapeAttr(key)}" aria-pressed="${state.owner === key}">` +
    `<span class="dot" style="background:${bg}"></span>${escapeHtml(label)}</button>`;
  document.getElementById("ownerSeg").innerHTML = `<i class="seg-thumb" aria-hidden="true"></i>` + btn("all", "Combined", `linear-gradient(90deg, ${stops})`) +
    USERS.map(u => btn(u.key, u.label, colorOf(u.key))).join("");
  placeOwnerThumb();
}
/** The person picker's thumb, under the person picked (it slides there; in the header only). */
function placeOwnerThumb() {
  const seg = document.getElementById("ownerSeg"), th = seg.querySelector(".seg-thumb"), b = seg.querySelector('[aria-pressed="true"]');
  if (!th || !b || !seg.closest("header")) return;
  th.style.width = `${b.offsetWidth}px`;
  th.style.transform = `translateX(${b.offsetLeft}px)`;
  if (!th.dataset.ready) requestAnimationFrame(() => { th.dataset.ready = "1"; });
}
new ResizeObserver(() => placeOwnerThumb()).observe(document.getElementById("ownerSeg"));

// Pages of transactions, newest first. More come from "Show more" (before=<date>:<id>), so a page
// load reads only what it shows from D1.
const PAGE = 500;
let loaded = [], hasMore = false, loadSeq = 0;

// /?trip=ID: one Kos trip's transactions (Kos's "Open in Minty", docs/trips.md §6)
const TRIP = /^\d+$/.test(new URLSearchParams(location.search).get("trip") ?? "") ? new URLSearchParams(location.search).get("trip") : null;
async function load(more = false) {
  const seq = ++loadSeq;
  const p = new URLSearchParams();
  if (TRIP) p.set("trip_id", TRIP);                  // the one-trip view (/?trip=ID) leaves the Trips group out
  else if (state.trips.length) p.set("trip_id", state.trips.join(","));
  if (state.owner !== "all") p.set("owner", state.owner);
  if (state.q) p.set("q", state.q);
  if (state.start) p.set("start", state.start);
  if (state.end) p.set("end", state.end);
  for (const t of state.tags) p.append("tag", t);
  for (const c of state.categories) p.append("category", c);
  if (state.tags.length > 1 && state.tagMode === "all") p.set("tag_mode", "all");
  for (const id of state.banks) p.append("item_id", id);
  for (const id of state.accounts) p.append("account_id", id);
  for (const k of state.cards) p.append("card", k);
  p.set("limit", String(PAGE + 1));                  // one extra says whether there's more
  const last = more ? loaded[loaded.length - 1] : null;
  if (last) p.set("before", `${last.date}:${last.id}`);

  let txns;
  try {
    const res = await fetch("/transactions?" + p.toString());
    if (res.status === 429 || res.status === 422) {  // a limit, or a filter the API refused: say why, keep the list
      const d = await res.json().catch(() => ({}));
      if (seq !== loadSeq) return;
      notice(d.detail || "Too many requests. Wait a minute and try again.");
      return;
    }
    if (res.status === 401 || res.status === 403) {   // signed in, but refused: say why; sample data would look like an empty Minty
      const d = await res.json().catch(() => ({}));
      if (seq !== loadSeq) return;
      refused = d.detail || `the API answered ${res.status}`;
      offline = true; hasMore = false; loaded = [];
      notice(refusedText(refused));
      document.getElementById("ownerSeg").hidden = true;     // the preview's sample people, not this household's
      render([]);
      return;
    }
    if (!res.ok) throw new Error(res.status);
    txns = await res.json();
    if (seq !== loadSeq) return;                     // filters changed meanwhile: a newer load wins
    hasMore = txns.length > PAGE;
    if (!more) selected.clear();                     // new filters: a selection never hides off-screen
    txns = (more ? loaded : []).concat(txns.slice(0, PAGE));
    loaded = txns;
    offline = false; refused = null; banner(false); document.getElementById("ownerSeg").hidden = false;
    if (!more) refreshTags();
  } catch (e) {
    if (seq !== loadSeq) return;
    offline = true; banner(true); hasMore = false;
    txns = SAMPLE.filter(t =>
      (state.owner === "all" || t.owner === state.owner) &&
      matchesTags(t.tags || []) && (!state.categories.length || state.categories.includes(t.category || "OTHER")));
    allTags = [...new Set(SAMPLE.flatMap(t => t.tags || []))].sort();
    populateTagFilter();
  }
  render(txns);
}

async function refreshTags() {
  try {
    const r = await fetch("/tags");
    if (r.ok) { allTags = await r.json(); populateTagFilter(); }
  } catch {}
}

function matchesTags(tags) {
  if (!state.tags.length) return true;
  return state.tagMode === "all" ? state.tags.every(t => tags.includes(t)) : state.tags.some(t => tags.includes(t));
}

/** A filter menu's list of tick boxes: redrawn only when the list changed (a redraw mid-menu would
 * take the focus away); otherwise each box is set back to what the list says, so Clear unticks
 * the boxes ticked since the last redraw. */
function fillOpts(el, html) {
  if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; return; }
  for (const box of el.querySelectorAll("input[type=checkbox]")) box.checked = box.defaultChecked;
}

// Plaid's primary categories (personal_finance_category.primary): a fixed list, so the menu needn't
// read every transaction to find which are in use; any other seen on the page is added. OTHER is
// a transaction without one.
const PLAID_CATEGORIES = ["INCOME", "TRANSFER_IN", "TRANSFER_OUT", "LOAN_PAYMENTS", "BANK_FEES", "ENTERTAINMENT", "FOOD_AND_DRINK", "GENERAL_MERCHANDISE",
  "HOME_IMPROVEMENT", "MEDICAL", "PERSONAL_CARE", "GENERAL_SERVICES", "GOVERNMENT_AND_NON_PROFIT", "TRANSPORTATION", "TRAVEL", "RENT_AND_UTILITIES"];
const CATEGORY_NAMES = { INCOME: "Income", TRANSFER_IN: "Transfers in", TRANSFER_OUT: "Transfers out", LOAN_PAYMENTS: "Loan & card payments", BANK_FEES: "Fees & credits",
  OTHER: "No category" };
const categoryName = c => CATEGORY_NAMES[c] ?? catName(c);
function populateTagFilter() {
  // Keep selected tags listed even if no transaction carries them any more, so they can be unticked.
  const names = [...new Set([...allTags, ...state.tags])].sort((a, b) => a.localeCompare(b));
  const html = names.length
    ? names.map(t => `<label><input type="checkbox" value="${escapeAttr(t)}" ${state.tags.includes(t) ? "checked" : ""} />${escapeHtml(t)}</label>`).join("")
    : `<div class="none">No tags yet — use “+ tag” on a transaction.</div>`;
  const opts = document.getElementById("tagOpts");
  fillOpts(opts, html);
  const seen = loaded.map(t => t.category).filter(c => c && !PLAID_CATEGORIES.includes(c));
  const cats = [...new Set([...PLAID_CATEGORIES, ...seen, ...state.categories.filter(c => c !== "OTHER")])].sort((a, b) => categoryName(a).localeCompare(categoryName(b)));
  const chtml = [...cats, "OTHER"].map(c => `<label><input type="checkbox" value="${escapeAttr(c)}" ${state.categories.includes(c) ? "checked" : ""} />${escapeHtml(categoryName(c))}</label>`).join("");
  const copts = document.getElementById("catOpts");
  fillOpts(copts, chtml);
  populateTripFilter();
  renderTagControls();
}

// --- Kos trips as labels (docs/trips.md §41): a transaction's trips come with it (t.trips, from the trip's
// confirmed links, never tag rows); the Tags menu's Trips group filters by them (any ticked trip, AND the tags).
const tripName = id => TRIPS.find(x => x.id === Number(id))?.name ?? `Trip ${id}`;
const tripWhen = x => { try { const f = d => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
  return `${f(x.start_date)} – ${f(x.end_date)}, ${x.end_date.slice(0, 4)}`; } catch { return ""; } };
async function loadTrips() {
  try {
    const r = await fetch("/trips/list");
    if (!r.ok) return;
    TRIPS = await r.json();
    state.trips = state.trips.filter(id => TRIPS.some(x => x.id === id));   // a deleted trip leaves the filter
    populateTripFilter(); renderTagControls();
    if (selecting) renderSelectBar();
  } catch {}
}
function populateTripFilter() {
  const toggle = document.getElementById("tripToggle"), opts = document.getElementById("tripOpts");
  const shown = !TRIP && TRIPS.length > 0;
  toggle.hidden = !shown;
  if (!shown) { opts.hidden = true; return; }
  opts.hidden = toggle.getAttribute("aria-expanded") !== "true";
  fillOpts(opts, TRIPS.map(x => `<label><input type="checkbox" value="${x.id}" ${state.trips.includes(x.id) ? "checked" : ""} />${escapeHtml(x.name)}<span class="kind">${escapeHtml(tripWhen(x))}</span></label>`).join(""));
  document.getElementById("tripCount").textContent = state.trips.length ? String(state.trips.length) : "";
}
function setTrips(ids) {
  state.trips = ids;
  populateTripFilter(); renderTagControls(); load();
}

function renderTagControls() {
  const n = state.tags.length, c = state.categories.length, k = state.trips.length;
  const btn = document.getElementById("tagBtn");
  const tagPart = !n ? "" : n === 1 ? state.tags[0] : `${n} tags · ${state.tagMode}`;
  const catPart = !c ? "" : c === 1 ? categoryName(state.categories[0]) : `${c} categories`;
  const tripPart = !k ? "" : k === 1 ? `Trip: ${tripName(state.trips[0])}` : `${k} trips`;
  btn.textContent = [tripPart, tagPart, catPart].filter(Boolean).join(" + ") || "All tags";
  btn.title = [k ? `Trips (any): ${state.trips.map(tripName).join(", ")}` : "", n ? `Tags (${state.tagMode}): ${state.tags.join(", ")}` : "",
    c ? `Categories: ${state.categories.map(categoryName).join(", ")}` : ""].filter(Boolean).join(" · ");
  btn.classList.toggle("active", n + c + k > 0);
  for (const b of document.querySelectorAll("#tagMode button")) b.setAttribute("aria-pressed", b.dataset.mode === state.tagMode);
  document.getElementById("tagClear").disabled = !(n + c + k);
}

// --- bank filter: linked bank logins (Plaid Items), grouped by person -------------------------
async function loadItems() {
  try {
    const r = await fetch("/items");
    if (r.ok) ITEMS = await r.json();
  } catch {}
  populateBankFilter();
  populateAccountFilter();          // group headings use the bank names
}

const bankName = it => it.institution_name || `Bank #${it.id}`;
const BANK_NOTES = { reconnect: "needs reconnect", broken: "sync error", stalled: "not syncing", stranded: "can't sync",
                     expiring: "access ending", downloading: "downloading" };

// --- status strip: every bank that needs attention, from GET /health. Never silent: a bank that
// stops syncing shows here, with what went wrong and what to do, until it's fixed. ------------
const HEALTH_SHOWN = 3;            // problems shown before "Show N more"
let healthOpen = false;

async function loadHealth() {
  const box = document.getElementById("health");
  let h;
  try {
    const r = await fetch("/health");
    if (!r.ok) throw new Error(r.status);
    h = await r.json();
  } catch { box.hidden = true; return; }      // offline preview: the sample-data banner says so
  const who = b => USERS.length > 1 ? ` (${labelOf(b.owner)})` : "";
  const problems = [];
  if (h.sync && !h.sync.ok) problems.push({ level: "error", message: h.sync.message, fix: h.sync.fix });
  for (const b of h.banks) if (b.health.level !== "info") problems.push({ ...b.health, message: b.health.message + who(b) });
  const downloads = h.banks.filter(b => b.health.level === "info");

  const line = p => {
    const code = p.error_code ? escapeHtml(p.error_code) + (p.plaid_message ? ` · “${escapeHtml(p.plaid_message)}”` : "") : "";
    const what = [p.detail, p.fix].filter(Boolean).map(escapeHtml).join(" ");
    const act = p.action === "reconnect" ? `<a class="act" href="/connect#reconnect">Reconnect</a>`
              : p.action === "relink" ? `<a class="act" href="/connect">Link again</a>` : "";
    return `<div class="hl ${p.level}" role="${p.level === "error" ? "alert" : "status"}">
      <span class="mark" aria-hidden="true">${p.level === "error" ? "✕" : "!"}</span>
      <span class="msg">${escapeHtml(p.message)}</span>${act}
      ${what ? `<span class="what">${what}</span>` : ""}${code ? `<span class="code">${code}</span>` : ""}</div>`;
  };
  const shown = healthOpen ? problems : problems.slice(0, HEALTH_SHOWN);
  let html = shown.map(line).join("");
  if (problems.length > shown.length) html += `<button type="button" class="more" id="healthMore">Show ${problems.length - shown.length} more</button>`;
  // Kos's flights leaving within a day, in the air or just landed, from FlightAware (docs/trips.md §32)
  const hhmm = (iso, tz) => { const t = Date.parse(iso ?? ""); if (!Number.isFinite(t)) return ""; try { return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...(tz ? { timeZone: tz } : {}) }).format(t); } catch { return ""; } };
  const agoMin = iso => { const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 6e4)); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
  for (const f of h.flights ?? []) {
    const say = { scheduled: "on time", delayed: `delayed ${f.delay_min} min`, departed: "in the air", landed: "landed", cancelled: "cancelled", diverted: "diverted" }[f.state] ?? f.state;
    const when = f.state === "departed" ? `lands ${hhmm(f.arr, f.arr_tz)}` : f.state === "landed" ? (f.baggage ? `belt ${f.baggage}` : "") : f.state === "cancelled" ? "" : `leaves ${hhmm(f.dep, f.dep_tz)}`;
    const msg = [`${f.flight}${f.to ? ` to ${f.to}` : ""}`, say, when, f.state === "scheduled" || f.state === "delayed" ? (f.gate ? `gate ${f.gate}` : "") : ""].filter(Boolean).join(" · ");
    const what = [f.terminal ? `Terminal ${f.terminal}` : "", f.checked_at ? `as of ${agoMin(f.checked_at)}` : "", "FlightAware"].filter(Boolean).join(" · ");
    const level = ["delayed", "cancelled", "diverted"].includes(f.state) ? "warn" : "info";
    html += `<div class="hl ${level}" role="status"><span class="mark" aria-hidden="true">✈</span><span class="msg">${escapeHtml(msg)}</span>${f.trip_id ? `<a class="act" href="/kos/#/trip/${f.trip_id}">Trip</a>` : ""}<span class="what">${escapeHtml(what)}</span></div>`;
  }
  if (downloads.length) {
    html += `<div class="hl info" role="status"><span class="mark" aria-hidden="true">↓</span><span class="msg">Downloading history: ${
      downloads.map(b => escapeHtml(b.health.message.replace(/: downloading its history \((.*)\)\.$/, " ($1)")) + escapeHtml(who(b))).join(", ")
    }</span><span class="what">Newer transactions appear once each download is done.</span></div>`;
  }
  box.innerHTML = html;
  box.hidden = !html;
  document.getElementById("healthMore")?.addEventListener("click", () => { healthOpen = true; loadHealth(); });
}
// On phones a bank's line shows only its message; a tap on it shows what it means and what to do.
document.getElementById("health").addEventListener("click", e => {
  const msg = e.target.closest(".hl .msg");
  if (msg) msg.closest(".hl").classList.toggle("open");
});

function visibleBanks() {
  return (ITEMS || []).filter(it => state.owner === "all" || it.owner === state.owner);
}

function populateBankFilter() {
  const banks = visibleBanks();
  let html;
  if (ITEMS === null) html = `<div class="none">Banks load from the Minty API.</div>`;
  else if (!banks.length) html = `<div class="none">No banks linked${state.owner === "all" ? "" : " for " + escapeHtml(labelOf(state.owner))} yet. Use “+ Add account”.</div>`;
  else {
    // one group per person, in MINTY_USERS order, then anyone since removed from it
    const owners = [...USERS.map(u => u.key), ...new Set(banks.map(b => b.owner))].filter((o, i, a) => a.indexOf(o) === i);
    html = owners.filter(o => banks.some(b => b.owner === o)).map(o =>
      `<div class="optgroup"><span class="dot" style="background:${colorOf(o)}"></span>${escapeHtml(labelOf(o))}</div>` +
      banks.filter(b => b.owner === o).map(b => {
        const note = BANK_NOTES[b.health?.state] ?? (b.status === "login_required" ? "needs reconnect" : b.status === "error" ? "sync error" : "");
        return `<label><input type="checkbox" value="${b.id}" ${state.banks.includes(b.id) ? "checked" : ""} />` +
          `${escapeHtml(bankName(b))}${note ? `<span class="note">${note}</span>` : ""}</label>`;
      }).join("")).join("");
  }
  const opts = document.getElementById("bankOpts");
  fillOpts(opts, html);
  renderBankControls();
}

function renderBankControls() {
  const chosen = (ITEMS || []).filter(it => state.banks.includes(it.id));
  const btn = document.getElementById("bankBtn");
  const withOwner = it => state.owner === "all" && USERS.length > 1 ? `${bankName(it)} (${labelOf(it.owner)})` : bankName(it);
  btn.textContent = !chosen.length ? "All banks" : chosen.length === 1 ? withOwner(chosen[0]) : `${chosen.length} banks`;
  btn.title = chosen.length ? `Banks: ${chosen.map(withOwner).join(", ")}` : "";
  btn.classList.toggle("active", chosen.length > 0);
  document.getElementById("bankClear").disabled = !chosen.length;
}

function setBanks(ids) {
  state.banks = ids;
  populateBankFilter();
  pruneAccounts(); populateAccountFilter();
  load();
}

// --- card/account filter: every account when no bank is picked, else only the picked banks' ---
async function loadAccounts() {
  try {
    const r = await fetch("/accounts");
    if (r.ok) ACCOUNTS = await r.json();
  } catch {}
  populateAccountFilter();
}

const acctName = a => `${a.name || "Account"}${a.mask ? ` ••${a.mask}` : ""}`;

function visibleAccounts() {
  return (ACCOUNTS || []).filter(a =>
    (state.owner === "all" || a.owner === state.owner) &&
    (!state.banks.length || state.banks.includes(a.item_id)));
}

// Drop picked accounts and card members that the person or bank selection no longer shows.
function pruneAccounts() {
  const shown = new Set(visibleAccounts().map(a => a.id));
  state.accounts = state.accounts.filter(id => shown.has(id));
  state.cards = state.cards.filter(k => shown.has(Number(k.slice(0, k.indexOf(":")))));
}

const cardKey = (acctId, name) => `${acctId}:${name ?? ""}`;
const memberName = name => name ?? "No card member";

function populateAccountFilter() {
  const accts = visibleAccounts();
  let html;
  if (ACCOUNTS === null) html = `<div class="none">Accounts load from the Minty API.</div>`;
  else if (!accts.length) html = `<div class="none">${state.banks.length ? "No accounts at the selected banks." : "No accounts yet. Use “+ Add account”."}</div>`;
  else {
    // one group per bank, in /items order, then any account whose bank isn't listed
    const order = [...(ITEMS || []).map(it => it.id), ...new Set(accts.map(a => a.item_id))].filter((id, i, xs) => xs.indexOf(id) === i);
    html = order.filter(id => accts.some(a => a.item_id === id)).map(id => {
      const bank = (ITEMS || []).find(it => it.id === id);
      const owner = bank?.owner ?? accts.find(a => a.item_id === id).owner;
      const who = state.owner === "all" && USERS.length > 1 ? ` · ${escapeHtml(labelOf(owner))}` : "";
      return `<div class="optgroup"><span class="dot" style="background:${colorOf(owner)}"></span>${escapeHtml(bank ? bankName(bank) : `Bank #${id}`)}${who}</div>` +
        accts.filter(a => a.item_id === id).map(a =>
          `<label><input type="checkbox" data-acct="${a.id}" ${state.accounts.includes(a.id) ? "checked" : ""} />` +
          `${escapeHtml(acctName(a))}${a.subtype || a.type ? `<span class="kind">${escapeHtml(titleCase(a.subtype || a.type))}</span>` : ""}</label>` +
          // card members on a multi-card account (e.g. Amex authorized users), indented under it
          (a.card_members || []).map(m => {
            const key = cardKey(a.id, m.name);
            return `<label class="sub"><input type="checkbox" data-card="${escapeAttr(key)}" ${state.cards.includes(key) ? "checked" : ""} />` +
              `${escapeHtml(memberName(m.name))}<span class="kind">${m.count}</span></label>`;
          }).join("")
        ).join("");
    }).join("");
  }
  const opts = document.getElementById("acctOpts");
  fillOpts(opts, html);
  renderAccountControls();
}

function renderAccountControls() {
  const byId = new Map((ACCOUNTS || []).map(a => [a.id, a]));
  const labels = [
    ...state.accounts.filter(id => byId.has(id)).map(id => acctName(byId.get(id))),
    ...state.cards.map(k => {
      const id = Number(k.slice(0, k.indexOf(":"))), name = k.slice(k.indexOf(":") + 1);
      return `${byId.has(id) ? acctName(byId.get(id)) : `Account #${id}`} · ${memberName(name || null)}`;
    }),
  ];
  const btn = document.getElementById("acctBtn");
  btn.textContent = !labels.length ? "All cards & accounts" : labels.length === 1 ? labels[0] : `${labels.length} selected`;
  btn.title = labels.length ? `Cards & accounts: ${labels.join(", ")}` : "";
  btn.classList.toggle("active", labels.length > 0);
  document.getElementById("acctClear").disabled = !labels.length;
}

function setAccounts(ids) {
  state.accounts = ids;
  populateAccountFilter();
  load();
}

function setTags(tags) {
  state.tags = tags;
  populateTagFilter();
  load();
}

function banner(show) {
  const b = document.getElementById("banner");
  b.hidden = !show;
  if (show) b.textContent = "Showing sample data — couldn't reach the API. Deploy this file behind the Minty API to see live transactions.";
}

/** Why the API refused this sign-in, in plain words (src/access.ts says which check failed). */
function refusedText(detail) {
  const fix = /ALLOWED_LOGINS/.test(detail) ? " The household's owner can add this email to the Worker's ALLOWED_LOGINS variable (Cloudflare: Workers & Pages → minty → Settings → Variables and Secrets)." : "";
  return `Minty refused this sign-in: ${detail.replace(/^forbidden:\s*/, "")}${fix}`;
}

/** A message from the API in the banner (e.g. a rate limit); the next successful load clears it. */
function notice(text) {
  const b = document.getElementById("banner");
  b.hidden = false;
  b.textContent = text;
}

function render(txns) {
  current = new Map(txns.map(t => [t.plaid_txn_id, t]));
  document.getElementById("count").textContent =
    !txns.length ? "no transactions"
    : hasMore ? `latest ${txns.length.toLocaleString()} transactions`
    : `${txns.length.toLocaleString()} transaction${txns.length === 1 ? "" : "s"}`;
  if (TRIP) document.getElementById("count").insertAdjacentHTML("beforeend", ` · one Kos trip (<a href="/kos/#/trip/${TRIP}">open in Kos</a> · <a href="/">show all</a>)`);
  renderTotals(txns);

  const feed = document.getElementById("feed");
  if (!txns.length) { feed.innerHTML = `<div class="empty">${refused ? "No transactions: Minty refused this sign-in (see above)." : "Nothing here yet. Link an account, or widen your filters."}</div>`; return; }

  const groups = {};
  for (const t of txns) (groups[t.date] ??= []).push(t);
  feed.innerHTML = Object.entries(groups).map(([date, items]) => {
    const net = Math.round(items.reduce((s, t) => s + displayAmount(t.amount), 0) * 100) / 100;
    return `
    <section class="daygroup">
      <div class="daylabel"><span>${prettyDate(date)}</span><span class="daytotal num" title="The day's net">${net < 0 ? "−" : "+"}${fmt.format(Math.abs(net))}</span></div>
      <div class="rows">${items.map(txnHTML).join("")}</div>
    </section>`;
  }).join("")
    + (hasMore && !offline ? `<button type="button" class="moreload" id="showMore">Show more</button>` : "");
  feed.querySelector(".daylabel").append(selToggle);         // Select sits on the first date line
  renderSelectBar();
}

function txnHTML(t) {
  const amt = displayAmount(t.amount);
  const cls = amt < 0 ? "out" : "in";
  const merchant = t.merchant_name || t.name || "—";
  const isOpen = openRows.has(t.plaid_txn_id);
  const tripChips = (t.trips || []).map(x =>
    `<span class="tag trip${state.trips.includes(x.id) ? " sel" : ""}" data-trip="${x.id}" title="In the Kos trip ${escapeAttr(x.name)}: filter by it"><span class="tripk">Trips ›</span> ${escapeHtml(x.name)}</span>`).join("");
  const tagChips = tripChips + (t.tags || []).map(tg =>
    `<span class="tag${state.tags.includes(tg) ? " sel" : ""}" data-tag="${escapeAttr(tg)}" title="Filter by ${escapeAttr(tg)}">${escapeHtml(tg)}</span>`).join("") +
    `<button type="button" class="tag addtag" data-addtag aria-label="Add a tag to ${escapeAttr(merchant)}">+ tag</button>`;
  // name each row's person only when there's more than one (or it's someone since removed)
  const meta = USERS.length > 1 || !USERS.some(u => u.key === t.owner) ? [`<span>${escapeHtml(labelOf(t.owner))}</span>`] : [];
  if (t.account_owner) meta.push(`<span title="Card member">${escapeHtml(t.account_owner)}</span>`);
  if (t.category) meta.push(`<span>${escapeHtml(titleCase(t.category))}</span>`);
  if (t.pending) meta.push(`<span class="chip pending">Pending</span>`);
  return `
    <div class="txn ${isOpen ? "open" : ""}${selecting && selected.has(t.id) ? " selected" : ""}" data-txnid="${escapeAttr(t.plaid_txn_id)}">
      <div class="row" role="button" tabindex="0" aria-expanded="${isOpen}">
        <div class="stripe" style="background:${colorOf(t.owner)}"></div>
        ${selecting ? (t.id != null ? `<input type="checkbox" class="selbox" data-sel="${t.id}"${selected.has(t.id) ? " checked" : ""} aria-label="Select ${escapeAttr(merchant)}">` : "<span></span>") : ""}
        <div class="desc">
          <div class="name">${escapeHtml(merchant)}</div>
          <div class="meta">${meta.join("")} ${tagChips}</div>
        </div>
        <div class="amt ${cls} num">${amt < 0 ? "−" : "+"}${fmt.format(Math.abs(amt))}</div>
      </div>
      <div class="detail">${detailHTML(t)}${isOpen ? actionsHTML(t) : ""}</div>
    </div>`;
}

// The row's actions, the same ones a swipe shows (swipe.js), added when a row opens.
const BUCKET_CHOICES = [["", "Minty decides"], ["spend", "Spending"], ["saving", "Saving"], ["transfer", "A transfer"], ["debt", "A debt payment"], ["income", "Income"]];
function actionsHTML(t) {
  const merchant = t.merchant_name || t.name || "";
  return `
    <div class="txnacts">
      <button type="button" class="pill" data-act="tag">Tag</button>
      <button type="button" class="pill" data-act="similar" title="Show every transaction like this one">Similar</button>
      ${merchant ? `<button type="button" class="pill" data-act="bucket" aria-expanded="false">Counts as…</button>` : ""}
      ${t.id != null ? `<button type="button" class="pill" data-act="select">Select</button>` : ""}
    </div>
    <div class="countsas" hidden>
      <div class="cahead">In CFA, every transaction from <b>${escapeHtml(merchant)}</b> counts as</div>
      <div class="cachoices">${BUCKET_CHOICES.map(([b, l]) => `<button type="button" class="pill" data-bucket="${b}" aria-pressed="false">${l}</button>`).join("")}</div>
      <div class="camsg" role="status"></div>
    </div>`;
}

const qInput = document.getElementById("q");
function rowAction(txnEl, act) {
  const t = txnFromEl(txnEl);
  if (!t) return;
  if (act === "select") {
    if (t.id == null) return;
    selected.add(t.id);
    setSelecting(true);
    return;
  }
  if (act === "similar") {                                   // the search box takes 48 characters (D1's LIKE limit)
    state.q = qInput.value = [...(t.merchant_name || t.name || "")].slice(0, 48).join("").trim();
    syncQ();
    load();
    window.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    return;
  }
  if (!openRows.has(t.plaid_txn_id)) toggle(txnEl);
  if (act === "tag") {
    const input = txnEl.querySelector(".taginput");
    input.focus({ preventScroll: true });
    txnEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  if (act === "bucket") showCountsAs(txnEl, t);
}

async function showCountsAs(txnEl, t) {
  const box = txnEl.querySelector(".countsas"), btn = txnEl.querySelector('[data-act="bucket"]');
  box.hidden = !box.hidden;
  btn?.setAttribute("aria-expanded", !box.hidden);
  if (box.hidden) return;
  txnEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
  if (offline) return;
  try {
    const res = await fetch(`/audit/buckets?merchant=${encodeURIComponent(t.merchant_name || t.name)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    markBucket(box, (await res.json()).bucket ?? "");
  } catch { box.querySelector(".camsg").textContent = "Couldn't check what it counts as now."; }
}
const markBucket = (box, bucket) => box.querySelectorAll("[data-bucket]").forEach(b => b.setAttribute("aria-pressed", b.dataset.bucket === bucket));

async function setCountsAs(txnEl, bucket) {
  const t = txnFromEl(txnEl), box = txnEl.querySelector(".countsas"), msg = box.querySelector(".camsg");
  msg.textContent = "Saving…";
  try {
    if (!offline) {
      const res = await fetch("/audit/buckets", { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ merchant: t.merchant_name || t.name, bucket: bucket || null }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || `HTTP ${res.status}`);
    }
    markBucket(box, bucket);
    msg.textContent = "Saved. CFA's totals follow within about 10 minutes.";
  } catch (e) { msg.textContent = `Couldn't save: ${e.message}`; }
}

function detailHTML(t) {
  const acct = t.account_name
    ? `${t.institution_name ? `${escapeHtml(t.institution_name)} · ` : ""}${escapeHtml(t.account_name)}${t.account_mask ? ` ····${escapeHtml(t.account_mask)}` : ""}${t.account_subtype ? ` · ${escapeHtml(titleCase(t.account_subtype))}` : ""}`
    : "—";
  const when = t.datetime ? new Date(t.datetime).toLocaleString() : prettyDate(t.date);
  const chips = (t.tags || []).map(tg =>
    `<span class="tag editable">${escapeHtml(tg)}<button class="x" data-removetag="${escapeAttr(tg)}" aria-label="Remove tag ${escapeAttr(tg)}">×</button></span>`
  ).join("") || `<span class="notags">No tags yet</span>`;
  return `
    <dl class="kv">
      <dt>Account</dt><dd>${acct}</dd>
      ${t.account_owner ? `<dt>Card member</dt><dd>${escapeHtml(t.account_owner)}</dd>` : ""}
      <dt>When</dt><dd>${escapeHtml(when)}</dd>
      <dt>Amount</dt><dd class="num">${fmt.format(Math.abs(displayAmount(t.amount)))} ${displayAmount(t.amount) < 0 ? "out" : "in"}</dd>
      <dt>Plaid ID</dt><dd class="mono">${escapeHtml(t.plaid_txn_id)}</dd>
    </dl>
    <div class="tagedit">
      <div class="tagchips">${chips}</div>
      <input class="taginput" type="text" placeholder="Add a tag, press Enter" autocomplete="off" autocapitalize="none" spellcheck="false"
             aria-autocomplete="both" aria-label="Add a tag" />
      <div class="tagsugg" role="group" aria-label="Tags in use" hidden></div>
    </div>`;
}

// --- The cards above the feed --------------------------------------------------------------
// Unfiltered: each person's spending this month, from CFA's monthly totals (GET /audit/summary,
// which the hourly cron keeps: transfers and card payments aren't spending), with a sparkline and
// the pace against an average month this year. A tap opens a chart by month and a donut by category. With a search
// or a filter on, they add up what's shown instead, and say so. charts.js draws them.
let summary = null;                    // GET /audit/summary (null: not loaded, or no totals yet)
let trendKey = null;                   // whose chart is open: a person's key, "" for everyone; null when closed
let trendSig = "", trendChart = null, trendDonut = null;
try { const v = localStorage.getItem("minty.trends"); trendKey = v === null ? (matchMedia("(max-width: 640px)").matches ? null : "") : v === "off" ? null : v; }
catch { trendKey = matchMedia("(max-width: 640px)").matches ? null : ""; }
const fmt0 = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const money0 = c => fmt0.format(c / 100);
const signed = v => `${v < 0 ? "−" : "+"}${fmt.format(Math.abs(v))}`;
const CAT = { FOOD_AND_DRINK: "Food & drink", GENERAL_MERCHANDISE: "Shopping", RENT_AND_UTILITIES: "Rent & utilities", TRANSPORTATION: "Transportation",
              TRAVEL: "Travel", ENTERTAINMENT: "Entertainment", MEDICAL: "Medical", PERSONAL_CARE: "Personal care", GENERAL_SERVICES: "Services",
              HOME_IMPROVEMENT: "Home", GOVERNMENT_AND_NON_PROFIT: "Government & giving", BANK_FEES: "Fees", INTEREST: "Interest charged",
              LOAN_PAYMENTS: "Loan payments", TRANSFER_OUT: "Transfers out (not matched)", OTHER: "Other" };
const catName = c => CAT[c] ?? titleCase(c);
const monName = (m, opts = { month: "short", year: "numeric" }) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString(undefined, { ...opts, timeZone: "UTC" });
const filtersOn = () => !!(TRIP || state.q || state.start || state.end || state.tags.length || state.categories.length || state.banks.length || state.accounts.length || state.cards.length || state.trips.length);

let cardDays = null;                   // this month's spending by day, per person (GET /audit/daily split=owner): the cards' running totals
let cardLastYear = null;               // the same month last year, the same way: the grey area behind them
const lastYearOf = m => `${Number(m.slice(0, 4)) - 1}${m.slice(4, 7)}`;
async function loadSummary() {
  if (offline) return;
  try { const r = await fetch("/audit/summary"); summary = r.ok ? await r.json() : null; } catch { summary = null; }
  trendSig = ""; cardDays = cardLastYear = null;
  renderTotals(loaded);
  if (!summary) return;
  const ly = lastYearOf(summary.today.slice(0, 7)), lyEnd = new Date(Date.UTC(+ly.slice(0, 4), +ly.slice(5, 7), 0)).toISOString().slice(0, 10);
  const daily = (from, to) => trendFetch(`/audit/daily?${new URLSearchParams({ from, to, split: "owner" })}`);
  const [d, l] = await Promise.all([daily(`${summary.today.slice(0, 7)}-01`, summary.today),
                                    summary.months.includes(ly) ? daily(`${ly}-01`, lyEnd) : null]);
  if (d?.people) { cardDays = d.people; cardLastYear = l?.people ?? null; renderTotals(loaded); }
}

/** One person's (or, for "", everyone's) money in, spending and spending by category, by month. */
function monthsOf(key) {
  const idx = new Map(summary.months.map((m, i) => [m, i])), n = summary.months.length;
  const s = { spend: Array(n).fill(0), income: Array(n).fill(0), count: Array(n).fill(0), cats: summary.months.map(() => ({})) };
  for (const t of summary.totals) {
    const i = idx.get(t.month);
    if (i === undefined || (key && t.owner !== key)) continue;
    s.count[i] += t.n;
    if (t.bucket === "income") s.income[i] -= t.cents;
    else { s.spend[i] += t.cents; s.cats[i][t.category] = (s.cats[i][t.category] ?? 0) + t.cents; }
  }
  // Where the history really starts (as CFA judges): the first month with 40% of the busiest month's transactions.
  const most = Math.max(0, ...s.count);
  s.first = most ? s.count.findIndex(c => c >= Math.max(5, most * 0.4)) : -1;
  return s;
}

/** Whether a row is left out of the numbers (CFA's "Left out of the numbers"): its account, its
 * bank or one of its tags. The summary's totals already leave these out; this does the same for
 * the cards' "shown" totals, which add up the rows on the page. */
function leftOut(t) {
  const L = summary?.left_out;
  if (!L?.length) return false;
  return L.some(x => (x.kind === "account" && Number(x.value) === t.account_id) || (x.kind === "bank" && Number(x.value) === t.item_id)
    || (x.kind === "tag" && (t.tags || []).some(tg => tg.toLowerCase() === x.value.toLowerCase())));
}
document.addEventListener("minty:leftout", () => { loadSummary(); });   // CFA changed what's left out
function renderLeftOutNote() {
  const el = document.getElementById("leftOutNote"), L = summary?.left_out ?? [];
  const status = summary?.rebuild_error ? ` <b>The totals couldn't be rebuilt at the last run</b>, so these may be out of date; Minty tries again every 10 minutes.`
    : summary?.pending_rebuild ? " Updating for a change (within about 10 minutes)." : "";
  el.hidden = !L.length && !status;
  if (!L.length) { el.innerHTML = status.trim(); return; }
  const name = x => x.kind === "tag" ? `“${x.name}”` : x.kind === "bank" ? `${x.name || "a bank"} (bank)` : `${x.name || "an account"}${x.mask ? ` ••${x.mask}` : ""}`;
  el.innerHTML = `Left out of these numbers: ${L.slice(0, 4).map(x => escapeHtml(name(x))).join(", ")}${L.length > 4 ? ` and ${L.length - 4} more` : ""}. <button type="button" data-open-leftout>Change</button>${status}`;
}

function renderTotals(txns) {
  const el = document.getElementById("totals"), C = window.MintyCharts;
  if (!C) { document.addEventListener("DOMContentLoaded", () => renderTotals(loaded), { once: true }); return; }
  if (refused) { el.innerHTML = ""; document.getElementById("trends").hidden = true; return; }   // nothing to add up (the banner says why)
  renderLeftOutNote();
  txns = txns.filter(t => !leftOut(t));
  const present = [...new Set(txns.map(t => t.owner))];
  // everyone configured, plus anyone with rows who has since been removed from MINTY_USERS
  const people = state.owner === "all" ? [...USERS.map(u => u.key), ...present.filter(k => !USERS.some(u => u.key === k))] : [state.owner];
  const cur = summary?.today?.slice(0, 7);
  const useSummary = summary && !filtersOn() && summary.months.at(-1) === cur && people.some(k => monthsOf(k).first >= 0);
  const sig = `${useSummary}|${summary?.refreshed_at}|${state.owner}|${people.join()}|${trendKey}`;
  const fresh = sig !== trendSig;
  if (!useSummary) {
    // What's shown: each person's money in less money out, over the rows on the page.
    const by = {};
    for (const t of txns) {
      const b = (by[t.owner] ??= { net: 0, n: 0, lo: t.date, hi: t.date });
      b.net += displayAmount(t.amount); b.n++;
      if (t.date < b.lo) b.lo = t.date; if (t.date > b.hi) b.hi = t.date;
    }
    const span = b => b.lo === b.hi ? prettyDate(b.lo) : `${shortDate(b.lo)} – ${shortDate(b.hi)}`;
    el.innerHTML = people.map(k => {
      const b = by[k];
      return C.stat({ label: `${labelOf(k)} · ${b ? `${b.n.toLocaleString()} shown` : "none shown"}`, dot: colorOf(k), value: b ? b.net : 0, fmt: signed,
                      caption: b ? `In less out, ${span(b)}${hasMore ? " (loaded so far)" : ""}` : filtersOn() ? "Nothing matches the filters" : "", countUp: false });
    }).join("");
    C.wire(el);
    document.getElementById("trends").hidden = true;
    trendSig = sig;
    return;
  }
  const keys = people.length > 1 ? ["", ...people] : people;
  if (trendKey !== null && !keys.includes(trendKey)) trendKey = keys[0];
  const today = summary.today, day = Number(today.slice(8, 10)), dim = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7), 0)).getUTCDate();
  const lastMonth = monName(summary.months.at(-2), { month: "long" });
  el.innerHTML = keys.map(k => {
    const s = monthsOf(k), L = s.spend.length - 1, spent = s.spend[L], prev = s.spend[L - 1];
    const pace = day >= 5 ? (spent / day) * dim : null, A = averageMonth(s, L);
    const vs = pace !== null && A.avg > 0;
    return C.stat({
      label: `${k ? labelOf(k) : "Everyone"} · ${monName(cur, { month: "short" })}`, dot: k ? colorOf(k) : null, value: spent / 100, fmt: v => fmt0.format(v), cls: "spend",
      // the pace against an average month this year (only whole months: not the month the history starts in)
      delta: vs ? pace / A.avg - 1 : null, goodWhen: "down",
      caption: `${pace !== null ? `On pace for ${money0(pace)}` : `${lastMonth}: ${money0(prev)}`} · in ${money0(s.income[L])}`,
      // this month's running total by day against an average month this year (spent evenly), dashed,
      // over the same month last year (grey)
      pace: cardDays ? paceOf(k, s, L, day, dim, A) : null,
      tag: "button", attrs: `type="button" data-trend="${escapeAttr(k)}" aria-expanded="${trendKey === k}" title="${vs ? `On pace for ${money0(pace)} this month, against an average month of ${money0(A.avg)} (${A.over}). ` : ""}Tap for the months and the categories"`,
      countUp: fresh,
    });
  }).join("");
  C.wire(el);
  renderTrends(fresh);
  trendSig = sig;
}
const shortDate = d => new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const kDollars = v => (v >= 1000 ? `$${Math.round(v / 100) / 10}k` : `$${Math.round(v)}`);
/** The average month to hold this one against (cents, or null): this year's full months (in
 * January, the last 12), from the stored monthly totals, and which months those were. */
function averageMonth(s, L) {
  const year = summary.today.slice(0, 4), first = Math.max(0, s.first), full = [...Array(L).keys()].filter(i => i >= first);
  const ytd = full.filter(i => summary.months[i].startsWith(year)), use = ytd.length ? ytd : full.slice(-12);
  const avg = use.length ? use.reduce((t, i) => t + s.spend[i], 0) / use.length : null;
  const span = use.length ? (use.length === 1 ? monName(summary.months[use[0]]) : `${monName(summary.months[use[0]], { month: "short" })} – ${monName(summary.months[use.at(-1)])}`) : "";
  return { avg, ytd: ytd.length > 0, over: span };
}
/** A card's running total this month, day by day to today, against the average month (A) and the
 * same month last year, day by day (when the history covers it). */
function paceOf(k, s, L, day, dim, A) {
  const month = summary.today.slice(0, 7), year = month.slice(0, 4), ly = lastYearOf(month);
  const running = (people, m, n) => {
    const byDay = {};
    for (const [owner, days] of Object.entries(people)) if (!k || owner === k) for (const [d, c] of Object.entries(days)) byDay[d] = (byDay[d] ?? 0) + c;
    let run = 0;
    return Array.from({ length: n }, (_, i) => (run += byDay[`${m}-${String(i + 1).padStart(2, "0")}`] ?? 0) / 100);
  };
  const days = running(cardDays, month, day);
  const lyAt = summary.months.indexOf(ly), lyDim = new Date(Date.UTC(+ly.slice(0, 4), +ly.slice(5, 7), 0)).getUTCDate();
  let last = cardLastYear && lyAt >= Math.max(0, s.first) && s.spend[lyAt] > 0 ? running(cardLastYear, ly, lyDim) : null;
  if (last && last.length > dim) last = [...last.slice(0, dim - 1), last.at(-1)];    // a leap February against a short one
  const avg = A.avg !== null ? A.avg / 100 : null;
  const mon = monName(month, { month: "short" }), lyName = monName(ly);
  return { days, dim, avg, avgLabel: avg !== null ? `avg ${kDollars(avg)}` : "", last, lastLabel: last ? `${mon} '${ly.slice(2, 4)}` : "",
           title: avg !== null ? `${mon} vs ${A.ytd ? year : "12-mo"} avg` : `${mon} so far`,
           labels: days.map((_, i) => `Spent by ${mon} ${i + 1}${last ? ` · ${lyName}: ${money0(last[Math.min(i, last.length - 1)] * 100)}` : ""}`) };
}

/** The open card's chart and donut. Counted: spending by month from the stored totals (6M, 1Y,
 * 2Y) or by day for the last 30 days (1M, GET /audit/daily), and by category. Left out (when
 * something is): the left-out transactions' spending, the same ways, by what left each out
 * (GET /audit/left-out). The donut adds up the range shown, or the month or day under the pointer;
 * a slice lists its transactions. Built once per card and data; filters don't touch it. */
let trendMode = "counted", trendSeq = 0;
const trendCache = new Map();                 // what the panel fetched, by owner, mode, day and totals' age
const isoDay = d => d.toISOString().slice(0, 10);
const addDays = (day, n) => isoDay(new Date(Date.parse(`${day}T12:00:00Z`) + n * 864e5));
async function trendFetch(url) {
  const key = `${url}|${summary.refreshed_at}`;
  if (!trendCache.has(key)) trendCache.set(key, fetch(url).then(r => (r.ok ? r.json() : null)).catch(() => null));
  return trendCache.get(key);
}
function renderTrends(fresh) {
  const box = document.getElementById("trends"), C = window.MintyCharts;
  box.hidden = trendKey === null;
  if (trendKey === null || !fresh) return;
  const seq = ++trendSeq;                      // a later render wins over an answer that comes back late
  const owner = trendKey || null, who = trendKey ? labelOf(trendKey) : "Everyone", today = summary.today, from30 = addDays(today, -29);
  const leftList = summary.left_out ?? [];
  if (!leftList.length) trendMode = "counted";
  const left = trendMode === "left";
  const s = monthsOf(trendKey), L = s.spend.length - 1;
  const q = extra => `?${new URLSearchParams({ ...extra, ...(owner ? { owner } : {}) })}`;
  box.innerHTML = `${leftList.length ? `<div class="segpill tr-mode" role="group" aria-label="Which transactions"><button type="button" data-mode="counted" aria-pressed="${!left}">Counted</button><button type="button" data-mode="left" aria-pressed="${left}">Left out</button></div>` : ""}
    <div class="tr-chart"><p class="tr-empty">Loading…</p></div><div class="tr-donut"><h3></h3><div class="tr-dn"></div><p class="tr-other" hidden></p></div><div class="tr-list cfa-ct" hidden></div>
    <p class="tr-note">${left ? "What's left out of the numbers (CFA's “Left out of the numbers”), as the audit would count it: a transaction left out twice counts once, under its bank or card. " : ""}From posted transactions${summary.refreshed_at ? `, as of ${new Date(summary.refreshed_at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : ""}. Transfers between your accounts and card payments aren't spending. <button type="button" data-open-cfa>The full audit (CFA)</button></p>`;
  const mode = box.querySelector(".tr-mode");
  if (mode) { C.segpill(mode); mode.addEventListener("click", e => { const b = e.target.closest("[data-mode]"); if (b && b.dataset.mode !== trendMode) { trendMode = b.dataset.mode; renderTrends(true); } }); }

  // The months (cents by key: a category, or what left it out) and the last 30 days.
  const months = summary.months, days = Array.from({ length: 30 }, (_, i) => addDays(from30, i));
  let monthKeys, dayKeys = null, otherM = null, otherD = null, keepRange = null;
  if (!left) monthKeys = s.cats;
  const name = k => {
    if (!left) return k === "_rest" ? "Everything else" : catName(k);
    const x = leftList.find(x => `${x.kind}:${x.value}` === k);
    return !x ? "Everything else" : x.kind === "tag" ? `“${x.name}”` : x.kind === "bank" ? `${x.name || "A bank"} (bank)` : `${x.name || "An account"}${x.mask ? ` ••${x.mask}` : ""}`;
  };
  const sumKeys = rec => Object.values(rec ?? {}).reduce((t, v) => t + v, 0);
  const draw = () => {
    const spendAt = i => (left ? sumKeys(monthKeys[i]) : s.spend[i]);
    const first = left ? Math.max(0, monthKeys.findIndex(r => sumKeys(r) !== 0)) : Math.max(0, s.first);
    const avail = L - first + 1;
    const monthPt = i => ({ label: `${monName(months[i])}${i === L ? " so far" : ""}`, axis: monName(months[i], { month: "short" }), value: spendAt(i) / 100 });
    const dayPt = (d, i) => ({ label: `${shortDate(d)}${d === today ? " (today)" : ""}`, axis: shortDate(d), value: sumKeys(dayKeys?.[i]) / 100 });
    const ranges = [{ key: "1M", label: "1M", points: days.map(dayPt) },
      ...[["6M", 6], ["1Y", 12], ["2Y", 24]].filter(([, n], j, a) => j === 0 || avail > a[j - 1][1])
        .map(([key, n]) => ({ key, label: key, points: Array.from({ length: Math.min(n, avail) }, (_, j) => monthPt(L - Math.min(n, avail) + 1 + j)) }))];
    let rk = keepRange && ranges.some(r => r.key === keepRange) ? keepRange : ranges.find(r => r.key === "1Y") ? "1Y" : ranges.at(-1).key, hover = null;
    const idxAt = i => L - ranges.find(r => r.key === rk).points.length + 1 + i;           // a month range's point → months[]
    // The donut's window: the range, or the point under the pointer.
    const windowOf = () => {
      if (rk === "1M") {
        const ds = hover === null ? days.map((_, i) => i) : [hover];
        const cats = {};
        for (const i of ds) for (const [k, v] of Object.entries(dayKeys?.[i] ?? {})) cats[k] = (cats[k] ?? 0) + v;
        return { cats, from: days[ds[0]], to: days[ds.at(-1)], label: hover === null ? "the last 30 days" : shortDate(days[hover]) };
      }
      const n = ranges.find(r => r.key === rk).points.length, ms = hover === null ? Array.from({ length: n }, (_, j) => idxAt(j)) : [idxAt(hover)];
      const cats = {};
      for (const m of ms) for (const [k, v] of Object.entries(monthKeys[m] ?? {})) cats[k] = (cats[k] ?? 0) + v;
      const m0 = months[ms[0]], m1 = months[ms.at(-1)], end = ms.at(-1) === L ? today : addDays(`${months[ms.at(-1) + 1] ?? today.slice(0, 7)}-01`, -1);
      const label = ms.length === 1 ? `${monName(m0, { month: "long", year: "numeric" })}${ms[0] === L ? " so far" : ""}` : `${monName(m0)} – ${monName(m1)}`;
      return { cats, from: `${m0}-01`, to: end, label, ms };
    };
    let restKeys = [], win = null;
    const donutFor = () => {
      win = windowOf();
      const all = Object.entries(win.cats).filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]);
      const top = all.slice(0, 7), rest = all.slice(7);
      restKeys = rest.map(([k]) => k);
      const segs = [...top.map(([k, v], i) => ({ key: k, label: name(k), value: v / 100, color: C.PALETTE[i] })),
                    ...(rest.length ? [{ key: "_rest", label: "Everything else", value: rest.reduce((t, [, c]) => t + c, 0) / 100, color: C.PALETTE[7] }] : [])];
      box.querySelector(".tr-donut h3").textContent = `${who} · ${left ? "left out, by what" : "by category"}, ${win.label}`;
      trendDonut.update(segs, left ? "Left out" : "Spent");
      const o = box.querySelector(".tr-other");
      const back = Object.values(win.cats).filter(c => c < 0).reduce((t, c) => t + c, 0);
      if (!left && back < 0) {                  // the ring draws what was spent; refunds and credits are in the chart's net
        o.hidden = false; o.textContent = `Less ${money0(-back)} in refunds and card credits, which the ring doesn't show (the chart's figure is after them).`;
      } else if (left && otherM) {
        const tot = {};
        const recs = rk === "1M" ? Object.entries(otherD ?? {}).filter(([d]) => d >= win.from && d <= win.to) : Object.entries(otherM).filter(([m]) => (win.ms ?? []).some(i => months[i] === m));
        for (const [, rec] of recs) for (const [b, v] of Object.entries(rec)) tot[b] = (tot[b] ?? 0) + v;
        const bits = [["income", "money in"], ["transfer", "transfers"], ["saving", "saving"], ["debt", "debt payments"]].filter(([b]) => tot[b]).map(([b, l]) => `${money0(Math.abs(tot[b]))} ${l}`);
        o.hidden = !bits.length; o.textContent = bits.length ? `Also left out: ${bits.join(", ")}.` : "";
      } else o.hidden = true;
    };
    // A slice picked: its transactions in the donut's window (cfa.js lists them).
    const list = box.querySelector(".tr-list");
    const onSelect = key => {
      if (!key || !window.MintyCategory || !win) { list.hidden = true; return; }
      const title = `${who} · ${name(key)}, ${win.label}`;
      if (left) {
        if (key === "_rest") { list.hidden = true; return; }
        window.MintyCategory.show(list, { url: `/audit/left-out${q({ item: key, from: win.from, to: win.to })}`, from: win.from, to: win.to, label: labelOf, title });
      } else {
        window.MintyCategory.show(list, { categories: key === "_rest" ? restKeys : [key], from: win.from, to: win.to, owner, label: labelOf, title });
      }
    };
    list.addEventListener("click", e => { if (e.target.closest("[data-ct-close]")) list.hidden = true; });
    trendDonut = C.donut(box.querySelector(".tr-dn"), { fmt: v => fmt0.format(v), title: left ? "Left out" : "Spent", size: 176, onSelect });
    const chartEl = box.querySelector(".tr-chart");
    if (avail < 1) { chartEl.innerHTML = `<p class="tr-empty">${left ? "Nothing left out has been spent in the last two years." : "The chart starts once there's a month of history."}</p>`; donutFor(); return; }
    chartEl.innerHTML = "";
    trendChart = C.area(chartEl, {
      title: `${who} · ${left ? "left-out spending" : "spending"}`, ranges, range: rk, fmt: v => fmt0.format(v),
      plotLabel: key => {
        const n = ranges.find(x => x.key === key).points.length, what = left ? "Left-out spending" : "Spent";
        return key === "1M" ? `${what} each day · last 30 days` : `${what} each month · ${n === 1 ? "this month" : `last ${n} months`}`;
      },
      fmtAxis: v => (Math.abs(v) >= 1000 ? `$${Math.round(v / 100) / 10}k` : `$${Math.round(v)}`),
      head: (i, key) => {
        const pts = ranges.find(x => x.key === key).points;
        if (key === "1M") {
          if (i === null) return { value: pts.reduce((t, p) => t + p.value, 0), caption: "in the last 30 days" };
          return { value: pts[i].value, caption: pts[i].label };
        }
        if (i === null) {
          const full = pts.slice(0, -1);
          const avg = full.length ? full.reduce((t, p) => t + p.value, 0) / full.length : pts[0].value;
          return { value: avg, caption: full.length ? `a month on average over the last ${full.length} full month${full.length === 1 ? "" : "s"}` : "this month so far" };
        }
        const p = pts[i], before = pts[i - 1];
        return { value: p.value, delta: before && before.value > 0 && i < pts.length - 1 ? p.value / before.value - 1 : null, good: before && p.value < before.value,
                 caption: `${p.label}${before && i < pts.length - 1 ? ` · against ${monName(months[idxAt(i - 1)], { month: "short" })}` : ""}` };
      },
      onPoint: i => { if (i !== hover) { hover = i; donutFor(); } },
      onRange: key => { rk = keepRange = key; hover = null; donutFor(); trendDonut.selected() && onSelect(trendDonut.selected()); },
    });
    donutFor();
  };

  // Counted: the months are here; the days come with GET /audit/daily. Left out: both are fetched.
  const days30 = { from: from30, to: today };
  if (!left) {
    draw();
    trendFetch(`/audit/daily${q(days30)}`).then(d => {
      if (!d || seq !== trendSeq) return;
      dayKeys = days.map(day => d.days[day] ?? {});
      draw();
    });
  } else {
    Promise.all([trendFetch(`/audit/left-out${q({ from: `${months[0]}-01`, to: today })}`), trendFetch(`/audit/left-out${q({ ...days30, by: "day" })}`)]).then(([m, d]) => {
      if (seq !== trendSeq) return;
      if (!m) { box.querySelector(".tr-chart").innerHTML = `<p class="tr-empty">Couldn't load what's left out.</p>`; return; }
      monthKeys = months.map(mo => m.spend[mo] ?? {});
      otherM = m.other; otherD = d?.other ?? {};
      dayKeys = days.map(day => d?.spend?.[day] ?? {});
      draw();
    });
  }
}

document.getElementById("totals").addEventListener("click", e => {
  const card = e.target.closest("[data-trend]");
  if (!card) return;
  trendKey = trendKey === card.dataset.trend ? null : card.dataset.trend;
  try { localStorage.setItem("minty.trends", trendKey === null ? "off" : trendKey); } catch {}
  renderTotals(loaded);
  if (trendKey !== null) document.getElementById("trends").scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
});
document.getElementById("trends").addEventListener("click", e => { if (e.target.closest("[data-open-cfa]")) document.querySelector("#moreMenu [data-open-cfa]")?.click(); });

// --- interaction (event delegation on the feed) ------------------------------
const feed = document.getElementById("feed");

feed.addEventListener("click", (e) => {
  if (selecting) {                                          // Select mode: a row (or its box) toggles it
    const row = e.target.closest(".row");
    if (!row || e.target.closest(".detail")) return;
    const t = txnFromEl(row);
    if (t?.id == null) return;
    if (selected.has(t.id)) selected.delete(t.id); else selected.add(t.id);
    row.closest(".txn").classList.toggle("selected", selected.has(t.id));
    const box = row.querySelector(".selbox");
    if (box && e.target !== box) box.checked = selected.has(t.id);
    renderSelectBar();
    return;
  }
  const filterTrip = e.target.closest(".tag[data-trip]");
  if (filterTrip && !e.target.closest(".detail")) {        // a row's trip label → filter by that trip
    e.stopPropagation();
    const id = Number(filterTrip.dataset.trip);
    if (!TRIP && !state.trips.includes(id)) setTrips([...state.trips, id]);
    return;
  }
  const filterTag = e.target.closest(".tag[data-tag]");
  if (filterTag && !e.target.closest(".detail")) {         // row tag chip → filter by it
    e.stopPropagation();                                    // add it to the tag filter
    const tg = filterTag.dataset.tag;
    if (!state.tags.includes(tg)) setTags([...state.tags, tg]);
    return;
  }
  const addTag = e.target.closest("[data-addtag]");
  if (addTag) {                                             // "+ tag": open the row, focus its input
    const txnEl = addTag.closest(".txn");
    if (!openRows.has(txnEl.dataset.txnid)) toggle(txnEl);
    txnEl.querySelector(".taginput").focus();
    return;
  }
  const sugg = e.target.closest("[data-sugg]");
  if (sugg) {                                              // a suggested tag: added
    const txn = txnFromEl(sugg);
    if (!(txn.tags || []).includes(sugg.dataset.sugg)) saveTags(txn, [...(txn.tags || []), sugg.dataset.sugg], { refocus: true });
    return;
  }
  const removeBtn = e.target.closest("[data-removetag]");
  if (removeBtn) {                                          // remove a tag
    const txn = txnFromEl(removeBtn);
    saveTags(txn, (txn.tags || []).filter(x => x !== removeBtn.dataset.removetag));
    return;
  }
  const actBtn = e.target.closest("[data-act]");
  if (actBtn) { rowAction(actBtn.closest(".txn"), actBtn.dataset.act); return; }
  const bucketBtn = e.target.closest("[data-bucket]");
  if (bucketBtn) { setCountsAs(bucketBtn.closest(".txn"), bucketBtn.dataset.bucket); return; }
  const row = e.target.closest(".row");
  if (row) toggle(row.closest(".txn"));
});
feed.addEventListener("txnaction", e => rowAction(e.detail.txn, e.detail.act));   // a swipe (swipe.js)

// Tag suggestions: a row's tag box suggests the tags already in use as you type (those starting
// with what's typed first, then a word in them starting with it, then anywhere in them; the most
// used among the loaded rows first). The best one is filled in, selected, so Enter or Tab takes it
// and typing on replaces it; a tap on a suggestion adds it.
function tagSuggestions(txn, typed) {
  const q = typed.trim().toLowerCase(), have = new Set((txn?.tags || []).map(t => t.toLowerCase()));
  const uses = new Map();
  for (const t of loaded) for (const tg of t.tags || []) uses.set(tg, (uses.get(tg) ?? 0) + 1);
  const rank = tg => {
    const l = tg.toLowerCase();
    return !q || l.startsWith(q) ? 0 : l.split(/[\s\-_/.]+/).some(w => w.startsWith(q)) ? 1 : l.includes(q) ? 2 : -1;
  };
  return allTags.filter(tg => !have.has(tg.toLowerCase())).map(tg => [tg, rank(tg)]).filter(([, r]) => r >= 0)
    .sort((a, b) => a[1] - b[1] || (uses.get(b[0]) ?? 0) - (uses.get(a[0]) ?? 0) || a[0].localeCompare(b[0]))
    .slice(0, 8).map(([tg]) => tg);
}
function showSuggestions(input, { complete = false } = {}) {
  const box = input.closest(".tagedit")?.querySelector(".tagsugg");
  if (!box) return;
  const typed = input.dataset.typed ?? input.value, q = typed.trim().toLowerCase();
  const list = tagSuggestions(txnFromEl(input), typed);
  box.innerHTML = list.map(tg => {
    const at = q ? tg.toLowerCase().indexOf(q) : -1;
    const label = at < 0 ? escapeHtml(tg) : `${escapeHtml(tg.slice(0, at))}<b>${escapeHtml(tg.slice(at, at + q.length))}</b>${escapeHtml(tg.slice(at + q.length))}`;
    return `<button type="button" class="tag sugg" data-sugg="${escapeAttr(tg)}" tabindex="-1">${label}</button>`;
  }).join("");
  box.hidden = !list.length;
  const best = list[0];
  if (complete && q && best?.toLowerCase().startsWith(typed.toLowerCase()) && best.length > typed.length) {
    input.value = typed + best.slice(typed.length);
    input.setSelectionRange(typed.length, input.value.length);
  }
}
feed.addEventListener("input", e => {
  if (!e.target.classList.contains("taginput")) return;
  e.target.dataset.typed = e.target.value;
  // not while deleting (Backspace removes the filled-in part first), nor mid-composition (a phone keyboard's word)
  showSuggestions(e.target, { complete: !e.isComposing && !String(e.inputType).startsWith("delete") });
});
feed.addEventListener("focusin", e => {
  if (!e.target.classList?.contains("taginput")) return;
  e.target.dataset.typed = e.target.value;
  showSuggestions(e.target);
});
feed.addEventListener("focusout", e => {
  if (e.target.classList?.contains("taginput")) { const box = e.target.closest(".tagedit")?.querySelector(".tagsugg"); if (box) box.hidden = true; }
});
feed.addEventListener("pointerdown", e => { if (e.target.closest("[data-sugg]")) e.preventDefault(); });   // the box keeps focus

feed.addEventListener("keydown", (e) => {
  if (e.target.classList.contains("taginput") && e.key === "Enter") {
    e.preventDefault();
    const txn = txnFromEl(e.target);
    const typed = e.target.value.trim();
    const val = allTags.find(x => x.toLowerCase() === typed.toLowerCase()) ?? typed;   // a tag in use keeps its spelling
    if (val) {
      const tags = [...(txn.tags || [])];
      if (!tags.some(x => x.toLowerCase() === val.toLowerCase())) tags.push(val);
      saveTags(txn, tags, { refocus: true });
    }
    e.target.value = "";
  }
  if (e.target.classList.contains("taginput") && e.key === "Tab" && !e.shiftKey) {     // Tab takes the suggestion
    const input = e.target, best = tagSuggestions(txnFromEl(input), input.dataset.typed ?? input.value)[0];
    if (best && input.value.trim() && input.value !== best) {
      e.preventDefault();
      input.value = input.dataset.typed = best;
      showSuggestions(input);
    }
  }
  if (e.target.classList.contains("taginput") && e.key === "Escape") {
    e.target.value = e.target.dataset.typed ?? e.target.value;
    e.target.closest(".tagedit").querySelector(".tagsugg").hidden = true;
  }
  if ((e.key === "Enter" || e.key === " ") && e.target.classList.contains("row")) {
    e.preventDefault();
    if (selecting) e.target.click();                       // select it, as a click would
    else toggle(e.target.closest(".txn"));
  }
});

function txnFromEl(el) { return current.get(el.closest(".txn").dataset.txnid); }

function toggle(txnEl) {
  const id = txnEl.dataset.txnid;
  if (openRows.has(id)) openRows.delete(id); else openRows.add(id);
  const detail = txnEl.querySelector(".detail");
  if (openRows.has(id) && !detail.querySelector(".txnacts")) detail.insertAdjacentHTML("beforeend", actionsHTML(txnFromEl(txnEl)));
  txnEl.classList.toggle("open");
  txnEl.querySelector(".row").setAttribute("aria-expanded", openRows.has(id));
}

function focusTagInput(txnId) {
  const el = [...feed.querySelectorAll(".txn")].find(x => x.dataset.txnid === txnId);
  el?.querySelector(".taginput")?.focus();
}

async function saveTags(txn, tags, { refocus = false } = {}) {
  const rerender = () => { render([...current.values()]); if (refocus) focusTagInput(txn.plaid_txn_id); };
  txn.tags = tags;                                          // optimistic
  rerender();
  if (offline || txn.id == null) {                          // preview mode: local only
    allTags = [...new Set([...allTags, ...tags])].sort(); populateTagFilter(); return;
  }
  try {
    const res = await fetch(`/transactions/${txn.id}/tags`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tags }),
    });
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    txn.tags = data.tags;
    refreshTags();
    rerender();
  } catch (e) {
    load();                                                 // revert to server truth on failure
  }
}

// helpers
function prettyDate(d) {
  const dt = new Date(d + "T00:00:00");
  return isNaN(dt) ? d : dt.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}
function titleCase(s) { return String(s).toLowerCase().replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase()); }
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function escapeAttr(s) { return String(s).replace(/[&"']/g, c => ({ "&": "&amp;", '"': "&quot;", "'": "&#39;" }[c])); }

// wiring
document.getElementById("ownerSeg").addEventListener("click", e => {
  const b = e.target.closest("button[data-owner]");
  if (!b) return;
  state.owner = b.dataset.owner;
  e.currentTarget.querySelectorAll("button[data-owner]").forEach(x => x.setAttribute("aria-pressed", x === b));
  placeOwnerThumb();
  if (state.owner !== "all" && ITEMS) {
    state.banks = state.banks.filter(id => ITEMS.some(it => it.id === id && it.owner === state.owner));
  }
  populateBankFilter();
  pruneAccounts(); populateAccountFilter();
  load();
});
let deb;
document.getElementById("q").addEventListener("input", e => { syncQ(); clearTimeout(deb); deb = setTimeout(() => { state.q = e.target.value.trim(); load(); }, 250); });
// The search box's clear button (shown once there's text), Escape to leave it, and ⌘K / Ctrl+K or "/"
// to jump to it from anywhere on the page.
const qClear = document.getElementById("qClear");
function syncQ() { qClear.hidden = !qInput.value; }
qClear.addEventListener("click", () => {
  qInput.value = ""; syncQ(); clearTimeout(deb);
  if (state.q) { state.q = ""; load(); }
  qInput.focus();
});
qInput.addEventListener("keydown", e => { if (e.key === "Escape") qInput.blur(); });
const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
document.getElementById("qKbd").textContent = MAC ? "⌘K" : "Ctrl K";
document.addEventListener("keydown", e => {
  const typing = e.target.closest?.("input, textarea, select, [contenteditable]");
  if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") || (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey)) {
    if (document.querySelector("dialog[open]")) return;
    e.preventDefault();
    qInput.focus(); qInput.select();
  }
});
// Filter dropdowns (tags, banks, cards & accounts): opening one closes the others; a click
// outside or Escape closes them.
const DROPDOWNS = [["tagPick", "tagBtn", "tagMenu"], ["bankPick", "bankBtn", "bankMenu"], ["acctPick", "acctBtn", "acctMenu"], ["datePick", "dateBtn", "dateMenu"]]
  .map(([pick, btn, menu]) => ({ pick: document.getElementById(pick), btn: document.getElementById(btn), menu: document.getElementById(menu) }));
function setDropdown(d, open) {
  const was = !d.menu.hidden;
  d.menu.hidden = !open; d.btn.setAttribute("aria-expanded", open);
  if (open && !was) gooOpen(d); else if (!open && was) gooClose(d);
}
// The filter menus open like a drop of liquid (after EasyUI's Gooey menu, MIT): a mint blob drips
// from the button and swells into the menu's shape, and closes back into it. Two plain shapes
// under an SVG "goo" filter (index.html, #mintyGoo: a blur, then a sharp alpha cut, so shapes near
// each other merge); the menu's own content sits above, and its rows fade in one after another.
// Reduced motion: the menu just appears.
const GOO_PAD = 32;
function gooOpen(d) {
  const menu = d.menu;
  menu.querySelectorAll(":scope > *, .tagopts > *, .presets > *").forEach((el, i) => el.style.setProperty("--i", Math.min(i, 14)));
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const fixed = getComputedStyle(menu).position === "fixed";              // the strip's menus sit on the screen
  const parent = fixed ? menu.parentElement : menu.offsetParent;
  if (!parent) return;
  const pr = fixed ? { left: 0, top: 0 } : parent.getBoundingClientRect(), dx = fixed ? 0 : parent.clientLeft, dy = fixed ? 0 : parent.clientTop;
  const b = d.btn.getBoundingClientRect(), m = menu.getBoundingClientRect();
  const left = Math.min(b.left, m.left), top = Math.min(b.top, m.top), right = Math.max(b.right, m.right), bottom = Math.max(b.bottom, m.bottom);
  const layer = d.goo ??= Object.assign(document.createElement("div"), { className: "goo", innerHTML: '<i class="goo-pill"></i><i class="goo-panel"></i>' });
  layer.setAttribute("aria-hidden", "true");
  Object.assign(layer.style, { position: fixed ? "fixed" : "absolute", left: `${left - pr.left - dx - GOO_PAD}px`, top: `${top - pr.top - dy - GOO_PAD}px`,
    width: `${right - left + 2 * GOO_PAD}px`, height: `${bottom - top + 2 * GOO_PAD}px` });
  const pill = layer.firstChild, panel = layer.lastChild;
  Object.assign(pill.style, { left: `${b.left - left + GOO_PAD}px`, top: `${b.top - top + GOO_PAD}px`, width: `${b.width}px`, height: `${b.height}px`, borderRadius: `${Math.min(b.height / 2, 999)}px` });
  Object.assign(panel.style, { left: `${m.left - left + GOO_PAD}px`, top: `${b.top - top + GOO_PAD}px`, width: `${m.width}px`, height: `${m.height}px`, transition: "none",
    transform: `scaleY(${(b.height / m.height).toFixed(3)})` });
  d.gooDrop = m.top - b.top;
  menu.before(layer);
  d.pick.classList.add("goo-open"); menu.classList.add("goo-in");
  void panel.offsetWidth;                                               // start from the button, then drop
  panel.style.transition = "";
  panel.style.transform = `translateY(${d.gooDrop}px) scaleY(1)`;
  d.gooSize ??= new ResizeObserver(() => { if (!menu.hidden && d.goo?.isConnected) { const r = menu.getBoundingClientRect(); d.goo.lastChild.style.height = `${r.height}px`; } });
  d.gooSize.observe(menu);
}
function gooClose(d) {
  d.menu.classList.remove("goo-in");
  d.gooSize?.unobserve(d.menu);
  const layer = d.goo;
  if (!layer?.isConnected) { d.pick.classList.remove("goo-open"); return; }
  const pill = layer.firstChild, panel = layer.lastChild;
  panel.style.transform = `scaleY(${(pill.offsetHeight / Math.max(1, panel.offsetHeight)).toFixed(3)})`;
  clearTimeout(d.gooTimer);
  d.gooTimer = setTimeout(() => { if (d.menu.hidden) { layer.remove(); d.pick.classList.remove("goo-open"); } }, 340);
}
for (const d of DROPDOWNS) d.btn.addEventListener("click", () => {
  const open = d.menu.hidden;
  for (const o of DROPDOWNS) setDropdown(o, o === d && open);
});
document.addEventListener("click", e => { for (const d of DROPDOWNS) if (!d.pick.contains(e.target)) setDropdown(d, false); });
document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  const d = DROPDOWNS.find(x => !x.menu.hidden);
  if (d) { setDropdown(d, false); d.btn.focus(); }
});
// The ⋯ menu (Bills, and more features later): opens and closes like the filter menus; picking an
// item closes it (the item's own handler, e.g. invoices.js, does the rest).
const moreBtn = document.getElementById("moreBtn"), moreMenu = document.getElementById("moreMenu");
const setMore = open => { moreMenu.hidden = !open; moreBtn.setAttribute("aria-expanded", open); pnRest(); };
// The pill navigation's thumb: it slides to the pill under the pointer or the keyboard's focus, and
// rests on ⋯ while its row is open (index.html, .pillnav).
const pillNav = document.getElementById("pillNav"), pnInd = pillNav.querySelector(".pn-ind");
const pnPill = t => t.closest(".pillnav > .pill, .pillnav > .more > .pill");
function pnMove(p) {
  if (!p) { pnInd.style.opacity = 0; return; }
  const jump = pnInd.style.opacity !== "1";                 // appearing: no slide from where it last was
  pnInd.classList.toggle("jump", jump);
  pnInd.style.width = `${p.offsetWidth}px`;
  pnInd.style.transform = `translateX(${p.getBoundingClientRect().left - pillNav.getBoundingClientRect().left - pillNav.clientLeft}px)`;
  if (jump) void pnInd.offsetWidth;
  pnInd.classList.remove("jump");
  pnInd.style.opacity = 1;
}
function pnRest() { pnMove(moreMenu.hidden ? (pillNav.contains(document.activeElement) && document.activeElement.matches(":focus-visible") ? pnPill(document.activeElement) : null) : moreBtn); }
pillNav.addEventListener("pointerover", e => { const p = pnPill(e.target); if (p && e.pointerType === "mouse") pnMove(p); });
pillNav.addEventListener("pointerleave", () => pnRest());
pillNav.addEventListener("focusin", e => { const p = pnPill(e.target); if (p && e.target.matches(":focus-visible")) pnMove(p); });
pillNav.addEventListener("focusout", () => setTimeout(pnRest));
moreBtn.addEventListener("click", () => setMore(moreMenu.hidden));
moreMenu.addEventListener("click", e => { if (e.target.closest("button")) setMore(false); });
document.addEventListener("click", e => { if (!document.getElementById("morePick").contains(e.target)) setMore(false); });
document.addEventListener("keydown", e => { if (e.key === "Escape" && !moreMenu.hidden) { setMore(false); moreBtn.focus(); } });
// Phones: once the header has scrolled away, the filters move into a small strip pinned to the top
// (the same elements, so their state and handlers come along) and move back when the header shows
// again. The header keeps its height meanwhile, so the list doesn't jump.
const PHONE = matchMedia("(max-width: 640px)");
const header = document.querySelector("body > header"), controls = header.querySelector(".controls");
const strip = document.getElementById("miniStrip"), ownerSeg = document.getElementById("ownerSeg");
let compact = false;
function setCompact(on) {
  if (on === compact) return;
  compact = on;
  for (const d of DROPDOWNS) setDropdown(d, false);
  ownerSeg.classList.remove("open");
  const typing = document.activeElement === document.getElementById("q");
  if (on) {
    header.style.minHeight = header.offsetHeight + "px";
    strip.hidden = false;
    strip.append(controls);
    strip.style.setProperty("--strip-bottom", strip.offsetHeight + 6 + "px");   // its height: it sits at the top (and may be sliding in)
  } else {
    header.append(controls);
    placeOwnerThumb();
    header.style.minHeight = "";
    strip.hidden = true;
  }
  if (typing) document.getElementById("q").focus({ preventScroll: true });
}
new IntersectionObserver(([e]) => setCompact(PHONE.matches && !e.isIntersecting && e.boundingClientRect.top < 0)).observe(header);
PHONE.addEventListener("change", () => { if (!PHONE.matches) setCompact(false); });
document.getElementById("miniTop").addEventListener("click", () => scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }));
// In the strip the person switch shows only the current choice; a tap opens the full list.
ownerSeg.addEventListener("click", e => {
  if (!compact) return;
  if (!ownerSeg.classList.contains("open")) {
    e.stopPropagation();
    for (const d of DROPDOWNS) setDropdown(d, false);
    ownerSeg.classList.add("open");
  } else setTimeout(() => ownerSeg.classList.remove("open"));
}, true);
document.addEventListener("click", e => { if (!ownerSeg.contains(e.target)) ownerSeg.classList.remove("open"); });
// tag filter
document.getElementById("tagOpts").addEventListener("change", e => {
  const boxes = [...document.querySelectorAll("#tagOpts input:checked")].map(b => b.value);
  state.tags = boxes; renderTagControls(); load();
});
document.getElementById("tagMode").addEventListener("click", e => {
  const b = e.target.closest("button[data-mode]");
  if (!b || b.dataset.mode === state.tagMode) return;
  state.tagMode = b.dataset.mode; renderTagControls();
  if (state.tags.length > 1) load();
});
document.getElementById("tagClear").addEventListener("click", () => { state.categories = []; state.trips = []; setTags([]); });
// the Trips group: folded until opened; ticking trips narrows to any of them
document.getElementById("tripToggle").addEventListener("click", () => {
  const b = document.getElementById("tripToggle"), open = b.getAttribute("aria-expanded") !== "true";
  b.setAttribute("aria-expanded", String(open));
  document.getElementById("tripOpts").hidden = !open;
});
document.getElementById("tripOpts").addEventListener("change", () => {
  setTrips([...document.querySelectorAll("#tripOpts input:checked")].map(b => Number(b.value)));
});
document.getElementById("catOpts").addEventListener("change", () => {
  state.categories = [...document.querySelectorAll("#catOpts input:checked")].map(b => b.value);
  renderTagControls(); load();
});
// bank filter
document.getElementById("bankOpts").addEventListener("change", () => {
  state.banks = [...document.querySelectorAll("#bankOpts input:checked")].map(b => Number(b.value));
  renderBankControls();
  pruneAccounts(); populateAccountFilter();      // only the picked banks' accounts stay listed
  load();
});
document.getElementById("bankClear").addEventListener("click", () => setBanks([]));
// card/account filter
document.getElementById("acctOpts").addEventListener("change", e => {
  // A whole account and its card members are alternatives: ticking one unticks the other.
  const box = e.target.closest("input[type=checkbox]");
  if (box?.checked && box.dataset.acct) {
    for (const m of document.querySelectorAll(`#acctOpts input[data-card^="${box.dataset.acct}:"]`)) m.checked = false;
  } else if (box?.checked && box.dataset.card) {
    const whole = document.querySelector(`#acctOpts input[data-acct="${box.dataset.card.slice(0, box.dataset.card.indexOf(":"))}"]`);
    if (whole) whole.checked = false;
  }
  state.accounts = [...document.querySelectorAll("#acctOpts input[data-acct]:checked")].map(b => Number(b.dataset.acct));
  state.cards = [...document.querySelectorAll("#acctOpts input[data-card]:checked")].map(b => b.dataset.card);
  renderAccountControls(); load();
});
document.getElementById("acctClear").addEventListener("click", () => { state.cards = []; setAccounts([]); });
// Dates: quick ranges (in local time) or a custom from/to, in one menu like the other filters.
const ymdLocal = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function rangeFor(key) {
  const now = new Date(), y = now.getFullYear(), m = now.getMonth();
  if (key === "this-month") return [ymdLocal(new Date(y, m, 1)), ymdLocal(now)];
  if (key === "last-month") return [ymdLocal(new Date(y, m - 1, 1)), ymdLocal(new Date(y, m, 0))];
  if (key === "this-year") return [ymdLocal(new Date(y, 0, 1)), ymdLocal(now)];
  if (key === "last-year") return [ymdLocal(new Date(y - 1, 0, 1)), ymdLocal(new Date(y - 1, 11, 31))];
  return [ymdLocal(new Date(y, m, now.getDate() - Number(key) + 1)), ymdLocal(now)];
}
const PRESET_LABEL = { "this-month": "This month", "last-month": "Last month", "30": "Last 30 days", "90": "Last 90 days",
                       "this-year": "This year", "last-year": "Last year" };
const shortDay = s => new Date(s + "T00:00").toLocaleDateString(undefined, { month: "short", day: "numeric",
  ...(s.slice(0, 4) !== String(new Date().getFullYear()) ? { year: "numeric" } : {}) });
function renderDateControls() {
  const preset = Object.keys(PRESET_LABEL).find(k => { const [a, b] = rangeFor(k); return a === state.start && b === state.end; });
  const btn = document.getElementById("dateBtn");
  btn.textContent = preset ? PRESET_LABEL[preset]
    : state.start && state.end ? `${shortDay(state.start)} – ${shortDay(state.end)}`
    : state.start ? `From ${shortDay(state.start)}` : state.end ? `Until ${shortDay(state.end)}` : "All dates";
  btn.classList.toggle("active", !!(state.start || state.end));
  for (const b of document.querySelectorAll("#datePresets button")) b.setAttribute("aria-pressed", b.dataset.range === preset);
  dateCal?.set(state.start, state.end);
  document.getElementById("dateClear").disabled = !(state.start || state.end);
}
function setDates(start, end) { state.start = start; state.end = end; renderDateControls(); load(); }
document.getElementById("datePresets").addEventListener("click", e => {
  const b = e.target.closest("button[data-range]");
  if (!b) return;
  setDates(...rangeFor(b.dataset.range));
  setDropdown(DROPDOWNS[3], false);
});
document.getElementById("dateClear").addEventListener("click", () => setDates("", ""));
// A range of days on the calendar (charts.js): the second tap applies it, and the menu closes.
let dateCal = null;
document.addEventListener("DOMContentLoaded", () => {
  const n = new Date(), today = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
  dateCal = window.MintyCharts?.calendar(document.getElementById("dateCal"), {
    from: state.start, to: state.end, max: today,
    onChange: (a, b) => { setDates(a, b); setTimeout(() => setDropdown(DROPDOWNS[3], false), 350); },
  }) ?? null;
});
renderDateControls();

// sample data for offline preview only (includes account fields + tags)
const SAMPLE = [
  { id: 1, owner:"me",     plaid_txn_id:"s1", date:"2026-07-20", name:"Whole Foods", merchant_name:"Whole Foods Market", amount:84.12, category:"GROCERIES", pending:false, account_name:"Chase Sapphire", account_mask:"4021", account_subtype:"credit card", datetime:null, tags:["groceries"] },
  { id: 2, owner:"sam"   , plaid_txn_id:"s2", date:"2026-07-20", name:"Shell", merchant_name:"Shell", amount:52.40, category:"TRANSPORTATION", pending:true, account_name:"Amex Blue Cash", account_mask:"1007", account_subtype:"credit card", datetime:null, tags:["car"] },
  { id: 3, owner:"me",     plaid_txn_id:"s3", date:"2026-07-19", name:"Payroll", merchant_name:"ACME Corp", amount:-2450.00, category:"INCOME", pending:false, account_name:"Ally Checking", account_mask:"8890", account_subtype:"checking", datetime:null, tags:[] },
  { id: 4, owner:"sam"   , plaid_txn_id:"s4", date:"2026-07-19", name:"Netflix", merchant_name:"Netflix", amount:15.49, category:"ENTERTAINMENT", pending:false, account_name:"Amex Blue Cash", account_mask:"1007", account_subtype:"credit card", datetime:null, tags:["subscription"] },
  { id: 5, owner:"me",     plaid_txn_id:"s5", date:"2026-07-18", name:"Delta Air", merchant_name:"Delta Airlines", amount:312.00, category:"TRAVEL", pending:false, account_name:"Chase Sapphire", account_mask:"4021", account_subtype:"credit card", datetime:null, tags:["travel","reimbursable"] },
  { id: 6, owner:"sam"   , plaid_txn_id:"s6", date:"2026-07-18", name:"Transfer", merchant_name:"From Savings", amount:-500.00, category:"TRANSFER_IN", pending:false, account_name:"Ally Checking", account_mask:"3312", account_subtype:"checking", datetime:null, tags:[] },
];

// Light/dark toggle. The <head> script already applied the initial theme.
(function themeToggle() {
  const root = document.documentElement, btn = document.getElementById("themeToggle");
  const apply = t => {
    root.dataset.theme = t;
    const label = t === "dark" ? "Switch to light mode" : "Switch to dark mode";
    btn.setAttribute("aria-label", label); btn.title = label;
  };
  apply(root.dataset.theme);
  btn.addEventListener("click", () => {
    const t = root.dataset.theme === "dark" ? "light" : "dark";
    localStorage.setItem("minty-theme", t); apply(t);
  });
  // Until the user picks, keep following the OS setting live.
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", e => {
    if (!localStorage.getItem("minty-theme")) apply(e.matches ? "dark" : "light");
  });
})();

// --- Install as an app (the same handling as GRAZE). Chrome and Edge offer their own prompt,
// behind an Install button; iPhones and iPads have none, so the bar says how; Samsung Internet
// and other phone makers' browsers package an installed site as their own app with an
// outdated Android target, which Google Play Protect blocks ("built for an older version of
// Android"), so on those the bar explains and links Open in Chrome instead. "Not now" hides it
// on this device for 30 days.
const OWN_PACKAGE_BROWSER = /Android.*(SamsungBrowser|MiuiBrowser|HuaweiBrowser|HeyTapBrowser|VivoBrowser|OppoBrowser)/;
function setUpInstall() {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  if (standalone) return;
  let later = 0;
  try { later = Number(localStorage.getItem("minty-install-later")) || 0; } catch {}
  const bar = document.getElementById("install"), how = document.getElementById("installHow");
  const show = () => { if (Date.now() - later > 30 * 864e5) bar.hidden = false; };
  document.getElementById("installNo").addEventListener("click", () => {
    bar.hidden = true;
    try { localStorage.setItem("minty-install-later", String(Date.now())); } catch {}
  });
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) {
    how.innerHTML = "In Safari, tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>.";
    return show();
  }
  if (OWN_PACKAGE_BROWSER.test(ua)) {
    how.textContent = "This browser builds its own app package, which Google Play Protect blocks as made for an older Android. Open Minty in Chrome, then tap Install.";
    const here = new URL(location.href), link = document.getElementById("openInChrome");
    link.href = `intent://${here.host}${here.pathname}${here.search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(here.href)};end`;
    link.hidden = false;
    return show();
  }
  let deferred = null;
  addEventListener("beforeinstallprompt", e => {
    e.preventDefault(); deferred = e;
    document.getElementById("installBtn").hidden = false;
    show();
  });
  document.getElementById("installBtn").addEventListener("click", async () => {
    if (!deferred) return;
    deferred.prompt(); await deferred.userChoice; deferred = null; bar.hidden = true;
  });
  addEventListener("appinstalled", () => { bar.hidden = true; });
}
setUpInstall();


// --- Refresh: clicking the coin reloads everything now and asks for a sync with the banks. The
// request only records it: the next cron run (within 10 minutes) syncs every bank, since sync
// runs only from the cron triggers. Until then the coin turns, and the dashboard checks back
// once a minute, reloading itself when the sync has run.
let syncPoll = null;
const syncBtn = document.getElementById("syncBtn"), syncNote = document.getElementById("syncNote");
const hhmm = iso => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
function reloadAll() { loadItems(); loadAccounts(); loadHealth(); return Promise.all([load(), loadSummary()]); }
function showLastSync(iso) {
  if (!iso) return;
  const d = new Date(iso), today = new Date().toDateString() === d.toDateString();
  document.getElementById("lastSync").textContent = "Last synced " + (today ? hhmm(iso)
    : d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + ", " + hhmm(iso));
  document.getElementById("lastSync").title = d.toLocaleString();
}
function showSync(st, justDone = false) {
  if (st && "last_synced_at" in st) showLastSync(st.last_synced_at);
  syncBtn.classList.toggle("syncing", !!st?.pending);
  syncNote.classList.toggle("done", justDone);
  syncNote.textContent = st?.pending ? ` · syncing with your banks by ${hhmm(st.runs_by)}` : justDone ? " · new data loaded" : "";
}
async function checkSync(wasPending) {
  let st;
  try { const r = await fetch("/sync-request"); if (!r.ok) return; st = await r.json(); } catch { return; }
  showSync(st, wasPending && !st.pending);
  if (wasPending && !st.pending) { reloadAll(); setTimeout(() => { syncNote.textContent = ""; syncNote.classList.remove("done"); }, 60000); }
  clearTimeout(syncPoll);
  if (st.pending) syncPoll = setTimeout(() => checkSync(true), 60000);
}
/** The logo's tap, and pull to refresh (swipe.js): fresh from Minty's database right away, and a
 * sync request for the next cron run (never a sync from here). Returns the line pull to refresh shows. */
async function refreshAll() {
  const loading = reloadAll();
  let st = null;
  try {
    const r = await fetch("/sync-request", { method: "POST" });
    if (r.ok) { st = await r.json(); showSync(st); clearTimeout(syncPoll); if (st.pending) syncPoll = setTimeout(() => checkSync(true), 60000); }
  } catch {}
  await loading.catch(() => {});
  return st?.pending ? `Up to date here. Asked your banks: anything new by ${hhmm(st.runs_by)}` : "Up to date";
}
syncBtn.addEventListener("click", () => { refreshAll(); });
document.addEventListener("minty:pullrefresh", e => e.detail.wait(refreshAll()));
document.getElementById("feed").addEventListener("click", e => { if (e.target.id === "showMore") { e.target.disabled = true; load(true); } });

// --- Select: tag many transactions at once ------------------------------------
const SELECT_ALL_MAX = 2000;                        // "Select all" loads older pages up to this many
const selBar = document.getElementById("selectBar"), selMsg = document.getElementById("selMsg");
const selToggle = document.getElementById("selectToggle");     // render() moves it onto the first date line
function renderSelectBar() {
  selToggle.setAttribute("aria-pressed", selecting);
  selToggle.textContent = selecting ? "Selecting…" : "Select";
  selBar.hidden = !selecting;
  document.body.classList.toggle("selecting", selecting);
  if (!selecting) return;
  const n = selected.size, shown = loaded.filter(t => t.id != null).length;
  document.getElementById("selCount").textContent = `${n.toLocaleString()} selected`;
  renderSelSummary();
  document.getElementById("selAll").textContent = hasMore ? `Select all (loads older ones, up to ${SELECT_ALL_MAX.toLocaleString()})` : `Select all ${shown.toLocaleString()}`;
  document.getElementById("selAdd").disabled = !n;
  // tags on the selected transactions, to remove; every tag in use, to suggest
  const onSelected = [...new Set(loaded.filter(t => selected.has(t.id)).flatMap(t => t.tags || []))].sort();
  document.getElementById("selRemove").innerHTML = `<option value="">Remove a tag…</option>` + onSelected.map(tg => `<option value="${escapeAttr(tg)}">${escapeHtml(tg)}</option>`).join("");
  document.getElementById("selRemove").disabled = !onSelected.length;
  document.getElementById("selTags").innerHTML = allTags.map(tg => `<option value="${escapeAttr(tg)}">`).join("");
  // Kos trips (docs/trips.md §41): add the selected to one (or a new one), or take them out of one they're in
  const addTrip = document.getElementById("selTrip"), outTrip = document.getElementById("selTripRemove");
  addTrip.hidden = offline;
  addTrip.disabled = !n;
  addTrip.innerHTML = `<option value="">Add to trip…</option>` + TRIPS.map(x => `<option value="${x.id}">${escapeHtml(x.name)}</option>`).join("") + `<option value="new">New trip…</option>`;
  const inTrips = [...new Map(loaded.filter(t => selected.has(t.id)).flatMap(t => t.trips || []).map(x => [x.id, x])).values()];
  outTrip.hidden = offline || !inTrips.length;
  outTrip.innerHTML = `<option value="">Remove from trip…</option>` + inTrips.map(x => `<option value="${x.id}">${escapeHtml(x.name)}</option>`).join("");
}
function setSelecting(on) {
  selecting = on;
  if (!on) { selected.clear(); selMsg.textContent = ""; setSumOpen(false); }
  render(loaded);
}
selToggle.addEventListener("click", () => setSelecting(!selecting));
document.getElementById("selDone").addEventListener("click", () => setSelecting(false));

// The Summary: Out, In and Net on the bar for what's selected; a panel with the totals and the
// rows matched up (reconcile.js): exact refunds, moves between your own accounts, refunds in part,
// and what's not balanced, each with "Select only these" to tag them with the bar. All from the
// rows on the page: no request.
const selPanel = document.getElementById("selPanel"), selSumBtn = document.getElementById("selSumBtn");
let sumGroups = {};
const cents = c => fmt.format(Math.abs(c) / 100);
const outIn = c => `${c < 0 ? "−" : "+"}${cents(c)}`;
function setSumOpen(open) { selPanel.hidden = !open; selSumBtn.setAttribute("aria-expanded", open); if (open) { sumGrow = true; renderSelSummary(); } }
// The Summary's breakdown chart: by one thing and split by another (reconcile.js breakdown, charts.js
// barchart). Unset: by month when the selection spans months (else card, bank…), split by person when
// it spans people, else by tag when it spans tags. Card member only when some row has one (else it's Card).
const sumBreak = { by: null, split: null, metric: "out", variant: null };
let sumGrow = false;
const BREAK = [["month", "Month"], ["year", "Year"], ["bank", "Bank"], ["card", "Card"], ["member", "Card member"], ["person", "Person"], ["tag", "Tag"]];
function breakdownHtml(rows) {
  const R = window.MintyReconcile, n = R.spread(rows);
  if (!rows.some(t => t.account_owner)) n.member = 0;
  const byOpts = BREAK.filter(([k]) => n[k] > 1 || k === sumBreak.by);
  if (!byOpts.length) return "";
  let by = sumBreak.by && byOpts.some(([k]) => k === sumBreak.by) ? sumBreak.by : (["month", "card", "bank", "tag", "person", "year"].find(k => n[k] > 1) ?? byOpts[0][0]);
  const splitOpts = [["none", "None"], ...BREAK.filter(([k]) => k !== by && n[k] > 1 && !(k === "year" && by === "month") && !(k === "card" && by === "member"))];
  let split = sumBreak.split && splitOpts.some(([k]) => k === sumBreak.split) ? sumBreak.split : (n.person > 1 && by !== "person" ? "person" : n.tag > 1 && by !== "tag" ? "tag" : "none");
  const seg = (ctl, opts, cur) => `<div class="segpill sp-seg" role="group" data-ctl="${ctl}">${opts.map(([k, l]) => `<button type="button" data-v="${k}" aria-pressed="${k === cur}">${l}</button>`).join("")}</div>`;
  const b = R.breakdown(rows, by, split, sumBreak.metric, { label: (kind, key, l) => (kind === "person" ? labelOf(l) : l) });
  // side by side unless that makes the bars a few pixels wide (many months, each split several ways)
  const variant = sumBreak.variant ?? (b.groups.length * b.series.length > 36 ? "stacked" : "grouped");
  breakdownData = { b, by, split, variant };
  const all = b.groups.reduce((t, g) => t + g.total, 0);
  return `<section class="sp-sec sp-break"><h4>Breakdown</h4>
    <div class="sp-ctls"><span class="sp-ctl"><em>By</em>${seg("by", byOpts, by)}</span>${splitOpts.length > 1 ? `<span class="sp-ctl"><em>Split by</em>${seg("split", splitOpts, split)}</span>` : ""}
      <span class="sp-ctl">${seg("metric", [["out", "Out"], ["in", "In"]], sumBreak.metric)}${split !== "none" ? seg("variant", [["grouped", "Side by side"], ["stacked", "Stacked"]], variant) : ""}</span></div>
    ${b.groups.length ? `<div class="sp-chart"></div>
    <table class="sp-btable"><tbody>${b.groups.map(g => `<tr><td>${escapeHtml(g.label)}</td><td class="num">${g.count.toLocaleString()}</td><td class="num">${cents(g.total)}</td><td class="num">${all ? Math.round((g.total / all) * 100) : 0}%</td></tr>`).join("")}</tbody></table>
    ${b.overlaps ? `<p class="sp-more">A transaction with two tags counts under both, so the tags add up to more than the total.</p>` : ""}` : `<p>No money ${sumBreak.metric === "in" ? "in" : "out"} in the selection.</p>`}
  </section>`;
}
let breakdownData = null;
let sumOffBy = 0, offByTimer;                  // the Summary's "Off by", in cents
document.getElementById("selPanel").addEventListener("input", e => {
  if (e.target.id !== "spOffBy") return;
  const v = Number(String(e.target.value).replace(/[$,\s]/g, ""));
  clearTimeout(offByTimer);
  offByTimer = setTimeout(() => { sumOffBy = Number.isFinite(v) && v > 0 ? Math.round(v * 100) : 0; renderSelSummary(); }, 300);
});
selSumBtn.addEventListener("click", () => setSumOpen(selPanel.hidden));
function renderSelSummary() {
  const rows = loaded.filter(t => selected.has(t.id)), R = window.MintyReconcile;
  const sumEl = document.getElementById("selSum");
  if (!R || !rows.length) { sumEl.textContent = ""; selPanel.innerHTML = rows.length ? "" : `<p class="sp-more">Select some transactions to see their totals.</p>`; return; }
  const s = R.summarize(rows, { offBy: sumOffBy }), T = s.totals;
  sumEl.innerHTML = `Out <b>${cents(T.out)}</b> (${T.outN}) · In <b>${cents(T.in)}</b> (${T.inN}) · Net <b>${outIn(T.net)}</b>`;
  if (selPanel.hidden) return;
  const name = t => escapeHtml(t.merchant_name || t.name || "—");
  const day = d => escapeHtml(shortDate(d));
  const amt = t => { const v = -Math.round(t.amount * 100); return `<span class="amt num ${v < 0 ? "out" : "in"}">${outIn(v)}</span>`; };
  const where = t => escapeHtml([t.institution_name, t.account_name].filter(Boolean).join(" · "));
  const MAX = 40, more = n => (n > MAX ? `<div class="sp-more">and ${(n - MAX).toLocaleString()} more</div>` : "");
  sumGroups = {
    refunds: s.refunds.flatMap(p => [p.charge.id, p.refund.id]), lessFee: s.lessFee.flatMap(p => [p.charge.id, p.refund.id]),
    chains: s.chains.flatMap(c => [c.charge.id, c.change.id, c.refund.id]), transfers: s.transfers.flatMap(p => [p.from.id, p.to.id]),
    partial: s.partial.flatMap(g => g.rows.map(t => t.id)), openCharges: s.openCharges.map(t => t.id), openCredits: s.openCredits.map(t => t.id),
    open: [...s.openCharges, ...s.openCredits, ...s.partial.flatMap(g => g.rows)].map(t => t.id),
  };
  const only = (k, n) => n && sumGroups[k].length < rows.length ? `<button type="button" class="sellink" data-only="${k}">Select only these</button>` : "";
  const sec = (title, note, k, n, body, sub = "") => `<section class="sp-sec"><h4>${title}${note ? ` <em>${note}</em>` : ""}${only(k, n)}</h4>${sub ? `<p>${sub}</p>` : ""}${n ? body : `<p>None.</p>`}</section>`;
  let html = `<div class="sp-head"><h3>${T.n.toLocaleString()} selected</h3><span class="d">${T.from === T.to ? day(T.from) : `${day(T.from)} – ${day(T.to)}`}</span>
      <button type="button" class="sellink" data-csv>Copy as CSV</button></div>
    <div class="sp-tiles">
      <div class="sp-tile"><span>Out (debits)</span><b>${cents(T.out)}</b><small>${T.outN.toLocaleString()} charge${T.outN === 1 ? "" : "s"}</small></div>
      <div class="sp-tile"><span>In (credits)</span><b>${cents(T.in)}</b><small>${T.inN.toLocaleString()} credit${T.inN === 1 ? "" : "s"}</small></div>
      <div class="sp-tile"><span>Net</span><b class="${T.net < 0 ? "out" : "in"}" style="color:var(--${T.net < 0 ? "out" : "in"})">${outIn(T.net)}</b><small>In less out</small></div>
      ${T.largest ? `<div class="sp-tile"><span>Largest charge</span><b>${cents(Math.round(T.largest.amount * 100))}</b><small>${name(T.largest)}, ${day(T.largest.date)}</small></div>` : ""}
      ${T.outN > 1 ? `<div class="sp-tile"><span>Average charge</span><b>${cents(T.average)}</b><small>over ${T.outN.toLocaleString()}</small></div>` : ""}
      <div class="sp-tile"><span>Not balanced</span><b>${outIn(s.openIn - s.openOut)}</b><small>${(s.openCharges.length + s.openCredits.length).toLocaleString()} open, ${s.partial.length} part-refunded</small></div>
    </div>`;
  html += breakdownHtml(rows);
  html += sec("Refunded, exactly", s.refunds.length ? `${s.refunds.length} pair${s.refunds.length === 1 ? "" : "s"} · ${cents(s.refunds.reduce((t, p) => t + p.cents, 0))}` : "", "refunds", s.refunds.length,
    `<ul class="sp-list">${s.refunds.slice(0, MAX).map(p => `<li><span class="m">${name(p.charge)}</span>${amt(p.charge)}<span class="d">${day(p.charge.date)}</span>→${amt(p.refund)}<span class="d">${day(p.refund.date)}</span><span class="r">${p.days} day${p.days === 1 ? "" : "s"} later</span></li>`).join("")}</ul>${more(s.refunds.length)}`,
    "A charge and a refund of the same amount from the same merchant, up to 120 days later.");
  // Refunded less a fee: the household says how much (a cancellation or restocking fee), and a
  // refund from the same merchant that came back exactly that much short pairs with its charge.
  const offVal = sumOffBy ? (sumOffBy / 100).toFixed(2) : "";
  html += `<section class="sp-sec"><h4>Refunded less a fee${s.lessFee.length ? ` <em>${s.lessFee.length} pair${s.lessFee.length === 1 ? "" : "s"} · ${cents(s.lessFee.reduce((t, p) => t + p.fee, 0))} kept</em>` : ""}${only("lessFee", s.lessFee.length)}</h4>
    <p>A refund that came back short by a set amount, like a cancellation fee. <label class="sp-off">Off by $ <input id="spOffBy" type="text" inputmode="decimal" autocomplete="off" value="${escapeAttr(offVal)}" placeholder="25.00" maxlength="10" aria-label="How much the refund was short by"></label></p>
    ${s.lessFee.length ? `<ul class="sp-list">${s.lessFee.slice(0, MAX).map(p => `<li><span class="m">${name(p.charge)}</span>${amt(p.charge)}<span class="d">${day(p.charge.date)}</span>→${amt(p.refund)}<span class="d">${day(p.refund.date)}</span><span class="r">${cents(p.fee)} kept · ${p.days} day${p.days === 1 ? "" : "s"} later</span></li>`).join("")}</ul>${more(s.lessFee.length)}`
      : sumOffBy ? `<p>No refund in the selection is exactly ${cents(sumOffBy)} short of a charge from the same merchant.</p>` : ""}
  </section>`;
  // Changed, then refunded: an upgrade (another charge) or a downgrade (a partial refund), then a
  // refund of the rest; with Off by, less that fee.
  html += sec(`Changed, then refunded${sumOffBy ? ` less ${cents(sumOffBy)}` : ""}`, s.chains.length ? `${s.chains.length}` : "", "chains", s.chains.length,
    `<ul class="sp-list">${s.chains.slice(0, MAX).map(c => `<li><span class="m">${name(c.charge)}</span>${amt(c.charge)}<span class="d">${day(c.charge.date)}</span>→
      <span class="d">${c.kind === "upgrade" ? "upgrade" : "downgrade"}</span>${amt(c.change)}<span class="d">${day(c.change.date)}</span>→${amt(c.refund)}<span class="d">${day(c.refund.date)}</span>
      <span class="r">${c.fee ? `${cents(c.fee)} kept` : "all back"} · ${c.days} day${c.days === 1 ? "" : "s"}</span></li>`).join("")}</ul>${more(s.chains.length)}`,
    `A charge, then an upgrade (another charge) or a downgrade (part refunded), then a refund of the rest: all three add up to ${sumOffBy ? `the ${cents(sumOffBy)} kept (Off by)` : "nothing"}.`);
  html += sec("Moved between your accounts", s.transfers.length ? `${s.transfers.length} · ${cents(s.transfers.reduce((t, p) => t + p.cents, 0))}` : "", "transfers", s.transfers.length,
    `<ul class="sp-list">${s.transfers.slice(0, MAX).map(p => `<li><span class="m">${where(p.from)}</span>${amt(p.from)}<span class="d">${day(p.from.date)}</span>→<span class="m">${where(p.to)}</span>${amt(p.to)}<span class="r">${day(p.to.date)}</span></li>`).join("")}</ul>${more(s.transfers.length)}`,
    "The same amount out of one account and into another within 5 days, like a card payment. Both sides balance.");
  html += sec("Refunded in part", s.partial.length ? `${s.partial.length} merchant${s.partial.length === 1 ? "" : "s"} · ${cents(s.partial.reduce((t, g) => t + g.open, 0))} still open` : "", "partial", s.partial.length,
    `<ul class="sp-list">${s.partial.slice(0, MAX).map(g => `<li><span class="m">${escapeHtml(g.name || "—")}</span><span class="d">charged ${cents(g.charged)}, refunded ${cents(g.refunded)}</span><span class="r">${g.open >= 0 ? `${cents(g.open)} still open` : `${cents(-g.open)} more refunded than charged`}</span></li>`).join("")}</ul>${more(s.partial.length)}`);
  html += sec("Not balanced: charges", s.openCharges.length ? `${s.openCharges.length} · ${cents(s.openOut)}` : "", "openCharges", s.openCharges.length,
    `<ul class="sp-list">${s.openCharges.slice(0, MAX).map(t => `<li><span class="m">${name(t)}</span>${amt(t)}<span class="r">${day(t.date)} · ${where(t)}</span></li>`).join("")}</ul>${more(s.openCharges.length)}`,
    "Nothing selected refunds these.");
  html += sec("Not balanced: money in", s.openCredits.length ? `${s.openCredits.length} · ${cents(s.openIn)}` : "", "openCredits", s.openCredits.length,
    `<ul class="sp-list">${s.openCredits.slice(0, MAX).map(t => `<li><span class="m">${name(t)}</span>${amt(t)}<span class="r">${day(t.date)} · ${where(t)}</span></li>`).join("")}</ul>${more(s.openCredits.length)}`,
    "Pay, interest, or a refund whose charge isn't selected (it may be older, or on another page).");
  if (sumGroups.open.length && sumGroups.open.length < rows.length) html += `<p class="sp-more"><button type="button" class="sellink" data-only="open">Select only what's not balanced</button> (${sumGroups.open.length.toLocaleString()}), then tag it with the bar.</p>`;
  const top = selPanel.scrollTop, typing = document.activeElement?.id === "spOffBy" ? document.activeElement.selectionStart : null;
  selPanel.innerHTML = html;
  if (typing !== null) { const box = document.getElementById("spOffBy"); box.focus(); box.setSelectionRange(typing, typing); }   // keep typing
  // the breakdown's chart, and its switches' sliding thumbs
  const C = window.MintyCharts, chart = selPanel.querySelector(".sp-chart");
  selPanel.querySelectorAll(".sp-seg").forEach(g => C?.segpill(g));
  if (C && chart && breakdownData) {
    const { b } = breakdownData;
    C.barchart(chart, { groups: b.groups, series: b.series.map((x, i) => ({ ...x, color: C.PALETTE[i % C.PALETTE.length] })),
      value: (g, sk) => (b.value[g]?.[sk] ?? 0) / 100, fmt: v => fmt.format(v),
      fmtAxis: v => (Math.abs(v) >= 1000 ? `$${Math.round(v / 100) / 10}k` : `$${Math.round(v)}`),
      variant: breakdownData.variant, height: 200, animate: sumGrow, title: "Breakdown of the selected transactions" });
    sumGrow = false;
  }
  selPanel.scrollTop = top;
}
selPanel.addEventListener("click", async e => {
  const ctl = e.target.closest(".sp-seg [data-v]");
  if (ctl) { sumBreak[ctl.closest("[data-ctl]").dataset.ctl] = ctl.dataset.v; sumGrow = true; renderSelSummary(); return; }
  const only = e.target.closest("[data-only]");
  if (only) { selected = new Set(sumGroups[only.dataset.only] ?? []); selPanel.scrollTop = 0; render(loaded); return; }
  if (e.target.closest("[data-csv]")) {
    const text = window.MintyReconcile.csv(loaded.filter(t => selected.has(t.id)));
    try { await navigator.clipboard.writeText(text); selMsg.textContent = "Copied as CSV: paste it into a spreadsheet."; }
    catch {                                                 // no clipboard: a download instead
      const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([text], { type: "text/csv" })), download: "minty-selected.csv" });
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      selMsg.textContent = "Saved as minty-selected.csv.";
    }
  }
});
document.getElementById("selNone").addEventListener("click", () => { selected.clear(); render(loaded); });
document.getElementById("selAll").addEventListener("click", async () => {
  if (hasMore) {
    selMsg.textContent = "Loading older transactions…";
    while (hasMore && loaded.length < SELECT_ALL_MAX) { const before = loaded.length; await load(true); if (loaded.length === before) break; }
    selMsg.textContent = hasMore ? `Selected the newest ${loaded.length.toLocaleString()}; narrow the filters to reach older ones.` : "";
  }
  for (const t of loaded) if (t.id != null) selected.add(t.id);
  render(loaded);
});
async function bulkTag(body, done) {
  if (!selected.size) return;
  selMsg.textContent = "Saving…";
  try {
    const ids = [...selected];
    let changed = 0;
    for (let i = 0; i < ids.length; i += 1000) {     // the API takes 1,000 at a time
      const res = await fetch("/transactions/tags", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: ids.slice(i, i + 1000), ...body }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || `HTTP ${res.status}`);
      const out = await res.json();
      changed += out.changed;
      const byId = new Map(out.transactions.map(t => [t.id, t.tags]));
      for (const t of loaded) if (byId.has(t.id)) t.tags = byId.get(t.id);
    }
    selMsg.textContent = done(changed);
    refreshTags();
    render(loaded);
  } catch (e) { selMsg.textContent = `Couldn't save: ${e.message}`; }
}
document.getElementById("selAdd").addEventListener("click", () => {
  const tag = document.getElementById("selTag").value.trim();
  if (!tag) { selMsg.textContent = "Type a tag first."; return; }
  bulkTag({ add: [tag] }, n => `Tagged ${n.toLocaleString()} with “${tag}”${n < selected.size ? ` (${(selected.size - n).toLocaleString()} had it already)` : ""}.`);
  document.getElementById("selTag").value = "";
});
document.getElementById("selTag").addEventListener("keydown", e => { if (e.key === "Enter") document.getElementById("selAdd").click(); });
document.getElementById("selRemove").addEventListener("change", e => {
  const tag = e.target.value;
  if (tag) bulkTag({ remove: [tag] }, n => `Removed “${tag}” from ${n.toLocaleString()}.`);
});

// Add to trip / Remove from trip (docs/trips.md §41): through Kos's own link route (500 at a time), which also
// puts the trip's own tags on them (§18) or takes off what it added. Then the list is read again, keeping the
// selection, so each row's trip labels and tags are the server's.
async function tripLink(tripId, key, done) {
  if (!selected.size) return;
  selMsg.textContent = "Saving…";
  try {
    const ids = [...selected];
    for (let i = 0; i < ids.length; i += 500) {
      const res = await fetch(`/trips/${tripId}/transactions`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [key]: ids.slice(i, i + 500) }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || `HTTP ${res.status}`);
    }
    const keep = new Set(selected);
    await load();
    selected = new Set(loaded.filter(t => keep.has(t.id)).map(t => t.id));
    render(loaded);
    selMsg.textContent = done(ids.length);
    refreshTags();
  } catch (e) { selMsg.textContent = `Couldn't save: ${e.message}`; }
}
/** "New trip…": a name, and the selected transactions' first and last days as its dates; made through Kos's route. */
async function newTripFromSelected() {
  const days = loaded.filter(t => selected.has(t.id)).map(t => t.date).filter(Boolean).sort();
  if (!days.length) return;
  const name = (prompt(`Name the new trip (${days[0]} to ${days.at(-1)}, from the ${selected.size.toLocaleString()} selected):`) ?? "").trim();
  if (!name) return;
  selMsg.textContent = "Making the trip…";
  try {
    const res = await fetch("/trips", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.slice(0, 100), start_date: days[0], end_date: days.at(-1) }) });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || `HTTP ${res.status}`);
    const { id } = await res.json();
    await loadTrips();
    await tripLink(id, "confirm", n => `Made the trip “${name}” with ${n.toLocaleString()} transaction${n === 1 ? "" : "s"}. Kos has it too.`);
  } catch (e) { selMsg.textContent = `Couldn't make the trip: ${e.message}`; }
}
document.getElementById("selTrip").addEventListener("change", e => {
  const v = e.target.value;
  e.target.value = "";
  if (v === "new") { newTripFromSelected(); return; }
  if (v) tripLink(Number(v), "confirm", n => `Added ${n.toLocaleString()} to “${tripName(v)}”.`);
});
document.getElementById("selTripRemove").addEventListener("change", e => {
  const v = e.target.value;
  e.target.value = "";
  if (v) tripLink(Number(v), "remove", n => `Took ${n.toLocaleString()} out of “${tripName(v)}”.`);
});

loadUsers().then(() => { loadItems(); loadAccounts(); loadTrips(); load(); loadSummary(); loadHealth(); checkSync(false); });
setInterval(() => { if (!document.hidden && !syncBtn.classList.contains("syncing")) checkSync(false); }, 10 * 60 * 1000);   // keep "Last synced" current
setInterval(() => { if (!document.hidden) loadHealth(); }, 5 * 60 * 1000);   // downloads move every 10 minutes
