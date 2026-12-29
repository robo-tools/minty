import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import type { Env } from "../src/env";
import { loadConfig } from "../src/config";
import { cycleDates, cycleEstimates } from "../src/card-cycle";
import { billBanks, CARDS_SQL, type BillCard } from "../src/bills-overview";
import { attentionItems, paymentDueSummaries, paymentOverview, upcomingCalendar, usdScope } from "../public/bills-format.js";
import { getJson, loadFixture } from "./helpers";

const E=env as unknown as Env;
const anchor={close:"2025-12-05",due:"2025-12-27",next_close:"2026-01-05",balance_cents:49605};
const path="/liabilities/cycle";
const save=(cycle:unknown=anchor,id=10,extra={})=>getJson(path,{method:"POST",body:JSON.stringify({transaction_account_id:id,cycle}),...extra});
const getCard=async()=> (await getJson("/liabilities")).body.cards.find((c:any)=>c.transaction_account_id===10);

beforeEach(async()=>{
  await loadFixture();
  await E.DB.batch([
    E.DB.prepare("DELETE FROM app_state WHERE key LIKE 'card_cycle:%'"),
    E.DB.prepare("DELETE FROM transactions"),
    E.DB.prepare(`UPDATE items SET status='good',txn_cursor='done',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
      transactions_update_status='HISTORICAL_UPDATE_COMPLETE',transactions_history_start_date='2025-01-01'`),
  ]);
});

async function read(today:string) {
  const banks=await billBanks(E,loadConfig(E),null);
  const {results}=await E.DB.prepare(CARDS_SQL).all<BillCard>();
  const cycles=await cycleEstimates(E,results,banks,today);
  return {cards:results.map(c=>({...c,cycle:cycles.get(c.transaction_account_id!)})),banks,cycle:cycles.get(10)!};
}
async function txn(date:string,cents:number,name:string,pending=0,currency="USD",id=10) {
  await E.DB.prepare(`INSERT INTO transactions(owner,account_id,plaid_txn_id,date,amount_cents,name,pending,currency)
    VALUES('me',?,lower(hex(randomblob(16))),?,?,?,?,?)`).bind(id,date,cents,name,pending,currency).run();
}

describe("card cycle settings",()=>{
  it("saves only a private anchor, respects owner filtering and lets the user correct or remove it",async()=>{
    expect((await save()).body).toEqual({cycle:anchor});
    const card=await getCard();
    expect(card).toMatchObject({id:null,statement_access:false,statement_id:null,cycle:{anchor}});
    expect(JSON.stringify(card)).not.toMatch(/acct-10|cycle_config|plaid_account|access_token/);
    expect((await getJson("/liabilities?owner=spouse")).body.cards).toEqual([]);
    for (const table of ["manual_bills","card_statements","liability_sync","card_liabilities"])
      expect(await E.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first("n")).toBe(0);
    await save({...anchor,balance_cents:0});
    expect((await getCard()).cycle.anchor.balance_cents).toBe(0);
    expect((await save(null)).status).toBe(200);
    expect((await getCard()).cycle).toBeUndefined();
  });
  it("requires Access, same-origin requests and a linked USD credit card",async()=>{
    expect((await save(anchor,10,{token:null})).status).toBe(403);
    expect((await save(anchor,10,{headers:{origin:"https://other.test"}})).status).toBe(403);
    for(const id of [11,20,99]) expect((await save(anchor,id)).status).toBe(404);
    await E.DB.prepare("UPDATE accounts SET currency='CAD' WHERE id=10").run();
    expect((await save()).status).toBe(404);
  });
  it("gives bank statements precedence if automatic coverage becomes available",async()=>{
    await save();
    await E.DB.prepare(`INSERT INTO card_liabilities(item_id,plaid_account_id,name,currency,observed_at)
      VALUES(1,'acct-10','Card','USD','2025-10-18')`).run();
    expect((await getCard()).cycle).toBeUndefined();
    expect((await save()).status).toBe(404);
  });
  it.each([{close:"2025-11-31"},{close:"2099-11-30"},{due:anchor.close},{due:anchor.next_close},
    {next_close:"2026-02-05"},{balance_cents:-1},{balance_cents:0.1},{balance_cents:"200"},
    {included_fee_cents:50000},{included_fee_cents:-100}])("validates the schedule and cents %o",async change=>{
    expect((await save({...anchor,...change})).status).toBe(422);
  });
  it("keeps the monthly day across leap February and year boundaries",()=>{
    const a={close:"2023-12-31",due:"2024-01-21",next_close:"2024-01-31",balance_cents:100};
    expect(cycleDates(a,"2024-02-29")).toMatchObject({close:"2024-02-29",next_close:"2024-03-31",due:"2024-03-21",next_due:"2024-04-21"});
    expect(cycleDates(anchor,"2025-12-30")).toMatchObject({next_close:"2026-01-05",next_due:"2026-01-27"});
  });
});

describe("posted balance and payment estimates",()=>{
  beforeEach(async()=>{
    await save();
    await txn(anchor.close,10000,"Fee already included");
    await txn("2025-12-08",18000,"Purchase");
    await txn("2025-12-09",-2500,"Refund");
    await txn("2025-12-10",-49605,"Online payment");
    await txn("2025-12-11",3000,"Pending purchase",1);
    await txn("2025-12-12",49605,"Outbound payment",0,"USD",11);
    await txn(anchor.next_close,300,"Purchase on closing day");
    await txn("2026-01-06",-1200,"Payment received");
  });
  it("shows the next due date before close and counts only posted amounts once",async()=>{
    const {cards,banks,cycle}=await read("2025-12-29");
    expect(cycle.summary).toMatchObject({remaining_cents:0,detected_payment_cents:49605,payment_count:1});
    expect(cycle.forecast_cents).toBe(15500);
    const now=new Date(2025,11,29,12);
    const scope=usdScope(cards,[],banks);
    const list=paymentOverview(scope.outlookCards,[],banks,30,now);
    expect(list.past).toMatchObject([{date:anchor.due,amount:0}]);
    expect(list.upcoming).toMatchObject([{date:"2026-01-27",forecast:true,amount:15500}]);
    expect(paymentDueSummaries(cards,[],banks,now)).toMatchObject([{amount_cents:0},{amount_cents:15500,cycle_count:1,minimum_cents:null}]);
    expect(upcomingCalendar(cards,[],banks,30,now).days.flatMap((d:any)=>d.events)).toMatchObject([
      {kind:"statement",estimated:true,date:anchor.next_close},{kind:"card",date:"2026-01-27",estimated:true}]);
    expect(attentionItems(cards,[],banks,now)).toMatchObject([{detail:"Review likely payment matches.",target:"cardsTitle"}]);
  });
  it("rolls over at close and observes only subsequent payments, recomputing corrections",async()=>{
    const {cycle}=await read("2026-01-07");
    expect(cycle.summary).toMatchObject({statement_balance_cents:15800,detected_payment_cents:1200,remaining_cents:14600});
    expect(cycle.forecast_cents).toBe(0);
    await E.DB.prepare("UPDATE transactions SET amount_cents=17000 WHERE name='Purchase'").run();
    expect((await read("2026-01-07")).cycle.summary.remaining_cents).toBe(13600);
  });
  it("counts a fee posted after closing once and separates pending payments from posted ones",async()=>{
    await save({...anchor,included_fee_cents:2500});
    await txn("2025-12-06",2500,"Annual fee");
    await txn("2025-12-22",-8000,"Online payment",1);
    await E.DB.prepare("UPDATE accounts SET balance_current_cents=7500 WHERE id=10").run();
    const {cycle,cards,banks}=await read("2025-12-29");
    expect(cycle).toMatchObject({other_credit_cents:2500,forecast_cents:7500,reflects_pending:true,balance_difference_cents:0,
      summary:{detected_payment_cents:49605,statement_balance_cents:49605,remaining_cents:0}});
    expect(paymentDueSummaries(cards,[],banks,new Date(2025,11,29,12))[1]).toMatchObject({amount_cents:7500,includes_pending:true});
    await E.DB.prepare("UPDATE transactions SET pending=0 WHERE amount_cents=-8000").run();
    expect((await read("2025-12-29")).cycle).toMatchObject({forecast_cents:7500,reflects_pending:false,summary:{detected_payment_cents:57605}});
    expect((await read("2026-01-06")).cycle.summary.statement_balance_cents).toBe(7800);
  });
  it("avoids subtracting a pending amount twice before the due date",async()=>{
    await E.DB.prepare("UPDATE transactions SET pending=1,name='Payment',category='LOAN_PAYMENTS' WHERE amount_cents=-49605").run();
    await E.DB.prepare("UPDATE accounts SET balance_current_cents=15500 WHERE id=10").run();
    expect((await read("2025-12-21")).cycle).toMatchObject({forecast_cents:15500,reflects_pending:true,
      summary:{detected_payment_cents:0,remaining_cents:49605}});
  });
  it("withholds totals for ambiguous or missing fee matches",async()=>{
    await save({...anchor,included_fee_cents:2500});
    await txn("2025-12-14",2500,"Unrelated fee");
    await txn("2025-12-07",2500,"Coffee shop");
    expect((await read("2025-12-29")).cycle.forecast_cents).toBeNull();
    await txn("2025-12-06",2500,"Annual fee");
    await txn("2025-12-08",2500,"Another fee");
    expect((await read("2025-12-29")).cycle.forecast_cents).toBeNull();
  });
  it("does not include an outstanding amount twice when two dates fall in a month",async()=>{
    await E.DB.prepare("DELETE FROM transactions WHERE name='Online payment'").run();
    const {cycle}=await read("2025-12-27");
    expect(cycle.summary.remaining_cents).toBe(anchor.balance_cents);
    expect(cycle.forecast_cents).toBe(15500);
    expect((await read("2025-12-28")).cycle.forecast_cents).toBe(15500+anchor.balance_cents);
  });
  it("withholds totals but keeps dates for incomplete history, unknown currency and payment returns",async()=>{
    await txn("2025-12-11",49605,"Payment returned");
    expect((await read("2025-12-30")).cycle.summary.remaining_cents).toBeNull();
    await E.DB.prepare("DELETE FROM transactions WHERE name='Payment returned'").run();
    await txn("2025-12-12",100,"Purchase",0,"CAD");
    expect((await read("2025-12-30")).cycle.forecast_cents).toBeNull();
    await E.DB.prepare("DELETE FROM transactions WHERE currency='CAD'").run();
    await E.DB.prepare("UPDATE items SET transactions_history_start_date='2025-12-20'").run();
    const {cycle,cards,banks}=await read("2025-12-30");
    expect(cycle.summary.remaining_cents).toBeNull();
    expect(paymentDueSummaries(cards,[],banks,new Date(2025,11,30,12))[1]).toMatchObject({amount_cents:null,excluded:1,card_count:1});
  });
});
