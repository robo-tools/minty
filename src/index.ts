import type { Env } from "./env";
import { checkAccess } from "./access";
import { ConfigError, loadConfig, type Config } from "./config";
import { HttpError, MAX_BODY_BYTES, bodyTooLarge, json, unprocessable } from "./http";
import { COUNT_ABOVE_ROWS, budgetRefusal, countingDb, isHeavyRead, pruneReadCounts, rateLimited, recordReads } from "./limits";
import * as data from "./routes/data";
import * as abc from "./routes/benefits";
import * as syncReq from "./routes/syncrequest";
import * as link from "./routes/link";
import * as setup from "./routes/status";
import * as liabilities from "./routes/liabilities";
import { saveCycle } from "./card-cycle";
import * as ownBills from "./routes/household-bills";
import * as bills from "./routes/bills";
import * as cardDisplay from "./routes/card-display";
import * as historyVerification from "./routes/history-verification";
import { LIABILITIES_CRON, runLiabilitiesSync } from "./liabilities";
import * as points from "./routes/points";
import * as cfa from "./routes/audit";
import * as inv from "./routes/investments";
import * as egg from "./routes/retirement";
import * as advice from "./routes/advice";
import * as accountNames from "./accounts";
import * as manual from "./routes/manual";
import * as sub from "./routes/sub";
import * as kos from "./routes/kos";
import { runInvestmentSync } from "./investments";
import { refreshIrsLimits } from "./retirement/irs";
import { PlaidError } from "./plaid";
import { CATCH_UP_CRON, checkConnections, runSyncAll } from "./sync";
import { requestAlbum, runImmichSync, thumb, tripPhotos } from "./immich";
import { locateSome } from "./geocode";
import { pollFlights } from "./flights";
import * as files from "./files";
import { rekeyTokens } from "./token-key";
import { refreshTotals, snapshotBalances } from "./audit/totals";
import { isPending, markSwept, syncState } from "./routes/syncrequest";

/** Minty Worker. API paths are listed in wrangler.jsonc assets.run_worker_first; everything
 * else is served straight from public/. /healthz is the only path outside the Access check.
 * Sync runs only from the cron triggers (scheduled below); there is deliberately no HTTP sync endpoint. */

type Handler = (c: {
  env: Env; config: Config; request: Request; url: URL; params: string[]; ctx: ExecutionContext; email: string;
}) => Promise<Response>;

const ROUTES: Array<[method: string, path: RegExp, handler: Handler]> = [
  ["GET", /^\/household-bills$/, ({ env }) => ownBills.calendar(env)],
  ["POST", /^\/household-bills$/, ({ env, config, request }) => ownBills.createBill(env, config, request)],
  ["POST", /^\/household-bills\/known$/, ({ env, request }) => ownBills.knownBills(env, request)],
  ["PUT", /^\/household-bills\/(\d+)$/, ({ env, config, request, params }) => ownBills.updateBill(env, config, request, Number(params[0]))],
  ["POST", /^\/household-bills\/(\d+)\/paid$/, ({ env, request, params }) => ownBills.markBillPaid(env, request, Number(params[0]))],
  ["DELETE", /^\/household-bills\/(\d+)$/, ({ env, params }) => ownBills.deleteBill(env, Number(params[0]))],
  ["GET", /^\/manual-bills$/, ({ env, config, url }) => bills.list(env, config, url)],
  ["POST", /^\/manual-bills$/, ({ env, config, request }) => bills.create(env, config, request)],
  ["POST", /^\/manual-bills\/(\d+)\/paid$/, ({ env, request, params }) => bills.markPaid(env, request, Number(params[0]))],
  ["POST", /^\/manual-bills\/(\d+)\/archive$/, ({ env, params }) => bills.archive(env, Number(params[0]))],
  ["POST", /^\/manual-bills\/(\d+)\/restore$/, ({ env, params }) => bills.restore(env, Number(params[0]))],
  ["GET", /^\/liabilities$/, ({ env, config, url }) => liabilities.overview(env, config, url)],
  ["POST", /^\/liabilities\/cycle$/, ({ env, config, request }) => saveCycle(env, config, request)],
  ["POST", /^\/liabilities\/paid$/, ({ env, request }) => bills.markStatementPaid(env, request)],
  ["GET", /^\/liabilities\/history$/, ({ env, config, url }) => liabilities.history(env, config, url)],
  ["GET", /^\/liabilities\/payments$/, ({ env, config, url }) => liabilities.payments(env, config, url)],
  ["POST", /^\/liabilities\/card-display$/, ({ env, config, request, url }) => cardDisplay.save(env, config, request, url)],
  ["POST", /^\/liabilities\/verify-history$/, ({ env, config, request, url }) => historyVerification.verify(env, config, request, url)],
  ["POST", /^\/link\/liabilities\/availability$/, ({ env, config, request }) => link.statementAvailability(env, config, request)],
  ["POST", /^\/link\/token\/liabilities$/, ({ env, config, request, email }) => link.updateMode(env, config, request, email, "liabilities")],
  ["POST", /^\/link\/liabilities\/complete$/, ({ env, config, request, email }) => liabilities.complete(env, config, request, email)],
  ["GET", /^\/status$/, ({ env, config, email }) => setup.status(env, config, email)],
  ["GET", /^\/users$/, ({ env, config }) => data.users(env, config)],
  ["GET", /^\/items$/, ({ env, config }) => data.items(env, config)],
  ["GET", /^\/health$/, ({ env, config }) => data.health(env, config)],
  ["GET", /^\/accounts$/, ({ env, url }) => data.accounts(env, url)],
  ["GET", /^\/capacity$/, ({ env, config }) => data.capacity(env, config)],
  ["GET", /^\/transactions$/, ({ env, url }) => data.transactions(env, url)],
  ["GET", /^\/tags$/, ({ env }) => data.listTags(env)],
  ["GET", /^\/sync-request$/, ({ env }) => syncReq.getSyncRequest(env)],
  ["POST", /^\/sync-request$/, ({ env, email }) => syncReq.requestSync(env, email)],
  ["GET", /^\/benefits$/, ({ env, url }) => abc.benefits(env, url)],
  ["PUT", /^\/benefits\/cards\/(\d+)$/, ({ env, request, params }) => abc.setCard(env, request, Number(params[0]))],
  ["PUT", /^\/benefits\/marks$/, ({ env, request, email }) => abc.setMark(env, request, email)],
  ["PUT", /^\/benefits\/credits$/, ({ env, request }) => abc.setCreditPeriod(env, request)],
  ["POST", /^\/transactions\/tags$/, ({ env, request }) => data.bulkTags(env, request)],
  ["PUT", /^\/transactions\/([^/]+)\/tags$/, ({ env, request, params }) => {
    if (!/^\d+$/.test(params[0])) throw unprocessable("transaction id must be an integer");
    return data.setTags(env, request, Number(params[0]));
  }],
  ["POST", /^\/link\/token$/, ({ env, config, request, email }) => link.createLinkToken(env, config, request, email)],
  ["POST", /^\/link\/exchange$/, ({ env, config, request, ctx, email }) => link.exchange(env, config, request, ctx, email)],
  ["POST", /^\/link\/cancel$/, ({ env, request, email }) => link.cancel(env, request, email)],
  ["POST", /^\/link\/token\/update$/, ({ env, config, request, email }) => link.updateMode(env, config, request, email)],
  ["GET", /^\/audit$/, ({ env, config, url }) => cfa.audit(env, config, url)],
  ["GET", /^\/audit\/summary$/, ({ env }) => cfa.summary(env)],
  ["GET", /^\/audit\/daily$/, ({ env, config, url }) => cfa.daily(env, config, url)],
  ["GET", /^\/audit\/left-out$/, ({ env, config, url }) => cfa.leftOutView(env, config, url)],
  ["GET", /^\/audit\/transactions$/, ({ env, config, url }) => cfa.categoryTransactions(env, config, url)],
  ["GET", /^\/audit\/exclusions$/, ({ env }) => cfa.exclusions(env)],
  ["PUT", /^\/audit\/exclusions$/, ({ env, request }) => cfa.setExclusion(env, request)],
  ["GET", /^\/audit\/buckets$/, ({ env, url }) => cfa.getBucket(env, url)],
  ["PUT", /^\/audit\/buckets$/, ({ env, request }) => cfa.setBucket(env, request)],
  ["GET", /^\/audit\/advice$/, ({ env, config, url }) => advice.advice(env, config, url)],
  ["PUT", /^\/audit\/checklist$/, ({ env, request }) => advice.setChecklist(env, request)],
  ["GET", /^\/points$/, ({ env, config }) => points.listPoints(env, config)],
  ["POST", /^\/points$/, ({ env, config, request }) => points.createReading(env, config, request)],
  ["POST", /^\/points\/known$/, ({ env, request }) => points.knownPoints(env, request)],
  ["PUT", /^\/points\/(\d+)$/, ({ env, config, request, params }) => points.updateReading(env, config, request, Number(params[0]))],
  ["DELETE", /^\/points\/(\d+)$/, ({ env, params }) => points.deleteReading(env, Number(params[0]))],
  ["POST", /^\/link\/token\/investments$/, ({ env, config, request, email }) => link.updateMode(env, config, request, email, "investments")],
  ["POST", /^\/link\/investments\/complete$/, ({ env, config, request, email }) => inv.completeInvestments(env, config, request, email)],
  ["GET", /^\/retirement$/, ({ env, config, url }) => egg.retirement(env, config, url)],
  ["PUT", /^\/retirement\/profile$/, ({ env, config, request }) => egg.setProfile(env, config, request)],
  ["GET", /^\/investments$/, ({ env }) => inv.investmentBanks(env)],
  ["POST", /^\/investments\/off$/, ({ env, request }) => inv.investmentsOff(env, request)],
  ["PUT", /^\/accounts\/(\d+)\/name$/, ({ env, request, params }) => accountNames.renameAccount(env, request, Number(params[0]))],
  // Kos, trips (docs/trips.md; the app is public/kos/)
  ["GET", /^\/trips$/, ({ env }) => kos.listTrips(env)],
  ["GET", /^\/trips\/list$/, ({ env }) => kos.tripList(env)],   // the trips alone, for the dashboard (§41)
  ["POST", /^\/trips$/, ({ env, config, request }) => kos.saveTrip(env, config, request)],
  ["PUT", /^\/trips\/(\d+)$/, ({ env, config, request, params }) => kos.saveTrip(env, config, request, Number(params[0]))],
  ["DELETE", /^\/trips\/(\d+)$/, ({ env, params }) => kos.deleteTrip(env, Number(params[0]))],
  ["POST", /^\/trips\/items$/, ({ env, request }) => kos.saveItem(env, request)],
  ["PUT", /^\/trips\/items\/(\d+)$/, ({ env, request, params }) => kos.saveItem(env, request, Number(params[0]))],
  ["DELETE", /^\/trips\/items\/(\d+)$/, ({ env, params, url }) => kos.deleteItem(env, Number(params[0]), url)],
  ["POST", /^\/trips\/read-email$/, ({ env, request }) => kos.readEmail(env, request)],
  ["POST", /^\/trips\/flight-lookup$/, ({ env, request }) => kos.flightLookup(env, request)],
  // files attached to a booking (docs/trips.md §38), in R2
  ["POST", /^\/trips\/items\/(\d+)\/files$/, ({ env, request, params, url }) => files.addFile(env, request, Number(params[0]), url)],
  ["GET", /^\/trips\/files\/(\d+)$/, ({ env, params }) => files.getFile(env, Number(params[0]))],
  ["DELETE", /^\/trips\/files\/(\d+)$/, ({ env, params }) => files.deleteFile(env, Number(params[0]))],
  ["GET", /^\/trips\/(\d+)\/suggestions$/, ({ env, params }) => kos.suggestions(env, Number(params[0]))],
  ["POST", /^\/trips\/(\d+)\/transactions$/, ({ env, request, params }) => kos.linkTransactions(env, request, Number(params[0]))],
  ["GET", /^\/trips\/(\d+)\/journal$/, ({ env, params }) => kos.journal(env, Number(params[0]))],
  ["POST", /^\/trips\/place-link$/, ({ request }) => kos.resolvePlaceLink(request)],
  ["PUT", /^\/trips\/(\d+)\/journal$/, ({ env, request, params }) => kos.saveJournal(env, request, Number(params[0]))],
  ["GET", /^\/trips\/(\d+)\/photos$/, ({ env, params }) => tripPhotos(env, Number(params[0]))],
  ["POST", /^\/trips\/(\d+)\/photos$/, ({ env, params }) => requestAlbum(env, Number(params[0]))],
  ["GET", /^\/trips\/(\d+)\/photos\/([0-9a-fA-F-]{36})$/, ({ env, params }) => thumb(env, Number(params[0]), params[1])],
  // SUB, sign-up bonuses (docs/sub.md)
  ["GET", /^\/sub$/, ({ env, url }) => sub.list(env, url)],
  ["POST", /^\/sub\/offers$/, ({ env, config, request }) => sub.saveOffer(env, config, request)],
  ["PUT", /^\/sub\/offers\/(\d+)$/, ({ env, config, request, params }) => sub.saveOffer(env, config, request, Number(params[0]))],
  ["DELETE", /^\/sub\/offers\/(\d+)$/, ({ env, params }) => sub.deleteOffer(env, Number(params[0]))],
  ["POST", /^\/sub\/requirements$/, ({ env, request }) => sub.saveRequirement(env, request)],
  ["PUT", /^\/sub\/requirements\/(\d+)$/, ({ env, request, params }) => sub.saveRequirement(env, request, Number(params[0]))],
  ["DELETE", /^\/sub\/requirements\/(\d+)$/, ({ env, params }) => sub.deleteChild(env, "sub_requirements", Number(params[0]))],
  ["POST", /^\/sub\/payouts$/, ({ env, request }) => sub.savePayout(env, request)],
  ["PUT", /^\/sub\/payouts\/(\d+)$/, ({ env, request, params }) => sub.savePayout(env, request, Number(params[0]))],
  ["DELETE", /^\/sub\/payouts\/(\d+)$/, ({ env, params }) => sub.deleteChild(env, "sub_payouts", Number(params[0]))],
  // Manual accounts, holders and a beneficiary (docs/accounts.md)
  ["POST", /^\/accounts\/manual$/, ({ env, config, request }) => manual.create(env, config, request)],
  ["PUT", /^\/accounts\/(\d+)\/manual$/, ({ env, config, request, params }) => manual.update(env, config, request, Number(params[0]))],
  ["DELETE", /^\/accounts\/(\d+)\/manual$/, ({ env, params }) => manual.remove(env, Number(params[0]))],
  ["PUT", /^\/accounts\/(\d+)\/holders$/, ({ env, config, request, params }) => manual.setHolders(env, config, request, Number(params[0]))],
  ["PUT", /^\/accounts\/(\d+)\/view$/, ({ env, request, params }) => inv.setAccountView(env, request, Number(params[0]))],
  ["POST", /^\/link\/reconnected$/, ({ env, config, request }) => link.reconnected(env, config, request)],
];

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/healthz") return json({ ok: true });

    // Not an API route: a static file (or its 404). Those are the pages in public/
    // and carry no data; Access still guards the hostname at the edge.
    const matches = ROUTES.map(([m, re, h]) => [m, url.pathname.match(re), h] as const).filter(([, m]) => m);
    if (!matches.length) return env.ASSETS.fetch(request);

    // Cloudflare Access adds the sign-in header to any request that carries the Access cookie,
    // including ones another site starts in the signed-in browser. Refuse state-changing requests
    // that didn't come from this origin (browsers always send Origin, and Sec-Fetch-Site, on
    // cross-site POST/PUT).
    if (request.method !== "GET" && request.method !== "HEAD") {
      const origin = request.headers.get("origin");
      if ((origin && origin !== url.origin) || request.headers.get("sec-fetch-site") === "cross-site") {
        return json({ detail: "cross-site request refused" }, 403);
      }
    }

    const auth = await checkAccess(request, env);
    if (!auth.ok) return json({ detail: auth.detail }, 403);

    // Before any D1 or Plaid work (src/limits.ts).
    if (await rateLimited(env, auth.email, request.method, url)) {
      return json({ detail: "Too many requests. Wait a minute and try again." }, 429, { "retry-after": "60" });
    }
    // Bodies are small JSON (16 KiB), except an email file sent to Kos's reader (2 MB) and a file attached to a
    // booking (10 MB), those routes only.
    const isFile = request.method === "POST" && /^\/trips\/items\/\d+\/files$/.test(url.pathname);
    const bodyLimit = request.method === "POST" && url.pathname === "/trips/read-email" ? kos.MAX_EMAIL_BYTES : isFile ? files.MAX_FILE_BYTES : MAX_BODY_BYTES;
    if (Number(request.headers.get("content-length")) > bodyLimit) {
      if (isFile) return json({ detail: "a file can be at most 10 MB" }, 413);
      if (bodyLimit !== MAX_BODY_BYTES) return json({ detail: "email file too large (at most 2 MB)" }, 413);
      const e = bodyTooLarge();
      return json({ detail: e.detail }, e.status);
    }

    const hit = matches.find(([m]) => m === request.method);
    if (!hit) return json({ detail: "method not allowed" }, 405);

    // Every statement the handler runs is counted; a request that read a lot adds to the day's total.
    const counted = countingDb(env.DB);
    try {
      const config = loadConfig(env);
      if (isHeavyRead(request.method, url)) {
        const refusal = await budgetRefusal(env);
        if (refusal) return json({ detail: refusal }, 429);
      }
      return await hit[2]({ env: { ...env, DB: counted.db }, config, request, url, params: hit[1]!.slice(1), ctx, email: auth.email });
    } catch (e) {
      if (e instanceof HttpError) return json({ detail: e.detail }, e.status);
      if (e instanceof ConfigError) return json({ detail: e.message }, 500);
      if (e instanceof PlaidError) {
        console.error(`plaid error ${e.errorCode} (request ${e.requestId ?? "?"})`);
        return json({ detail: `Plaid error: ${e.errorCode}` }, 502);
      }
      console.error("unhandled error", e instanceof Error ? e.message : e);   // never log request bodies
      return json({ detail: "internal error" }, 500);
    } finally {
      const rows = counted.rows();
      if (rows > COUNT_ABOVE_ROWS) {
        ctx.waitUntil(recordReads(env.DB, rows).catch((e) => console.error("counting reads failed:", e instanceof Error ? e.message : e)));
      }
    }
  },

  async scheduled(controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    if (controller.cron === LIABILITIES_CRON) {
      await runLiabilitiesSync(env);
      return;
    }
    // The 10-minute catch-up continues unfinished downloads, unless someone asked for a sync from
    // the dashboard: then it sweeps every bank, like the hourly run. Sync only ever runs here.
    const catchUp = controller.cron === CATCH_UP_CRON;
    const requested = catchUp && isPending(await syncState(env).catch(() => ({ requested_at: null, last_sweep_at: null })));
    const updatesOnly = catchUp && !requested;
    const results = await runSyncAll(env, undefined, { updatesOnly });
    if (!updatesOnly) await markSwept(env).catch((e) => console.error("marking the sweep failed:", e instanceof Error ? e.message : e));
    if (!updatesOnly || Object.keys(results).length) {          // quiet when nothing is downloading
      console.log(requested ? "requested sync complete" : updatesOnly ? "catch-up sync complete" : "scheduled sync complete", JSON.stringify(results));   // item id -> result; no data
    }
    if (updatesOnly && !Object.keys(results).length) {
      // One bank's investments (EGG), if one is due: holdings and a page of its transactions.
      const invested = await runInvestmentSync(env).catch((e) => {
        console.error("investments failed:", e instanceof Error ? e.message : e);
        return {};
      });
      if (Object.keys(invested).length) console.log("investments", JSON.stringify(invested));   // item id -> status
      // The IRS contribution limits (EGG): asked only while a year isn't settled, at most once a week.
      const irs = await refreshIrsLimits(env).catch((e) => ({ failed: e instanceof Error ? e.message : String(e) }));
      if (Object.keys(irs).length) console.log("irs limits", JSON.stringify(irs));
      // A correction made on the audit shows within minutes, not at the next hourly run.
      const totals = await refreshTotals(env).catch((e) => {
        console.error("monthly totals failed:", e instanceof Error ? e.message : e);
        return null;
      });
      if (totals?.from) console.log("monthly totals", JSON.stringify(totals));
      // Kos: live status for the flight legs that are due, when FLIGHT_STATUS_KEY is set (docs/trips.md §32)
      const flights = await pollFlights(env).catch((e) => ({ failed: e instanceof Error ? e.message : String(e) }));
      if (Object.keys(flights).length) console.log("flight status", JSON.stringify(flights));   // leg id -> state; no times or gates
      // Kos: a few bookings' exact places from LocationIQ, when its key is set (docs/trips.md §31)
      const places = await locateSome(env).catch((e) => ({ failed: e instanceof Error ? e.message : String(e) }));
      if (Object.keys(places).length) console.log("places", JSON.stringify(places));   // booking id -> found / not found / unavailable
      // Kos K2, last (so it never costs the steps above): one trip's Immich album, if one is due
      // (docs/trips.md §25). Nothing at all when Immich isn't set up.
      const photos = await runImmichSync(env).catch((e) => ({ failed: e instanceof Error ? e.message : String(e) }));
      if (Object.keys(photos).length) console.log("immich", JSON.stringify(photos));   // trip id -> what happened; no photo data
    }
    if (!catchUp) {
      // After sync, so a failed check never costs a sync; each bank about once a day.
      const checked = await checkConnections(env).catch((e) => {
        console.error("connection check failed:", e instanceof Error ? e.message : e);
        return {};
      });
      if (Object.keys(checked).length) console.log("connection check", JSON.stringify(checked));   // item id -> Plaid code or null
      // Kos: a trip that has ended gets its journal marked ready (docs/trips.md §20).
      const journals = await kos.markJournalsReady(env).catch((e) => { console.error("journals failed:", e instanceof Error ? e.message : e); return 0; });
      if (journals) console.log("journals ready", journals);
      // Kos: attachments 30 days (ATTACHMENTS_KEEP_DAYS) after their trip ends, from R2 (docs/trips.md §38)
      const gone = await files.cleanupFiles(env).catch((e) => { console.error("attachment clean-up failed:", e instanceof Error ? e.message : e); return 0; });
      if (gone) console.log("attachments removed", gone);
      // The cron reads what it needs whatever the day's read budget says; it only tidies the counters.
      await pruneReadCounts(env.DB).catch((e) => console.error("pruning read counts failed:", e instanceof Error ? e.message : e));
      await link.pruneLinkSessions(env.DB).catch((e) => console.error("pruning Link sessions failed:", e instanceof Error ? e.message : e));
      // While TOKEN_ENC_KEY is being changed: tokens still on the old key, saved under the new one
      // (banks that synced above already were). Reads nothing when TOKEN_ENC_KEY_PREVIOUS isn't set.
      const keys = await rekeyTokens(env).catch((e) => {
        console.error("re-keying tokens failed:", e instanceof Error ? e.message : e);
        return null;
      });
      if (keys && (keys.rekeyed || keys.previous || keys.neither)) console.log("token key", JSON.stringify(keys));   // counts only
      // CFA (docs/cfa.md): today's balances, and the monthly totals where something changed. After
      // sync, so they include this run's transactions; all SQL, so it costs the Worker no CPU to speak of.
      await snapshotBalances(env).catch((e) => console.error("balance snapshots failed:", e instanceof Error ? e.message : e));
      const totals = await refreshTotals(env).catch((e) => {
        console.error("monthly totals failed:", e instanceof Error ? e.message : e);
        return null;
      });
      if (totals?.from) console.log("monthly totals", JSON.stringify(totals));
    }
  },
} satisfies ExportedHandler<Env>;
