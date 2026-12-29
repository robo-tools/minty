# Minty status and to-do

Handoff notes for continuing on another machine. Last updated 2026-12-07.
This file is public, so it holds no household specifics: no addresses, Access team or AUD,
emails, bank or card names, counts or dates from the owner's data. Those are in the owner's
Cloudflare dashboard and, for notes, in `docs/private/STATUS.md` (a private repo checked out
there, gitignored here). If that folder exists, read it too.

## Fork integration status

This fork retains its expanded Bills page and has integrated independent upstream features
through `0787a71`. Applied migrations 0001–0014 are unchanged. The upgrade adds 0015–0035.
The dashboard menu links to Bills and to the separate Invoices dialog for PDFs and Kos.
See [upstream-integration.md](upstream-integration.md). The historical upstream notes below
describe the author’s rollout and may differ from this fork.

## Where things stand

- **Code:** Minty is Cloudflare-only (a Worker plus D1, on free plans); everything through #181 is
  on `main`. CI (vitest in workerd + typecheck) runs on every PR, and Workers Builds deploys
  `main`. **Tests: 867** (2026-12-07, df29d12). Migrations 0001–0035.
  - Plans and decisions: [serverless-plan.md](serverless-plan.md) §8 (the platform),
    [security-plan.md](security-plan.md), [agent-plan.md](agent-plan.md) (the finance agent and MCP).
  - Features: [abc.md](abc.md) (card credits), [bills.md](bills.md), [cfa.md](cfa.md) (the audit,
    and EGG), [bam.md](bam.md) (miles and points), [accounts.md](accounts.md), [sub.md](sub.md)
    (sign-up bonuses), [trips.md](trips.md) (Kos), [demo.md](demo.md) (the live demo).
- **Licence:** PolyForm Strict 1.0.0 since #39 (source-available: use unmodified, noncommercial;
  no changes or redistribution). Copies taken before #39 keep MIT. The old Python/Docker app is
  the `tailscale-selfhosted` branch and the `python-app-final` tag, both moved to PolyForm Strict
  on 2026-10-13. Untested, and linked from GET-STARTED for people with a home server.
- **The owner's household deployment:** imported from `rg-code/minty` with Workers Builds
  (deploy command `npm run deploy`), Access enabled, Setup checks all ✓, on Plaid production.
  Preview URLs are off (dashboard, and `"preview_urls": false`); the production branch is `main`.
  Details and history: `docs/private/STATUS.md`.
  - Lesson from setup: Access's policy (who can sign in) and the Worker's `ALLOWED_LOGINS`
    (who the Worker accepts) are separate lists; a login must be on both.
  - **`TOKEN_ENC_KEY`** is kept in a password manager. Losing it means re-linking every bank.
  - **D1 rows read:** the free daily quota ran out once, because ABC read hundreds of thousands
    of rows a request. Fixed in #32 with indexes and a per-route read budget
    (`test/reads.test.ts`).
- **For friends:**
  - **Landing page:** https://minty.milesmaximizer.com. Its code is in its own private repo,
    which rebuilds the live demo and **Kos on its own** (at `/kos/`) from this one, so both follow
    `main` only once it's rebuilt and published.
  - **On the landing page:** **Get started** opens [GET-STARTED.md](../GET-STARTED.md) in a side
    panel, and **Try the live demo** runs the demo in another; fork and clone links (no ZIP, since a
    ZIP copy never updates); a **Support Minty** menu; Share, Support and Contact me cards (Contact
    me emails the owner without showing an address); GoatCounter counts visits and clicks.
  - **Forks:** they update themselves every Monday (#41), after the one-time "enable workflows"
    click in each fork. Security step 6 changes this to signed release tags.

## Done since the last refresh (2026-10-15 to 12-07)

Each line is a group of PRs; their write-ups are in the docs named.

- **Security:** step 4 done: browser headers and the Content-Security-Policy, report-only in #61 and
  enforced in #68 (no inline scripts anywhere). Step 5a (#71): `TOKEN_ENC_KEY` can be changed without
  linking banks again (`TOKEN_ENC_KEY_PREVIOUS`). The bouncing coin (#59) was reverted (#62); the coin
  spins while a sync request is pending.
- **Bills** ([bills.md](bills.md), #64–#67, #84, #91): card statements from Plaid Liabilities (due date,
  paid or not, history), a calendar, your own bills by hand or read from PDFs on the device, a
  remembered bills folder, marking paid by hand. **By email** (#139, #140): forward to `+bills`, and Kos
  reads it on the device and adds it to Bills.
- **CFA and EGG** ([cfa.md](cfa.md), #75–#80, #114): C1–C3 (buckets and monthly totals kept by the cron,
  the audit popup, "What to do" rules and the printable audit) and E1–E2 (retirement accounts from Plaid
  Investments, islanded from the dashboard, and the EGG view), with the IRS limits fetched once a year.
  **Left out** (#92, #93, #95): a tag, bank or account can be left out of the numbers.
- **BAM** ([bam.md](bam.md), #73, #74, #142): balances typed in or read from statement PDFs, expiry rules,
  "likely earned by" cards, and Kos's award bookings as pending changes.
- **Dashboard** (#85–#90, #94, #96–#108, #111): rename any account; Select and tag many at once; swipe
  actions and day totals; a compact phone header; spending cards with charts, a donut and pill
  navigation; filter by Plaid category; Select Summary (refunds matched, breakdowns, card members); a
  refused sign-in says why.
- **Set-up without a terminal** (#81, #83): Add user and Setup checks take Plaid keys by copy and paste
  and make the encryption key on the device; how to choose the Access session length. The Connect page's
  lists follow the person picked (#82).
- **Manual accounts and an Accounts view** ([accounts.md](accounts.md), #116), with holders and a
  beneficiary on any account; **SUB, sign-up bonuses** ([sub.md](sub.md), #117).
- **Kos, trips** ([trips.md](trips.md), #118–#181; was JET until 2026-11-20): the app at `/kos/` and on its
  own in the browser; Gmail pull through the person's own Apps Script, each trip's own address, and Share
  to Kos on Android; a reader rebuilt on general rules (forwards, attached PDFs, connections, red-eyes, car
  rentals, sanity checks on every booking); trips pooled from waiting bookings; the journal (K1) and each
  trip's Immich album (K2); share links; exact places from LocationIQ; live flight status and Look up from
  FlightAware (T6c); attachments in R2 (#177); a map that loads despite a failed tile (#178). On 2026-12-07:
  - **Flights kept current** (§40, #179): each leg gets its share of the day's FlightAware calls (runway
    times count; migration 0035), an open Kos reloads flights while one is near, the first screen's flights
    are a deck to swipe through, and a long trip name no longer goes under the cover's buttons.
  - **Trips as labels on the dashboard** (§41, #180): each transaction shows the trips it's in, the Tags
    menu filters by trips, and Select adds transactions to a trip (or a new one) or takes them out.
  - **Gmail's changes applied by themselves** (§42, #181): a rebooking (a connection made direct, new
    times) updates the legs Kos has, from the first screen's quiet check every 30 minutes, with Undo.

## To do, in order

1. **Follow-ups from 2026-12-07** (the owner):
   - **Rebuild and publish the landing page**, so the live demo and Kos on its own get #179–#181.
   - **Confirm why a day's second flight lost its live status:** on **D1 → minty → Console**, read-only:

         SELECT id, substr(start_at,1,16) AS leaves, json_extract(flight_status,'$.state') AS state,
           json_extract(flight_status,'$.dep.act') AS dep_act, status_checked_at, status_next_at,
           (SELECT value FROM app_state WHERE key = 'flight_calls:' || substr(trip_items.status_checked_at,1,10)) AS calls_that_day
         FROM trip_items WHERE kind = 'flight' AND start_at >= date('now','-30 days') ORDER BY start_at;

     `calls_that_day` at the cap: the call budget, fixed in §40. Well under it, with the second leg's
     checks stopping early: the cron skipped its flight checks on busy runs, which §40 doesn't fix.
   - **A trip changed before #181** keeps its old legs: delete them by hand once. An email already
     read isn't read again by the quiet check.
2. **Security plan, step 5** ([security-plan.md](security-plan.md) §3–§4): 5b disconnect a bank, 5c Plaid
   token rotation (5a done). Then step 6, signed release tags for forks.
3. **MCP: decided 2026-11-06, plan waiting for the owner** ([agent-plan.md](agent-plan.md) §12,
   [security-plan.md](security-plan.md) §5). A remote MCP Worker on the owner's deployment only, in a
   private repo, with reading and tagging for claude.ai, Claude Desktop and Claude Code. **Nothing is
   built.**
   - **Next: M0** (✋ the owner): approve the plan and security-plan §5; create the private repo; a KV
     namespace, an Access for SaaS (OIDC) application and the Worker's secrets; a Workers Builds project
     with previews off; client registration on or off; the new CLAUDE.md rules; relabel or remove the
     demo's "AI connector, coming soon" button (forks won't get it).
   - Then M1 (the tool layer, here), M2 (the MCP Worker, read-only), M3 (tagging), M4 (bills, ABC, BAM,
     EGG). Kos's trip tools (agent-plan §13) are designed and set aside.
4. **Notifications on phones: proposed 2026-12-07, decisions pending, not written up yet.** Web Push to
   the installed apps (Minty and Kos; Android's Chrome and iPhone home-screen apps), sent by the cron,
   with no app store: N1 keys and opt-in per device (a new migration), N2 the sender, N3 flight alerts
   (delay, gate, departed, landed with belt, cancelled, diverted, a check-in reminder), N4 Minty alerts (a
   bank to reconnect, a bill due and unpaid), N5 actions and quiet hours, N6 an optional wrapper app for the
   owner's own deployment. ✋ The owner decides: which events in v1; every device or only a trip's
   travellers; quiet hours; a security-plan entry for the Worker's calls to the push services. Kos on its
   own has no server, so no push.
5. **Quick checks on the live deployment** (the owner, in the dashboard):
   - **CPU:** **Worker → Metrics** for "Exceeded CPU", especially `/benefits` and the catch-up runs.
   - **D1 rows read:** **D1 → minty → Metrics** after a day of normal use. The budget is 5,000,000 a day.
   - Household-specific checks: `docs/private/STATUS.md`.
6. **ABC coverage.** Cards ABC doesn't know show as untracked; add the ones the household holds to
   `src/benefits/catalog.ts`, with sources and `CHECKED`. Re-check the existing benefits when issuers
   change them; the last check was 2026-10-12.
7. **CFA and EGG:** the owner checks E1 on Plaid Sandbox. The rules' thresholds want a look each year
   (`CHECKED` in `src/audit/rules.ts`).
8. **BAM:** more programs' statement layouts, modelled on real PDFs (tests use made-up text).
9. **Kos:** the rest of T0 (`scripts/kos-t0/README.md`). Set aside (designed 2026-11-23, not built): price
   watching for flights and hotels (trips §37). K2's photos are live once Immich is reachable from Cloudflare
   (a Tunnel) and `IMMICH_URL` / `IMMICH_API_KEY` are set.
10. **The in-app finance agent ("Ask Minty" for forks).** Its to-do is §11 of
    [agent-plan.md](agent-plan.md); it waits behind MCP (the owner's Ask Minty is Claude, through MCP).
    When picked up: **A0** (§8.1), which needs the owner's go-ahead plus an OpenRouter key (training off)
    and a Workers AI token in `.dev.vars`.
11. **Landing page and demo upkeep:** after dashboard or Kos changes, rebuild and publish the landing
    page so the demo and Kos on its own follow. A change the demo can't follow stops the build, by
    design. Other landing-page to-dos: `docs/private/STATUS.md`.
12. **Owner housekeeping:**
    - Delete unused `PLAID_*` secrets that Setup checks flag, and set `MINTY_USERS` to show your
      name. Keep the existing person keys: banks are stored under them.
    - **Wrangler logins:** `npx wrangler logout` on machines that don't need Cloudflare access.
    - **Plaid Sandbox end-to-end:** the owner runs `node scripts/sandbox-e2e.ts` against
      `npm run dev`, because it reads `.dev.vars`.
    - Other housekeeping: `docs/private/STATUS.md`.
13. **Ongoing:**
    - **Keep Cloudflare's "Update your Wrangler configuration" prompt unapplied:** `keep_vars`
      already preserves dashboard variables, and copying them into `wrangler.jsonc` would publish
      the household's emails and Access IDs.
    - **Each new bank uses a Plaid Trial slot for good** (10 per credential set; removing a bank
      doesn't give it back), so link only banks you'll keep.
    - **Workflows:** a change under `.github/workflows/` breaks every fork's next automatic sync
      until its owner clicks Sync fork, so only make one when it's worth that, and say so in the PR.
    - **Deploys:** if a merge doesn't show up live, check **Workers & Pages → minty → Builds** and
      retry the build. A merge that adds a migration applies it to the live D1 on deploy.
    - **CPU after linking a bank with a long history:** an overrun is safe, because each page
      commits with its cursor. If overruns become frequent, lower `SYNC_MAX_BYTES_PER_RUN`, or move
      to Workers Paid and raise it.
    - **Household notes go in `docs/private/`**, never in this file.
14. **Later:**
    - Onboard friends with GET-STARTED.md, and fix anything they trip on.
    - Email alerts for bank problems (push is item 4).
    - Several Plaid Trial accounts per person is a Plaid ToS gray area. One paid Plaid account per
      person is the cleaner long-term option. Deferred, not forgotten.

## Picking up on a new machine

    git clone git@github.com:rg-code/minty.git && cd minty
    git clone <your private notes repo> docs/private     # optional; gitignored
    npm ci                       # Node 22+; if npm 10 errors resolving new deps, use npx npm@11
    npm test && npm run typecheck
    npm run db:migrate:local && npm run db:seed:local && npm run dev:demo   # http://localhost:8787, two demo people
    npm run build:demo           # the live demo, in dist/demo (serve that folder at /demo/)
    node scripts/build-kos.mjs --out <dir>   # Kos on its own, as the landing site serves it

- **Cloudflare CLI** (optional; the dashboard is enough): `npx wrangler login`.
- **Temporary QA accounts:** `npx wrangler deploy --temporary` works for Workers + D1. It can't
  run cron or migrations there. See serverless-plan.md §8.
- **The landing page** is in its own private repo, checked out next to this one (its name and
  deploy command: `docs/private/STATUS.md`).
