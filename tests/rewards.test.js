import assert from "node:assert/strict";
import { test } from "node:test";
import { signRunToken } from "../cloudflare/leaderboard.js";
import {
    handlePintClaimRequest,
    PINTWISE_API_URL,
    PINTWISE_URL,
    PINT_GLOBAL_DAILY_CAP,
} from "../cloudflare/rewards.js";
import { onRequest as onLeaderboard } from "../functions/api/leaderboard.js";
import { onRequest as onLaughTale } from "../functions/api/rewards/laugh-tale.js";
import { onRequest as onPintClaim } from "../functions/api/rewards/pint-claim.js";

const ORIGIN = "https://vsslog.dev";
const SECRET = "test-hmac-secret-value-for-d1-rewards";

function makeD1() {
    const scores = new Map();
    const usedTokens = new Map();
    const rateLimits = new Map();
    const pintClaims = new Map();
    const facts = [];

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
                    const [id, name, time_ms, distance_px, distance_km, score, secret, created_at] = params;
                    scores.set(id, { id, name, time_ms, distance_px, distance_km, score, secret, created_at });
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith("INSERT INTO pint_claims")) {
                    const [
                        token_id,
                        winner_name,
                        winner_key,
                        ip_key,
                        created_at,
                        checkToken,
                        checkName,
                        checkIp,
                        windowStart,
                        cap,
                    ] = params;
                    const rows = [...pintClaims.values()];
                    const blocked =
                        pintClaims.has(checkToken) ||
                        rows.some((row) => row.winner_key === checkName) ||
                        rows.some((row) => row.ip_key === checkIp) ||
                        rows.filter((row) => row.created_at > windowStart).length >= cap;
                    if (blocked) return { meta: { changes: 0 } };
                    if (pintClaims.has(token_id)) {
                        throw new Error("UNIQUE constraint failed: pint_claims.token_id");
                    }
                    pintClaims.set(token_id, {
                        token_id,
                        winner_name,
                        winner_key,
                        ip_key,
                        pintwise_id: null,
                        created_at,
                    });
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith("UPDATE pint_claims SET pintwise_id = ? WHERE token_id = ?")) {
                    const [pintwise_id, token_id] = params;
                    const row = pintClaims.get(token_id);
                    if (!row) return { meta: { changes: 0 } };
                    row.pintwise_id = pintwise_id;
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith("DELETE FROM pint_claims WHERE token_id = ?")) {
                    const [token_id] = params;
                    return { meta: { changes: pintClaims.delete(token_id) ? 1 : 0 } };
                }
                if (s.startsWith("DELETE FROM rate_limits WHERE bucket < ?")) {
                    const [cutoff] = params;
                    for (const key of rateLimits.keys()) {
                        const bucket = Number(key.split("\0")[1]);
                        if (bucket < cutoff) rateLimits.delete(key);
                    }
                    return { meta: { changes: 1 } };
                }
                if (s.startsWith("DELETE FROM used_tokens WHERE used_at < ?")) {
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
                if (s.startsWith("SELECT winner_name, pintwise_id FROM pint_claims WHERE token_id = ?")) {
                    const [token_id] = params;
                    const row = pintClaims.get(token_id);
                    return row ? { winner_name: row.winner_name, pintwise_id: row.pintwise_id } : null;
                }
                if (s.startsWith("SELECT token_id FROM pint_claims WHERE token_id = ?")) {
                    const [token_id] = params;
                    return pintClaims.has(token_id) ? { token_id } : null;
                }
                if (s.startsWith("SELECT token_id FROM pint_claims WHERE winner_key = ?")) {
                    const [winner_key] = params;
                    const row = [...pintClaims.values()].find((r) => r.winner_key === winner_key);
                    return row ? { token_id: row.token_id } : null;
                }
                if (s.startsWith("SELECT token_id FROM pint_claims WHERE ip_key = ?")) {
                    const [ip_key] = params;
                    const row = [...pintClaims.values()].find((r) => r.ip_key === ip_key);
                    return row ? { token_id: row.token_id } : null;
                }
                if (s.startsWith("SELECT COUNT(*) AS count FROM pint_claims WHERE created_at > ?")) {
                    const [windowStart] = params;
                    return {
                        count: [...pintClaims.values()].filter((row) => row.created_at > windowStart).length,
                    };
                }
                throw new Error(`Unsupported SQL first: ${s}`);
            },
            async all() {
                if (s.startsWith("SELECT id, name, time_ms, distance_px, distance_km, score, secret, created_at FROM scores")) {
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
        pintClaims,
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
    };
}

function makeEnv() {
    return { LEADERBOARD_DB: makeD1(), LEADERBOARD_SECRET: SECRET };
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

test("laugh-tale endpoint returns fact only for normal < 30s runs, fact + drink claimToken for secret < 30s runs, and leaves token usable for score submit", async () => {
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
    // Normal < 30s run unlocks Laugh Tale with the fact only (no drink reward, no claimToken).
    const normalFastTok = await signRunToken({ id: "tok-normal-fast", startedAt: now - 22_000, secret: false }, SECRET);
    const normalFactRes = await onLaughTale({
        request: makeReq("/api/rewards/laugh-tale", "POST", { token: normalFastTok, timeMs: 20_000, distancePx: 6_000 }),
        env,
    });
    assert.equal(normalFactRes.status, 200);
    const normalFactData = await normalFactRes.json();
    assert.equal(normalFactData.ok, true);
    assert.deepEqual(normalFactData.fact, { id: 1, title: "Origin Story", body: "Built a custom Bloodpress theme for this site." });
    assert.deepEqual(normalFactData.pintJackpot, { won: false });

    // Normal run token must still be accepted by POST /api/leaderboard afterward.
    const normalScoreRes = await onLeaderboard({
        request: makeReq("/api/leaderboard", "POST", { name: "Nami", token: normalFastTok, timeMs: 20_000, distancePx: 6_000 }),
        env,
    });
    assert.equal(normalScoreRes.status, 201);

    // Slow > 30s normal and secret runs must be rejected with 403.
    const slowNormalTok = await signRunToken({ id: "tok-slow-normal", startedAt: now - 40_000, secret: false }, SECRET);
    assert.equal(
        (await onLaughTale({ request: makeReq("/api/rewards/laugh-tale", "POST", { token: slowNormalTok, timeMs: 35_000, distancePx: 6_000 }), env }))
            .status,
        403,
    );
    const slowTok = await signRunToken({ id: "tok-slow", startedAt: now - 40_000, secret: true }, SECRET);
    assert.equal(
        (await onLaughTale({ request: makeReq("/api/rewards/laugh-tale", "POST", { token: slowTok, timeMs: 35_000, distancePx: 6_000 }), env }))
            .status,
        403,
    );

    const fastTok = await signRunToken({ id: "tok-fast", startedAt: now - 22_000, secret: true }, SECRET);
    const factRes = await onLaughTale({
        request: makeReq("/api/rewards/laugh-tale", "POST", { token: fastTok, timeMs: 20_000, distancePx: 6_000 }),
        env,
    });
    assert.equal(factRes.status, 200);
    const factData = await factRes.json();
    assert.equal(factData.ok, true);
    assert.deepEqual(factData.fact, { id: 1, title: "Origin Story", body: "Built a custom Bloodpress theme for this site." });
    assert.equal(factData.pintJackpot.won, true);
    assert.equal(factData.pintJackpot.claimed, false);
    assert.equal(factData.pintJackpot.winnerName, null);
    assert.equal(factData.pintJackpot.pintwiseId, null);
    assert.equal(factData.pintJackpot.pintwiseUrl, PINTWISE_URL);
    assert.equal(typeof factData.pintJackpot.claimToken, "string");
    assert.ok(factData.pintJackpot.claimToken.includes("."), "returns signed claimToken");

    // Same run token must still be accepted by POST /api/leaderboard afterward!
    const scoreRes = await onLeaderboard({
        request: makeReq("/api/leaderboard", "POST", { name: "Robin", token: fastTok, timeMs: 20_000, distancePx: 6_000 }),
        env,
    });
    assert.equal(scoreRes.status, 201);
});

test("handlePintClaimRequest requires Laugh Tale claimToken, validates name, calls Pintwise, blocks duplicates, and rolls back on 502", async () => {
    const env = makeEnv();
    env.LEADERBOARD_DB.facts.push({ id: 1, title: "Ale", body: "Cheers!" });
    const now = Date.now();
    const normalTok = await signRunToken({ id: "tok-normal", startedAt: now - 25_000, secret: false }, SECRET);
    const rawSecretTok = await signRunToken({ id: "tok-secret-raw", startedAt: now - 25_000, secret: true }, SECRET);

    assert.equal((await onPintClaim({ request: makeReq("/api/rewards/pint-claim", "GET"), env })).status, 405);
    assert.equal((await onPintClaim({ request: makeReq("/api/rewards/pint-claim", "OPTIONS"), env })).status, 204);
    assert.equal(
        (await onPintClaim({ request: makeReq("/api/rewards/pint-claim", "POST", {}, { origin: "https://evil.example" }), env }))
            .status,
        403,
    );

    // Non-secret token rejected with 403.
    const normalRes = await handlePintClaimRequest({
        request: makeReq("/api/rewards/pint-claim", "POST", { token: normalTok, name: "Nami" }),
        env,
        fetchImpl: async () => {
            throw new Error("Pintwise must not be called for non-secret runs");
        },
    });
    assert.equal(normalRes.status, 403);

    // Raw secret token (without laughTale: true from /api/rewards/laugh-tale) rejected with 403.
    const rawSecretRes = await handlePintClaimRequest({
        request: makeReq("/api/rewards/pint-claim", "POST", { token: rawSecretTok, name: "Nami" }),
        env,
        fetchImpl: async () => {
            throw new Error("Pintwise must not be called without Laugh Tale verification");
        },
    });
    assert.equal(rawSecretRes.status, 403);

    // Earn a verified claimToken via /api/rewards/laugh-tale.
    const ltRes = await onLaughTale({
        request: makeReq("/api/rewards/laugh-tale", "POST", { token: rawSecretTok, timeMs: 18_000, distancePx: 6_000 }),
        env,
    });
    assert.equal(ltRes.status, 200);
    const claimToken = (await ltRes.json()).pintJackpot.claimToken;
    assert.ok(claimToken);

    // Blank / control-only / "Vikas" names rejected with 400.
    for (const badName of ["", "   ", "\u0007", "Vikas", "  vikas  "]) {
        const res = await handlePintClaimRequest({
            request: makeReq("/api/rewards/pint-claim", "POST", { claimToken, name: badName }),
            env,
            fetchImpl: async () => {
                throw new Error("Pintwise must not be called for invalid names");
            },
        });
        assert.equal(res.status, 400, `expected 400 for name=${JSON.stringify(badName)}`);
    }

    // Pintwise failure rolls back reservation and returns 502 so winner can retry.
    const failRes = await handlePintClaimRequest({
        request: makeReq("/api/rewards/pint-claim", "POST", { claimToken, name: "Zoro" }),
        env,
        fetchImpl: async () => new Response("boom", { status: 500 }),
    });
    assert.equal(failRes.status, 502);
    assert.equal(env.LEADERBOARD_DB.pintClaims.size, 0, "claim rolled back on 502");

    // Retry succeeds with 201 and forwards expected payload to Pintwise.
    let sentRequest = null;
    const okRes = await handlePintClaimRequest({
        request: makeReq("/api/rewards/pint-claim", "POST", { claimToken, name: "  Zoro  " }),
        env,
        fetchImpl: async (url, init) => {
            sentRequest = { url, method: init.method, headers: init.headers, body: JSON.parse(init.body) };
            return new Response(JSON.stringify({ id: "pint-123" }), {
                status: 201,
                headers: { "content-type": "application/json" },
            });
        },
    });
    assert.equal(okRes.status, 201);
    const okData = await okRes.json();
    assert.deepEqual(okData, {
        ok: true,
        winnerName: "Zoro",
        pintwiseId: "pint-123",
        pintwiseUrl: PINTWISE_URL,
    });
    assert.equal(sentRequest.url, PINTWISE_API_URL);
    assert.equal(sentRequest.method, "POST");
    assert.deepEqual(sentRequest.body, {
        debtor: "Vikas",
        creditor: "Zoro",
        description: "Reached Laugh Tale on the secret voyage on vsslog.dev!",
        amount: 1,
    });

    // Laugh Tale lookup now reports claimed: true with winner details and no claimToken.
    const ltAfter = await onLaughTale({
        request: makeReq("/api/rewards/laugh-tale", "POST", { token: rawSecretTok, timeMs: 18_000, distancePx: 6_000 }),
        env,
    });
    assert.deepEqual((await ltAfter.json()).pintJackpot, {
        won: true,
        claimed: true,
        winnerName: "Zoro",
        pintwiseId: "pint-123",
        pintwiseUrl: PINTWISE_URL,
    });

    // Duplicate claim rejected with 409.
    const dupRes = await handlePintClaimRequest({
        request: makeReq("/api/rewards/pint-claim", "POST", { token: claimToken, name: "Zoro" }),
        env,
        fetchImpl: async () => {
            throw new Error("Pintwise must not be called for duplicate claims");
        },
    });
    assert.equal(dupRes.status, 409);
});

function makePintwiseD1({ failInsert = false } = {}) {
    const entries = [];
    let nextId = 41;
    let shouldFail = failInsert;
    const makeStatement = (sql, params = []) => {
        const s = sql.replace(/\s+/g, " ").trim();
        return {
            bind(...values) {
                return makeStatement(sql, values);
            },
            async run() {
                if (s.startsWith("INSERT INTO pint_entries")) {
                    if (shouldFail) throw new Error("D1_ERROR: pint_entries insert failed");
                    const [debtor, creditor, description, amount, date_created, status] = params;
                    const id = nextId++;
                    entries.push({ id, debtor, creditor, description, amount, date_created, status });
                    return { meta: { changes: 1, last_row_id: id } };
                }
                throw new Error(`Unsupported Pintwise SQL run: ${s}`);
            },
        };
    };
    return {
        entries,
        setFailInsert: (v) => (shouldFail = v),
        prepare: (sql) => makeStatement(sql),
    };
}

function pintwiseOk() {
    return async () =>
        new Response(JSON.stringify({ id: "pint-test" }), {
            status: 201,
            headers: { "content-type": "application/json" },
        });
}

function makeClaimRequest(claimToken, name, ip) {
    return makeReq(
        "/api/rewards/pint-claim",
        "POST",
        { claimToken, name },
        { headers: { "cf-connecting-ip": ip } },
    );
}

test("pint claims allow only one drink per normalized name", async () => {
    const env = makeEnv();
    const now = Date.now();
    const firstTok = await signRunToken(
        { id: "name-1", startedAt: now - 1_000, secret: true, laughTale: true },
        SECRET,
    );
    const secondTok = await signRunToken(
        { id: "name-2", startedAt: now - 1_000, secret: true, laughTale: true },
        SECRET,
    );

    const okRes = await handlePintClaimRequest({
        request: makeClaimRequest(firstTok, "Zoro", "203.0.113.1"),
        env,
        fetchImpl: pintwiseOk(),
    });
    assert.equal(okRes.status, 201);

    const dupRes = await handlePintClaimRequest({
        request: makeClaimRequest(secondTok, "  zoro  ", "203.0.113.2"),
        env,
        fetchImpl: async () => {
            throw new Error("Pintwise must not be called for a duplicate name");
        },
    });
    assert.equal(dupRes.status, 409);
    assert.match((await dupRes.json()).error, /name has already been claimed/i);
    assert.equal(env.LEADERBOARD_DB.pintClaims.size, 1);
});

test("pint claims allow only one drink per IP forever", async () => {
    const env = makeEnv();
    const now = Date.now();
    const firstTok = await signRunToken(
        { id: "ip-1", startedAt: now - 1_000, secret: true, laughTale: true },
        SECRET,
    );
    const secondTok = await signRunToken(
        { id: "ip-2", startedAt: now - 1_000, secret: true, laughTale: true },
        SECRET,
    );

    const okRes = await handlePintClaimRequest({
        request: makeClaimRequest(firstTok, "Nami", "198.51.100.7"),
        env,
        fetchImpl: pintwiseOk(),
    });
    assert.equal(okRes.status, 201);

    // Even after the daily global window has passed, the same IP stays blocked forever.
    env.LEADERBOARD_DB.pintClaims.get("ip-1").created_at = now - 10 * 86_400_000;

    const dupIpRes = await handlePintClaimRequest({
        request: makeClaimRequest(secondTok, "Robin", "198.51.100.7"),
        env,
        fetchImpl: async () => {
            throw new Error("Pintwise must not be called for a duplicate IP");
        },
    });
    assert.equal(dupIpRes.status, 409);
    assert.match((await dupIpRes.json()).error, /network has already been claimed/i);
    assert.equal(env.LEADERBOARD_DB.pintClaims.size, 1);
});

test("pint claims enforce the rolling global daily cap", async () => {
    assert.equal(PINT_GLOBAL_DAILY_CAP, 3);
    const env = makeEnv();
    const now = Date.now();
    let pintwiseCalls = 0;
    const countingFetch = async () => {
        pintwiseCalls++;
        return new Response(JSON.stringify({ id: `pint-${pintwiseCalls}` }), {
            status: 201,
            headers: { "content-type": "application/json" },
        });
    };

    for (const [i, name] of ["A", "B", "C"].entries()) {
        const tok = await signRunToken(
            { id: `global-${i + 1}`, startedAt: now - 1_000, secret: true, laughTale: true },
            SECRET,
        );
        const res = await handlePintClaimRequest({
            request: makeClaimRequest(tok, name, `192.0.2.${i + 1}`),
            env,
            fetchImpl: countingFetch,
        });
        assert.equal(res.status, 201, `claim ${name} should succeed`);
    }

    const blockedTok = await signRunToken(
        { id: "global-4", startedAt: now - 1_000, secret: true, laughTale: true },
        SECRET,
    );
    const blockedRes = await handlePintClaimRequest({
        request: makeClaimRequest(blockedTok, "D", "192.0.2.4"),
        env,
        fetchImpl: async () => {
            throw new Error("Pintwise must not be called once the daily cap is reached");
        },
    });
    assert.equal(blockedRes.status, 429);
    assert.match((await blockedRes.json()).error, /claimed for now/i);
    assert.equal(pintwiseCalls, 3);
    assert.equal(env.LEADERBOARD_DB.pintClaims.size, 3);

    // Once the claims fall outside the rolling 24h window, a new name+IP can claim again.
    for (const row of env.LEADERBOARD_DB.pintClaims.values()) {
        row.created_at = Date.now() - 2 * 86_400_000;
    }
    const laterTok = await signRunToken(
        { id: "global-5", startedAt: now - 1_000, secret: true, laughTale: true },
        SECRET,
    );
    const laterRes = await handlePintClaimRequest({
        request: makeClaimRequest(laterTok, "E", "192.0.2.5"),
        env,
        fetchImpl: countingFetch,
    });
    assert.equal(laterRes.status, 201);
    assert.equal(pintwiseCalls, 4);
});

test("PINT_GLOBAL_DAILY_CAP overrides the default global claim cap", async () => {
    const env = makeEnv();
    env.PINT_GLOBAL_DAILY_CAP = "1";
    const now = Date.now();
    const firstTok = await signRunToken(
        { id: "cap-env-1", startedAt: now - 1_000, secret: true, laughTale: true },
        SECRET,
    );
    const secondTok = await signRunToken(
        { id: "cap-env-2", startedAt: now - 1_000, secret: true, laughTale: true },
        SECRET,
    );

    const firstRes = await handlePintClaimRequest({
        request: makeClaimRequest(firstTok, "Franky", "203.0.113.10"),
        env,
        fetchImpl: pintwiseOk(),
    });
    assert.equal(firstRes.status, 201);

    const secondRes = await handlePintClaimRequest({
        request: makeClaimRequest(secondTok, "Brook", "203.0.113.11"),
        env,
        fetchImpl: async () => {
            throw new Error("Pintwise must not be called when the env cap is 1");
        },
    });
    assert.equal(secondRes.status, 429);
});

test("handlePintClaimRequest writes directly to PINTWISE_DB binding when configured", async () => {
    const env = makeEnv();
    const pintDb = makePintwiseD1({ failInsert: true });
    env.PINTWISE_DB = pintDb;
    const now = Date.now();
    const winId = "tok-direct-db";
    const winTok = await signRunToken({ id: winId, startedAt: now - 25_000, secret: true, laughTale: true }, SECRET);

    const noFetch = async () => {
        throw new Error("HTTP fetch must not be used when PINTWISE_DB is bound");
    };

    // Failed D1 insert rolls back pint_claims and returns 502 so winner can retry.
    const failRes = await handlePintClaimRequest({
        request: makeReq("/api/rewards/pint-claim", "POST", { token: winTok, name: "Usopp" }),
        env,
        fetchImpl: noFetch,
    });
    assert.equal(failRes.status, 502);
    assert.equal(env.LEADERBOARD_DB.pintClaims.size, 0, "claim rolled back on PINTWISE_DB failure");
    assert.equal(pintDb.entries.length, 0);

    // Retry writes directly to pint_entries with numeric last_row_id mapped to string pintwiseId.
    pintDb.setFailInsert(false);
    const okRes = await handlePintClaimRequest({
        request: makeReq("/api/rewards/pint-claim", "POST", { token: winTok, name: "  Usopp  " }),
        env,
        fetchImpl: noFetch,
    });
    assert.equal(okRes.status, 201);
    assert.deepEqual(await okRes.json(), {
        ok: true,
        winnerName: "Usopp",
        pintwiseId: "41",
        pintwiseUrl: PINTWISE_URL,
    });
    assert.equal(pintDb.entries.length, 1);
    assert.equal(pintDb.entries[0].debtor, "Vikas");
    assert.equal(pintDb.entries[0].creditor, "Usopp");
    assert.equal(pintDb.entries[0].description, "Reached Laugh Tale on the secret voyage on vsslog.dev!");
    assert.equal(pintDb.entries[0].amount, 1);
    assert.equal(pintDb.entries[0].status, "pending");
    assert.ok(!Number.isNaN(Date.parse(pintDb.entries[0].date_created)), "valid ISO date_created");
    assert.equal(env.LEADERBOARD_DB.pintClaims.get(winId).pintwise_id, "41");

    // Duplicate claim still blocked with 409 without inserting a second pint.
    const dupRes = await handlePintClaimRequest({
        request: makeReq("/api/rewards/pint-claim", "POST", { token: winTok, name: "Usopp" }),
        env,
        fetchImpl: noFetch,
    });
    assert.equal(dupRes.status, 409);
    assert.equal(pintDb.entries.length, 1);
});
