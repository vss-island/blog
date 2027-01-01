// Voyage rewards API backed by Cloudflare D1, reusing signed run tokens and guards from leaderboard.js.
import {
    bumpRateLimit,
    encoder,
    isSameOrigin,
    json,
    LAUGH_TALE_MAX_MS,
    LAUGH_TALE_WALL_BUFFER_MS,
    MAX_BODY_BYTES,
    MAX_DISTANCE_PX,
    MAX_SPEED_PX_S,
    MIN_DISTANCE_PX,
    MIN_RUN_MS,
    verifyRunToken,
} from "./leaderboard.js";

const LAUGH_TALE_LIMIT_PER_MIN = 15;

// Private Laugh Tale fact lookup: strictly POST-only, same-origin, and requires a valid signed run
// token whose verified speedrun finishes all 8 islands in under 30 seconds. Does NOT consume the
// token so the player can still submit their score to POST /api/leaderboard afterward.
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
    return json({
        ok: true,
        fact: row ? { id: row.id, title: row.title, body: row.body } : null,
    });
}
