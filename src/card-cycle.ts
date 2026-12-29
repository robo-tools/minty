import type { Env } from "./env";
import type { Config } from "./config";
import { PLAID_ITEM } from "./accounts";
import { HttpError, json, jsonBody, unprocessable } from "./http";
import { type BillBank, type BillCard, transactionCoverage } from "./bills-overview";
import { type PaymentTransaction, classifyPayment, summarizePayments, detectedPayments } from "./statement-payments";

interface Anchor { close: string; due: string; next_close: string; balance_cents: number; included_fee_cents?: number }
const day = (date: string) => Number(date.slice(8));
const month = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
function inMonth(m: number, d: number) {
  const y = Math.floor(m / 12), index = m % 12;
  const last = new Date(Date.UTC(y, index + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, index, Math.min(d, last))).toISOString().slice(0, 10);
}
const realDate = (v: unknown): v is string => typeof v === "string" && /^20\d\d-\d\d-\d\d$/.test(v)
  && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,10) === v;

function anchorOf(raw: unknown): Anchor | null {
  if (!raw || typeof raw !== "object") return null;
  const {close,due,next_close,balance_cents,included_fee_cents:fee=0} = raw as Anchor;
  if (![close,due,next_close].every(realDate) || !(close < due && due < next_close)
    || month(next_close) !== month(close) + 1 || !Number.isSafeInteger(balance_cents)
    || balance_cents < 0 || balance_cents > 100_000_000_00) return null;
  const days = (Date.parse(next_close) - Date.parse(close)) / 86400000;
  if (days < 25 || days > 35) return null;
  if (!Number.isSafeInteger(fee) || fee<0 || fee>balance_cents) return null;
  return {close,due,next_close,balance_cents,...(fee ? {included_fee_cents:fee} : {})};
}

// Keep the intended day through short months. The first two closes may differ.
export function cycleDates(a: Anchor, today: string) {
  const first = month(a.close), offset = month(a.due) - first;
  const closeDay = inMonth(first + 1, day(a.close)) === a.next_close ? day(a.close) : day(a.next_close);
  const close = (m: number) => m === first ? a.close : inMonth(m, closeDay);
  const due = (m: number) => inMonth(m + offset, day(a.due));
  let m = Math.max(first, month(today));
  if (m > first && close(m) > today) m--;
  return { close: close(m), due: due(m), next_close: close(m+1), next_due: due(m+1), following_close: close(m+2) };
}

// A household preference attached to the stable connection and account, never a Plaid statement.
export async function saveCycle(env: Env, config: Config, request: Request) {
  let body: unknown;
  try { body = await jsonBody(request); } catch (e) { if (e instanceof HttpError) throw e; }
  if (!body || typeof body !== "object" || !("transaction_account_id" in body) || !("cycle" in body))
    throw unprocessable("Choose a credit card and provide its billing cycle.");
  const id = body.transaction_account_id;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) throw unprocessable("Choose a credit card.");
  const anchor = anchorOf(body.cycle);
  if (body.cycle !== null) {
    if (!anchor || anchor.close > new Date().toISOString().slice(0,10))
      throw unprocessable("Enter a past or current closing date, a due date before the next monthly close, and a valid balance.");
    const dates = cycleDates(anchor, anchor.next_close);
    if (!(dates.close < dates.due && dates.due < dates.next_close))
      throw unprocessable("Check the closing and due dates. Each payment should fall between consecutive closes.");
  }
  const target = await env.DB.prepare(`SELECT 'card_cycle:' || a.item_id || ':' || a.plaid_account_id AS key,
    i.owner, i.plaid_account FROM accounts a JOIN items i ON i.id=a.item_id
    WHERE ${PLAID_ITEM("i")} AND a.id=? AND a.owner=i.owner AND a.type='credit' AND a.currency='USD'
    AND NOT EXISTS (SELECT 1 FROM card_liabilities c WHERE c.item_id=a.item_id AND c.plaid_account_id=a.plaid_account_id)`)
    .bind(id).first<{ key: string; owner: string; plaid_account: string }>();
  if (!target || !config.users.has(target.owner) || config.accountOwner.get(target.plaid_account) !== target.owner)
    throw new HttpError(404, "Choose a linked USD credit card without automatic statements.");
  if (anchor) {
    await env.DB.prepare(`INSERT INTO app_state(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET
      value=excluded.value,updated_at=excluded.updated_at`).bind(target.key, JSON.stringify(anchor)).run();
  } else {
    await env.DB.prepare("DELETE FROM app_state WHERE key=?").bind(target.key).run();
  }
  return json({cycle: anchor});
}

type Source = BillCard & { cycle_config?: string | null };
const MAX_PAYMENTS = 5000;

/** Compute closes from posted ledger activity, including credits and payments exactly once.
 * Only card-side payment matches reduce the most recently closed statement. */
export async function cycleEstimates(env: Env, cards: Source[], banks: BillBank[], today: string) {
  const plans = cards.flatMap(card => {
    if (!card.cycle_config || card.id !== null || !card.transaction_account_id || card.currency !== "USD") return [];
    let anchor: Anchor | null;
    try { anchor = anchorOf(JSON.parse(card.cycle_config)); } catch { return []; }
    if (!anchor || anchor.close > today) return [];
    return [{ id: card.transaction_account_id, card, anchor, dates: cycleDates(anchor,today) }];
  });
  if (!plans.length) return new Map<number, never>();
  const ranges = JSON.stringify(plans.map(({id,anchor,dates}) => ({
    id,from:anchor.close,close:dates.close,fee:anchor.included_fee_cents ?? null,
  })));
  const [sums, candidates] = await env.DB.batch([
    env.DB.prepare(`SELECT t.account_id, sum(CASE WHEN t.date<=r.value->>'$.close' THEN t.amount_cents ELSE 0 END) AS closed,
        sum(t.amount_cents) AS posted,
        count(*) FILTER (WHERE t.amount_cents=r.value->>'$.fee' AND t.date<=date(r.value->>'$.from','+7 days')
          AND (t.category='BANK_FEES' OR upper(' ' || t.name || ' ') GLOB '*[^A-Z]FEE[^A-Z]*')) AS fees,
        count(*) FILTER (WHERE t.currency IS NOT 'USD' OR typeof(t.amount_cents)<>'integer') AS invalid
      FROM json_each(?1) r CROSS JOIN transactions t INDEXED BY idx_txn_account_date
      ON t.account_id=r.value->>'$.id' AND t.date>r.value->>'$.from' AND t.date<=?2
      WHERE t.pending=0 GROUP BY t.account_id`).bind(ranges,today),
    env.DB.prepare(`SELECT t.account_id,t.id,t.amount_cents,t.currency,t.date,t.name,t.merchant_name,
        t.category,t.category_detailed,t.category_confidence,t.pending
      FROM json_each(?1) r CROSS JOIN transactions t INDEXED BY idx_txn_account_date
      ON t.account_id=r.value->>'$.id' AND t.date>r.value->>'$.close' AND t.date<=?2
      WHERE t.amount_cents<0 OR upper(coalesce(t.name,'') || ' ' || coalesce(t.merchant_name,'')) LIKE '%PAY%'
      LIMIT ?3`).bind(ranges,today,MAX_PAYMENTS+1),
  ]);
  const rows = candidates.results as unknown as (PaymentTransaction & {account_id: number})[];
  const aggregates = sums.results as {account_id:number; closed:number; posted:number; invalid:number; fees:number}[];
  return new Map(plans.map(({id,card,anchor,dates}) => {
    const bank = banks.find(b => b.id === card.item_id);
    const coverage = transactionCoverage(card,bank,anchor.close);
    const totals = aggregates.find(r => r.account_id === id);
    // Some fees are on the entered statement but appear on the feed after close.
    // Only remove one exact, explicitly specified match from the first week's activity.
    const fee = anchor.included_fee_cents ?? 0;
    if (fee && totals?.fees !== 1) coverage.reasons.push("Check the included fee. A single matching posted fee was not found within seven days of closing.");
    const closed = anchor.balance_cents + Number(totals?.closed ?? 0) - (dates.close===anchor.close ? 0 : fee);
    const posted = anchor.balance_cents + Number(totals?.posted ?? 0) - fee;
    if (totals?.invalid || !Number.isSafeInteger(closed) || !Number.isSafeInteger(posted))
      coverage.reasons.push("Check the currency and amounts of posted transactions.");
    if (rows.length > MAX_PAYMENTS) coverage.reasons.push("Too many payments to verify. Enter a more recent statement.");
    coverage.complete = !coverage.reasons.length;
    const transactions = rows.filter(t => t.account_id === id);
    const statement = {issue_date: dates.close, balance_cents: dates.close === anchor.close || coverage.complete ? closed : null, currency:"USD"};
    const summary = summarizePayments(statement, null, transactions, coverage, {asOf:today});
    const matches = detectedPayments(statement, null, transactions, today);
    const payments = matches.map(p => ({date:p.date, cents:p.payment_cents, evidence:p.evidence}));
    const ids = new Set(matches.map(p=>p.id));
    const credits = transactions.filter(t=>!t.pending && !ids.has(t.id) && t.currency==="USD" && t.amount_cents<0)
      .reduce((sum,t)=>sum-t.amount_cents,0);
    // Pending entries are never payments in the closed statement calculation.
    const pending = transactions.filter(t=>t.pending && t.amount_cents<0 && t.currency==="USD"
      && (classifyPayment({...t,pending:0}) || (t.category==="LOAN_PAYMENTS" && /^payment$/i.test(t.name?.trim()))))
      .map(t=>({date:t.date,cents:-t.amount_cents}));
    const pendingTotal = pending.reduce((sum,p)=>sum+p.cents,0);
    const current = summary.remaining_cents;
    const difference = current !== null && card.current_balance_cents != null ? posted - card.current_balance_cents : null;
    // Only use a pending payment in the open-cycle projection if the synced balance
    // already reflects it to the cent. A later posting replaces it automatically.
    const reflectsPending = pendingTotal>0 && difference===pendingTotal;
    const adjustment = reflectsPending ? pendingTotal : 0;
    const reserved = current!==null && dates.due>=today ? Math.max(0,current-adjustment) : 0;
    const forecast = current === null ? null : Math.max(0,posted-adjustment-reserved);
    return [id, {anchor, ...dates, summary, payments, pending, other_credit_cents:credits, reflects_pending:reflectsPending,
      forecast_cents:forecast, balance_difference_cents:reflectsPending ? 0 : difference, as_of:today}];
  }));
}
