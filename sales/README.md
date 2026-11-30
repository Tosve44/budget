# Sale alerts

Every morning `.github/workflows/sales.yml` runs `node sales/run.mjs`:

1. reads the current offers of Lidl, Mercator, Hofer and Tuš (`stores.mjs`, `collect.mjs`),
2. saves them in Supabase (`sale_items`, readable by anyone) and removes offers that ended or
   that a shop no longer lists (a shop that could not be read keeps yesterday's offers),
3. compares them with everyone's watch list (`sale_watches`) and shopping list
   (`shopping_items`, `match.js`) and sends one phone notification per person for offers they
   were not told about yet (`notify.mjs`, web push).

The apps show the same offers and watch list: the web app's Sales tab (`sales-ui.js`) and the
phone app's Sales tab (`mobile/lib/core/sales.dart`, a copy of `match.js`). Both copies are
checked against `fixtures/match-cases.json`.

## Setup (once)

1. Run `supabase/migrations/20261128200000_sale_alerts.sql` and then
   `supabase/migrations/20261130120000_shopping_list.sql` in the Supabase SQL editor.
2. Add two repository secrets (Settings > Secrets and variables > Actions):
   `SUPABASE_URL` and `SUPABASE_SECRET_KEY` (Supabase > Project Settings > API Keys).
   The key pair that signs notifications is made by the first run and kept in the database.

Without the secrets the job only reads the shops and keeps what it found as a run artifact.

## Tests

```
cd sales && npm ci && node --test test/shops.test.mjs test/match.test.mjs
bash mobile/tool/start-test-backend.sh .   # local Postgres + fake Supabase
node --test sales/test/job.test.mjs
node tests/e2e-sales.cjs                   # the web app's watch list in a browser
node tests/e2e-shopping.cjs                # the web app's shopping list in a browser
```

The saved shop pages in `fixtures/shops/` were fetched from the real shops on 2026-11-28. When a
shop changes its site, the daily run fails for that shop (the others still work); fetch a new
page, save it there, and fix its reader in `stores.mjs`.

Spar is not read yet: its site blocks automated visitors.
