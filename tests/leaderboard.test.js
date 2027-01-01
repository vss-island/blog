import assert from "node:assert/strict";
import { test } from "node:test";
import { computeScore, handleLeaderboardRequest, MAX_ENTRIES, sanitizeName, signRunToken } from "../cloudflare/leaderboard.js";
import { onRequest } from "../functions/api/leaderboard.js";
import { onRequest as onLaughTale } from "../functions/api/rewards/laugh-tale.js";
import { onRequest as onStart } from "../functions/api/leaderboard/start.js";

const ORIGIN = "https://vsslog.dev";
const SECRET = "test-hmac-secret-value-for-d1-leaderboard";

// Pure-JS in-memory Cloudflare D1 mock supporting the exact SQL statements and transactional batch()
// used by cloudflare/leaderboard.js.
function makeD1({ failScoreInsert = false, failCleanup = false, failList = false } = {}) {
    const scores = new Map();
    const usedTokens = new Map();
    const rateLimits = new Map();
    let scoreInsertFails = failScoreInsert;
    let cleanupFails = failCleanup;
    let listFails = failList;
    const facts = [];
    const stats = { scoreReads: 0 };

    const makeStatement = (sql, params = []) => {
        const s = sql.replace(/\s+/g, " ").trim();
        return {
            bind(...values) {
                return makeStatement(sql, values);
            },
            async run() {
                if (s.startsWith("INSERT INTO rate_limits")) {
                    const [ip, bucket] = params;
                    const key = `${ip}\0${bucket}`;
                    rateLimits.set(key, (rateLimits.get(key) ?? 0) + 1);
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith("INSERT INTO used_tokens")) {
                    const [tokenId, usedAt] = params;
                    if (usedTokens.has(tokenId)) {
                        throw new Error("D1_ERROR: UNIQUE constraint failed: used_tokens.token_id: SQLITE_CONSTRAINT");
                    }
                    usedTokens.set(tokenId, usedAt);
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith("INSERT INTO scores")) {
                    if (scoreInsertFails) {
                        throw new Error("D1_ERROR: score insert failed");
                    }
                    const [id, name, time_ms, distance_px, distance_km, score, secret, created_at] = params;
                    scores.set(id, { id, name, time_ms, distance_px, distance_km, score, secret, created_at });
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith("DELETE FROM rate_limits WHERE bucket < ?")) {
                    if (cleanupFails) throw new Error("D1_ERROR: cleanup failed");
                    const [cutoff] = params;
                    for (const key of rateLimits.keys()) {
                        const bucket = Number(key.split("\0")[1]);
                        if (bucket < cutoff) rateLimits.delete(key);
                    }
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith("DELETE FROM used_tokens WHERE used_at < ?")) {
                    if (cleanupFails) throw new Error("D1_ERROR: cleanup failed");
                    const [cutoff] = params;
                    for (const [id, usedAt] of usedTokens.entries()) {
                        if (usedAt < cutoff) usedTokens.delete(id);
                    }
                    return { meta: { changes: 1 } };
                }
                throw new Error(`Unsupported SQL run: ${s}`);
            },
            async first() {
                if (s.startsWith("SELECT count FROM rate_limits")) {
                    const [ip, bucket] = params;
                    const key = `${ip}\0${bucket}`;
                    return rateLimits.has(key) ? { count: rateLimits.get(key) } : null;
                }
                if (s.startsWith("SELECT id, title, body FROM laugh_tale_facts")) {
                    return facts.length ? facts[0] : null;
                }
                throw new Error(`Unsupported SQL first: ${s}`);
            },
            async all() {
                if (s.startsWith("SELECT id, name, time_ms, distance_px, distance_km, score, secret, created_at FROM scores")) {
                    if (listFails) throw new Error("D1_ERROR: select failed");
                    stats.scoreReads++;
                    const [limit] = params;
                    const rows = [...scores.values()]
                        .sort(
                            (a, b) =>
                                b.score - a.score ||
                                a.time_ms - b.time_ms ||
                                a.distance_px - b.distance_px ||
                                a.created_at - b.created_at,
                        )
                        .slice(0, limit);
                    return { results: rows };
                }
                throw new Error(`Unsupported SQL all: ${s}`);
            },
        };
    };

    return {
        facts,
        stats,
        prepare: (sql) => makeStatement(sql),
        async batch(stmts) {
            const scoresBackup = new Map(scores);
            const usedTokensBackup = new Map(usedTokens);
            const rateLimitsBackup = new Map(rateLimits);
            try {
                const results = [];
                for (const stmt of stmts) results.push(await stmt.run());
                return results;
            } catch (err) {
                scores.clear();
                for (const [k, v] of scoresBackup) scores.set(k, v);
                usedTokens.clear();
                for (const [k, v] of usedTokensBackup) usedTokens.set(k, v);
                rateLimits.clear();
                for (const [k, v] of rateLimitsBackup) rateLimits.set(k, v);
                throw err;
            }
        },
        _state: {
            scores,
            usedTokens,
            setFailScoreInsert: (v) => (scoreInsertFails = v),
            setFailCleanup: (v) => (cleanupFails = v),
            setFailList: (v) => (listFails = v),
        },
    };
}

function makeEnv(opts) {
    return { LEADERBOARD_DB: makeD1(opts), LEADERBOARD_SECRET: SECRET };
}

function makeReq(path, method, body, { origin = ORIGIN, headers = {} } = {}) {
    const h = { ...headers };
    if (origin !== null) h.origin = origin;
    if (body !== undefined) h["content-type"] = "application/json";
    return new Request(`${ORIGIN}${path}`, {
        method,
        headers: h,
        body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
}

test("computeScore strictly rewards faster time and shorter distance", () => {
    const base = computeScore(30_000, 6_000);
    assert.ok(computeScore(20_000, 6_000) > base, "faster time raises score");
    assert.ok(computeScore(45_000, 6_000) < base, "slower time lowers score");
    assert.ok(computeScore(30_000, 5_000) > base, "shorter distance raises score");
    assert.ok(computeScore(30_000, 8_000) < base, "longer distance lowers score");
});

test("sanitizeName strips control chars, collapses whitespace, caps length, and defaults", () => {
    assert.equal(sanitizeName("   Monkey\t\u0007  D.   Luffy   "), "Monkey D. Luffy");
    assert.equal(sanitizeName("   \n  "), "Anonymous Sailor");
    assert.equal(sanitizeName("A".repeat(40)).length, 20);
});

test("returns 503 when D1 binding or secret is missing", async () => {
    assert.equal((await onRequest({ request: makeReq("/api/leaderboard", "GET"), env: {} })).status, 503);
    assert.equal((await onStart({ request: makeReq("/api/leaderboard/start", "POST", {}), env: {} })).status, 503);
    assert.equal(
        (await onRequest({ request: makeReq("/api/leaderboard", "GET"), env: { LEADERBOARD_DB: makeD1() } })).status,
        503,
    );
});

test("enforces same-origin on start and submit requests", async () => {
    const env = makeEnv();
    assert.equal(
        (await onStart({ request: makeReq("/api/leaderboard/start", "POST", {}, { origin: "https://evil.example" }), env }))
            .status,
        403,
    );
    assert.equal(
        (await onStart({ request: makeReq("/api/leaderboard/start", "POST", {}, { origin: null }), env })).status,
        403,
    );
    assert.equal(
        (await onRequest({ request: makeReq("/api/leaderboard", "POST", {}, { origin: "https://evil.example" }), env }))
            .status,
        403,
    );
    assert.equal(
        (
            await onStart({
                request: makeReq("/api/leaderboard/start", "POST", {}, { origin: null, headers: { referer: `${ORIGIN}/` } }),
                env,
            })
        ).status,
        200,
    );
});

test("signed run token lifecycle, server-authoritative secret & score, replay protection, and ranking", async () => {
    const env = makeEnv();

    // Verify /start issues a real HMAC token.
    const startRes = await onStart({
        request: makeReq("/api/leaderboard/start", "POST", { secret: true }),
        env,
    });
    assert.equal(startRes.status, 200);
    const startData = await startRes.json();
    assert.equal(startData.ok, true);
    assert.equal(typeof startData.token, "string");

    // Backdated tokens represent realistic elapsed wall-clock runs.
    const now = Date.now();
    const luffyToken = await signRunToken({ id: "tok-luffy", startedAt: now - 35_000, secret: true }, SECRET);
    const usoppToken = await signRunToken({ id: "tok-usopp", startedAt: now - 90_000, secret: false }, SECRET);

    const usopp = await onRequest({
        request: makeReq("/api/leaderboard", "POST", {
            name: "  Usopp  ",
            timeMs: 60_000,
            distancePx: 8_000,
            secret: true, // Spoofed! Must be ignored in favor of token.secret (false)
            score: 99_999_999_999, // Spoofed! Must be recomputed server-side
            token: usoppToken,
        }),
        env,
    });
    assert.equal(usopp.status, 201);
    const usoppData = await usopp.json();
    assert.equal(usoppData.entry.name, "Usopp");
    assert.equal(usoppData.entry.secret, false, "secret comes strictly from signed token");
    assert.equal(usoppData.entry.score, computeScore(60_000, 8_000));
    assert.equal(usoppData.rank, 1);

    const luffy = await onRequest({
        request: makeReq("/api/leaderboard", "POST", {
            name: "Luffy",
            timeMs: 25_000,
            distancePx: 6_000,
            token: luffyToken,
        }),
        env,
    });
    assert.equal(luffy.status, 201);
    const luffyData = await luffy.json();
    assert.equal(luffyData.entry.secret, true);
    assert.equal(luffyData.rank, 1);
    assert.deepEqual(luffyData.entries.map((e) => e.name), ["Luffy", "Usopp"]);

    // Replay of the exact same token must be rejected with 409.
    const replay = await onRequest({
        request: makeReq("/api/leaderboard", "POST", {
            name: "Luffy Again",
            timeMs: 25_000,
            distancePx: 6_000,
            token: luffyToken,
        }),
        env,
    });
    assert.equal(replay.status, 409);

    // Cap check: GET returns at most MAX_ENTRIES (50).
    for (let i = 0; i < MAX_ENTRIES + 5; i++) {
        const tok = await signRunToken({ id: `tok-fill-${i}`, startedAt: now - 180_000, secret: false }, SECRET);
        const res = await onRequest({
            request: makeReq(
                "/api/leaderboard",
                "POST",
                { name: `Sailor ${i}`, timeMs: 120_000 + i * 1000, distancePx: 10_000 },
                { headers: { "cf-connecting-ip": `10.0.0.${i}` } },
            ),
            env,
        });
        assert.equal(res.status, 401, "missing token rejected");
        const okRes = await onRequest({
            request: makeReq(
                "/api/leaderboard",
                "POST",
                { name: `Sailor ${i}`, timeMs: 120_000 + i * 1000, distancePx: 10_000, token: tok },
                { headers: { "cf-connecting-ip": `10.0.1.${i}` } },
            ),
            env,
        });
        assert.equal(okRes.status, 201);
    }

    const listRes = await onRequest({ request: makeReq("/api/leaderboard", "GET"), env });
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.mode, "global");
    assert.equal(listData.entries.length, MAX_ENTRIES);
    assert.equal(listData.entries[0].name, "Luffy");
    assert.equal(listData.entries[0].secret, true);
});

test("rejects tampered tokens, impossible time/distance/speed, bad methods, and enforces rate limit", async () => {
    const env = makeEnv();
    const now = Date.now();
    const validTok = await signRunToken({ id: "tok-valid", startedAt: now - 60_000, secret: false }, SECRET);
    const freshTok = await signRunToken({ id: "tok-fresh", startedAt: now - 500, secret: false }, SECRET);

    assert.equal((await onRequest({ request: makeReq("/api/leaderboard", "DELETE"), env })).status, 405);
    assert.equal((await onRequest({ request: makeReq("/api/leaderboard", "OPTIONS"), env })).status, 204);
    assert.equal((await onStart({ request: makeReq("/api/leaderboard/start", "GET"), env })).status, 405);
    assert.equal((await onRequest({ request: makeReq("/api/leaderboard", "POST", "{not-json"), env })).status, 400);

    // Tampered token signature.
    const tampered = `${validTok.slice(0, -1)}${validTok.endsWith("a") ? "b" : "a"}`;
    assert.equal(
        (
            await onRequest({
                request: makeReq("/api/leaderboard", "POST", { name: "Zoro", timeMs: 20_000, distancePx: 6_000, token: tampered }),
                env,
            })
        ).status,
        401,
    );

    // Submitted too soon after token issuance.
    assert.equal(
        (
            await onRequest({
                request: makeReq("/api/leaderboard", "POST", { name: "Zoro", timeMs: 10_000, distancePx: 6_000, token: freshTok }),
                env,
            })
        ).status,
        400,
    );

    // Too fast / too short / impossible speed / exceeds wall clock.
    assert.equal(
        (
            await onRequest({
                request: makeReq("/api/leaderboard", "POST", { name: "Zoro", timeMs: 1_000, distancePx: 6_000, token: validTok }),
                env,
            })
        ).status,
        400,
    );
    assert.equal(
        (
            await onRequest({
                request: makeReq("/api/leaderboard", "POST", { name: "Zoro", timeMs: 90_000, distancePx: 6_000, token: validTok }),
                env,
            })
        ).status,
        400,
    );
    assert.equal(
        (
            await onRequest({
                request: makeReq("/api/leaderboard", "POST", { name: "Zoro", timeMs: 20_000, distancePx: 500, token: validTok }),
                env,
            })
        ).status,
        400,
    );
    assert.equal(
        (
            await onRequest({
                request: makeReq("/api/leaderboard", "POST", { name: "Zoro", timeMs: 4_000, distancePx: 25_000, token: validTok }),
                env,
            })
        ).status,
        400,
    );

    // Per-IP rate limit (10 POST/min).
    for (let i = 0; i < 10; i++) {
        const res = await onRequest({
            request: makeReq(
                "/api/leaderboard",
                "POST",
                { name: `Nami ${i}`, timeMs: 20_000, distancePx: 6_000, token: "bad.sig" },
                { headers: { "cf-connecting-ip": "1.2.3.4" } },
            ),
            env,
        });
        assert.equal(res.status, 401);
    }
    const limited = await onRequest({
        request: makeReq(
            "/api/leaderboard",
            "POST",
            { name: "Nami 11", timeMs: 20_000, distancePx: 6_000, token: "bad.sig" },
            { headers: { "cf-connecting-ip": "1.2.3.4" } },
        ),
        env,
    });
    assert.equal(limited.status, 429);
});

test("atomic batch rolls back used_tokens on score insert failure and maps only duplicate tokens to 409", async () => {
    const env = makeEnv({ failScoreInsert: true });
    const now = Date.now();
    const tok = await signRunToken({ id: "tok-rollback", startedAt: now - 30_000, secret: false }, SECRET);

    await assert.rejects(
        () =>
            onRequest({
                request: makeReq("/api/leaderboard", "POST", {
                    name: "Sanji",
                    timeMs: 20_000,
                    distancePx: 6_000,
                    token: tok,
                }),
                env,
            }),
        /score insert failed/,
    );
    assert.equal(env.LEADERBOARD_DB._state.usedTokens.has("tok-rollback"), false, "token must not be burned on rollback");
    assert.equal(env.LEADERBOARD_DB._state.scores.size, 0, "no score row committed");

    // Once score writes succeed, the unburned token can be submitted cleanly.
    env.LEADERBOARD_DB._state.setFailScoreInsert(false);
    const ok = await onRequest({
        request: makeReq("/api/leaderboard", "POST", {
            name: "Sanji",
            timeMs: 20_000,
            distancePx: 6_000,
            token: tok,
        }),
        env,
    });
    assert.equal(ok.status, 201);
    assert.equal(env.LEADERBOARD_DB._state.usedTokens.has("tok-rollback"), true);
    assert.equal(env.LEADERBOARD_DB._state.scores.size, 1);

    // Replaying the same token hits plain INSERT UNIQUE constraint and returns 409.
    const dup = await onRequest({
        request: makeReq("/api/leaderboard", "POST", {
            name: "Sanji Again",
            timeMs: 20_000,
            distancePx: 6_000,
            token: tok,
        }),
        env,
    });
    assert.equal(dup.status, 409);
    assert.equal(env.LEADERBOARD_DB._state.scores.size, 1);
});

test("best-effort cleanup and refresh failures still return 201 after score commit", async () => {
    const env = makeEnv({ failCleanup: true, failList: true });
    const now = Date.now();
    const tok = await signRunToken({ id: "tok-201", startedAt: now - 30_000, secret: false }, SECRET);

    const res = await onRequest({
        request: makeReq("/api/leaderboard", "POST", {
            name: "Chopper",
            timeMs: 22_000,
            distancePx: 6_000,
            token: tok,
        }),
        env,
    });
    assert.equal(res.status, 201);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.mode, "global");
    assert.equal(data.entry.name, "Chopper");
    assert.equal(data.rank, null);
    assert.equal(data.entries, null);
    assert.equal(env.LEADERBOARD_DB._state.scores.size, 1);
    assert.equal(env.LEADERBOARD_DB._state.usedTokens.has("tok-201"), true);
});

test("start API ignores spoofed secret flag and verifies hashed or custom Easter Egg codes", async () => {
    const env = makeEnv();
    env.EASTER_EGG_CODES = "sunnygo";

    const spoofRes = await onStart({
        request: makeReq("/api/leaderboard/start", "POST", { secret: true }),
        env,
    });
    assert.equal(spoofRes.status, 200);
    const spoofToken = (await spoofRes.json()).token;
    const spoofBack = await signRunToken(
        { id: "tok-spoof-check", startedAt: Date.now() - 20_000, secret: false },
        SECRET,
    );
    assert.ok(spoofBack);
    // Decode payload segment to assert the server did NOT honor { secret: true }.
    const decodePayload = (tok) =>
        JSON.parse(Buffer.from(tok.split(".")[0].replaceAll("-", "+").replaceAll("_", "/"), "base64").toString("utf8"));
    assert.equal(decodePayload(spoofToken).secret, false, "spoofed { secret: true } ignored");

    const codeRes = await onStart({
        request: makeReq("/api/leaderboard/start", "POST", { code: "o|n|e|p|i|e|c|e" }),
        env,
    });
    assert.equal(codeRes.status, 200);
    assert.equal(decodePayload((await codeRes.json()).token).secret, true, "valid built-in code hash verified");

    const customRes = await onStart({
        request: makeReq("/api/leaderboard/start", "POST", { code: "s|u|n|n|y|g|o" }),
        env,
    });
    assert.equal(customRes.status, 200);
    assert.equal(decodePayload((await customRes.json()).token).secret, true, "custom EASTER_EGG_CODES verified");
});

test("laugh-tale endpoint is POST-only, requires < 30s verified token, returns D1 fact, and leaves token usable for score submit", async () => {
    const env = makeEnv();
    env.LEADERBOARD_DB.facts.push({ id: 1, title: "Origin Story", body: "Built a custom Bloodpress theme for this site." });

    // Facts are never publicly readable via GET.
    assert.equal((await onLaughTale({ request: makeReq("/api/rewards/laugh-tale", "GET"), env })).status, 405);
    assert.equal(
        (await onLaughTale({ request: makeReq("/api/rewards/laugh-tale", "POST", {}, { origin: "https://evil.example" }), env }))
            .status,
        403,
    );
    assert.equal(
        (await onLaughTale({ request: makeReq("/api/rewards/laugh-tale", "POST", { token: "bad.sig", timeMs: 20_000, distancePx: 6_000 }), env }))
            .status,
        401,
    );

    const now = Date.now();
    const slowTok = await signRunToken({ id: "tok-slow", startedAt: now - 40_000, secret: false }, SECRET);
    assert.equal(
        (await onLaughTale({ request: makeReq("/api/rewards/laugh-tale", "POST", { token: slowTok, timeMs: 35_000, distancePx: 6_000 }), env }))
            .status,
        403,
    );

    const fastTok = await signRunToken({ id: "tok-fast", startedAt: now - 22_000, secret: false }, SECRET);
    const factRes = await onLaughTale({
        request: makeReq("/api/rewards/laugh-tale", "POST", { token: fastTok, timeMs: 20_000, distancePx: 6_000 }),
        env,
    });
    assert.equal(factRes.status, 200);
    const factData = await factRes.json();
    assert.equal(factData.ok, true);
    assert.deepEqual(factData.fact, { id: 1, title: "Origin Story", body: "Built a custom Bloodpress theme for this site." });

    // Same token must still be accepted by POST /api/leaderboard afterward!
    const scoreRes = await onRequest({
        request: makeReq("/api/leaderboard", "POST", { name: "Robin", token: fastTok, timeMs: 20_000, distancePx: 6_000 }),
        env,
    });
    assert.equal(scoreRes.status, 201);
});

test("GET /api/leaderboard uses Edge Cache, ETag, 304 Not Modified, and write-through refresh on POST", async () => {
    const env = makeEnv();
    const cacheStore = new Map();
    const cache = {
        async match(req) {
            const hit = cacheStore.get(req.url);
            return hit ? hit.clone() : undefined;
        },
        async put(req, res) {
            cacheStore.set(req.url, res.clone());
        },
    };

    // First GET hits D1 once and populates edge cache + ETag.
    const first = await handleLeaderboardRequest({ request: makeReq("/api/leaderboard", "GET"), env, cache });
    assert.equal(first.status, 200);
    assert.equal(env.LEADERBOARD_DB.stats.scoreReads, 1);
    const etag1 = first.headers.get("etag");
    assert.ok(etag1 && etag1.startsWith('W/"'));
    assert.equal(first.headers.get("cache-control"), "public, max-age=15, s-maxage=60, stale-while-revalidate=300");

    // Second GET hits edge cache with zero extra D1 reads.
    const second = await handleLeaderboardRequest({ request: makeReq("/api/leaderboard", "GET"), env, cache });
    assert.equal(second.status, 200);
    assert.equal(env.LEADERBOARD_DB.stats.scoreReads, 1);
    assert.equal(second.headers.get("etag"), etag1);

    // Conditional GET with matching ETag returns 304 with empty body and zero extra D1 reads.
    const notMod = await handleLeaderboardRequest({
        request: makeReq("/api/leaderboard", "GET", undefined, { headers: { "if-none-match": etag1 } }),
        env,
        cache,
    });
    assert.equal(notMod.status, 304);
    assert.equal(await notMod.text(), "");
    assert.equal(notMod.headers.get("etag"), etag1);
    assert.equal(env.LEADERBOARD_DB.stats.scoreReads, 1);

    // POST writes through to the edge cache with a fresh ETag.
    const tok = await signRunToken({ id: "tok-cache", startedAt: Date.now() - 25_000, secret: false }, SECRET);
    const postRes = await handleLeaderboardRequest({
        request: makeReq("/api/leaderboard", "POST", { name: "Franky", token: tok, timeMs: 20_000, distancePx: 6_000 }),
        env,
        cache,
    });
    assert.equal(postRes.status, 201);
    const readsAfterPost = env.LEADERBOARD_DB.stats.scoreReads;
    const etag2 = postRes.headers.get("etag");
    assert.ok(etag2 && etag2 !== etag1, "POST refreshes ETag");

    // GET with stale ETag serves the updated cached response with zero extra D1 reads.
    const afterPost = await handleLeaderboardRequest({
        request: makeReq("/api/leaderboard", "GET", undefined, { headers: { "if-none-match": etag1 } }),
        env,
        cache,
    });
    assert.equal(afterPost.status, 200);
    assert.equal(afterPost.headers.get("etag"), etag2);
    assert.equal(env.LEADERBOARD_DB.stats.scoreReads, readsAfterPost);
    const data = await afterPost.json();
    assert.equal(data.entries[0].name, "Franky");

    // GET with fresh ETag returns 304 again with zero extra D1 reads.
    const freshNotMod = await handleLeaderboardRequest({
        request: makeReq("/api/leaderboard", "GET", undefined, { headers: { "if-none-match": etag2 } }),
        env,
        cache,
    });
    assert.equal(freshNotMod.status, 304);
    assert.equal(env.LEADERBOARD_DB.stats.scoreReads, readsAfterPost);
});
