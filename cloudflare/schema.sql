CREATE TABLE IF NOT EXISTS scores (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    time_ms INTEGER NOT NULL,
    distance_px INTEGER NOT NULL,
    distance_km REAL NOT NULL,
    score INTEGER NOT NULL,
    secret INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scores_rank
    ON scores (score DESC, time_ms ASC, distance_px ASC, created_at ASC);

CREATE TABLE IF NOT EXISTS used_tokens (
    token_id TEXT PRIMARY KEY,
    used_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
    ip TEXT NOT NULL,
    bucket INTEGER NOT NULL,
    count INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (ip, bucket)
);

CREATE TABLE IF NOT EXISTS laugh_tale_facts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE TABLE IF NOT EXISTS pint_claims (
    token_id TEXT PRIMARY KEY,
    winner_name TEXT NOT NULL,
    winner_key TEXT NOT NULL,
    ip_key TEXT NOT NULL,
    pintwise_id TEXT,
    created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_pint_claims_winner_key
    ON pint_claims(winner_key);

CREATE UNIQUE INDEX IF NOT EXISTS idx_pint_claims_ip_key
    ON pint_claims(ip_key);

CREATE INDEX IF NOT EXISTS idx_pint_claims_created_at
    ON pint_claims(created_at);
