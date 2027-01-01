// Global Grand Line leaderboard backed by Cloudflare D1 with HMAC-signed one-time run tokens
// and same-origin enforcement.
//
// Cloudflare Pages setup:
//   1. Create a D1 database and apply cloudflare/schema.sql.
//   2. Pages -> Settings -> Functions -> D1 database bindings:
//        Variable name: LEADERBOARD_DB
//   3. Pages -> Settings -> Environment variables (encrypted secret):
//        Variable name: LEADERBOARD_SECRET
// On localhost/offline (where D1 / secret aren't configured), the client falls back to localStorage.

export const MAX_ENTRIES = 50;
export const TARGET_TOUR_PX = 6000;
const MIN_RUN_MS = 3_000;
const MAX_RUN_MS = 86_400_000;
const MIN_DISTANCE_PX = 1_500;
const MAX_DISTANCE_PX = 5_000_000;
const MAX_SPEED_PX_S = 3_000;
const MAX_TOKEN_AGE_MS = 86_400_000;
const MAX_BODY_BYTES = 2048;
const START_LIMIT_PER_MIN = 20;
const POST_LIMIT_PER_MIN = 10;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Combined efficiency score: faster time and shorter total distance both strictly raise the bounty score.
export function computeScore(timeMs, distancePx) {
    const timeSec = Math.max(1, timeMs / 1000);
    const distKm = Math.max(1, distancePx / 100);
    const effort = timeSec + distKm * 0.8;
    return Math.max(100_000_000, Math.round(5_000_000_000 / (1 + effort / 90) / 1_000_000) * 1_000_000);
}

export function sanitizeName(raw) {
    const clean = String(raw ?? "")
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 20);
    return clean || "Anonymous Sailor";
}

export function sortEntries(entries) {
    return [...entries].sort(
        (a, b) =>
            b.score - a.score ||
            a.timeMs - b.timeMs ||
            a.distancePx - b.distancePx ||
            a.createdAt - b.createdAt,
    );
}

function toBase64Url(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}

function fromBase64Url(str) {
    if (typeof str !== "string" || !/^[A-Za-z0-9_-]+$/.test(str)) return null;
    try {
        const padded = str.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (str.length % 4)) % 4);
        const bin = atob(padded);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    } catch {
        return null;
    }
}

async function importHmacKey(secret) {
    return crypto.subtle.importKey(
        "raw",
        encoder.encode(String(secret)),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
    );
}

export async function signRunToken(payload, secret) {
    const encodedPayload = toBase64Url(encoder.encode(JSON.stringify(payload)));
    const key = await importHmacKey(secret);
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(encodedPayload)));
    return `${encodedPayload}.${toBase64Url(sig)}`;
}

export async function verifyRunToken(token, secret) {
    if (typeof token !== "string") return null;
    const dot = token.indexOf(".");
    if (dot <= 0 || dot !== token.lastIndexOf(".")) return null;
    const encodedPayload = token.slice(0, dot);
    const sigBytes = fromBase64Url(token.slice(dot + 1));
    if (!sigBytes) return null;

    const key = await importHmacKey(secret);
    const expected = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(encodedPayload)));
    if (sigBytes.length !== expected.length) return null;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= sigBytes[i] ^ expected[i];
    if (diff !== 0) return null;

    const payloadBytes = fromBase64Url(encodedPayload);
    if (!payloadBytes) return null;
    try {
        const payload = JSON.parse(decoder.decode(payloadBytes));
        if (
            !payload ||
            typeof payload.id !== "string" ||
            !payload.id ||
            typeof payload.startedAt !== "number" ||
            !Number.isFinite(payload.startedAt)
        ) {
            return null;
        }
        return { id: payload.id, startedAt: payload.startedAt, secret: Boolean(payload.secret) };
    } catch {
        return null;
    }
}

export function isSameOrigin(request) {
    const reqOrigin = new URL(request.url).origin;
    const origin = request.headers.get("origin");
    if (origin) return origin === reqOrigin;
    const referer = request.headers.get("referer");
    return Boolean(referer && referer.startsWith(`${reqOrigin}/`));
}

function json(data, status = 200, extraHeaders = {}) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            ...extraHeaders,
        },
    });
}

async function bumpRateLimit(db, ip, scope, limit) {
    const bucket = Math.floor(Date.now() / 60_000);
    const key = `${scope}:${ip}`;
    await db
        .prepare(
            "INSERT INTO rate_limits (ip, bucket, count) VALUES (?, ?, 1) ON CONFLICT(ip, bucket) DO UPDATE SET count = count + 1",
        )
        .bind(key, bucket)
        .run();
    const row = await db
        .prepare("SELECT count FROM rate_limits WHERE ip = ? AND bucket = ?")
        .bind(key, bucket)
        .first();
    return (row?.count ?? 0) <= limit;
}

function mapScoreRow(row) {
    return {
        id: row.id,
        name: row.name,
        timeMs: row.time_ms,
        distancePx: row.distance_px,
        distanceKm: row.distance_km,
        score: row.score,
        secret: Boolean(row.secret),
        createdAt: row.created_at,
    };
}

async function listTopScores(db) {
    const result = await db
        .prepare(
            "SELECT id, name, time_ms, distance_px, distance_km, score, secret, created_at FROM scores ORDER BY score DESC, time_ms ASC, distance_px ASC, created_at ASC LIMIT ?",
        )
        .bind(MAX_ENTRIES)
        .all();
    return (result?.results ?? []).map(mapScoreRow);
}

export async function handleStartRequest({ request, env }) {
    const method = request.method.toUpperCase();
    if (method === "OPTIONS") {
        return new Response(null, { status: 204, headers: { Allow: "POST, OPTIONS" } });
    }
    if (method !== "POST") {
        return json({ ok: false, error: "Method not allowed" }, 405, { Allow: "POST, OPTIONS" });
    }
    if (!isSameOrigin(request)) {
        return json({ ok: false, error: "Cross-origin requests are not allowed" }, 403);
    }
    if (!env?.LEADERBOARD_DB || !env?.LEADERBOARD_SECRET) {
        return json({ ok: false, error: "Leaderboard storage not configured" }, 503);
    }

    const ip = request.headers.get("cf-connecting-ip") ?? "local";
    if (!(await bumpRateLimit(env.LEADERBOARD_DB, ip, "start", START_LIMIT_PER_MIN))) {
        return json({ ok: false, error: "Too many voyage starts, try again in a minute" }, 429);
    }

    let secret = false;
    const text = await request.text();
    if (text) {
        if (encoder.encode(text).byteLength > MAX_BODY_BYTES) {
            return json({ ok: false, error: "Payload too large" }, 413);
        }
        try {
            const parsed = JSON.parse(text);
            secret = Boolean(parsed?.secret);
        } catch {
            return json({ ok: false, error: "Invalid JSON payload" }, 400);
        }
    }

    const token = await signRunToken(
        { id: crypto.randomUUID(), startedAt: Date.now(), secret },
        env.LEADERBOARD_SECRET,
    );
    return json({ ok: true, token });
}

export async function handleLeaderboardRequest({ request, env }) {
    const method = request.method.toUpperCase();
    if (method === "OPTIONS") {
        return new Response(null, { status: 204, headers: { Allow: "GET, POST, OPTIONS" } });
    }
    if (method !== "GET" && method !== "POST") {
        return json({ ok: false, error: "Method not allowed" }, 405, { Allow: "GET, POST, OPTIONS" });
    }
    if (!env?.LEADERBOARD_DB || !env?.LEADERBOARD_SECRET) {
        return method === "GET"
            ? json({ ok: false, error: "Leaderboard storage not configured", entries: [] }, 503)
            : json({ ok: false, error: "Leaderboard storage not configured" }, 503);
    }

    if (method === "GET") {
        const entries = await listTopScores(env.LEADERBOARD_DB);
        return json({ ok: true, mode: "global", entries });
    }

    if (!isSameOrigin(request)) {
        return json({ ok: false, error: "Cross-origin requests are not allowed" }, 403);
    }

    const ip = request.headers.get("cf-connecting-ip") ?? "local";
    if (!(await bumpRateLimit(env.LEADERBOARD_DB, ip, "post", POST_LIMIT_PER_MIN))) {
        return json({ ok: false, error: "Too many submissions, try again in a minute" }, 429);
    }

    const text = await request.text();
    if (encoder.encode(text).byteLength > MAX_BODY_BYTES) {
        return json({ ok: false, error: "Submission payload too large" }, 413);
    }

    let body;
    try {
        body = JSON.parse(text);
    } catch {
        return json({ ok: false, error: "Invalid JSON payload" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return json({ ok: false, error: "Invalid submission body" }, 400);
    }

    const tokenPayload = await verifyRunToken(body.token, env.LEADERBOARD_SECRET);
    if (!tokenPayload) {
        return json({ ok: false, error: "Invalid or missing voyage token" }, 401);
    }

    const now = Date.now();
    const wallMs = now - tokenPayload.startedAt;
    if (wallMs < 0 || wallMs > MAX_TOKEN_AGE_MS) {
        return json({ ok: false, error: "Voyage token expired" }, 400);
    }

    const { timeMs: rawTimeMs, distancePx: rawDistancePx } = body;
    if (typeof rawTimeMs !== "number" || !Number.isFinite(rawTimeMs)) {
        return json({ ok: false, error: "Invalid voyage time" }, 400);
    }
    if (typeof rawDistancePx !== "number" || !Number.isFinite(rawDistancePx)) {
        return json({ ok: false, error: "Invalid voyage distance" }, 400);
    }
    if (wallMs < MIN_RUN_MS || rawTimeMs < MIN_RUN_MS || rawTimeMs > Math.min(MAX_RUN_MS, wallMs + 5000)) {
        return json({ ok: false, error: "Invalid voyage time" }, 400);
    }
    if (rawDistancePx < MIN_DISTANCE_PX || rawDistancePx > MAX_DISTANCE_PX) {
        return json({ ok: false, error: "Invalid voyage distance" }, 400);
    }
    if (rawDistancePx / (rawTimeMs / 1000) > MAX_SPEED_PX_S) {
        return json({ ok: false, error: "Unrealistic sailing speed" }, 400);
    }

    const timeMs = Math.round(rawTimeMs);
    const distancePx = Math.round(rawDistancePx);
    const distanceKm = Number((distancePx / 100).toFixed(1));
    const score = computeScore(timeMs, distancePx);
    const entry = {
        id: crypto.randomUUID(),
        name: sanitizeName(body.name),
        timeMs,
        distancePx,
        distanceKm,
        score,
        secret: Boolean(tokenPayload.secret),
        createdAt: now,
    };

    const insertUsedToken = env.LEADERBOARD_DB.prepare(
        "INSERT INTO used_tokens (token_id, used_at) VALUES (?, ?)",
    ).bind(tokenPayload.id, now);
    const insertScore = env.LEADERBOARD_DB.prepare(
        "INSERT INTO scores (id, name, time_ms, distance_px, distance_km, score, secret, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
        entry.id,
        entry.name,
        entry.timeMs,
        entry.distancePx,
        entry.distanceKm,
        entry.score,
        entry.secret ? 1 : 0,
        entry.createdAt,
    );

    try {
        await env.LEADERBOARD_DB.batch([insertUsedToken, insertScore]);
    } catch (err) {
        const msg = String(err?.message ?? err);
        const isDuplicateToken =
            (/UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(msg) && /used_tokens/i.test(msg)) ||
            (/duplicate primary key/i.test(msg) && !/\bscores\b/i.test(msg));
        if (isDuplicateToken) {
            return json({ ok: false, error: "This voyage score has already been submitted" }, 409);
        }
        throw err;
    }

    // Opportunistically prune old rate-limit buckets and expired one-time tokens.
    const currentBucket = Math.floor(now / 60_000);
    try {
        await env.LEADERBOARD_DB.prepare("DELETE FROM rate_limits WHERE bucket < ?").bind(currentBucket - 5).run();
    } catch {}
    try {
        await env.LEADERBOARD_DB.prepare("DELETE FROM used_tokens WHERE used_at < ?")
            .bind(now - 2 * MAX_TOKEN_AGE_MS)
            .run();
    } catch {}

    let entries = null;
    let rank = null;
    try {
        entries = await listTopScores(env.LEADERBOARD_DB);
        rank = entries.findIndex((e) => e.id === entry.id) + 1 || null;
    } catch {}
    return json({ ok: true, mode: "global", entry, rank, entries }, 201);
}
