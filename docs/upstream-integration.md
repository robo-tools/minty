# Upstream integration

The October 2026 integration retains this fork's Bills & statements page, payment
classification, coverage verification, calendar, card names and separate statement cron.
Upstream's alternative Bills popup, statement schema and payment rules are not enabled.
The existing `/bills` URL remains an HTML page and its APIs remain under `/liabilities`
and `/manual-bills`.

Independent upstream improvements include points balances (BAM), the financial audit
(CFA), retirement accounts (EGG), enforced content security policy and encryption-key
rotation. Investment access remains opt-in; merging code does not grant Plaid consent.
The key-rotation helper also opens tokens used by the fork's statement fetching,
statement consent and history verification.

The follow-up integration snapshot is upstream
`a59c93615105444e7afc169d4eb25fb4ca28fc61`. It adds CFA's recommendations, checklist and
print view, plus contribution-limit updates from public IRS pages. The IRS fetches
contain no household data and run only from a quiet catch-up cron; `IRS_LIMITS=off`
disables them. Both additions retain the existing Access checks and require no new
database migration or Plaid product consent.

## Database upgrade

Applied migrations `0001` through `0013` are unchanged. Upstream introduced incompatible
tables under overlapping migration names, including a different `card_statements`
foreign key. Those files must not replace the fork's applied migrations.

`0014_upstream_features.sql` imports the independent schema changes from upstream
commit `72bfcd99e80320001f9eecd227926c7cd6ab0def`, in this order:

- `0012_point_balances.sql`
- `0013_audit.sql`
- `0014_audit_views.sql`
- `0015_investments.sql`

The fork's tables provide Bills functionality; upstream's redundant `0010` and `0011`
Bills changes are intentionally omitted. Each imported block is identified in the bridge.
The new tables start empty, and all existing Items default to transaction sync.
Existing cursors, tokens, transaction classifications, tags, statements, preferences,
manual payments and history verification stay in their original tables.

`node --test scripts/upstream-upgrade.test.mjs` checks both an existing database upgrade
and a fresh installation. The Worker suite checks routes, consent boundaries, key rotation,
and query budgets. These checks run before automatic upstream publication too.

## December 2026 integration

Upstream through `0787a71e442d2f05289c98071880c9aec66a0e4a` adds the mobile dashboard,
batch tagging, account names and manual accounts, exclusions, sign-up bonuses and Kos.
The fork uses the same Plaid and Access configuration as before. A manual account has no
Plaid credentials and is excluded from statement consent, sync and history verification.

- Keep migrations 0001–0014 byte-for-byte. Migration 0015 adds the separate household bill
  table from upstream 0011. Upstream's investment tables are already in the 0014 bridge.
- Apply upstream 0016–0035 in order. Migration 0023 flags net worth for recalculation.
  The new trip and invoice tables start empty. Existing transaction tags remain personal
  tags with a null trip ID.
- Keep the dedicated statement cron and the relationship from card statements to card
  liabilities. The issued date from the bank stays the only basis for matching payments.
  Payment notes live on the original statement and survive refresh. The upstream
  `issue_estimated` column stays at its default because date hints are display-only.
- `/bills` serves the standalone page. The dashboard's Invoices dialog and Kos share
  `/household-bills`. The standalone page includes those invoices alongside recurring bills.

Kos's optional Gmail script, location, photos and flight services require their own setup.
The existing Workers Builds deployment runs pending D1 migrations before publishing the
Worker. The upstream deploy script supports device-only attachments if R2 is unavailable.
Review the build and the setup checks after deployment.

## Later updates

The reviewed merge records upstream ancestry, so future updates start from this point.
Unchanged upstream migration files omitted here do not get reapplied by a normal merge.
Any future migration collision, edit to an applied migration, or change to competing Bills
code still needs review. Never use an automatic ours/theirs policy or force-sync to bypass it.
Use the upstream update workflow described in [fork-updates.md](fork-updates.md).
