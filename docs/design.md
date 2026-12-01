# Design

```
 chrome.alarms (5 min) ─┐
 install / startup ─────┼─▶ service worker ──fetch (session cookies)──▶ cursor.com /api/*
 popup "Fetch now" ─────┘        │  Origin/Referer rewritten by one declarativeNetRequest rule
                                 ▼
                       sql.js (SQLite in WebAssembly, in memory)
                                 │ export → new file → older copy dropped
                                 ▼
                OPFS  usage.<n>.sqlite   (private to the extension)
                                 │ read-only copy per load
                    ┌────────────┴─────────────┐
                 popup (360 px)           dashboard tab
                    ▲ chrome.storage.session signal after each write ▲
```

## Pieces

* `src/background/sw.js` – alarm, run lock (Web Locks), status, persistence. A classic (non-module)
  bundled worker, because sql.js expects `importScripts` to exist.
* `src/collector/` – `endpoints.js` (the calls), `client.js` (the only code that calls `fetch`),
  `normalize.js` (raw JSON → flat records, every field read is named here), `units.js`,
  `collect.js` (one run).
* `src/db/` – `schema.sql` (numbered migrations), `migrations.js`, `sqlite.js` (open, checks),
  `stores.js` (OPFS and in-memory persistence), `repo.js` (writes), `queries.js` (reads).
* `src/shared/` – formatting, aggregation (pure), SVG charts, status helpers, raw-response redaction.
* `src/popup`, `src/dashboard` – pages built with a tiny DOM helper (text only, never HTML strings).
  All wording lives in `_locales/<lang>/messages.json` (English by default, Traditional Chinese as the other language, switched in the extension and stored in `chrome.storage.local`).

## One run

1. `teams` is both the sign-in probe and the team id source. 401/403 or an HTML page (a redirect to
   sign-in) ends the run: status `signed_out`, one request spent. A network error, timeout, 5xx or
   429 on that first call also ends the run (status `error`). Other endpoint failures never block
   the rest.
2. `pricing` (user id, refreshed daily), then 8 independent calls, 4 at a time.
3. One `snapshots` row is written from `summary` + `period` (+ hard limit); plan and limits history
   only when something changed.
4. `events` are fetched for the cycle (full read from the cycle start, paged until complete, on the
   first run, at least every 6 h and once after an update that raises `EVENTS_BACKFILL_VERSION`;
   otherwise from newest stored − 24 h), then `userAnalytics`.
5. The database is exported and saved; the status and a change signal go to extension storage.

Automatic update switch: `chrome.storage.local.autoUpdate = {paused, changedAt}` (absent = running).
The popup and dashboard ask the worker (`cu:set-auto`) to flip it; the worker writes it, creates or clears
the alarm and, on resume, fetches once. Install, browser start, worker start and the alarm listener read the
flag first (`src/shared/autoupdate.js`): while paused they neither create the alarm nor fetch, and a stray
alarm event is ignored. "Fetch now" is unaffected.

Back-off: after failed runs the alarm keeps its 5-minute beat but skips 1, 3, then 5 ticks (at most
every 30 minutes); a signed-in session recovers on the next attempt. "Fetch now" always tries (5 s
cooldown). A second alarm within 60 s of the last snapshot is ignored.

## Events never double count

Key = `usageEventId`. A fully fetched window replaces what is stored for that window, so a revised
cost or a removed event leaves no stale row; an empty answer never deletes anything.

## Time charts and the billing cycle

Every time chart takes its x range from the API's billing cycle (the stored cycle row), never from its own
points: `cycleRange()` in `src/shared/cycle.js` gives the domain (start inclusive, end exclusive) and one
slot per local day, including the days still to come. `src/dashboard/view.js` derives the view model and
`src/dashboard/chartdata.js` the points. Daily usage, models, daily extra, the cumulative trend and the
extra cumulative line are all built from the events (backfilled from the cycle start by the collector), so
they are right however recent the install is. Only the percent-over-time chart depends on snapshots (the API
has no history of it): its axis is still the whole cycle, the part before the first reading is shaded and
labelled, nothing is invented.

## The two included pools

`src/shared/pools.js` is a pure module (no browser, no database) with the model-to-pool map (Grok, Composer
and Auto are the Cursor pool, everything else the Other pool; the API's `autoBucketModels` wins when present),
the derived pool sizes, `fullSince` / `extraSince` and the per-pool projection. `src/shared/poolview.js` turns
that into the text both screens print, so the popup and the dashboard cannot disagree.

* Migration 2 adds `snapshots.pool_cursor_cents` and `pool_other_cents`. The collector refreshes the sizes of
  the cycle's readings after every insert (`refreshPoolSizes` in `src/db/repo.js`: hindsight per segment, a
  segment starts at a cycle change or when the blended size jumps by more than 2 percent) and backfills older
  readings once (`pool_sizes_backfill_v1`).
* The 5-minute pool trend (`poolTrend` in `src/dashboard/chartdata.js`) draws the stored percents per pool and
  the extra spend for today or the cycle, with a vertical mark where the pool size changed. The stored series
  is no longer cut to 700 points: `reduceSeries` keeps every change point and only thins runs of identical
  readings once a series passes 5000 rows.
## Persistence

Each save writes a **new** file `usage.<n+1>.sqlite` (the OPFS writable only becomes visible on
`close()`), then drops all but the newest two. Opening picks the newest copy that has the SQLite
header and passes `PRAGMA quick_check`, otherwise the previous one, otherwise a fresh database. A
killed worker therefore never leaves the only copy half written. Pages open a read-only copy
(`PRAGMA query_only`).

## Schema

`src/db/schema.sql` documents every column. Tables: `meta`, `snapshots` (one per run), `fetch_log`
(last attempts, pruned), `events`, `model_aggregates` (per cycle and model), `cycles`,
`plan_history`, `limits_history`, `daily_analytics` + `daily_model_usage`, `extras` (change-only
records: pricing flags, legacy usage, this account's team-spend row), and `migrations`.

## The Origin/Referer rule

A page on cursor.com sends `Origin: https://cursor.com` and a dashboard `Referer`. A service worker
would send `Origin: chrome-extension://<id>`, which the server could refuse. So one dynamic
`declarativeNetRequest` rule (`src/background/dnr.js`, installed on every worker start) sets exactly
those two headers on requests that (a) were started by this extension (`initiatorDomains` = its id),
(b) are `xmlhttprequest`/fetch and (c) match `|https://cursor.com/api/`. It is on by default with no
setting. It never touches other sites or other extensions. Diagnostics shows whether the rule is
installed. `Sec-Fetch-*` headers cannot be set by an extension and are left to the browser.

## Security posture

Extension pages: `default-src 'none'`, scripts only from the package plus `'wasm-unsafe-eval'` (needed
only so sql.js can compile its WebAssembly; JavaScript `eval` stays off), styles from the package,
network only to `https://cursor.com`. Nothing is sent anywhere else. No
content scripts, no `cookies` permission, no analytics, no remote fonts or images. Raw responses kept for Diagnostics are redacted (e-mail, names, ids) and cut
to 30 array items, stored in `chrome.storage.local`, and shown only on the extension's own page.

## Test build

`npm run build:test` builds the same code into `dist-test/` with `__API_ORIGIN__` pointing at
`http://localhost:<port>` (a mock server), `http://localhost/*` added to host permissions and the
connect CSP, and two message hooks (`cu:test-run`, `cu:test-reset`). The production bundle contains
none of these (checked by a unit test).
