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
export const PINT_JACKPOT_ODDS = 1000;
const PINT_DESCRIPTION = "Reached Laugh Tale on the secret voyage on vsslog.dev!";
const LAUGH_TALE_LIMIT_PER_MIN = 15;
const PINT_CLAIM_LIMIT_PER_MIN = 10;

// Pre-change jackpot winners stored their original run token as the claim credential. Keep
// recognizing those deterministic winning tokens so unclaimed legacy drinks stay redeemable.
export async function didWinLegacyPintJackpot(tokenId, secret, env) {
    if (env?.PINTWISE_FORCE_WIN === "1") return true;
    if (typeof tokenId !== "string" || !tokenId || !secret) return false;
    const key = await importHmacKey(secret);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`pint-roll:${tokenId}`)));
    const view = new DataView(mac.buffer, mac.byteOffset, mac.byteLength);
    return view.getBigUint64(0, false) % BigInt(PINT_JACKPOT_ODDS) === 0n;
}

// Private Laugh Tale fact lookup: strictly POST-only, same-origin, and requires a valid signed
// secret-run token whose verified speedrun finishes all 8 islands in under 30 seconds. Does NOT
// consume the token so the player can still submit their score to POST /api/leaderboard afterward.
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
    if (!tokenPayload.secret) {
        return json({ ok: false, error: "Laugh Tale is only accessible on a secret voyage" }, 403);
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
    const pintJackpot = {
        won: true,
        claimed: Boolean(claim),
        winnerName: claim?.winner_name ?? null,
        pintwiseId: claim?.pintwise_id ?? null,
        pintwiseUrl: PINTWISE_URL,
        ...(claim ? {} : { claimToken }),
    };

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

    const modernLaughTaleClaim = tokenPayload.secret && tokenPayload.laughTale;
    const legacyJackpotClaim =
        !tokenPayload.laughTale &&
        (await didWinLegacyPintJackpot(tokenPayload.id, env.LEADERBOARD_SECRET, env));
    if (!modernLaughTaleClaim && !legacyJackpotClaim) {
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

    try {
        await env.LEADERBOARD_DB.prepare(
            "INSERT INTO pint_claims (token_id, winner_name, created_at) VALUES (?, ?, ?)",
        )
            .bind(tokenPayload.id, winnerName, now)
            .run();
    } catch (err) {
        const msg = String(err?.message ?? err);
        if (/unique|constraint|primary/i.test(msg)) {
            return json({ ok: false, error: "This beer jackpot has already been claimed" }, 409);
        }
        throw err;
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
