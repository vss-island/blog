// Voyage rewards API: Laugh Tale private D1 facts and guaranteed Pintwise drink reward.
// Reuses signed run-token verification, rate limiting, and origin checks from leaderboard.js.

import {
    bumpRateLimit,
    encoder,
    importHmacKey,
    isSameOrigin,
    json,
    LAUGH_TALE_MAX_MS,
    LAUGH_TALE_WALL_BUFFER_MS,
    MAX_BODY_BYTES,
    MAX_DISTANCE_PX,
    MAX_SPEED_PX_S,
    MAX_TOKEN_AGE_MS,
    MIN_DISTANCE_PX,
    MIN_RUN_MS,
    sanitizeName,
    signRunToken,
    verifyRunToken,
} from "./leaderboard.js";

export const PINTWISE_URL = "https://pintwise.pages.dev/";
export const PINTWISE_API_URL = "https://pintwise.pages.dev/api/pints";
export const PINT_GLOBAL_DAILY_CAP = 3;
const DAY_MS = 86_400_000;
const PINT_DESCRIPTION = "Reached Laugh Tale on the secret voyage on vsslog.dev!";
const LAUGH_TALE_LIMIT_PER_MIN = 15;
const PINT_CLAIM_LIMIT_PER_MIN = 10;

function readCap(raw, fallback) {
    if (raw === undefined || raw === null || raw === "") return fallback;
    const text = String(raw).trim();
    if (!/^\d+$/.test(text)) return fallback;
    return Number(text);
}

function pintNameKey(name) {
    return name.normalize("NFKC").toLowerCase();
}

async function hashClaimIp(ip, secret) {
    const key = await importHmacKey(secret);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`pint-claim-ip:${ip}`)));
    return [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
}
// Private Laugh Tale fact lookup: strictly POST-only, same-origin, and requires a valid signed
// run token whose verified speedrun finishes all 8 islands in under 30 seconds. Normal runs receive
// the Laugh Tale fact only; secret-phrase runs also receive the automatic Pintwise drink reward
// and signed claimToken. Does NOT consume the token so the player can still submit their score to
// POST /api/leaderboard afterward.
export async function handleLaughTaleRequest({ request, env }) {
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
    if (!(await bumpRateLimit(env.LEADERBOARD_DB, ip, "laughtale", LAUGH_TALE_LIMIT_PER_MIN))) {
        return json({ ok: false, error: "Too many requests, try again in a minute" }, 429);
    }

    const text = await request.text();
    if (encoder.encode(text).byteLength > MAX_BODY_BYTES) {
        return json({ ok: false, error: "Payload too large" }, 413);
    }

    let body;
    try {
        body = JSON.parse(text);
    } catch {
        return json({ ok: false, error: "Invalid JSON payload" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return json({ ok: false, error: "Invalid request body" }, 400);
    }

    const tokenPayload = await verifyRunToken(body.token, env.LEADERBOARD_SECRET);
    if (!tokenPayload) {
        return json({ ok: false, error: "Invalid or missing voyage token" }, 401);
    }

    const now = Date.now();
    const wallMs = now - tokenPayload.startedAt;
    const { timeMs: rawTimeMs, distancePx: rawDistancePx } = body;
    if (typeof rawTimeMs !== "number" || !Number.isFinite(rawTimeMs)) {
        return json({ ok: false, error: "Invalid voyage time" }, 400);
    }
    if (typeof rawDistancePx !== "number" || !Number.isFinite(rawDistancePx)) {
        return json({ ok: false, error: "Invalid voyage distance" }, 400);
    }
    if (
        wallMs < MIN_RUN_MS ||
        rawTimeMs < MIN_RUN_MS ||
        rawTimeMs > LAUGH_TALE_MAX_MS ||
        rawTimeMs > wallMs + 5000 ||
        wallMs > LAUGH_TALE_MAX_MS + LAUGH_TALE_WALL_BUFFER_MS
    ) {
        return json({ ok: false, error: "Reach all 8 islands in under 30 seconds to unlock Laugh Tale" }, 403);
    }
    if (rawDistancePx < MIN_DISTANCE_PX || rawDistancePx > MAX_DISTANCE_PX) {
        return json({ ok: false, error: "Invalid voyage distance" }, 400);
    }
    if (rawDistancePx / (rawTimeMs / 1000) > MAX_SPEED_PX_S) {
        return json({ ok: false, error: "Unrealistic sailing speed" }, 400);
    }

    const row = await env.LEADERBOARD_DB.prepare(
        "SELECT id, title, body FROM laugh_tale_facts ORDER BY RANDOM() LIMIT 1",
    ).first();

    let pintJackpot = { won: false };
    if (tokenPayload.secret) {
        let claim = null;
        try {
            claim = await env.LEADERBOARD_DB.prepare(
                "SELECT winner_name, pintwise_id FROM pint_claims WHERE token_id = ?",
            )
                .bind(tokenPayload.id)
                .first();
        } catch {}
        const claimToken = claim
            ? null
            : await signRunToken(
                  { id: tokenPayload.id, startedAt: tokenPayload.startedAt, secret: true, laughTale: true },
                  env.LEADERBOARD_SECRET,
              );
        pintJackpot = {
            won: true,
            claimed: Boolean(claim),
            winnerName: claim?.winner_name ?? null,
            pintwiseId: claim?.pintwise_id ?? null,
            pintwiseUrl: PINTWISE_URL,
            ...(claim ? {} : { claimToken }),
        };
    }

    return json({
        ok: true,
        fact: row ? { id: row.id, title: row.title, body: row.body } : null,
        pintJackpot,
    });
}

// Claims the guaranteed Laugh Tale drink reward and logs it to Pintwise.
export async function handlePintClaimRequest({ request, env, fetchImpl }) {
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
    if (!(await bumpRateLimit(env.LEADERBOARD_DB, ip, "pintclaim", PINT_CLAIM_LIMIT_PER_MIN))) {
        return json({ ok: false, error: "Too many claim attempts, try again in a minute" }, 429);
    }

    const text = await request.text();
    if (encoder.encode(text).byteLength > MAX_BODY_BYTES) {
        return json({ ok: false, error: "Payload too large" }, 413);
    }

    let body;
    try {
        body = JSON.parse(text);
    } catch {
        return json({ ok: false, error: "Invalid JSON payload" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return json({ ok: false, error: "Invalid request body" }, 400);
    }

    const tokenPayload = await verifyRunToken(body.claimToken ?? body.token, env.LEADERBOARD_SECRET);
    if (!tokenPayload) {
        return json({ ok: false, error: "Invalid or missing voyage token" }, 401);
    }

    const now = Date.now();
    const wallMs = now - tokenPayload.startedAt;
    if (wallMs < 0 || wallMs > MAX_TOKEN_AGE_MS) {
        return json({ ok: false, error: "Voyage token expired" }, 400);
    }

    if (!tokenPayload.secret || !tokenPayload.laughTale) {
        return json({ ok: false, error: "Reach Laugh Tale on a secret voyage to claim a drink" }, 403);
    }

    const rawTrimmed =
        typeof body.name === "string"
            ? body.name.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim()
            : "";
    if (!rawTrimmed) {
        return json({ ok: false, error: "Please enter your name for Pintwise" }, 400);
    }
    const winnerName = sanitizeName(rawTrimmed);
    if (winnerName.toLowerCase() === "vikas") {
        return json({ ok: false, error: "Please enter your own name (Vikas is the one buying!)" }, 400);
    }

    // One guaranteed drink per normalized name (forever), one per network/IP (forever), and a
    // small rolling daily cap overall. The single INSERT ... SELECT checks all limits atomically
    // so concurrent scripted requests cannot slip past the global cap.
    const winnerKey = pintNameKey(winnerName);
    const ipKey = await hashClaimIp(ip, env.LEADERBOARD_SECRET);
    const globalDailyCap = readCap(env.PINT_GLOBAL_DAILY_CAP, PINT_GLOBAL_DAILY_CAP);
    const windowStart = now - DAY_MS;

    let reserved = false;
    try {
        const result = await env.LEADERBOARD_DB.prepare(
            `INSERT INTO pint_claims (token_id, winner_name, winner_key, ip_key, created_at)
             SELECT ?, ?, ?, ?, ?
             WHERE NOT EXISTS (SELECT 1 FROM pint_claims WHERE token_id = ?)
               AND NOT EXISTS (SELECT 1 FROM pint_claims WHERE winner_key = ?)
               AND NOT EXISTS (SELECT 1 FROM pint_claims WHERE ip_key = ?)
               AND (SELECT COUNT(*) FROM pint_claims WHERE created_at > ?) < ?`,
        )
            .bind(
                tokenPayload.id,
                winnerName,
                winnerKey,
                ipKey,
                now,
                tokenPayload.id,
                winnerKey,
                ipKey,
                windowStart,
                globalDailyCap,
            )
            .run();
        reserved = (result?.meta?.changes ?? 0) === 1;
    } catch (err) {
        const msg = String(err?.message ?? err);
        if (/unique|constraint|primary/i.test(msg)) {
            return json({ ok: false, error: "This beer jackpot has already been claimed" }, 409);
        }
        throw err;
    }

    if (!reserved) {
        const existingToken = await env.LEADERBOARD_DB.prepare(
            "SELECT token_id FROM pint_claims WHERE token_id = ?",
        )
            .bind(tokenPayload.id)
            .first();
        if (existingToken) {
            return json({ ok: false, error: "This beer jackpot has already been claimed" }, 409);
        }
        const existingName = await env.LEADERBOARD_DB.prepare(
            "SELECT token_id FROM pint_claims WHERE winner_key = ?",
        )
            .bind(winnerKey)
            .first();
        if (existingName) {
            return json({ ok: false, error: "A drink for that name has already been claimed" }, 409);
        }
        const existingIp = await env.LEADERBOARD_DB.prepare(
            "SELECT token_id FROM pint_claims WHERE ip_key = ?",
        )
            .bind(ipKey)
            .first();
        if (existingIp) {
            return json({ ok: false, error: "A drink for this network has already been claimed" }, 409);
        }
        const globalCount = await env.LEADERBOARD_DB.prepare(
            "SELECT COUNT(*) AS count FROM pint_claims WHERE created_at > ?",
        )
            .bind(windowStart)
            .first();
        if ((globalCount?.count ?? 0) >= globalDailyCap) {
            return json({ ok: false, error: "All drink rewards have been claimed for now. Try again later." }, 429);
        }
        return json({ ok: false, error: "This drink reward has already been claimed" }, 409);
    }

    let pintwiseId = null;
    if (env.PINTWISE_DB) {
        try {
            const { meta } = await env.PINTWISE_DB.prepare(
                "INSERT INTO pint_entries (debtor, creditor, description, amount, date_created, status) VALUES (?, ?, ?, ?, ?, ?)",
            )
                .bind("Vikas", winnerName, PINT_DESCRIPTION, 1, new Date(now).toISOString(), "pending")
                .run();
            if (meta?.last_row_id !== undefined && meta?.last_row_id !== null) {
                pintwiseId = String(meta.last_row_id);
            }
        } catch {
            try {
                await env.LEADERBOARD_DB.prepare("DELETE FROM pint_claims WHERE token_id = ?")
                    .bind(tokenPayload.id)
                    .run();
            } catch {}
            return json({ ok: false, error: "Could not log the pint on Pintwise right now. Please try again." }, 502);
        }
    } else {
        const apiUrl = env.PINTWISE_API_URL || PINTWISE_API_URL;
        let pintRes;
        try {
            pintRes = await (fetchImpl ?? fetch)(apiUrl, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    debtor: "Vikas",
                    creditor: winnerName,
                    description: PINT_DESCRIPTION,
                    amount: 1,
                }),
            });
        } catch {
            pintRes = null;
        }

        if (!pintRes || !pintRes.ok) {
            try {
                await env.LEADERBOARD_DB.prepare("DELETE FROM pint_claims WHERE token_id = ?")
                    .bind(tokenPayload.id)
                    .run();
            } catch {}
            return json({ ok: false, error: "Could not log the pint on Pintwise right now. Please try again." }, 502);
        }

        try {
            const pintData = await pintRes.json();
            if (pintData && pintData.id !== undefined && pintData.id !== null) {
                pintwiseId = String(pintData.id);
            }
        } catch {}
    }

    if (pintwiseId !== null) {
        try {
            await env.LEADERBOARD_DB.prepare("UPDATE pint_claims SET pintwise_id = ? WHERE token_id = ?")
                .bind(pintwiseId, tokenPayload.id)
                .run();
        } catch {}
    }

    return json(
        {
            ok: true,
            winnerName,
            pintwiseId,
            pintwiseUrl: PINTWISE_URL,
        },
        201,
    );
}
