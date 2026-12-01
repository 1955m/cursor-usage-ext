-- Cursor usage tracker: local SQLite schema.
--
-- The file is split into numbered migrations by the "-- migration N: name"
-- marker lines. src/db/migrations.js applies every migration that is missing
-- from the `migrations` table (created by the runner itself) inside one
-- transaction each. Never edit an applied migration: append a new one.
--
-- Conventions
--   * Times are epoch milliseconds (INTEGER).
--   * Money is stored in US cents (REAL). Unit conversion happens once, in
--     src/collector/units.js, before anything is written here.
--   * Nothing personal is stored: no e-mail, name, user id, team name or raw
--     conversation id (conversations are kept as a short one-way hash).

-- migration 1: initial schema

-- Key/value store: team id, user id, last full event sync per cycle, ...
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);

-- One row per successful collector run: the usage summary at that moment.
CREATE TABLE snapshots (
  id                        INTEGER PRIMARY KEY AUTOINCREMENT,
  taken_at                  INTEGER NOT NULL,
  cycle_start               INTEGER,
  cycle_end                 INTEGER,
  membership_type           TEXT,
  limit_type                TEXT,
  is_unlimited              INTEGER,
  pct_total                 REAL,     -- included usage, percent of the allowance (as the API reports it)
  pct_auto                  REAL,
  pct_api                   REAL,
  plan_used_cents           REAL,     -- usage-summary individualUsage.plan.used
  plan_limit_cents          REAL,     -- the included allowance
  plan_remaining_cents      REAL,
  plan_included_cents       REAL,     -- breakdown.included
  plan_bonus_cents          REAL,     -- breakdown.bonus
  plan_total_cents          REAL,     -- breakdown.total
  total_spend_cents         REAL,     -- current-period planUsage.totalSpend
  included_spend_cents      REAL,     -- planUsage.includedSpend
  bonus_spend_cents         REAL,     -- planUsage.bonusSpend
  ondemand_enabled          INTEGER,
  ondemand_used_cents       REAL,     -- extra (on-demand) spend this cycle
  ondemand_limit_cents      REAL,
  ondemand_remaining_cents  REAL,
  team_ondemand_enabled     INTEGER,
  team_ondemand_used_cents  REAL,
  team_ondemand_limit_cents REAL,
  team_ondemand_remaining_cents REAL,
  pooled_used_cents         REAL,     -- spendLimitUsage.pooledUsed
  pooled_limit_cents        REAL,
  pooled_remaining_cents    REAL,
  individual_used_cents     REAL,     -- spendLimitUsage.individualUsed
  hard_limit_cents          REAL,
  display_message           TEXT,
  auto_message              TEXT,     -- autoModelSelectedDisplayMessage, the API's own text
  named_message             TEXT,     -- namedModelSelectedDisplayMessage
  bonus_tooltip             TEXT,     -- planUsage.bonusTooltip
  display_threshold         REAL
);
CREATE INDEX snapshots_taken_at ON snapshots (taken_at);
CREATE INDEX snapshots_cycle ON snapshots (cycle_start, taken_at);

-- Last attempts per endpoint (pruned to the newest rows).
CREATE TABLE fetch_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id      TEXT,
  at          INTEGER NOT NULL,
  endpoint    TEXT NOT NULL,
  ok          INTEGER NOT NULL,
  http_status INTEGER,
  duration_ms INTEGER,
  error_class TEXT,       -- unauthorized | rate_limited | server | network | timeout | parse | skipped
  error_text  TEXT,
  rows_stored INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX fetch_log_endpoint ON fetch_log (endpoint, id);

-- Usage events. `key` is the API's usageEventId (unique and stable); a hash of
-- timestamp, model, cost and conversation only when an event has no id.
CREATE TABLE events (
  key               TEXT PRIMARY KEY,
  ts                INTEGER NOT NULL,
  model             TEXT NOT NULL,
  kind              TEXT,
  charged_cents     REAL NOT NULL,     -- chargedCents: the event's cost (0 when not chargeable)
  token_fee_cents   REAL,              -- cursorTokenFee
  token_cost_cents  REAL,              -- tokenUsage.totalCents
  request_cost      REAL,              -- requestsCosts (request units, not money)
  input_tokens      INTEGER,
  output_tokens     INTEGER,
  cache_read_tokens INTEGER,
  cache_write_tokens INTEGER,
  is_chargeable     INTEGER,
  is_headless       INTEGER,
  is_token_based    INTEGER,
  is_cloud_agent    INTEGER,
  is_service_account INTEGER,
  cost_label        TEXT,              -- usageBasedCosts, the API's own display string
  convo_hash        TEXT               -- grouping key only
);
CREATE INDEX events_ts ON events (ts);
CREATE INDEX events_model_ts ON events (model, ts);

-- Aggregated usage by model for one billing cycle (latest values win).
CREATE TABLE model_aggregates (
  cycle_start        INTEGER NOT NULL,
  model_intent       TEXT NOT NULL,
  tier               INTEGER,
  input_tokens       INTEGER,
  output_tokens      INTEGER,
  cache_read_tokens  INTEGER,
  cache_write_tokens INTEGER,
  total_cents        REAL,
  updated_at         INTEGER NOT NULL,
  PRIMARY KEY (cycle_start, model_intent)
);

-- One row per billing cycle seen.
CREATE TABLE cycles (
  cycle_start             INTEGER PRIMARY KEY,
  cycle_end               INTEGER,
  first_seen              INTEGER NOT NULL,
  last_seen               INTEGER NOT NULL,
  last_pct_total          REAL,
  last_total_spend_cents  REAL,
  last_plan_limit_cents   REAL,
  last_ondemand_used_cents REAL,
  agg_total_cents         REAL,
  agg_input_tokens        INTEGER,
  agg_output_tokens       INTEGER,
  agg_cache_read_tokens   INTEGER,
  agg_cache_write_tokens  INTEGER
);

-- Plan facts; a row is added only when something changed (sig differs).
CREATE TABLE plan_history (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  at                  INTEGER NOT NULL,
  sig                 TEXT NOT NULL,
  plan_name           TEXT,
  price               TEXT,
  included_usage_period TEXT,
  membership_type     TEXT,
  team_membership_type TEXT,
  subscription_status TEXT,
  pricing_strategy    TEXT,
  seats               INTEGER,
  purchased_seats     INTEGER,
  request_quota_per_seat INTEGER,
  is_yearly           INTEGER,
  last_payment_failed INTEGER,
  pending_cancellation TEXT,
  customer_balance_cents REAL,
  extra_json          TEXT
);

-- Limits; a row is added only when something changed.
CREATE TABLE limits_history (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  at                   INTEGER NOT NULL,
  sig                  TEXT NOT NULL,
  hard_limit_cents     REAL,
  plan_limit_cents     REAL,
  ondemand_limit_cents REAL,
  team_ondemand_limit_cents REAL,
  pooled_limit_cents   REAL
);

-- Per-day numbers from get-user-analytics (the account's own activity).
CREATE TABLE daily_analytics (
  date_ms                  INTEGER PRIMARY KEY,
  agent_requests           INTEGER,
  subscription_included_reqs INTEGER,
  usage_based_reqs         INTEGER,
  lines_added              INTEGER,
  lines_deleted            INTEGER,
  accepted_lines_added     INTEGER,
  accepted_lines_deleted   INTEGER,
  total_accepts            INTEGER,
  total_applies            INTEGER,
  updated_at               INTEGER NOT NULL
);
CREATE TABLE daily_model_usage (
  date_ms INTEGER NOT NULL,
  model   TEXT NOT NULL,
  count   INTEGER NOT NULL,
  PRIMARY KEY (date_ms, model)
);

-- Any other response worth keeping, change-only (legacy usage, team spend
-- of this account, pricing flags, ...). `json` holds a whitelisted subset.
CREATE TABLE extras (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  at   INTEGER NOT NULL,
  kind TEXT NOT NULL,
  sig  TEXT NOT NULL,
  json TEXT NOT NULL
);
CREATE INDEX extras_kind ON extras (kind, id);

-- migration 2: pool sizes per reading
-- The size of the two included pools (Cursor models, Other models) in US cents, as derived from the
-- readings themselves by src/shared/pools.js: the API gives the pools' percent but never their size.
-- Stored per reading so an old point stays on the basis it was read on, and a later plan change shows
-- as a step. NULL when the size cannot be derived (the screens then show the percent alone).
ALTER TABLE snapshots ADD COLUMN pool_cursor_cents REAL;
ALTER TABLE snapshots ADD COLUMN pool_other_cents REAL;
