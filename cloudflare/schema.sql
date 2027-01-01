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
