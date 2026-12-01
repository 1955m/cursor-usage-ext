# cursor.com API notes

What the collector reads, which fields it uses, which units it assumes, and what is still open.
Source: a value-free map of the dashboard's own `/api/` calls (field names, types, magnitude
classes) plus a set of relations checked against it. No real response is kept in this repo; all
fixtures in `test/fixtures` come from `test/mock-server/world.js` (invented values).

## Calls

All calls use the browser's own session (`credentials: 'include'`, host permission
`https://cursor.com/*`). Nothing is stored about the session. `teamId` comes from `teams`.

| id | request | used for |
|---|---|---|
| `teams` | `POST /api/dashboard/teams` `{activeOnly: true}` | sign-in probe; `teams[].id`; seats, quota, status |
| `pricing` | `POST /api/dashboard/is-on-new-pricing` `{}` | `dashboardUserId` (numeric, for events), pricing flags |
| `summary` | `GET /api/usage-summary?teamId=N` | percent, plan, on-demand, team on-demand |
| `period` | `POST /api/dashboard/get-current-period-usage` `{teamId}` | percent, plan spend, bonus, pooled limits, API messages |
| `cycle` | `POST /api/dashboard/get-current-billing-cycle` `{teamId}` | cycle start/end (fallback) |
| `monthlyCycle` | `POST /api/dashboard/get-monthly-billing-cycle` `{teamId}` | same, logged for Diagnostics |
| `hardLimit` | `POST /api/dashboard/get-hard-limit` `{teamId}` | monthly spend cap |
| `planInfo` | `POST /api/dashboard/get-plan-info` `{}` + header `x-cursor-team-id` | plan name, price, period |
| `stripe` | `GET /api/auth/stripe` | membership, yearly, payment flags, balance |
| `teamSpend` | `POST /api/dashboard/get-team-spend` `{teamId, page, pageSize}` | team numbers and this account's own row |
| `legacyUsage` | `GET /api/usage?user=ID` | legacy request counters |
| `aggregates` | `POST /api/dashboard/get-aggregated-usage-events` `{teamId, useMonthlyBillingCycleStart: true}` | per-model totals of the cycle |
| `events` | `POST /api/dashboard/get-filtered-usage-events` `{teamId, userId, startDate, endDate, page, pageSize}` | every usage event |
| `userAnalytics` | `POST /api/dashboard/get-user-analytics` `{teamId, userId: 0, startDate, endDate}` | per-day activity and model request counts |

Not read, on purpose: admin and settings endpoints, API keys, invite links, team member lists,
telemetry, `list-team-service-accounts` and `get-team-analytics` (401 for non-admins), and the
`/api/v2/analytics/team/*` family (team-wide, admin-oriented; query format `startDate`/`endDate`
as `YYYY-MM-DD`, an opaque integer `c`). `get-team-spend` and `teams` return names and e-mails of
other people; only team-level numbers and this account's own row (matched by numeric id) are kept.

## Facts the code relies on

* `get-filtered-usage-events`: `page` is 1-based; events are newest first; `totalUsageEventsCount`
  can exceed one page, so the collector pages (500 per page, at most 60 pages) until a short page or
  the total. The window is free; events are always filtered client side to
  `[cycleStart, cycleEnd)` and to `owningUser == dashboardUserId`.
* Event key is `usageEventId` (unique and stable across responses). If an event ever lacks one, a
  hash of timestamp, model, cost and conversation is used. The conversation id is kept only as a
  16-hex-character hash (a grouping key).
* An event's cost is `chargedCents` (cents; 0 when `isChargeable` is false). It is usually
  `tokenUsage.totalCents + cursorTokenFee`. Some events have no `tokenUsage` object: tokens are null.
  `usageBasedCosts` is display text and is stored but never parsed.
* **Kind split.** `USAGE_EVENT_KIND_INCLUDED_IN_*` events are covered by the plan (included
  allowance plus the free bonus pool): their sum is `planUsage.totalSpend`. `USAGE_EVENT_KIND_USAGE_BASED`
  events are the **extra (on-demand) spend**: their sum is `individualUsage.onDemand.used`. Any other
  kind is its own bucket ("other") and is shown, never folded away. See `kindBucket()` in
  `src/shared/aggregate.js`.
* `planUsage.includedSpend == limit`; `totalSpend == includedSpend + bonusSpend`;
  `usage-summary plan.used == breakdown.included`; `breakdown.total == used + bonus`;
  `remaining == max(0, limit - used)`. Both views agree on limit, included, bonus, total.
* **Two included pools.** `autoPercentUsed` is the percent of the *Cursor models* pool (Grok, Composer, Auto;
  `plan.autoBucketModels` lists them when the API sends the list) and `apiPercentUsed` is the percent of the
  *other models* pool (Claude, GPT, Gemini and other third-party models). Each pool has its own size and fills
  on its own. `totalPercentUsed` is the blend of the two ("included usage"); it is shown as the API gives it
  (it is *not* derivable from spend and limit) but it is no longer the headline: a pool can be full while the
  blend is not.
* **Each pool's percent stops at 100.** Real readings never go above 100: once a pool is full the API holds it
  at 100 and the rest of that pool's usage is billed as extra (on-demand) spend, so the overflow is read from
  `onDemandUsed` / the usage-based events, not from the percent. (An older version of this note said
  `apiPercentUsed` can be far above 100; that was wrong. The code still clamps at 100 to be safe.)
* **The API never gives a pool's size in dollars.** `limit` is the old per-seat allowance (it no longer matches
  the pools after a plan upgrade) and must not be shown as the included amount. The extension derives the
  sizes from its own readings (`src/shared/pools.js`): the blended size is `totalSpend / (totalPercent / 100)`,
  and the two pool sizes come from a least-squares fit over the steps between readings in which both pools
  were open. Sizes are stored per reading (`snapshots.pool_cursor_cents`, `pool_other_cents`); a jump in them
  (a plan change) starts a new segment, and older percents stay on the basis they were read on. Money
  derived from a size is always shown as an estimate (約).
* The API's own sentences (`autoModelSelectedDisplayMessage`,
  `namedModelSelectedDisplayMessage`, `displayMessage`, `planUsage.bonusTooltip`) are shown as small
  text and never parsed.
* The aggregated per-model table matches `totalSpend` (plan-covered events only); the on-demand share
  per model therefore comes from the events.
* `useMonthlyBillingCycleStart: true`; the response `startDate` equals the current-period cycle start.
* `get-user-analytics` takes `userId: 0` (the signed-in user). Its `date` values are epoch ms; the
  dashboard prints them as UTC dates.

## Units

One conversion function (`toCents` in `src/collector/units.js`) and one constant per field group in
`FIELD_UNITS`. Everything is stored as US cents.

| group | fields | unit | status |
|---|---|---|---|
| `usageSummary` | `usage-summary` plan.*, onDemand.*, teamUsage.* | cents | confirmed (totalSpend matches events within 0.5%) |
| `currentPeriod` | `planUsage.*`, `spendLimitUsage.*` (`pooledLimit` is an integer string) | cents | confirmed |
| `events` | `chargedCents`, `cursorTokenFee`, `tokenUsage.totalCents` | cents | confirmed |
| `aggregates` | `totalCents`, `totalCostCents` | cents | confirmed |
| `teamSpend` | `spendCents`, `includedSpendCents`, `maxUserSpendCents` | cents | by the field names |
| `hardLimit` | `hardLimit` | **dollars** | confirmed (`hardLimit / teamUsage.onDemand.limit = 0.01`) |
| `balance` | `customerBalance` | cents | assumed |

`requestsCosts` is in request units, not money. If Diagnostics ever shows a number that is off by a
constant factor, change the one constant for that group.

## Open

* `customerBalance` unit (always 0 in the map).
* `teams` can return several teams; the first with `subscriptionStatus == "active"` is used.
* The meaning of `apiPercentUsed > 100` is not documented; it is displayed, not interpreted.
* Whether the server accepts requests from the extension's service worker with the rewritten
  `Origin`/`Referer` could not be tested without a signed-in session. Diagnostics shows the HTTP status
  and error class of every call so a difference can be reported precisely.
