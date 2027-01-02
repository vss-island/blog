// The sea on the home page as a small game. You sail the ship along the route, past one island after
// another, and the one you chose opens its log when you arrive. The route's points are the .way elements, which the stylesheet positions.
(() => {
    const sea = document.querySelector(".sea");
    const islandsEl = sea.querySelector(".islands");
    const [route, pulse] = sea.querySelectorAll(".sea-route path");
    const ship = sea.querySelector(".ship");
    const islands = [...sea.querySelectorAll(".island")];
    const logs = islands.map((island) => island.querySelector(".log"));
    const phone = matchMedia("(max-width: 759px)");
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    const KEYS = {
        ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
        a: [-1, 0], d: [1, 0], w: [0, -1], s: [0, 1],
    };
    const SPEED = 380; // Pixels a second.
    const NEAR = 64; // How close to a dock counts as arriving.
    const SIGHT = 195; // Classic sight distance.
    const sightRange = () => (exploreMode ? (phone.matches ? 135 : 155) : SIGHT);
    const CRUISE = 460; // Speed along the route, in pixels a second. Long trips go faster.
    const LONGEST = 5.5; // Seconds, about, for the longest trip.
    const SAMPLE = 6; // Pixels between the points the route is measured at.

    let docks = [];
    let middles = []; // The point of the route right in front of each island.
    let course = []; // Points along the route, a fixed distance apart (JS fallback).
    let courseXY = null; // Flat Float32Array [x0, y0, ...] when sampled by Blood WASM.
    let courseLen = 0;
    let wayPoints = null; // Flat Float32Array of .way coords for deferred/WASM sampling.
    let courseDirty = false;
    let mapReady = false;
    let pace = 0; // How fast the ship looks to be going, from 0 to 1.
    let bow = 0; // How far ahead of its middle the ship cuts the water. Negative when it faces west.
    let moved = 0; // When the ship last moved.
    let settling = 0;
    let at = { x: 0, y: 0 };
    let speed = { x: 0, y: 0 };
    let docked = 0; // The island the ship is at, or -1 on the open sea.
    let open = -1;
    let frame = 0;
    let steering = false;
    let landing = null; // What happens when the ship arrives.
    let chosen = false; // Whether the ship is on a trip you asked for.
    let watching = false; // Whether the page follows the ship.
    let wandered = false; // Whether you scrolled away during this trip.
    let scrolled = 0; // Where the page was left. Anywhere else means that you scrolled.
    let shipWidth = 118;
    let seaTop = 0;
    let seaWidth = 0;
    let seaHeight = 0;
    let facingWest = false;
    let isSailing = false;
    const held = new Set();

    // Deterministic PRNG so the scattered sea stays the same across reloads until reshuffled.
    const mulberry32 = (seed) => {
        let a = seed >>> 0;
        return () => {
            a = (a + 0x6d2b79f5) >>> 0;
            let t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    };

    const makeSeed = (avoid) => {
        let next = ((Math.random() * 0x7fffffff) | 0) || 1;
        if (next === avoid) next = (next + 7919) | 0;
        return next;
    };

    const buildHuntOrder = (s) => {
        const count = islands.length;
        if (wasmEngine && count > 1) {
            const m = count - 1;
            const ptr = wasmEngine.blood_alloc(m * 4, 16) >>> 0;
            if (ptr) {
                try {
                    if (wasmEngine.voyage_build_hunt_order(s >>> 0, count, ptr, m) === m) {
                        return Array.from(new Uint32Array(wasmEngine.memory.buffer, ptr, m));
                    }
                } finally {
                    wasmEngine.blood_free(ptr, m * 4);
                }
            }
        }
        const order = islands.map((_, i) => i).slice(1);
        const rng = mulberry32(s ^ 0x9e3779b9);
        for (let i = order.length - 1; i > 0; i--) {
            const j = Math.floor(rng() * (i + 1));
            [order[i], order[j]] = [order[j], order[i]];
        }
        return order;
    };

    const MAX_LEADERBOARD = 50;
    const TARGET_TOUR_PX = 6000;
    const LAUGH_TALE_MS = 30_000;

    // Compiled Blood WebAssembly engine (`blood/web/` -> `/wasm/voyage.wasm`).
    // Reuses the shared instance preloaded by `sea.js` so the binary is fetched once per page.
    const WASM_ABI_VERSION = 2;
    const WASM_URL = `/wasm/voyage.wasm?v=${WASM_ABI_VERSION}`;
    const REQUIRED_WASM_EXPORTS = [
        "blood_alloc",
        "blood_free",
        "voyage_abi_version",
        "voyage_hash_code",
        "voyage_compute_score",
        "voyage_step_needle",
        "voyage_snap_open",
        "voyage_snap_step",
        "voyage_snap_close",
        "voyage_sea_measure",
        "voyage_sea_build_dots",
        "voyage_sea_build_calm",
        "voyage_fog_noise",
        "voyage_fog_stamp",
        "voyage_build_hunt_order",
        "voyage_scatter",
        "voyage_route_sample",
        "voyage_route_plot",
    ];
    let wasmEngine = null;
    let wasmNeedlePtr = 0;
    const mapScratch = {
        wayPtr: 0, wayCap: 0,
        coursePtr: 0, courseCap: 0,
        plotWayPtr: 0, plotWayCap: 0,
        plotMarksPtr: 0, plotMarksCap: 0,
    };
    const ensureMapScratch = (keyPtr, keyCap, bytes) => {
        if (!wasmEngine || bytes <= 0) return 0;
        if (mapScratch[keyPtr] && mapScratch[keyCap] >= bytes) return mapScratch[keyPtr];
        if (mapScratch[keyPtr]) {
            wasmEngine.blood_free(mapScratch[keyPtr], mapScratch[keyCap]);
            mapScratch[keyPtr] = 0;
            mapScratch[keyCap] = 0;
        }
        const ptr = wasmEngine.blood_alloc(bytes, 16) >>> 0;
        if (!ptr) return 0;
        mapScratch[keyPtr] = ptr;
        mapScratch[keyCap] = bytes;
        return ptr;
    };
    const textEncoder = typeof TextEncoder === "function" ? new TextEncoder() : null;
    const withWasmBytes = (bytes, fn) => {
        if (!wasmEngine || !bytes.length) return null;
        const ptr = wasmEngine.blood_alloc(bytes.length, 16) >>> 0;
        if (!ptr) return null;
        try {
            new Uint8Array(wasmEngine.memory.buffer).set(bytes, ptr);
            return fn(ptr, bytes.length);
        } finally {
            wasmEngine.blood_free(ptr, bytes.length);
        }
    };
    const attachWasmExports = (exports) => {
        if (!exports || wasmEngine) return;
        wasmNeedlePtr = exports.blood_alloc(8, 16) >>> 0;
        wasmEngine = exports;
        sea.dataset.wasm = "blood";
        if (mapReady && !collapsed && courseDirty && wayPoints) sampleCourse({ allowSvgFallback: false });
    };
    const loadVoyageWasm = async () => {
        const shared = window.__voyageWasm;
        if (shared && shared.abiVersion === WASM_ABI_VERSION) {
            if (shared.exports) {
                attachWasmExports(shared.exports);
                return;
            }
            if (shared.promise) {
                const exports = await shared.promise;
                if (exports) attachWasmExports(exports);
                return;
            }
        }
        if (typeof WebAssembly !== "object" || typeof fetch !== "function") return;
        try {
            const res = await fetch(WASM_URL);
            if (!res.ok) return;
            const clone = res.clone();
            const mod = WebAssembly.instantiateStreaming
                ? await WebAssembly.instantiateStreaming(res, {}).catch(async () =>
                      WebAssembly.instantiate(await clone.arrayBuffer(), {}),
                  )
                : await WebAssembly.instantiate(await clone.arrayBuffer(), {});
            const exports = mod.instance.exports;
            if (typeof exports.__wasm_call_ctors === "function") exports.__wasm_call_ctors();
            if (!(exports.memory instanceof WebAssembly.Memory)) return;
            if (!REQUIRED_WASM_EXPORTS.every((name) => typeof exports[name] === "function")) return;
            if (exports.voyage_abi_version() !== WASM_ABI_VERSION) return;
            attachWasmExports(exports);
        } catch {}
    };
    loadVoyageWasm();

    const computeScore = (timeMs, distancePx) => {
        if (wasmEngine && Number.isFinite(timeMs) && Number.isFinite(distancePx)) {
            const t = Math.min(0xffffffff, Math.max(0, Math.round(timeMs)));
            const d = Math.min(0xffffffff, Math.max(0, Math.round(distancePx)));
            return Number(wasmEngine.voyage_compute_score(t, d));
        }
        const timeSec = Math.max(1, timeMs / 1000);
        const distKm = Math.max(1, distancePx / 100);
        const effort = timeSec + distKm * 0.8;
        return Math.max(100_000_000, Math.round(5_000_000_000 / (1 + effort / 90) / 1_000_000) * 1_000_000);
    };
    const sanitizeName = (raw) =>
        String(raw ?? "")
            .replace(/[\u0000-\u001f\u007f]/g, "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 20) || "Anonymous Sailor";
    const sortLeaderboard = (entries, sortBy = "score") =>
        [...entries].sort((a, b) => {
            if (sortBy === "time") {
                return a.timeMs - b.timeMs || a.distancePx - b.distancePx || b.score - a.score || a.createdAt - b.createdAt;
            }
            if (sortBy === "distance") {
                return a.distancePx - b.distancePx || a.timeMs - b.timeMs || b.score - a.score || a.createdAt - b.createdAt;
            }
            return b.score - a.score || a.timeMs - b.timeMs || a.distancePx - b.distancePx || a.createdAt - b.createdAt;
        });
    const formatTime = (ms) => {
        const secs = Math.max(1, Math.round(ms / 1000));
        return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
    };
    // 100 px = 1 km (1 px = 10 m): every randomized 6000 px Log Pose tour = 60.0 km.
    const formatDistance = (px) => {
        const meters = Math.round(Math.max(100, px) * 10);
        return meters < 1000 ? `${meters} m` : `${(meters / 1000).toFixed(1)} km`;
    };
    const formatBounty = (score) => `\u0e3f ${score.toLocaleString("en-US")}`;

    // Classic 3-column island map is the default; Explore mode activates via the compass emblem or a secret code.
    let exploreMode = false;
    let preferredView = "islands";
    let secretRun = false;
    let secretCode = "";
    let kingUnlocked = false;
    let gameUnlocked = false;
    let scoresUnlocked = false;
    let runStart = 0;
    let runElapsedMs = 0;
    let sailedPx = 0;
    let bestBounty = 0;
    let completedRun = null;
    let runToken = "";
    let tokenGen = 0;
    let laughTaleUnlocked = false;
    let laughTaleFact = null;
    let laughTalePint = null;
    let pintBannerClaimedVisible = false;
    let whaleEscorting = false;
    let whaleFrame = 0;
    let pendingStats = null;
    try {
        exploreMode = localStorage.getItem("voyage-mode") === "on";
        preferredView = localStorage.getItem("projects-view") === "list" ? "list" : "islands";
        secretRun = localStorage.getItem("voyage-secret") === "1";
        secretCode = sessionStorage.getItem("voyage-secret-code") ?? "";
        kingUnlocked = localStorage.getItem("grandline-reward") === "1";
        bestBounty = parseInt(localStorage.getItem("grandline-bounty"), 10) || 0;
        let savedPint = null;
        try {
            const rawPint = localStorage.getItem("laughtale-pint");
            savedPint = rawPint ? JSON.parse(rawPint) : null;
        } catch {}
        if (savedPint?.won && !savedPint.claimed && savedPint.token) {
            laughTalePint = savedPint;
        }
        if (exploreMode) {
            runElapsedMs = parseInt(localStorage.getItem("voyage-elapsed-ms"), 10) || 0;
            sailedPx = parseFloat(localStorage.getItem("voyage-distance-px")) || 0;
            runToken = localStorage.getItem("voyage-token") ?? "";
            try {
                const rawRun = localStorage.getItem("voyage-completed-run");
                const parsedRun = rawRun ? JSON.parse(rawRun) : null;
                if (
                    parsedRun &&
                    typeof parsedRun === "object" &&
                    typeof parsedRun.timeMs === "number" &&
                    Number.isFinite(parsedRun.timeMs) &&
                    typeof parsedRun.distancePx === "number" &&
                    Number.isFinite(parsedRun.distancePx) &&
                    typeof parsedRun.score === "number" &&
                    Number.isFinite(parsedRun.score)
                ) {
                    completedRun = {
                        timeMs: parsedRun.timeMs,
                        distancePx: parsedRun.distancePx,
                        score: parsedRun.score,
                        secret: Boolean(parsedRun.secret),
                        submitted: Boolean(parsedRun.submitted),
                        rank: typeof parsedRun.rank === "number" ? parsedRun.rank : null,
                    };
                }
            } catch {}
            if (secretRun || Boolean(completedRun?.secret)) {
                laughTaleUnlocked = localStorage.getItem("laughtale-unlocked") === "1";
                const savedFact = localStorage.getItem("laughtale-fact");
                if (savedFact) laughTaleFact = JSON.parse(savedFact);
                if (savedPint?.won) laughTalePint = savedPint;
            }
        }
        if (secretRun && !secretCode && !runToken) {
            secretRun = false;
            localStorage.removeItem("voyage-secret");
        }
        const firstCleared = localStorage.getItem("voyage-first-cleared") === "1";
        scoresUnlocked = firstCleared || kingUnlocked || Boolean(completedRun);
        if (completedRun && !firstCleared) {
            localStorage.setItem("voyage-first-cleared", "1");
        }
        const unlockedSaved = localStorage.getItem("voyage-unlocked") === "1";
        gameUnlocked = unlockedSaved || scoresUnlocked;
        if (gameUnlocked && !unlockedSaved) {
            localStorage.setItem("voyage-unlocked", "1");
        }
    } catch {}
    if (kingUnlocked) sea.classList.add("king");
    if (exploreMode && !runStart) runStart = performance.now();

    const saveCompletedRun = () => {
        try {
            if (completedRun) localStorage.setItem("voyage-completed-run", JSON.stringify(completedRun));
            else localStorage.removeItem("voyage-completed-run");
        } catch {}
    };

    const unlockGame = () => {
        if (gameUnlocked) return;
        gameUnlocked = true;
        try {
            localStorage.setItem("voyage-unlocked", "1");
        } catch {}
    };

    const saveSecretCode = (code) => {
        secretCode = code || "";
        try {
            if (secretCode) sessionStorage.setItem("voyage-secret-code", secretCode);
            else sessionStorage.removeItem("voyage-secret-code");
        } catch {}
    };

    const unlockScores = () => {
        if (scoresUnlocked) return;
        scoresUnlocked = true;
        try {
            localStorage.setItem("voyage-first-cleared", "1");
        } catch {}
    };

    const currentRunStats = () => ({
        timeMs: Math.max(1000, Math.round(runElapsedMs + (runStart ? Math.max(0, performance.now() - runStart) : 0))),
        distancePx: Math.max(100, Math.round(sailedPx)),
    });
    const saveRunStats = () => {
        if (!exploreMode) return;
        try {
            localStorage.setItem("voyage-elapsed-ms", String(Math.round(runElapsedMs + (runStart ? Math.max(0, performance.now() - runStart) : 0))));
            localStorage.setItem("voyage-distance-px", String(Math.round(sailedPx)));
        } catch {}
    };
    addEventListener("pagehide", () => {
        if (exploreMode && !collapsed) saveRunStats();
    });
    document.addEventListener("visibilitychange", () => {
        if (document.hidden && exploreMode && !collapsed) saveRunStats();
    });

    let seed = 0;
    try {
        seed = parseInt(localStorage.getItem("voyage-seed"), 10) || 0;
    } catch {}
    if (!seed) {
        seed = makeSeed(0);
        try {
            localStorage.setItem("voyage-seed", String(seed));
        } catch {}
    }
    let huntOrder = buildHuntOrder(seed);

    // Which islands you have been to, kept for your next visit where the browser allows it.
    const explored = new Set();
    try {
        for (const name of JSON.parse(localStorage.getItem("explored-islands")) ?? []) explored.add(name);
    } catch {}

    // Which islands have risen out of the mist. Synapse starts visible, and explored islands always are.
    const revealed = new Set(explored);
    if (islands[0]?.dataset.name) revealed.add(islands[0].dataset.name);
    try {
        for (const name of JSON.parse(localStorage.getItem("revealed-islands")) ?? []) revealed.add(name);
    } catch {}

    let fog = { resize() {}, sync() {}, stamp() {}, clearTrail() {} };
    let pose = { sync() {}, showReward() {}, hideReward() {}, openLeaderboard() {}, hideLeaderboard() {}, requestRunToken() {} };
    const allFound = () => islands.every((el) => revealed.has(el.dataset.name));
    let collapsed = exploreMode ? allFound() : preferredView === "list";
    let collapseTimer = 0;

    // Blue Whale escort element (hidden until a player finishes all 8 islands in under 30s).
    const whaleEl = document.createElement("div");
    whaleEl.className = "sea-whale";
    whaleEl.hidden = true;
    whaleEl.setAttribute("aria-hidden", "true");
    whaleEl.innerHTML = `<svg viewBox="0 0 180 96" fill="none" overflow="visible">
        <g class="whale-spout">
            <path d="M126 24c-2-10-8-16-14-18" stroke="#9ae4f2" stroke-width="2.4" stroke-linecap="round"/>
            <path d="M128 24c2-11 9-17 16-18" stroke="#d8fbfb" stroke-width="2.4" stroke-linecap="round"/>
            <circle cx="109" cy="5" r="2.2" fill="#d8fbfb"/>
            <circle cx="147" cy="5" r="2.5" fill="#9ae4f2"/>
        </g>
        <g class="whale-body">
            <path d="M22 46c8-6 14-14 14-14l-14-14c2 9-4 17-12 20 8 4 12 10 12 8Z" fill="#19649b" stroke="#0d3554" stroke-width="2" stroke-linejoin="round"/>
            <path d="M30 46c10-20 40-26 78-24 28 2 52 12 58 28 4 10-4 22-22 26-26 5-72 4-96-8-10-5-16-14-18-22Z" fill="#257db5" stroke="#0d3554" stroke-width="2.2" stroke-linejoin="round"/>
            <path d="M40 58c24 14 78 18 112 8 10-3 15-8 14-13-16 8-48 12-84 8-18-2-32-6-42-3Z" fill="#d9f0f7"/>
            <path d="M88 64c12 4 30 5 46 3" stroke="#85b7cc" stroke-width="1.4" stroke-linecap="round"/>
            <path d="M96 69c10 3 24 4 36 2" stroke="#85b7cc" stroke-width="1.4" stroke-linecap="round"/>
            <path d="M94 54c-4 12-16 20-26 18 2-8 10-18 26-18Z" fill="#19649b" stroke="#0d3554" stroke-width="1.8" stroke-linejoin="round"/>
            <path d="M138 42c-2-3 2-6 5-4" stroke="#0d3554" stroke-width="1.6" stroke-linecap="round"/>
            <circle cx="141" cy="48" r="3" fill="#0d3554"/>
            <circle cx="142.2" cy="46.9" r="1" fill="#ffffff"/>
            <path d="M148 56c6 0 12-2 16-5" stroke="#0d3554" stroke-width="1.8" stroke-linecap="round"/>
            <path d="M126 30c-12 0-22 2-30 6" stroke="#7fd4e6" stroke-width="2" stroke-linecap="round" opacity="0.65"/>
        </g>
    </svg>`;
    sea.append(whaleEl);

    // Hidden 9th island ("Laugh Tale") — kept detached until unlocked so the normal map stays 8 islands.
    const laughTaleEl = document.createElement("li");
    laughTaleEl.className = "island laugh-tale";
    laughTaleEl.dataset.name = "Laugh Tale";
    laughTaleEl.innerHTML = `
        <a href="#log-laugh-tale">
            <div class="island-art">
                <svg class="pad" viewBox="0 0 240 200" aria-hidden="true">
                    <ellipse class="lift" cx="120" cy="158" rx="92" ry="26"/>
                    <ellipse cx="120" cy="158" rx="92" ry="26"/>
                    <ellipse class="ticks" cx="120" cy="158" rx="76" ry="21"/>
                    <ellipse class="core" cx="120" cy="158" rx="44" ry="11"/>
                </svg>
                <div class="float">
                    <svg viewBox="0 0 240 200" aria-hidden="true">
                        <ellipse class="foam" cx="120" cy="152" rx="78" ry="20"/>
                        <path class="land" d="M52 146c6-26 24-44 48-50 8-22 32-24 44-4 22 4 38 24 44 56-34 14-102 14-136-2Z" fill="#5e5245" stroke="#2f3645" stroke-width="2"/>
                        <path d="M62 142c8-18 24-30 42-34 14-14 28-12 38 0 16 4 28 16 34 34-34 10-80 10-114 0Z" fill="#b79b5b"/>
                        <path d="M92 78h56l6 62H86l6-62Z" fill="#b02e2e" stroke="#471313" stroke-width="2" stroke-linejoin="round"/>
                        <path class="lt-rune" d="M104 94h32M106 106h28M102 118h36M108 130h24" stroke="#ffd873" stroke-width="2.4" stroke-linecap="round"/>
                        <path d="M112 52l8-14 8 14-8 6-8-6Z" fill="#ffd873" stroke="#855e1e" stroke-width="1.5" stroke-linejoin="round"/>
                        <circle class="lt-star" cx="74" cy="96" r="3" fill="#ffd873"/>
                        <circle class="lt-star" cx="166" cy="90" r="2.6" fill="#ffd873"/>
                    </svg>
                </div>
            </div>
            <div class="island-text">
                <h3>Laugh Tale</h3>
                <p>The hidden final island, found under 30 seconds.</p>
            </div>
        </a>
        <div class="log" id="log-laugh-tale" hidden tabindex="-1" role="region" aria-label="Laugh Tale">
            <button type="button" class="log-close" aria-label="Close">×</button>
            <p class="log-number lt-eyebrow">Final Island · Road Poneglyph</p>
            <h3>Laugh Tale</h3>
            <div class="lt-fact">
                <h4 class="lt-fact-title"></h4>
                <p class="lt-fact-body"></p>
            </div>
            <div class="lt-pint" hidden>
                <p class="lt-pint-eyebrow">🍺 Laugh Tale Reward</p>
                <h4 class="lt-pint-heading">Vikas owes you a drink!</h4>
                <p class="lt-pint-note">Don't worry if you don't drink beer — you can get a coffee. ☕</p>
                <form class="lt-pint-form">
                    <input type="text" class="lt-pint-name" maxlength="24" autocomplete="name" placeholder="Your name for Pintwise" aria-label="Your name for Pintwise" required>
                    <button type="submit" class="lt-pint-submit">Log pint on Pintwise</button>
                </form>
                <p class="lt-pint-status" hidden role="status" aria-live="polite"></p>
            </div>
            <p class="log-links">
                <button type="button" class="log-next lt-continue">View projects &amp; scores</button>
            </p>
        </div>`;

    const laughTaleLog = laughTaleEl.querySelector(".log");
    const ltFactTitle = laughTaleEl.querySelector(".lt-fact-title");
    const ltFactBody = laughTaleEl.querySelector(".lt-fact-body");
    const ltPintEl = laughTaleEl.querySelector(".lt-pint");
    const ltPintForm = laughTaleEl.querySelector(".lt-pint-form");
    const ltPintName = laughTaleEl.querySelector(".lt-pint-name");
    const ltPintSubmit = laughTaleEl.querySelector(".lt-pint-submit");
    const ltPintStatus = laughTaleEl.querySelector(".lt-pint-status");
    const PINTWISE_FALLBACK_URL = "https://pintwise.pages.dev/";

    const ltPintBanner = document.createElement("section");
    ltPintBanner.className = "lt-pint-banner";
    ltPintBanner.hidden = true;
    ltPintBanner.setAttribute("aria-label", "Unclaimed Laugh Tale drink reward");
    ltPintBanner.innerHTML = `
        <p class="lt-pint-eyebrow">🍺 Unclaimed Laugh Tale Reward</p>
        <h4 class="lt-pint-heading">Vikas owes you a drink!</h4>
        <p class="lt-pint-note">Don't worry if you don't drink beer — you can get a coffee. ☕</p>
        <form class="lt-pint-form">
            <input type="text" class="lt-pint-name" maxlength="24" autocomplete="name" placeholder="Your name for Pintwise" aria-label="Your name for Pintwise" required>
            <button type="submit" class="lt-pint-submit">Log pint on Pintwise</button>
        </form>
        <p class="lt-pint-status" hidden role="status" aria-live="polite"></p>
        <button type="button" class="lt-pint-banner-close" aria-label="Dismiss drink reward">×</button>`;
    islandsEl.before(ltPintBanner);

    const ltBannerForm = ltPintBanner.querySelector(".lt-pint-form");
    const ltBannerName = ltPintBanner.querySelector(".lt-pint-name");
    const ltBannerSubmit = ltPintBanner.querySelector(".lt-pint-submit");
    const ltBannerStatus = ltPintBanner.querySelector(".lt-pint-status");

    const hasUnclaimedPint = () => Boolean(laughTalePint?.won && !laughTalePint.claimed && laughTalePint.token);

    function syncPintBanner() {
        const showUnclaimed = hasUnclaimedPint() && laughTaleLog.hidden;
        const showClaimed = pintBannerClaimedVisible && Boolean(laughTalePint?.won && laughTalePint.claimed);
        ltPintBanner.hidden = !(showUnclaimed || showClaimed);
    }

    function updateLaughTaleFact(fact) {
        if (fact && (fact.title || fact.body)) {
            ltFactTitle.textContent = fact.title || "Road Poneglyph";
            ltFactBody.textContent = fact.body || "";
        } else {
            ltFactTitle.textContent = "A secret waits here";
            ltFactBody.textContent = "You reached Laugh Tale in under 30 seconds! Add rows to the laugh_tale_facts table in D1 to reveal personal facts here.";
        }
    }

    function renderPintWidget({ container, form, input, status }, pint, { alwaysShowContainer = false } = {}) {
        if (!pint?.won) {
            if (!alwaysShowContainer) container.hidden = true;
            status.hidden = true;
            status.classList.remove("is-error");
            status.textContent = "";
            return;
        }
        if (!alwaysShowContainer) container.hidden = false;
        if (pint.claimed) {
            form.hidden = true;
            status.hidden = false;
            status.classList.remove("is-error");
            const winner = pint.winnerName || "you";
            const rawUrl = typeof pint.pintwiseUrl === "string" ? pint.pintwiseUrl : "";
            const linkUrl = /^https?:\/\//.test(rawUrl) ? rawUrl : PINTWISE_FALLBACK_URL;
            status.textContent = `Logged on Pintwise! Vikas owes ${winner} 1 pint 🍺 `;
            const link = document.createElement("a");
            link.href = linkUrl;
            link.target = "_blank";
            link.rel = "noopener";
            link.textContent = "View on Pintwise ↗";
            status.append(link);
            return;
        }
        form.hidden = false;
        if (!input.value) {
            try {
                input.value = localStorage.getItem("grandline-sailor") ?? "";
            } catch {}
        }
        if (!status.classList.contains("is-error")) {
            status.hidden = true;
            status.textContent = "";
        }
    }

    function updateLaughTalePint(pint) {
        renderPintWidget(
            { container: ltPintEl, form: ltPintForm, input: ltPintName, status: ltPintStatus },
            pint,
        );
        renderPintWidget(
            { container: ltPintBanner, form: ltBannerForm, input: ltBannerName, status: ltBannerStatus },
            pint,
            { alwaysShowContainer: true },
        );
        syncPintBanner();
    }

    async function claimPint({ input, submit, status, fromBanner = false }) {
        const name = input.value.trim();
        if (!name) {
            status.hidden = false;
            status.classList.add("is-error");
            status.textContent = "Please enter your name for Pintwise.";
            input.focus();
            return;
        }
        if (name.toLowerCase() === "vikas") {
            status.hidden = false;
            status.classList.add("is-error");
            status.textContent = "Please enter your own name (Vikas is the one buying!).";
            input.focus();
            return;
        }
        submit.disabled = true;
        status.hidden = true;
        status.classList.remove("is-error");
        try {
            const res = await fetch("/api/rewards/pint-claim", {
                method: "POST",
                headers: { "content-type": "application/json", accept: "application/json" },
                body: JSON.stringify({ token: laughTalePint?.token || runToken, name }),
            });
            const ct = res.headers.get("content-type") ?? "";
            const data = ct.includes("application/json") ? await res.json() : null;
            if (res.ok && data?.ok) {
                if (fromBanner) pintBannerClaimedVisible = true;
                laughTalePint = {
                    won: true,
                    claimed: true,
                    winnerName: data.winnerName || name,
                    pintwiseId: data.pintwiseId ?? null,
                    pintwiseUrl: data.pintwiseUrl || PINTWISE_FALLBACK_URL,
                    token: "",
                };
                try {
                    localStorage.setItem("laughtale-pint", JSON.stringify(laughTalePint));
                } catch {}
                updateLaughTalePint(laughTalePint);
                return;
            }
            status.hidden = false;
            status.classList.add("is-error");
            status.textContent = data?.error || "Could not log the pint on Pintwise right now. Please try again.";
        } catch {
            status.hidden = false;
            status.classList.add("is-error");
            status.textContent = "Could not reach Pintwise right now. Please try again.";
        } finally {
            submit.disabled = false;
        }
    }

    ltPintForm.addEventListener("submit", (event) => {
        event.preventDefault();
        claimPint({ input: ltPintName, submit: ltPintSubmit, status: ltPintStatus });
    });
    ltBannerForm.addEventListener("submit", (event) => {
        event.preventDefault();
        claimPint({ input: ltBannerName, submit: ltBannerSubmit, status: ltBannerStatus, fromBanner: true });
    });
    ltPintBanner.querySelector(".lt-pint-banner-close").addEventListener("click", () => {
        pintBannerClaimedVisible = false;
        laughTalePint = null;
        try {
            localStorage.removeItem("laughtale-pint");
        } catch {}
        updateLaughTalePint(null);
    });

    function mountLaughTale() {
        updateLaughTaleFact(laughTaleFact);
        updateLaughTalePint(laughTalePint);
        if (!laughTaleEl.isConnected) islandsEl.append(laughTaleEl);
    }

    function unmountLaughTale() {
        laughTaleLog.hidden = true;
        laughTaleEl.classList.remove("open", "surfaced");
        laughTaleEl.style.removeProperty("left");
        laughTaleEl.style.removeProperty("top");
        laughTaleEl.remove();
        syncPintBanner();
    }

    function stopWhale() {
        if (whaleFrame) {
            cancelAnimationFrame(whaleFrame);
            whaleFrame = 0;
        }
        whaleEscorting = false;
        whaleEl.hidden = true;
    }

    function closeLaughTale() {
        laughTaleLog.hidden = true;
        laughTaleEl.classList.remove("open");
        syncPintBanner();
        if (exploreMode && !collapsed && allFound()) applyCollapsed(true);
    }

    laughTaleEl.querySelector("a").addEventListener("click", (event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        if (laughTaleLog.hidden) {
            closeLog(false);
            laughTaleLog.hidden = false;
            laughTaleEl.classList.add("open");
            syncPintBanner();
            laughTaleLog.focus({ preventScroll: true });
            laughTaleLog.scrollIntoView({ block: "nearest", behavior: still.matches ? "auto" : "smooth" });
        } else {
            closeLaughTale();
        }
    });
    laughTaleEl.querySelector(".log-close").addEventListener("click", closeLaughTale);
    laughTaleEl.querySelector(".lt-continue").addEventListener("click", closeLaughTale);

    async function fetchLaughTaleFact(stats) {
        try {
            const res = await fetch("/api/rewards/laugh-tale", {
                method: "POST",
                headers: { "content-type": "application/json", accept: "application/json" },
                body: JSON.stringify({
                    token: runToken,
                    timeMs: stats.timeMs,
                    distancePx: stats.distancePx,
                }),
            });
            const ct = res.headers.get("content-type") ?? "";
            if (res.ok && ct.includes("application/json")) {
                const data = await res.json();
                if (data?.ok) {
                    laughTaleFact = data.fact ?? null;
                    updateLaughTaleFact(laughTaleFact);
                    try {
                        if (laughTaleFact) localStorage.setItem("laughtale-fact", JSON.stringify(laughTaleFact));
                    } catch {}
                    if (data.pintJackpot?.won) {
                        const claimed = Boolean(data.pintJackpot.claimed);
                        laughTalePint = {
                            won: true,
                            claimed,
                            winnerName: data.pintJackpot.winnerName ?? null,
                            pintwiseId: data.pintJackpot.pintwiseId ?? null,
                            pintwiseUrl: data.pintJackpot.pintwiseUrl || PINTWISE_FALLBACK_URL,
                            token: claimed ? "" : (data.pintJackpot.claimToken || runToken),
                        };
                        try {
                            localStorage.setItem("laughtale-pint", JSON.stringify(laughTalePint));
                        } catch {}
                        updateLaughTalePint(laughTalePint);
                    }
                }
            }
        } catch {}
    }

    function summonWhaleToLaughTale(stats) {
        stop();
        stopWhale();
        whaleEscorting = true;
        laughTaleUnlocked = true;
        try {
            localStorage.setItem("laughtale-unlocked", "1");
        } catch {}

        fetchLaughTaleFact(stats);
        mountLaughTale();

        const arenaW = Math.max(320, islandsEl.clientWidth || sea.clientWidth);
        const scatterW = parseFloat(islandsEl.style.getPropertyValue("--scatter-w")) || 192;
        const cardH = laughTaleEl.querySelector("a")?.offsetHeight || 280;
        const curArenaH = parseFloat(islandsEl.style.getPropertyValue("--arena-h")) || 2000;
        const seaBox = sea.getBoundingClientRect();
        const iBox = islandsEl.getBoundingClientRect();
        const offsetX = iBox.left - seaBox.left;
        const offsetY = iBox.top - seaBox.top;

        // Place Laugh Tale cleanly below the last charted sea band without overlapping any of the 8 islands or Blog below.
        const ltX = Math.round(Math.max(24, Math.min(arenaW - scatterW - 24, (arenaW - scatterW) / 2)));
        const ltY = Math.round(curArenaH + 36);
        laughTaleEl.style.left = `${ltX}px`;
        laughTaleEl.style.top = `${ltY}px`;
        islandsEl.style.setProperty("--arena-h", `${ltY + cardH + 380}px`);
        seaTop = sea.getBoundingClientRect().top + scrollY;
        seaWidth = sea.clientWidth;
        seaHeight = sea.clientHeight;
        fog.resize();
        fog.sync();
        ship.blur();

        const startX = at.x;
        const startY = at.y;
        const destX = Math.max(60, offsetX + ltX - 42);
        const destY = offsetY + ltY + cardH * 0.52;
        const ctrlX = (startX + destX) / 2 + (destX >= startX ? -120 : 120);
        const ctrlY = (startY + destY) / 2;

        if (!still.matches) {
            document.dispatchEvent(
                new CustomEvent("splash", {
                    detail: { x: startX + seaBox.left + scrollX, y: startY + seaTop, wide: 58, push: 3.0, foam: 0.78 },
                }),
            );
        }

        const finishEscort = () => {
            whaleFrame = 0;
            whaleEscorting = false;
            whaleEl.hidden = true;
            at = { x: destX, y: destY };
            ship.style.translate = `${destX}px ${destY}px`;
            laughTaleEl.classList.add("surfaced", "open");
            laughTaleLog.hidden = false;
            syncPintBanner();
            if (!still.matches) {
                document.dispatchEvent(
                    new CustomEvent("splash", {
                        detail: { x: destX + seaBox.left + scrollX, y: destY + seaTop, wide: 54, push: 2.6, foam: 0.7 },
                    }),
                );
            }
            laughTaleLog.focus({ preventScroll: true });
            laughTaleLog.scrollIntoView({ block: "center", behavior: still.matches ? "auto" : "smooth" });
        };

        if (still.matches) {
            finishEscort();
            return;
        }

        whaleEl.hidden = false;
        whaleEl.style.translate = `${startX}px ${startY}px`;
        const DURATION = 2100;
        const t0 = performance.now();
        let prevX = startX;

        const stepWhale = (now) => {
            const raw = Math.min(1, Math.max(0, (now - t0) / DURATION));
            const t = raw < 0.5 ? 2 * raw * raw : 1 - (-2 * raw + 2) ** 2 / 2;
            const u = 1 - t;
            const x = u * u * startX + 2 * u * t * ctrlX + t * t * destX;
            const y = u * u * startY + 2 * u * t * ctrlY + t * t * destY;
            const dx = x - prevX;
            if (Math.abs(dx) > 0.25) {
                const goWest = dx < 0;
                whaleEl.classList.toggle("west", goWest);
                if (goWest !== facingWest) {
                    facingWest = goWest;
                    ship.classList.toggle("west", facingWest);
                }
            }
            prevX = x;
            at = { x, y };
            whaleEl.style.translate = `${x.toFixed(1)}px ${(y + 18).toFixed(1)}px`;
            ship.style.translate = `${x.toFixed(1)}px ${y.toFixed(1)}px`;
            sea.dispatchEvent(new CustomEvent("wake", { bubbles: true, detail: { x, y } }));
            keepInView();
            if (raw < 1) whaleFrame = requestAnimationFrame(stepWhale);
            else finishEscort();
        };
        whaleFrame = requestAnimationFrame(stepWhale);
    }

    function nextTarget() {
        if (collapsed) return -1;
        if (exploreMode) {
            for (const i of huntOrder) {
                if (!revealed.has(islands[i].dataset.name)) return i;
            }
            for (const i of huntOrder) {
                if (!explored.has(islands[i].dataset.name)) return i;
            }
            return -1;
        }
        for (let i = 0; i < islands.length; i++) {
            if (!explored.has(islands[i].dataset.name)) return i;
        }
        return -1;
    }

    function clearScatterStyles() {
        islandsEl.style.removeProperty("--arena-h");
        islandsEl.style.removeProperty("--scatter-w");
        islandsEl.style.removeProperty("--waterline");
        delete islandsEl.dataset.tourDistance;
        delete islandsEl.dataset.huntOrder;
        for (const island of islands) {
            island.style.removeProperty("left");
            island.style.removeProperty("top");
        }
    }

    function applyCollapsed(animate = false, { openBoard = exploreMode } = {}) {
        clearTimeout(collapseTimer);
        collapseTimer = 0;
        const wasCollapsed = collapsed;
        collapsed = true;
        stop();
        if (document.activeElement === ship) ship.blur();
        stopWhale();
        laughTaleLog.hidden = true;
        laughTaleEl.classList.remove("open", "surfaced");
        laughTaleEl.style.removeProperty("left");
        laughTaleEl.style.removeProperty("top");
        if (open >= 0) {
            logs[open].hidden = true;
            islands[open].classList.remove("open");
            open = -1;
        }

        const shouldFlip = animate && !wasCollapsed && !still.matches;
        const first = shouldFlip ? islands.map((el) => el.getBoundingClientRect()) : null;

        sea.classList.remove("scattered");
        sea.classList.add("collapsed");
        clearScatterStyles();
        if (exploreMode && laughTaleUnlocked) mountLaughTale();
        else unmountLaughTale();
        if (!wasCollapsed && exploreMode) {
            const stats = pendingStats ?? currentRunStats();
            pendingStats = null;
            completedRun = {
                timeMs: stats.timeMs,
                distancePx: stats.distancePx,
                score: computeScore(stats.timeMs, stats.distancePx),
                secret: secretRun,
                submitted: false,
                rank: null,
            };
            saveCompletedRun();
            unlockScores();
            unlockGame();
        }
        if (secretRun && !wasCollapsed && exploreMode) {
            pose.showReward(completedRun);
        }
        if (openBoard) {
            pose.openLeaderboard(exploreMode ? completedRun : null);
        }
        showProgress();
        help();
        fog.sync();
        pose.sync();

        if (!first) return;

        const titleTop = sea.querySelector(".sea-title").getBoundingClientRect().top + scrollY - 88;
        if (scrollY > titleTop + 40) scrollTo({ top: Math.max(0, titleTop), behavior: "instant" });

        const last = islands.map((el) => el.getBoundingClientRect());
        const bound = (v, a, b) => Math.min(Math.max(v, a), b);
        islands.forEach((el, i) => {
            const dx = bound(first[i].left - last[i].left, -innerWidth, innerWidth);
            const dy = bound(first[i].top - last[i].top, -innerHeight * 0.9, innerHeight * 0.9);
            el.style.transition = "none";
            el.style.translate = `${dx.toFixed(1)}px ${dy.toFixed(1)}px`;
            el.style.scale = "1.05";
        });
        void islandsEl.offsetHeight;
        islands.forEach((el, i) => {
            const delay = i * 45;
            el.style.transition = `translate 760ms cubic-bezier(0.22, 1, 0.36, 1) ${delay}ms, scale 760ms cubic-bezier(0.22, 1, 0.36, 1) ${delay}ms`;
            el.style.translate = "0px 0px";
            el.style.scale = "1";
        });
        setTimeout(() => {
            for (const el of islands) {
                el.style.removeProperty("transition");
                el.style.removeProperty("translate");
                el.style.removeProperty("scale");
            }
        }, 780 + islands.length * 45);
    }

    function scheduleCollapse() {
        if (!exploreMode || collapsed || whaleEscorting || !allFound() || open >= 0) return;
        const stats = currentRunStats();
        if (secretRun && !laughTaleUnlocked && stats.timeMs <= LAUGH_TALE_MS) {
            clearTimeout(collapseTimer);
            collapseTimer = 0;
            pendingStats = stats;
            summonWhaleToLaughTale(stats);
            return;
        }
        clearTimeout(collapseTimer);
        collapseTimer = setTimeout(() => {
            if (exploreMode && !collapsed && !whaleEscorting && allFound() && open < 0) applyCollapsed(true);
        }, still.matches ? 0 : 1000);
    }

    function scatter() {
        if (collapsed) {
            sea.classList.remove("scattered");
            sea.classList.add("collapsed");
            clearScatterStyles();
            return;
        }
        if (!exploreMode) {
            sea.classList.remove("scattered", "collapsed");
            clearScatterStyles();
            return;
        }
        if (laughTaleEl.isConnected && !collapsed) return;
        sea.classList.remove("collapsed");
        sea.classList.add("scattered");
        const arenaW = Math.max(320, islandsEl.clientWidth || sea.clientWidth);
        const scatterW = phone.matches ? Math.min(156, Math.floor(arenaW * 0.42)) : 192;
        const wide = !phone.matches && arenaW >= 860;
        const baseArenaH = phone.matches ? 2350 : wide ? 1950 : 2200;
        const baseCardH = Math.round(scatterW * 0.8) + 128;
        const padGap = phone.matches ? 14 : wide ? 36 : 24;
        islandsEl.style.setProperty("--scatter-w", `${scatterW}px`);
        islandsEl.style.setProperty("--waterline", `${Math.round(scatterW * 0.8)}px`);

        const heights = islands.map((island) => island.querySelector("a")?.offsetHeight || baseCardH);
        const nIslands = islands.length;
        if (wasmEngine && nIslands >= 2 && huntOrder.length === nIslands - 1) {
            const hBytes = nIslands * 8;
            const oBytes = huntOrder.length * 4;
            const xyBytes = nIslands * 2 * 8;
            const metaBytes = 16;
            const hPtr = wasmEngine.blood_alloc(hBytes, 16) >>> 0;
            const oPtr = wasmEngine.blood_alloc(oBytes, 16) >>> 0;
            const xyPtr = wasmEngine.blood_alloc(xyBytes, 16) >>> 0;
            const metaPtr = wasmEngine.blood_alloc(metaBytes, 16) >>> 0;
            if (hPtr && oPtr && xyPtr && metaPtr) {
                try {
                    const hView = new Float64Array(wasmEngine.memory.buffer, hPtr, nIslands);
                    for (let i = 0; i < nIslands; i++) hView[i] = heights[i];
                    const oView = new Uint32Array(wasmEngine.memory.buffer, oPtr, huntOrder.length);
                    for (let i = 0; i < huntOrder.length; i++) oView[i] = huntOrder[i];
                    const resCount = wasmEngine.voyage_scatter(
                        seed >>> 0,
                        arenaW,
                        scatterW,
                        phone.matches ? 1 : 0,
                        wide ? 1 : 0,
                        hPtr,
                        nIslands,
                        oPtr,
                        huntOrder.length,
                        xyPtr,
                        nIslands * 2,
                        metaPtr,
                        2,
                    );
                    if (resCount === nIslands) {
                        const xyView = new Float64Array(wasmEngine.memory.buffer, xyPtr, nIslands * 2);
                        const metaView = new Float64Array(wasmEngine.memory.buffer, metaPtr, 2);
                        islandsEl.style.setProperty("--arena-h", `${metaView[1]}px`);
                        islandsEl.dataset.tourDistance = String(Math.round(metaView[0]));
                        islandsEl.dataset.huntOrder = huntOrder.map((i) => islands[i].dataset.name).join(",");
                        islandsEl.dataset.scatterEngine = "blood-wasm";
                        islands.forEach((island, i) => {
                            island.style.left = `${xyView[i * 2].toFixed(1)}px`;
                            island.style.top = `${xyView[i * 2 + 1].toFixed(1)}px`;
                        });
                        return;
                    }
                } finally {
                    wasmEngine.blood_free(hPtr, hBytes);
                    wasmEngine.blood_free(oPtr, oBytes);
                    wasmEngine.blood_free(xyPtr, xyBytes);
                    wasmEngine.blood_free(metaPtr, metaBytes);
                }
            } else {
                if (hPtr) wasmEngine.blood_free(hPtr, hBytes);
                if (oPtr) wasmEngine.blood_free(oPtr, oBytes);
                if (xyPtr) wasmEngine.blood_free(xyPtr, xyBytes);
                if (metaPtr) wasmEngine.blood_free(metaPtr, metaBytes);
            }
        }
        islandsEl.dataset.scatterEngine = "js";
        const leftPad = phone.matches ? 42 : Math.min(96, Math.max(36, Math.floor(arenaW * 0.08)));
        const rightPad = phone.matches ? 16 : 24;
        const maxX = Math.max(leftPad + 12, arenaW - scatterW - rightPad);
        const rng = mulberry32(seed);
        const tour = [0, ...huntOrder];

        const tourLen = (pts, sy) => {
            let sum = 0;
            for (let k = 0; k < tour.length - 1; k++) {
                const a = pts[tour[k]];
                const b = pts[tour[k + 1]];
                const ax = a.x + scatterW / 2;
                const ay = 28 + (a.y - 28) * sy + a.h / 2;
                const bx = b.x + scatterW / 2;
                const by = 28 + (b.y - 28) * sy + b.h / 2;
                sum += Math.hypot(bx - ax, by - ay);
            }
            return sum;
        };

        const validAt = (pts, sy, minDist) => {
            for (let i = 0; i < pts.length; i++) {
                const ai = pts[i];
                const ay = 28 + (ai.y - 28) * sy;
                for (let j = i + 1; j < pts.length; j++) {
                    const aj = pts[j];
                    const by = 28 + (aj.y - 28) * sy;
                    if (
                        ai.x < aj.x + scatterW + 6 &&
                        ai.x + scatterW + 6 > aj.x &&
                        ay < by + aj.h + 6 &&
                        ay + ai.h + 6 > by
                    ) {
                        return false;
                    }
                    if (minDist > 0 && Math.hypot(ai.x - aj.x, ay + ai.h / 2 - (by + aj.h / 2)) < minDist) {
                        return false;
                    }
                }
            }
            return true;
        };

        const bands = phone.matches ? 7 : 4;
        const distPasses = wide ? [480, 440, 380, 0] : [260, 200, 0];
        const minReq = wide ? 425 : 180;
        let finalPlaced = null;
        let finalTour = 0;

        // Deterministic shuffled-band placement + continuous Y-stretch so every randomized sea
        // yields the exact same optimal Log Pose tour distance (TARGET_TOUR_PX = 60.0 km).
        for (let attempt = 0; attempt < 35; attempt++) {
            const bandSlots = Array.from({ length: islands.length - 1 }, (_, idx) => idx % bands);
            for (let i = bandSlots.length - 1; i > 0; i--) {
                const j = Math.floor(rng() * (i + 1));
                [bandSlots[i], bandSlots[j]] = [bandSlots[j], bandSlots[i]];
            }
            const placed = [];
            const collides = (cx, cy, h, margin) =>
                placed.some(
                    (p) =>
                        cx < p.x + scatterW + margin &&
                        cx + scatterW + margin > p.x &&
                        cy < p.y + p.h + margin &&
                        cy + h + margin > p.y,
                );
            const tooClose = (cx, cy, h, minDist) => {
                if (minDist <= 0) return false;
                const x = cx + scatterW / 2;
                const y = cy + h / 2;
                return placed.some((p) => Math.hypot(x - (p.x + scatterW / 2), y - (p.y + p.h / 2)) < minDist);
            };

            const sx = leftPad + rng() * Math.min(80, (maxX - leftPad) * 0.2);
            placed.push({ x: sx, y: 28, h: heights[0] });

            for (let i = 1; i < islands.length; i++) {
                const h = heights[i];
                const hiArena = Math.max(40, baseArenaH - h - 24);
                const band = bandSlots[i - 1];
                const bandMin = 28 + (band * (hiArena - 28)) / bands;
                const bandMax = Math.max(bandMin + 10, 28 + ((band + 1) * (hiArena - 28)) / bands);
                let best = null;
                let bestDist = -1;
                for (const minDist of distPasses) {
                    for (const [minY, hiY, margin, tries] of [
                        [bandMin, bandMax, padGap, 40],
                        [28, hiArena, padGap, 60],
                        [28, hiArena, 6, 60],
                    ]) {
                        for (let k = 0; k < tries; k++) {
                            const cx = leftPad + rng() * (maxX - leftPad);
                            const cy = minY + rng() * (hiY - minY);
                            if (collides(cx, cy, h, margin) || tooClose(cx, cy, h, minDist)) continue;
                            let minD = Infinity;
                            for (const p of placed) minD = Math.min(minD, Math.hypot(cx - p.x, cy - p.y));
                            if (minD > bestDist) {
                                bestDist = minD;
                                best = { x: cx, y: cy, h };
                            }
                        }
                        if (best) break;
                    }
                    if (best) break;
                }
                placed.push(best ?? { x: leftPad, y: 28 + i * 280, h });
            }

            const minL = tourLen(placed, 0.75);
            const maxL = tourLen(placed, 3.2);
            finalPlaced = placed;
            finalTour = tourLen(placed, 1);
            if (TARGET_TOUR_PX < minL || TARGET_TOUR_PX > maxL) continue;

            let lo = 0.75;
            let hi = 3.2;
            for (let it = 0; it < 36; it++) {
                const mid = (lo + hi) / 2;
                if (tourLen(placed, mid) < TARGET_TOUR_PX) lo = mid;
                else hi = mid;
            }
            const sy = (lo + hi) / 2;
            if (!validAt(placed, sy, attempt < 25 ? minReq : 0)) continue;
            finalPlaced = placed.map((p) => ({ x: p.x, y: 28 + (p.y - 28) * sy, h: p.h }));
            finalTour = tourLen(placed, sy);
            break;
        }

        const finalH = Math.max(1600, Math.ceil(Math.max(...finalPlaced.map((p) => p.y + p.h)) + 48));
        islandsEl.style.setProperty("--arena-h", `${finalH}px`);
        islandsEl.dataset.tourDistance = String(Math.round(finalTour));
        islandsEl.dataset.huntOrder = huntOrder.map((i) => islands[i].dataset.name).join(",");

        islands.forEach((island, i) => {
            island.style.left = `${finalPlaced[i].x.toFixed(1)}px`;
            island.style.top = `${finalPlaced[i].y.toFixed(1)}px`;
        });
    }

    function showProgress() {
        islands.forEach((island) => {
            const { name } = island.dataset;
            island.classList.toggle("explored", explored.has(name));
            island.classList.toggle("uncharted", exploreMode && !revealed.has(name));
        });
        const countEl = sea.querySelector(".sea-count");
        if (collapsed) {
            countEl.textContent = "";
        } else if (exploreMode) {
            const found = islands.filter((island) => revealed.has(island.dataset.name)).length;
            countEl.textContent =
                found === islands.length ? `You've found all ${found} islands.` : `${found} of ${islands.length} islands found.`;
        } else {
            const found = islands.filter((island) => explored.has(island.dataset.name)).length;
            countEl.textContent =
                found === islands.length ? `You've explored all ${found} islands.` : `${found} of ${islands.length} islands explored.`;
        }
        pose.sync();
    }

    function reveal(i, ripple = true) {
        const island = islands[i];
        const name = island?.dataset.name;
        if (!name || revealed.has(name)) return;
        revealed.add(name);
        island.classList.remove("uncharted");
        try {
            localStorage.setItem("revealed-islands", JSON.stringify([...revealed]));
        } catch {}
        if (exploreMode) {
            saveRunStats();
            const found = islands.filter((el) => revealed.has(el.dataset.name)).length;
            sea.querySelector(".sea-count").textContent =
                found === islands.length ? `You've found all ${found} islands.` : `${found} of ${islands.length} islands found.`;
        }
        fog.sync();
        pose.sync();
        if (ripple && !still.matches) {
            const art = island.querySelector(".island-art")?.getBoundingClientRect();
            if (art && (art.width || art.height)) {
                document.dispatchEvent(
                    new CustomEvent("splash", {
                        detail: {
                            x: art.left + art.width / 2 + scrollX,
                            y: art.bottom - art.height * 0.14 + scrollY,
                            wide: 32,
                            push: 1.6,
                            foam: 0.38,
                        },
                    }),
                );
            }
        }
        if (allFound()) scheduleCollapse();
    }

    function explore(i) {
        reveal(i);
        const { name } = islands[i].dataset;
        if (explored.has(name)) return;
        explored.add(name);
        try {
            localStorage.setItem("explored-islands", JSON.stringify([...explored]));
        } catch {}
        showProgress();
    }

    // A smooth segment from b to c. Handles scale with the segment, so short hops don't kink.
    const curve = (a, b, c, d) => {
        const reach = Math.min(64, Math.hypot(c[0] - b[0], c[1] - b[1]) * 0.36);
        const handle = (from, to, sign, [x, y]) => {
            const size = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
            return `${x + (sign * reach * (to[0] - from[0])) / size} ${y + (sign * reach * (to[1] - from[1])) / size}`;
        };
        return `C${handle(a, c, 1, b)} ${handle(b, d, -1, c)} ${c[0]} ${c[1]}`;
    };

    function place(x, y, { discover = false } = {}) {
        const now = performance.now();
        const seconds = Math.min(0.1, Math.max(0.004, (now - moved) / 1000));
        const turn = x - at.x;
        const stepDist = Math.hypot(turn, y - at.y);
        if (frame > 0 && exploreMode) sailedPx += stepDist;
        const fast = Math.min(1, stepDist / seconds / 600);
        moved = now;
        if (Math.abs(turn) > 0.5) {
            const nextWest = turn < 0;
            if (nextWest !== facingWest) {
                facingWest = nextWest;
                ship.classList.toggle("west", facingWest);
            }
        }
        const ahead = shipWidth * (facingWest ? -0.3 : 0.3);
        bow += (ahead - bow) * (1 - Math.exp(-seconds * 9));
        at = { x, y };
        ship.style.translate = `${x}px ${y}px`;
        surge(pace + (fast - pace) * (1 - Math.exp(-seconds * 7)));
        sea.dispatchEvent(new CustomEvent("wake", { bubbles: true, detail: { x: x + bow, y } }));
        const range = sightRange();
        const shouldDiscover = frame > 0 || discover;
        islands.forEach((island, i) => {
            island.classList.toggle("passing", frame > 0 && gap(middles[i], at) < NEAR * 1.6);
            if (shouldDiscover && ((middles[i] && gap(middles[i], at) < range) || (docks[i] && gap(docks[i], at) < range))) {
                reveal(i);
            }
        });
        if (exploreMode) fog.stamp(x, y);
        fog.sync();
        pose.sync();
        if (!isSailing) {
            isSailing = true;
            ship.classList.add("sailing");
        }
        clearTimeout(settling);
        settling = setTimeout(settle, 120);
    }

    // The faster the ship goes, the higher its bow and the water it throws up.
    function surge(to) {
        pace = to;
        ship.style.setProperty("--pace", still.matches ? 0 : pace.toFixed(3));
    }

    // Lets the bow back down once the ship stands still. The stylesheet makes that gradual.
    function settle() {
        surge(0);
        isSailing = false;
        ship.classList.remove("sailing");
        islands.forEach((island) => island.classList.remove("passing"));
    }

    function sampleCourse({ allowSvgFallback = true } = {}) {
        if (wasmEngine && wayPoints && wayPoints.length >= 4) {
            const wayPtr = ensureMapScratch("wayPtr", "wayCap", wayPoints.byteLength);
            const initCapBytes = Math.max(mapScratch.courseCap || 0, 1024 * 8);
            let cPtr = ensureMapScratch("coursePtr", "courseCap", initCapBytes);
            if (wayPtr && cPtr) {
                new Float32Array(wasmEngine.memory.buffer, wayPtr, wayPoints.length).set(wayPoints);
                let capPts = mapScratch.courseCap >>> 3;
                let got = wasmEngine.voyage_route_sample(wayPtr, wayPoints.length, SAMPLE, cPtr, capPts * 2);
                if (got > capPts) {
                    cPtr = ensureMapScratch("coursePtr", "courseCap", got * 8);
                    if (cPtr) got = wasmEngine.voyage_route_sample(wayPtr, wayPoints.length, SAMPLE, cPtr, got * 2);
                    else got = 0;
                }
                if (got >= 2) {
                    const cFloats = got * 2;
                    courseXY = new Float32Array(cFloats);
                    courseXY.set(new Float32Array(wasmEngine.memory.buffer, cPtr, cFloats));
                    courseLen = got;
                    course = [];
                    courseDirty = false;
                    sea.dataset.routeEngine = "blood-wasm";
                    return true;
                }
            }
        }
        if (!allowSvgFallback) return false;
        const length = route.getTotalLength();
        const parts = Math.max(1, Math.round(length / SAMPLE));
        course = Array.from({ length: parts + 1 }, (_, i) => {
            const { x, y } = route.getPointAtLength((length * i) / parts);
            return { x, y };
        });
        courseXY = null;
        courseLen = 0;
        courseDirty = false;
        sea.dataset.routeEngine = "svg";
        return true;
    }

    function ensureCourse() {
        if (!courseDirty && (courseLen > 0 || course.length > 0)) return;
        sampleCourse({ allowSvgFallback: true });
    }

    function chart() {
        mapReady = true;
        if (collapsed) {
            const box = sea.getBoundingClientRect();
            seaTop = box.top + scrollY;
            seaWidth = sea.clientWidth;
            seaHeight = sea.clientHeight;
            shipWidth = ship.clientWidth || 118;
            ship.classList.add("ready");
            fog.resize();
            fog.sync();
            pose.sync();
            return;
        }
        if (exploreMode && islandsEl.clientWidth) scatter();
        const box = sea.getBoundingClientRect();
        seaTop = box.top + scrollY;
        seaWidth = sea.clientWidth;
        seaHeight = sea.clientHeight;
        shipWidth = ship.clientWidth || 118;
        const points = [];
        docks = [];
        middles = [];
        for (const way of sea.querySelectorAll(".way")) {
            const { x, y } = way.getBoundingClientRect();
            const point = [x - box.x, y - box.y];
            if (getComputedStyle(way).getPropertyValue("--dock").trim() === "1") docks.push({ x: point[0], y: point[1] });
            points.push(point);
        }
        for (let i = 0; i < points.length; i += 2) {
            middles.push({ x: (points[i][0] + points[i + 1][0]) / 2, y: (points[i][1] + points[i + 1][1]) / 2 });
        }
        let path = `M${points[0]}`;
        for (let i = 1; i < points.length; i++) {
            path += curve(points[i - 2] ?? points[i - 1], points[i - 1], points[i], points[i + 1] ?? points[i]);
        }
        route.setAttribute("d", path);
        pulse.setAttribute("d", path);
        wayPoints = new Float32Array(points.length * 2);
        for (let i = 0; i < points.length; i++) {
            wayPoints[i * 2] = points[i][0];
            wayPoints[i * 2 + 1] = points[i][1];
        }
        courseDirty = true;
        if (wasmEngine) sampleCourse({ allowSvgFallback: false });

        // A new layout moves the docks, so a ship at one moves with it.
        if (docked >= 0) {
            const arrived = landing;
            stop();
            place(docks[docked].x, docks[docked].y);
            facingWest = false;
            ship.classList.remove("west");
            arrived?.();
        }
        ship.classList.add("ready");
        fog.resize();
        fog.sync();
        pose.sync();
    }

    function stop() {
        cancelAnimationFrame(frame);
        frame = 0;
        chosen = false;
        landing = null;
        speed = { x: 0, y: 0 };
    }

    const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const smooth = (t) => t * t * (3 - 2 * t);
    const closest = (points, spot) => points.reduce((best, point, i) => (gap(point, spot) < gap(points[best], spot) ? i : best), 0);
    const closestXY = (xy, len, spot) => {
        let best = 0;
        let dx0 = xy[0] - spot.x;
        let dy0 = xy[1] - spot.y;
        let bestD2 = dx0 * dx0 + dy0 * dy0;
        for (let i = 1; i < len; i++) {
            const dx = xy[i * 2] - spot.x;
            const dy = xy[i * 2 + 1] - spot.y;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) {
                bestD2 = d2;
                best = i;
            }
        }
        return best;
    };

    // The way to a point: direct open-sea sailing in Explore mode, or along the snake route in Classic mode.
    function plotPath(to) {
        if (!exploreMode) ensureCourse();
        if (wasmEngine && (exploreMode || (courseXY && courseLen > 0))) {
            const cLen = exploreMode ? 0 : courseLen;
            const cFloats = cLen * 2;
            const cPtr = cFloats ? ensureMapScratch("coursePtr", "courseCap", cFloats * 4) : 0;
            const initCapPts = Math.max(512, mapScratch.plotMarksCap >>> 2);
            let wPtr = ensureMapScratch("plotWayPtr", "plotWayCap", initCapPts * 8);
            let mPtr = ensureMapScratch("plotMarksPtr", "plotMarksCap", initCapPts * 4);
            if ((!cFloats || cPtr) && wPtr && mPtr) {
                if (cFloats) new Float32Array(wasmEngine.memory.buffer, cPtr, cFloats).set(courseXY);
                let capPts = Math.min(mapScratch.plotWayCap >>> 3, mapScratch.plotMarksCap >>> 2);
                let got = wasmEngine.voyage_route_plot(
                    cPtr,
                    cFloats,
                    cLen,
                    at.x,
                    at.y,
                    to.x,
                    to.y,
                    exploreMode ? 1 : 0,
                    SAMPLE,
                    wPtr,
                    capPts * 2,
                    mPtr,
                    capPts,
                );
                if (got > capPts) {
                    wPtr = ensureMapScratch("plotWayPtr", "plotWayCap", got * 8);
                    mPtr = ensureMapScratch("plotMarksPtr", "plotMarksCap", got * 4);
                    if (wPtr && mPtr) {
                        got = wasmEngine.voyage_route_plot(
                            cPtr,
                            cFloats,
                            cLen,
                            at.x,
                            at.y,
                            to.x,
                            to.y,
                            exploreMode ? 1 : 0,
                            SAMPLE,
                            wPtr,
                            got * 2,
                            mPtr,
                            got,
                        );
                    } else {
                        got = 0;
                    }
                }
                if (got >= 2) {
                    const wFloats = got * 2;
                    const xy = new Float32Array(wFloats);
                    xy.set(new Float32Array(wasmEngine.memory.buffer, wPtr, wFloats));
                    const marks = new Float32Array(got);
                    marks.set(new Float32Array(wasmEngine.memory.buffer, mPtr, got));
                    return { xy, marks, count: got };
                }
            }
        }
        let way;
        if (exploreMode) {
            const steps = Math.max(1, Math.ceil(gap(at, to) / SAMPLE));
            way = Array.from({ length: steps + 1 }, (_, i) => {
                const t = i / steps;
                return { x: at.x + (to.x - at.x) * t, y: at.y + (to.y - at.y) * t };
            });
        } else {
            const hasXY = courseXY && courseLen > 0;
            const len = hasXY ? courseLen : course.length;
            const getAt = (idx) => (hasXY ? { x: courseXY[idx * 2], y: courseXY[idx * 2 + 1] } : course[idx]);
            const first = hasXY ? closestXY(courseXY, courseLen, at) : closest(course, at);
            const last = hasXY ? closestXY(courseXY, courseLen, to) : closest(course, to);
            const steps = Math.max(1, Math.abs(last - first), Math.ceil(gap(at, to) / SAMPLE));
            const blend = Math.min(1, 240 / (Math.abs(last - first) * SAMPLE || 1));
            const [join, leave] = [getAt(first), getAt(last)];
            way = [];
            for (let i = 0; i <= steps; i++) {
                const t = i / steps;
                const spot = getAt(Math.min(len - 1, Math.round(first + (last - first) * t)));
                const off = 1 - smooth(Math.min(1, t / blend));
                const out = smooth(Math.max(0, 1 - (1 - t) / blend));
                way.push({
                    x: spot.x + (at.x - join.x) * off + (to.x - leave.x) * out,
                    y: spot.y + (at.y - join.y) * off + (to.y - leave.y) * out,
                });
            }
        }
        const count = way.length;
        const xy = new Float32Array(count * 2);
        const marks = new Float32Array(count);
        for (let i = 0; i < count; i++) {
            xy[i * 2] = way[i].x;
            xy[i * 2 + 1] = way[i].y;
            if (i > 0) marks[i] = marks[i - 1] + gap(way[i - 1], way[i]);
        }
        return { xy, marks, count };
    }

    // Sails to a point, slowing down past each island on the way, then calls `arrived`.
    function sail(to, { arrived, longest = LONGEST, watch = false } = {}) {
        stop();
        if (still.matches || gap(at, to) < 1) {
            const distance = gap(at, to);
            if (exploreMode && distance >= 1) sailedPx += distance;
            place(to.x, to.y, { discover: distance >= 1 });
            return arrived?.();
        }
        const { xy: wayXY, marks, count: wayCount } = plotPath(to);
        const total = marks[wayCount - 1];
        const passed = middles
            .map((middle) => closestXY(wayXY, wayCount, middle))
            .filter((i, n) => Math.hypot(wayXY[i * 2] - middles[n].x, wayXY[i * 2 + 1] - middles[n].y) < NEAR / 2 && marks[i] > 90 && total - marks[i] > 90)
            .map((i) => marks[i]);
        const baseCruise = exploreMode ? 560 : CRUISE;
        const maxTime = exploreMode ? Math.min(longest, 3.2) : longest;
        const cruise = Math.max(baseCruise, (total * 1.35) / maxTime);

        // The page keeps up with the ship if you were watching it, until you scroll away yourself.
        seaTop = sea.getBoundingClientRect().top + scrollY;
        const top = seaTop - scrollY;
        chosen = watch;
        landing = arrived;
        wandered = false;
        watching = watch && at.y + top > 0 && at.y + top < innerHeight;
        if (watching) scrollTo({ top: scrollY, behavior: "instant" }); // Ends a smooth scroll that is still going.
        scrolled = scrollY;

        let [sailed, i, last] = [0, 0, performance.now()];
        const step = (now) => {
            const seconds = Math.min(0.05, Math.max(0, (now - last) / 1000));
            last = now;
            const ends = Math.min(1, 0.16 + sailed / 130, 0.1 + (total - sailed) / 170);
            let beside = 0;
            for (let pi = 0; pi < passed.length; pi++) {
                const d = (sailed - passed[pi]) / 80;
                const val = Math.exp(-d * d);
                if (val > beside) beside = val;
            }
            sailed = Math.min(total, sailed + cruise * ends * (1 - beside * 0.6) * seconds);
            while (i < wayCount - 2 && marks[i + 1] < sailed) i++;
            const t = Math.min(1, (sailed - marks[i]) / (marks[i + 1] - marks[i] || 1));
            const ax = wayXY[i * 2];
            const ay = wayXY[i * 2 + 1];
            place(ax + (wayXY[i * 2 + 2] - ax) * t, ay + (wayXY[i * 2 + 3] - ay) * t);
            if (watching && Math.abs(scrollY - scrolled) >= 2) {
                watching = false;
                wandered = true;
            }
            if (watching) keepInView();
            scrolled = scrollY;
            if (total - sailed > 0.5) {
                frame = requestAnimationFrame(step);
            } else {
                frame = 0;
                chosen = false;
                place(to.x, to.y);
                arrived?.();
            }
        };
        frame = requestAnimationFrame(step);
    }

    function closeLog(giveFocus) {
        if (open < 0) return;
        const island = islands[open];
        logs[open].hidden = true;
        island.classList.remove("open");
        open = -1;
        if (giveFocus && document.activeElement !== ship) island.querySelector("a").focus({ preventScroll: true });
        if (exploreMode && !collapsed && allFound()) scheduleCollapse();
    }

    function openLog(i, takeFocus) {
        if (open !== i) closeLog(false);
        open = i;
        logs[i].hidden = false;
        islands[i].classList.add("open");
        if (collapsed) {
            logs[i].style.removeProperty("margin-left");
        } else if (!phone.matches) {
            logs[i].style.removeProperty("margin-left");
            const box = logs[i].getBoundingClientRect();
            const base = parseFloat(getComputedStyle(logs[i]).marginLeft) || -box.width / 2;
            const shift = box.left < 12 ? 12 - box.left : box.right > innerWidth - 12 ? innerWidth - 12 - box.right : 0;
            if (shift) logs[i].style.marginLeft = `${base + shift}px`;
        }
        explore(i);
        // With a mouse or a finger the ship keeps the arrow keys. From the keyboard, the log is read next.
        (takeFocus || collapsed ? logs[i] : ship).focus({ preventScroll: true });
        if (wandered) return; // The page stays where you put it.
        // On phones the log covers the bottom of the screen, so the island moves up instead.
        const [target, block] = phone.matches ? [islands[i], "start"] : [logs[i], "nearest"];
        target.scrollIntoView({ block, behavior: still.matches ? "auto" : "smooth" });
    }

    function visit(i, takeFocus) {
        if (collapsed) {
            if (open === i) return closeLog(takeFocus);
            return openLog(i, takeFocus);
        }
        steering = false;
        wandered = false;
        if (open !== i) closeLog(false);
        docked = i;
        sail(docks[i], { arrived: () => openLog(i, takeFocus), watch: true });
    }

    // Steering: the ship picks up speed while a key is held and glides to a stop after.
    function steer() {
        if (frame && steering) return;
        stop();
        steering = true;
        wandered = false;
        seaTop = sea.getBoundingClientRect().top + scrollY;
        seaWidth = sea.clientWidth;
        seaHeight = sea.clientHeight;
        let last = performance.now();
        const step = (now) => {
            const seconds = Math.min(0.05, Math.max(0, (now - last) / 1000));
            last = now;
            let [x, y] = [0, 0];
            for (const key of held) {
                x += KEYS[key][0];
                y += KEYS[key][1];
            }
            const size = Math.hypot(x, y) || 1;
            const ease = 1 - Math.exp(-seconds * 5);
            const maxSpeed = exploreMode ? 480 : SPEED;
            speed.x += ((x / size) * maxSpeed - speed.x) * ease;
            speed.y += ((y / size) * maxSpeed - speed.y) * ease;
            place(
                Math.max(50, Math.min(seaWidth - 50, at.x + speed.x * seconds)),
                Math.max(150, Math.min(seaHeight - 30, at.y + speed.y * seconds)),
            );
            keepInView();

            const near = docks.findIndex((dock) => Math.hypot(dock.x - at.x, dock.y - at.y) < NEAR);
            if (near !== docked) {
                docked = near;
                if (near >= 0) openLog(near, false);
                else closeLog(false);
            }
            if (held.size || Math.hypot(speed.x, speed.y) > 6) {
                frame = requestAnimationFrame(step);
            } else {
                frame = 0;
                steering = false;
            }
        };
        frame = requestAnimationFrame(step);
    }

    function keepInView() {
        const y = at.y + seaTop - scrollY;
        const past = Math.min(0, y - 170) + Math.max(0, y - innerHeight + 130);
        if (past) scrollBy({ top: past, behavior: "instant" });
    }

    islands.forEach((island, i) => {
        island.querySelector("a").addEventListener("click", (event) => {
            if (event.ctrlKey || event.metaKey || event.shiftKey) return; // Still a link, for a new tab.
            event.preventDefault();
            visit(i, event.detail === 0);
        });
        logs[i].querySelector(".log-close").addEventListener("click", () => closeLog(true));
        logs[i].querySelector(".log-next").addEventListener("click", (event) => visit((i + 1) % islands.length, event.detail === 0));
    });

    // A click on open water sends the ship there, and gives you the arrow keys.
    sea.addEventListener("click", (event) => {
        if (collapsed) return;
        if (event.target.closest("a, button, .log, .sea-greeting, .sea-guide, .voyage-hud, .voyage-prompt, .lt-pint-banner, .reward-card, .leaderboard-card")) return;
        const box = sea.getBoundingClientRect();
        const to = { x: event.clientX - box.x, y: Math.max(150, event.clientY - box.y) };
        const near = docks.findIndex((dock) => Math.hypot(dock.x - to.x, dock.y - to.y) < NEAR);
        steering = false;
        ship.focus({ preventScroll: true });
        if (near >= 0 && (!exploreMode || revealed.has(islands[near].dataset.name))) return visit(near, false);
        closeLog(false);
        docked = -1;
        sail(to, {
            watch: true,
            arrived: () => {
                const hit = docks.findIndex((dock) => Math.hypot(dock.x - at.x, dock.y - at.y) < NEAR);
                if (hit >= 0) {
                    docked = hit;
                    openLog(hit, false);
                }
            },
        });
    });

    sea.addEventListener("keydown", (event) => {
        if (event.key === "Escape") return closeLog(true);
        if (collapsed) return;
        const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
        if (!KEYS[key] || document.activeElement !== ship || event.ctrlKey || event.metaKey || event.altKey) return;
        event.preventDefault();
        held.add(key);
        steer();
    });
    addEventListener("keyup", (event) => held.delete(event.key.length === 1 ? event.key.toLowerCase() : event.key));
    ship.addEventListener("blur", () => held.clear());

    // On phones, the ship follows you down the page until you open a log.
    const visible = new IntersectionObserver((entries) => {
        if (!phone.matches || !docks.length || open >= 0 || chosen) return;
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            docked = islands.indexOf(entry.target);
            sail(docks[docked], { longest: 1.2 });
        }
    }, { rootMargin: "-50% 0px -50% 0px" });

    // ---------------------------------------------------------------------------
    // WebGL2 three-state Fog of War: drifting ocean clouds that part around the ship,
    // leave a thinned searched-water trail, and permanently clear around discovered islands.

    function createFog() {
        const canvas = document.createElement("canvas");
        canvas.className = "sea-fog";
        canvas.setAttribute("aria-hidden", "true");
        const gl = canvas.getContext("webgl2", {
            antialias: false,
            depth: false,
            alpha: true,
            premultipliedAlpha: true,
            powerPreference: "low-power",
            failIfMajorPerformanceCaveat: true,
        });
        if (!gl) return { resize() {}, sync() {}, stamp() {}, clearTrail() {} };
        sea.append(canvas);

        const SCALE = 0.4;
        const FOG_SPARE = 160;
        const NOISE_SIZE = 128;
        const NOISE_BYTES = NOISE_SIZE * NOISE_SIZE * 2;
        const TRAIL_W = 128;
        const TRAIL_H = 256;
        const TRAIL_BYTES = TRAIL_W * TRAIL_H;
        const trailData = new Uint8Array(TRAIL_BYTES);
        const packed = new Float32Array(16 * 4);
        let noiseData = null;
        let noiseUploaded = false;
        let trailPtr = 0;
        let dirtyPtr = 0;
        let trailTexAllocated = false;
        let dirtyY0 = TRAIL_H;
        let dirtyY1 = 0;
        let trailFullDirty = true;

        function ensureTrailWasm() {
            if (!wasmEngine) return false;
            if (trailPtr && dirtyPtr) return true;
            const tPtr = trailPtr || (wasmEngine.blood_alloc(TRAIL_BYTES, 16) >>> 0);
            if (!tPtr) return false;
            const dPtr = dirtyPtr || (wasmEngine.blood_alloc(16, 16) >>> 0);
            if (!dPtr) {
                if (!trailPtr) wasmEngine.blood_free(tPtr, TRAIL_BYTES);
                return false;
            }
            if (!trailPtr) {
                new Uint8Array(wasmEngine.memory.buffer, tPtr, TRAIL_BYTES).set(trailData);
                trailPtr = tPtr;
            }
            if (!dirtyPtr) dirtyPtr = dPtr;
            return true;
        }

        function ensureNoise() {
            if (noiseUploaded) return;
            gl.bindTexture(gl.TEXTURE_2D, noiseTex);
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
            if (!noiseData && wasmEngine) {
                const ptr = wasmEngine.blood_alloc(NOISE_BYTES, 16) >>> 0;
                if (ptr) {
                    try {
                        if (wasmEngine.voyage_fog_noise(NOISE_SIZE, ptr, NOISE_BYTES) === 1) {
                            gl.texImage2D(
                                gl.TEXTURE_2D,
                                0,
                                gl.RG8,
                                NOISE_SIZE,
                                NOISE_SIZE,
                                0,
                                gl.RG,
                                gl.UNSIGNED_BYTE,
                                new Uint8Array(wasmEngine.memory.buffer, ptr, NOISE_BYTES),
                            );
                            canvas.dataset.wasm = "blood";
                            noiseUploaded = true;
                            return;
                        }
                    } finally {
                        wasmEngine.blood_free(ptr, NOISE_BYTES);
                    }
                }
            }
            if (!noiseData) noiseData = buildFogNoise();
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, NOISE_SIZE, NOISE_SIZE, 0, gl.RG, gl.UNSIGNED_BYTE, noiseData);
            noiseUploaded = true;
        }

        function buildFogNoise() {
            const out = new Uint8Array(NOISE_SIZE * NOISE_SIZE * 2);
            const h2 = (ix, iy, p, seed) => {
                const wx = ((ix % p) + p) % p;
                const wy = ((iy % p) + p) % p;
                let n = Math.imul(wx, 374761393) + Math.imul(wy, 668265263) + Math.imul(seed, 1442695041);
                n = (n ^ (n >>> 13)) >>> 0;
                n = Math.imul(n, 1274126177) >>> 0;
                return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
            };
            const octaves = [[4, 0.5], [8, 0.25], [16, 0.125], [32, 0.0625]];
            const sampleChannel = (u, v, seed) => {
                let sum = 0;
                for (const [p, amp] of octaves) {
                    const fx = u * p;
                    const fy = v * p;
                    const ix = Math.floor(fx);
                    const iy = Math.floor(fy);
                    const tx = fx - ix;
                    const ty = fy - iy;
                    const sx = tx * tx * (3 - 2 * tx);
                    const sy = ty * ty * (3 - 2 * ty);
                    const a = h2(ix, iy, p, seed);
                    const b = h2(ix + 1, iy, p, seed);
                    const c = h2(ix, iy + 1, p, seed);
                    const d = h2(ix + 1, iy + 1, p, seed);
                    const topRow = a + (b - a) * sx;
                    const botRow = c + (d - c) * sx;
                    sum += amp * (topRow + (botRow - topRow) * sy);
                }
                return Math.min(255, Math.max(0, Math.round((sum / 0.9375) * 255)));
            };
            for (let y = 0; y < NOISE_SIZE; y++) {
                const v = y / NOISE_SIZE;
                for (let x = 0; x < NOISE_SIZE; x++) {
                    const u = x / NOISE_SIZE;
                    const idx = (y * NOISE_SIZE + x) * 2;
                    out[idx] = sampleChannel(u, v, 11);
                    out[idx + 1] = sampleChannel(u, v, 47);
                }
            }
            return out;
        }

        const VERSION = "#version 300 es\nprecision highp float;\n";
        const VERT = `${VERSION}
            in vec2 pos;
            void main() { gl_Position = vec4(pos, 0.0, 1.0); }`;
        const FRAG = `${VERSION}
            uniform sampler2D trail;
            uniform sampler2D noiseTex;
            uniform vec2 bandSize, sliceSize, pxScale;
            uniform float sliceOffset, time, fade, opacity;
            uniform vec3 fogBase, fogLight, fogShadow, shipPos;
            uniform int count;
            uniform vec4 spots[16];
            out vec4 outCol;

            void main() {
                if (fade <= 0.002) discard;
                vec2 p = vec2(gl_FragCoord.x / pxScale.x, sliceSize.y - gl_FragCoord.y / pxScale.y + sliceOffset);
                float edgeY = smoothstep(0.0, 88.0, p.y) * smoothstep(0.0, 96.0, bandSize.y - p.y);
                if (edgeY <= 0.002) discard;

                float n1 = texture(noiseTex, p * 0.001375 + vec2(time * 0.01125, time * 0.0045)).r;
                float n2 = texture(noiseTex, p * 0.002875 - vec2(time * 0.0080, -time * 0.0060) + 0.37).g;
                float cloud = clamp(n1 * 0.62 + n2 * 0.38, 0.0, 1.0);
                float warp = (cloud - 0.5) * 76.0;

                float clear = 0.0;
                float sd = length(p - shipPos.xy) + warp * 0.65;
                clear = max(clear, 1.0 - smoothstep(shipPos.z * 0.55, shipPos.z * 1.18, sd));

                for (int i = 0; i < 16; i++) {
                    if (i >= count) break;
                    vec4 s = spots[i];
                    if (s.w <= 0.001) continue;
                    float d = length(p - s.xy) + warp;
                    float r = s.z * (0.35 + 0.65 * s.w);
                    float c = (1.0 - smoothstep(r * 0.55, r * 1.05, d)) * s.w;
                    clear = max(clear, c);
                }

                float visited = texture(trail, clamp(p / max(bandSize, vec2(1.0)), 0.0, 1.0)).r;
                clear = max(clear, visited * 0.55);

                float thick = clamp(1.0 - clear, 0.0, 1.0);
                float density = thick * edgeY * fade * opacity * (0.82 + 0.24 * smoothstep(0.2, 0.85, cloud));
                float rim = smoothstep(0.08, 0.35, thick) * (1.0 - smoothstep(0.35, 0.8, thick)) * edgeY * fade;
                vec3 col = mix(fogShadow, fogBase, smoothstep(0.18, 0.72, cloud));
                col = mix(col, fogLight, smoothstep(0.55, 0.96, cloud) * 0.55 + rim * 0.42);
                float alpha = clamp(density, 0.0, 0.98);
                outCol = vec4(col * alpha, alpha);
            }`;

        let prog, u, vbo, trailTex, noiseTex;
        let bandTop = 0;
        let width = 1;
        let bandHeight = 1;
        let sliceTop = 0;
        let sliceH = 1;
        let hidden = false;
        let centers = [];
        let openState = islands.map((el) => (revealed.has(el.dataset.name) ? 1 : 0));
        let globalFade = exploreMode && revealed.size < islands.length ? 1 : 0;
        let lastStamp = null;
        let trailDirty = false;
        let inView = true;
        let raf = 0;
        let last = 0;
        let clock = 12;

        function readColor(name) {
            canvas.style.color = `var(${name})`;
            const m = getComputedStyle(canvas).color.match(/[\d.]+/g);
            return m ? m.slice(0, 3).map((n) => Number(n) / 255) : [0.5, 0.6, 0.7];
        }

        function prepare() {
            prog = gl.createProgram();
            for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
                const s = gl.createShader(type);
                gl.shaderSource(s, src);
                gl.compileShader(s);
                gl.attachShader(prog, s);
            }
            gl.bindAttribLocation(prog, 0, "pos");
            gl.linkProgram(prog);
            u = {};
            for (let i = 0; i < gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS); i++) {
                const name = gl.getActiveUniform(prog, i).name.replace("[0]", "");
                u[name] = gl.getUniformLocation(prog, name);
            }
            vbo = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
            trailTex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, trailTex);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            noiseTex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, noiseTex);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
            noiseUploaded = false;
            trailTexAllocated = false;
            trailFullDirty = true;
            trailDirty = true;
            hidden = false;
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            recolour();
        }

        function recolour() {
            gl.useProgram(prog);
            gl.uniform3f(u.fogBase, ...readColor("--fog-base"));
            gl.uniform3f(u.fogLight, ...readColor("--fog-light"));
            gl.uniform3f(u.fogShadow, ...readColor("--fog-shadow"));
            gl.uniform1f(u.opacity, parseFloat(getComputedStyle(canvas).getPropertyValue("--fog-opacity")) || 0.96);
            draw();
        }

        function uploadTrail() {
            if (!trailDirty) return;
            trailDirty = false;
            gl.bindTexture(gl.TEXTURE_2D, trailTex);
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
            const src = trailPtr && wasmEngine ? new Uint8Array(wasmEngine.memory.buffer, trailPtr, TRAIL_BYTES) : trailData;
            if (!trailTexAllocated || trailFullDirty) {
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, TRAIL_W, TRAIL_H, 0, gl.RED, gl.UNSIGNED_BYTE, src);
                trailTexAllocated = true;
                trailFullDirty = false;
                dirtyY0 = TRAIL_H;
                dirtyY1 = 0;
                return;
            }
            if (dirtyY1 > dirtyY0) {
                const y0 = Math.max(0, dirtyY0);
                const h = Math.min(TRAIL_H, dirtyY1) - y0;
                if (h > 0) {
                    const offset = y0 * TRAIL_W;
                    gl.texSubImage2D(
                        gl.TEXTURE_2D,
                        0,
                        0,
                        y0,
                        TRAIL_W,
                        h,
                        gl.RED,
                        gl.UNSIGNED_BYTE,
                        src.subarray(offset, offset + h * TRAIL_W),
                    );
                }
                dirtyY0 = TRAIL_H;
                dirtyY1 = 0;
            }
        }

        function stamp(x, y) {
            if (!exploreMode || bandHeight <= 1 || width <= 1) return;
            const lx = x;
            const ly = y - bandTop;
            if (lastStamp && Math.hypot(lx - lastStamp.x, ly - lastStamp.y) < 18) return;
            lastStamp = { x: lx, y: ly };
            const rPx = phone.matches ? 105 : 138;
            const cx = (lx / width) * TRAIL_W;
            const cy = (ly / bandHeight) * TRAIL_H;
            const rx = (rPx / width) * TRAIL_W;
            const ry = (rPx / bandHeight) * TRAIL_H;
            if (ensureTrailWasm()) {
                if (wasmEngine.voyage_fog_stamp(trailPtr, TRAIL_BYTES, TRAIL_W, TRAIL_H, cx, cy, rx, ry, dirtyPtr, 4) === 1) {
                    const rect = new Uint32Array(wasmEngine.memory.buffer, dirtyPtr, 4);
                    const y0 = rect[1];
                    const y1 = y0 + rect[3];
                    if (y0 < dirtyY0) dirtyY0 = y0;
                    if (y1 > dirtyY1) dirtyY1 = y1;
                    trailDirty = true;
                    canvas.dataset.fogStampWasm = "blood";
                }
                return;
            }
            const x0 = Math.max(0, Math.floor(cx - rx));
            const x1 = Math.min(TRAIL_W - 1, Math.ceil(cx + rx));
            const y0 = Math.max(0, Math.floor(cy - ry));
            const y1 = Math.min(TRAIL_H - 1, Math.ceil(cy + ry));
            for (let ty = y0; ty <= y1; ty++) {
                for (let tx = x0; tx <= x1; tx++) {
                    const dx = (tx - cx) / rx;
                    const dy = (ty - cy) / ry;
                    const d2 = dx * dx + dy * dy;
                    if (d2 >= 1) continue;
                    const val = Math.round((1 - d2) * 255);
                    const idx = ty * TRAIL_W + tx;
                    if (val > trailData[idx]) {
                        trailData[idx] = val;
                        if (ty < dirtyY0) dirtyY0 = ty;
                        if (ty + 1 > dirtyY1) dirtyY1 = ty + 1;
                        trailDirty = true;
                    }
                }
            }
        }

        function clearTrail() {
            trailData.fill(0);
            if (trailPtr && wasmEngine) new Uint8Array(wasmEngine.memory.buffer, trailPtr, TRAIL_BYTES).fill(0);
            lastStamp = null;
            trailFullDirty = true;
            dirtyY0 = TRAIL_H;
            dirtyY1 = 0;
            trailDirty = true;
        }

        function follow(always) {
            const neededH = Math.max(1, Math.min(bandHeight, innerHeight + 2 * FOG_SPARE));
            const viewTop = scrollY - seaTop;
            const maxTop = bandTop + Math.max(0, bandHeight - neededH);
            const wanted = Math.round(Math.max(bandTop, Math.min(viewTop - (neededH - innerHeight) / 2, maxTop)));
            const roomTop = viewTop - sliceTop;
            const roomBot = sliceTop + sliceH - (viewTop + innerHeight);
            const needMove = (roomTop < FOG_SPARE / 2 && sliceTop > bandTop) || (roomBot < FOG_SPARE / 2 && sliceTop < maxTop);
            if (always || neededH !== sliceH || (needMove && wanted !== sliceTop)) {
                sliceH = neededH;
                sliceTop = wanted;
                canvas.style.top = `${sliceTop}px`;
                canvas.style.height = `${sliceH}px`;
                const nextW = Math.max(1, Math.round(width * SCALE));
                const nextH = Math.max(1, Math.round(sliceH * SCALE));
                if (canvas.width !== nextW) canvas.width = nextW;
                if (canvas.height !== nextH) canvas.height = nextH;
                draw();
            }
        }

        function draw() {
            if (!prog || !canvas.width || !canvas.height) return;
            if (globalFade <= 0.002) {
                if (!hidden) {
                    gl.viewport(0, 0, canvas.width, canvas.height);
                    gl.clearColor(0, 0, 0, 0);
                    gl.clear(gl.COLOR_BUFFER_BIT);
                    canvas.style.visibility = "hidden";
                    hidden = true;
                }
                return;
            }
            if (hidden) {
                canvas.style.visibility = "";
                hidden = false;
            }
            ensureNoise();
            uploadTrail();
            gl.viewport(0, 0, canvas.width, canvas.height);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);

            gl.useProgram(prog);
            gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
            gl.enableVertexAttribArray(0);
            gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, trailTex);
            gl.uniform1i(u.trail, 0);
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_2D, noiseTex);
            gl.uniform1i(u.noiseTex, 1);
            gl.uniform2f(u.bandSize, width, bandHeight);
            gl.uniform2f(u.sliceSize, width, sliceH);
            gl.uniform2f(u.pxScale, canvas.width / width, canvas.height / sliceH);
            gl.uniform1f(u.sliceOffset, sliceTop - bandTop);
            gl.uniform1f(u.time, clock);
            gl.uniform1f(u.fade, globalFade);
            gl.uniform3f(u.shipPos, at.x, at.y - bandTop, phone.matches ? 115 : 148);
            const spotR = phone.matches ? 165 : 210;
            const n = Math.min(16, centers.length);
            for (let i = 0; i < n; i++) {
                packed[i * 4] = centers[i].x;
                packed[i * 4 + 1] = centers[i].y;
                packed[i * 4 + 2] = spotR;
                packed[i * 4 + 3] = openState[i] ?? 0;
            }
            gl.uniform1i(u.count, n);
            gl.uniform4fv(u.spots, packed);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
        }

        function needsLoop() {
            const wantFade = exploreMode && islands.some((el) => !revealed.has(el.dataset.name)) ? 1 : 0;
            const opening = islands.some((el, i) => Math.abs((revealed.has(el.dataset.name) ? 1 : 0) - (openState[i] ?? 0)) > 0.002);
            return !still.matches && !document.hidden && inView && (globalFade > 0.002 || wantFade > 0 || opening);
        }

        function tick(now) {
            raf = 0;
            const dt = last ? Math.min(0.05, Math.max(0.001, (now - last) / 1000)) : 1 / 60;
            last = now;
            clock += dt;
            const easeOpen = 1 - Math.exp(-dt * 3.5);
            islands.forEach((el, i) => {
                const target = revealed.has(el.dataset.name) ? 1 : 0;
                openState[i] += (target - (openState[i] ?? 0)) * easeOpen;
                if (Math.abs(target - openState[i]) < 0.002) openState[i] = target;
            });
            const wantFade = exploreMode && islands.some((el) => !revealed.has(el.dataset.name)) ? 1 : 0;
            globalFade += (wantFade - globalFade) * (1 - Math.exp(-dt * 4.2));
            if (Math.abs(wantFade - globalFade) < 0.002) globalFade = wantFade;
            draw();
            if (needsLoop()) raf = requestAnimationFrame(tick);
            else last = 0;
        }

        function run() {
            if (raf || !needsLoop()) return;
            last = performance.now();
            raf = requestAnimationFrame(tick);
        }

        function sync() {
            const wantFade = exploreMode && islands.some((el) => !revealed.has(el.dataset.name)) ? 1 : 0;
            if (still.matches) {
                islands.forEach((el, i) => (openState[i] = revealed.has(el.dataset.name) ? 1 : 0));
                globalFade = wantFade;
                if (globalFade > 0.002) follow(true);
                else draw();
                return;
            }
            const wasHidden = hidden;
            run();
            if (!raf || wasHidden) draw();
        }

        function resize() {
            const seaBox = sea.getBoundingClientRect();
            const iBox = islandsEl.getBoundingClientRect();
            bandTop = Math.max(0, Math.round(iBox.top - seaBox.top - 72));
            width = Math.max(1, sea.clientWidth);
            bandHeight = Math.max(1, Math.round(iBox.height + 160));
            centers = islands.map((island) => {
                const a = island.querySelector("a").getBoundingClientRect();
                return { x: a.left + a.width / 2 - seaBox.left, y: a.top - seaBox.top - bandTop + a.height * 0.56 };
            });
            follow(true);
        }

        canvas.addEventListener("webglcontextlost", (e) => {
            e.preventDefault();
            cancelAnimationFrame(raf);
            raf = 0;
        });
        canvas.addEventListener("webglcontextrestored", () => {
            prepare();
            resize();
            run();
        });

        prepare();
        addEventListener("scroll", () => {
            if (globalFade > 0.002) follow(false);
        }, { passive: true });
        new MutationObserver(recolour).observe(document.documentElement, { attributeFilter: ["data-theme"] });
        matchMedia("(prefers-color-scheme: dark)").addEventListener("change", recolour);
        new IntersectionObserver(([entry]) => {
            inView = entry.isIntersecting;
            if (inView) run();
        }).observe(sea);
        still.addEventListener("change", sync);
        document.addEventListener("visibilitychange", run);
        return { resize, sync, stamp, clearTrail, recolour };
    }

    // ---------------------------------------------------------------------------
    // Side navigation HUD: One Piece Log Pose compass, Explore toggle, and New sea reshuffle.

    function createHud() {
        const hashCode = (str) => {
            if (wasmEngine && textEncoder) {
                const bytes = textEncoder.encode(str);
                if (bytes.length) {
                    const h = withWasmBytes(bytes, (ptr, len) => wasmEngine.voyage_hash_code(ptr, len));
                    if (h !== null) return BigInt.asUintN(64, h).toString(16).padStart(16, "0");
                }
            }
            let h1 = 0xdeadbeef ^ 0x5f3759df;
            let h2 = 0x41c6ce57 ^ 0x9e3779b9;
            const input = textEncoder ? textEncoder.encode(`vsslog:${str}`) : `vsslog:${str}`;
            for (let i = 0; i < input.length; i++) {
                const ch = typeof input === "string" ? input.charCodeAt(i) : input[i];
                h1 = Math.imul(h1 ^ ch, 2654435761);
                h2 = Math.imul(h2 ^ ch, 1597334677);
            }
            h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
            h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
            return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
        };
        const GATE_HASH = "a05b182479234101";

        const hud = document.createElement("aside");
        hud.className = "voyage-hud";
        hud.setAttribute("aria-label", "Voyage navigation");
        hud.innerHTML = `
            <button type="button" class="log-pose" data-target="" data-angle="0" aria-label="Log Pose pointing to next island">
                <svg viewBox="0 0 80 80" aria-hidden="true">
                    <circle class="pose-glass" cx="40" cy="40" r="34"/>
                    <circle class="pose-pulse" cx="40" cy="40" r="30"/>
                    <g class="pose-ticks">
                        <line x1="40" y1="10" x2="40" y2="16"/>
                        <line x1="70" y1="40" x2="64" y2="40"/>
                        <line x1="40" y1="70" x2="40" y2="64"/>
                        <line x1="10" y1="40" x2="16" y2="40"/>
                    </g>
                    <g class="pose-needle" transform="rotate(0 40 40)">
                        <polygon class="pose-north" points="40,12 45.5,40 34.5,40"/>
                        <polygon class="pose-south" points="40,66 44.5,40 35.5,40"/>
                    </g>
                    <circle class="pose-pivot" cx="40" cy="40" r="4.5"/>
                    <ellipse class="pose-sheen" cx="30" cy="24" rx="11" ry="6" transform="rotate(-24 30 24)"/>
                    <circle class="pose-bezel-inner" cx="40" cy="40" r="30.5"/>
                    <circle class="pose-bezel" cx="40" cy="40" r="34"/>
                </svg>
            </button>
            <div class="pose-meta">
                <span class="pose-label">Log Pose</span>
                <span class="pose-status">1/8 found</span>
                <span class="pose-hint"></span>
            </div>
            <div class="hud-actions">
                <button type="button" class="hud-toggle" role="switch" aria-checked="${exploreMode}">
                    <span>Explore</span>
                    <span class="hud-switch" aria-hidden="true"></span>
                </button>
                <button type="button" class="hud-shuffle"${exploreMode ? "" : " hidden"}>New sea</button>
            </div>`;
        sea.append(hud);

        const poseBtn = hud.querySelector(".log-pose");
        const needle = hud.querySelector(".pose-needle");
        const statusEl = hud.querySelector(".pose-status");
        const hintEl = hud.querySelector(".pose-hint");
        const toggleBtn = hud.querySelector(".hud-toggle");
        const shuffleBtn = hud.querySelector(".hud-shuffle");

        let angle = 0;
        let vel = 0;
        let goal = 0;
        let raf = 0;
        let last = 0;

        const targetSpot = (i) => {
            if (i < 0) return null;
            if (docks[i] && middles[i]) return middles[i];
            const seaBox = sea.getBoundingClientRect();
            const a = islands[i].querySelector("a").getBoundingClientRect();
            return { x: a.left + a.width / 2 - seaBox.left, y: a.top + a.height / 2 - seaBox.top };
        };

        function stepNeedle(now) {
            raf = 0;
            const dt = last ? Math.min(0.05, Math.max(0.001, (now - last) / 1000)) : 1 / 60;
            last = now;
            let moving = false;
            if (wasmEngine && wasmNeedlePtr) {
                moving = wasmEngine.voyage_step_needle(angle, vel, goal, dt, wasmNeedlePtr, 2) === 1;
                const out = new Float32Array(wasmEngine.memory.buffer, wasmNeedlePtr, 2);
                angle = out[0];
                vel = out[1];
            } else {
                const diff = ((goal - angle + 540) % 360) - 180;
                const w = 14;
                const z = 0.55;
                const acc = w * w * diff - 2 * z * w * vel;
                vel += acc * dt;
                angle += vel * dt;
                if (Math.abs(diff) < 0.08 && Math.abs(vel) < 0.08) {
                    angle = goal;
                    vel = 0;
                }
                moving = vel !== 0 || Math.abs(((goal - angle + 540) % 360) - 180) >= 0.08;
            }
            needle.setAttribute("transform", `rotate(${angle.toFixed(2)} 40 40)`);
            poseBtn.dataset.angle = String(Math.round(((angle % 360) + 360) % 360));
            if (moving) {
                raf = requestAnimationFrame(stepNeedle);
            } else {
                last = 0;
            }
        }

        // Quiet inline Islands / List toggle + Log Pose mini-game emblem beside "Projects".
        const titleEl = sea.querySelector(".sea-title");
        const viewToggle = document.createElement("div");
        viewToggle.className = "sea-view-toggle";
        viewToggle.setAttribute("role", "group");
        viewToggle.setAttribute("aria-label", "Project view");
        viewToggle.innerHTML = `
            <button type="button" class="sea-view-btn" data-view="islands" aria-pressed="true"><svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 14.5c2.2-1.8 4.4-1.8 6.6 0s4.4 1.8 6.6 0 2.2-.8 2.8-.4"/><path d="M5.5 12c.6-3.2 2.4-5 4.5-5s3.9 1.8 4.5 5"/><path d="M10 7V4.2"/><path d="M10 4.5c1.6-1 3.1-.7 4 .4"/></svg><span>Islands</span></button>
            <button type="button" class="sea-view-btn" data-view="list" aria-pressed="false"><svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 5.5h12M4 10h12M4 14.5h12"/></svg><span>List</span></button>
            <button type="button" class="sea-view-btn" data-view="explore" aria-pressed="false"${gameUnlocked || exploreMode ? "" : " hidden"}><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.5"/><polygon points="12,5 14.5,12 12,11 9.5,12" fill="currentColor" stroke="none"/><polygon points="12,19 14,12 12,13 10,12" opacity="0.55" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="var(--theme)"/></svg><span>Explore</span></button>`;
        const islandsViewBtn = viewToggle.querySelector('[data-view="islands"]');
        const listViewBtn = viewToggle.querySelector('[data-view="list"]');
        const exploreViewBtn = viewToggle.querySelector('[data-view="explore"]');
        const emblemBtn = document.createElement("button");
        emblemBtn.type = "button";
        emblemBtn.className = "sea-emblem";
        emblemBtn.hidden = gameUnlocked || exploreMode;
        emblemBtn.setAttribute("aria-label", "Try your luck");
        emblemBtn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.5"/><polygon points="12,5 14.5,12 12,11 9.5,12" fill="currentColor" stroke="none"/><polygon points="12,19 14,12 12,13 10,12" opacity="0.55" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="var(--theme)"/></svg>`;
        const seaScoresBtn = document.createElement("button");
        seaScoresBtn.type = "button";
        seaScoresBtn.className = "sea-scores-btn";
        seaScoresBtn.hidden = !scoresUnlocked;
        seaScoresBtn.setAttribute("aria-label", "View scoreboard");
        seaScoresBtn.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h10v4a5 5 0 0 1-10 0V4Z"/><path d="M5 5.5H3a2 2 0 0 0 2 2.5"/><path d="M15 5.5h2a2 2 0 0 1-2 2.5"/><path d="M10 13v3"/><path d="M7 16h6"/></svg><span>Scores</span>`;
        titleEl.append(viewToggle, emblemBtn, seaScoresBtn);

        // Mini-game riddle gate shown as a dark cinema popup when clicking the compass emblem.
        const COIN_FRONT_LABEL = "Iron Coin of Braavos — obverse hooded Faceless Man. Click to flip";
        const COIN_BACK_LABEL = "Iron Coin of Braavos — reverse engraved BRAAVOS, V·M, V·D. Click to flip back";
        const promptEl = document.createElement("section");
        promptEl.className = "voyage-prompt";
        promptEl.hidden = true;
        promptEl.setAttribute("role", "dialog");
        promptEl.setAttribute("aria-modal", "true");
        promptEl.setAttribute("aria-label", "Mini-game gate");
        promptEl.innerHTML = `
            <div class="vp-card" tabindex="-1">
                <button type="button" class="vp-close" aria-label="Close">×</button>
                <blockquote class="vp-quote" title="Click to continue">
                    <span class="vp-quote-line">I am a Man of Fortune, and I must seek my Fortune</span>
                    <cite>— Henry Avery, 1694</cite>
                </blockquote>
                <div class="vp-clue" hidden>
                        <div class="vp-head">
                            <button type="button" class="vp-coin" data-sigil="braavos-coin" aria-label="${COIN_FRONT_LABEL}" aria-pressed="false" title="Iron Coin of Braavos (click to flip)">
                        <span class="vp-coin-inner" aria-hidden="true">
                            <span class="vp-coin-face vp-coin-front">
                                <svg viewBox="0 0 64 64" fill="none">
                                    <defs>
                                        <radialGradient id="vp-iron-front" cx="34%" cy="28%" r="72%">
                                            <stop offset="0%" stop-color="#848b97"/>
                                            <stop offset="38%" stop-color="#4d535e"/>
                                            <stop offset="78%" stop-color="#2b3038"/>
                                            <stop offset="100%" stop-color="#191c22"/>
                                        </radialGradient>
                                        <radialGradient id="vp-iron-rust" cx="82%" cy="80%" r="48%">
                                            <stop offset="0%" stop-color="#9e663f" stop-opacity="0.38"/>
                                            <stop offset="100%" stop-color="#9e663f" stop-opacity="0"/>
                                        </radialGradient>
                                        <linearGradient id="vp-cloak-relief" x1="18%" y1="15%" x2="84%" y2="85%">
                                            <stop offset="0%" stop-color="#b8c0cc"/>
                                            <stop offset="48%" stop-color="#6b7280"/>
                                            <stop offset="100%" stop-color="#323740"/>
                                        </linearGradient>
                                        <linearGradient id="vp-blank-face" x1="12%" y1="30%" x2="88%" y2="55%">
                                            <stop offset="0%" stop-color="#a8b0bd"/>
                                            <stop offset="44%" stop-color="#727987"/>
                                            <stop offset="56%" stop-color="#3d434e"/>
                                            <stop offset="100%" stop-color="#1a1e25"/>
                                        </linearGradient>
                                        <linearGradient id="vp-hood-shade" x1="50%" y1="0%" x2="50%" y2="100%">
                                            <stop offset="0%" stop-color="#0f1217" stop-opacity="0.72"/>
                                            <stop offset="55%" stop-color="#0f1217" stop-opacity="0.12"/>
                                            <stop offset="100%" stop-color="#0f1217" stop-opacity="0"/>
                                        </linearGradient>
                                    </defs>
                                    <path d="M32 2.4 C41.2 2.1 49.4 5.9 54.8 12.6 C60.1 19.2 62.2 27.6 61.1 36.2 C60 44.7 55.5 52.6 48.2 57.4 C41 62.1 31.6 62.8 23.2 60.4 C14.9 58 7.8 52.1 4.4 44.1 C1.1 36.1 1.7 26.6 5.8 18.8 C9.9 11 17.5 5.4 26 3.2 C28 2.7 30 2.5 32 2.4 Z" fill="url(#vp-iron-front)" stroke="#9da5b2" stroke-opacity="0.4" stroke-width="1.2"/>
                                    <path d="M32 2.4 C41.2 2.1 49.4 5.9 54.8 12.6 C60.1 19.2 62.2 27.6 61.1 36.2 C60 44.7 55.5 52.6 48.2 57.4 C41 62.1 31.6 62.8 23.2 60.4 C14.9 58 7.8 52.1 4.4 44.1 C1.1 36.1 1.7 26.6 5.8 18.8 C9.9 11 17.5 5.4 26 3.2 C28 2.7 30 2.5 32 2.4 Z" fill="url(#vp-iron-rust)"/>
                                    <circle cx="32" cy="32" r="24.6" stroke="#13161b" stroke-width="1.6" opacity="0.72"/>
                                    <circle cx="32" cy="32" r="23.5" stroke="#a8b0bc" stroke-width="0.95" stroke-dasharray="1.8 2.7" opacity="0.48"/>
                                    <circle cx="11.2" cy="31" r="1.2" fill="#9ca4b0" opacity="0.58"/>
                                    <circle cx="52.8" cy="31" r="1.2" fill="#7c8490" opacity="0.48"/>
                                    <path d="M32 10.5 C26.5 12.2 22.2 16.5 20.5 23.5 C19.5 28 19 32.5 15.2 38.8 C13.8 41.2 13.4 44.2 13.8 46.8 C19.5 51.4 25.6 53.6 32 53.6 C38.4 53.6 44.5 51.4 50.2 46.8 C50.6 44.2 50.2 41.2 48.8 38.8 C45 32.5 44.5 28 43.5 23.5 C41.8 16.5 37.5 12.2 32 10.5 Z" transform="translate(1 1.3)" fill="#0f1217" opacity="0.7"/>
                                    <path d="M32 10.5 C26.5 12.2 22.2 16.5 20.5 23.5 C19.5 28 19 32.5 15.2 38.8 C13.8 41.2 13.4 44.2 13.8 46.8 C19.5 51.4 25.6 53.6 32 53.6 C38.4 53.6 44.5 51.4 50.2 46.8 C50.6 44.2 50.2 41.2 48.8 38.8 C45 32.5 44.5 28 43.5 23.5 C41.8 16.5 37.5 12.2 32 10.5 Z" fill="url(#vp-cloak-relief)"/>
                                    <path d="M32 15.2 C26.8 16.8 23.4 21.8 23.8 28.4 C24.2 34.4 27.6 39.4 32 41.2 C36.4 39.4 39.8 34.4 40.2 28.4 C40.6 21.8 37.2 16.8 32 15.2 Z" fill="#12151b"/>
                                    <path d="M32 19.6 C28.2 19.6 26.2 23.2 26.4 28.2 C26.6 32.4 28.6 37.4 32 39.2 C35.4 37.4 37.4 32.4 37.6 28.2 C37.8 23.2 35.8 19.6 32 19.6 Z" fill="url(#vp-blank-face)"/>
                                    <path d="M32 19.6 C28.2 19.6 26.2 23.2 26.4 28.2 C26.6 32.4 28.6 37.4 32 39.2 C35.4 37.4 37.4 32.4 37.6 28.2 C37.8 23.2 35.8 19.6 32 19.6 Z" fill="url(#vp-hood-shade)"/>
                                    <path d="M32 15.2 C26.2 17.2 23 22.5 23.4 29.5 C23.7 35 26.5 40 31.4 43.2" stroke="#c8cfd9" stroke-width="1.2" stroke-linecap="round" opacity="0.55"/>
                                    <path d="M32 15.2 C37.8 17.2 41 22.5 40.6 29.5 C40.3 35 37.5 40 32.6 43.2" stroke="#161920" stroke-width="1.3" stroke-linecap="round" opacity="0.7"/>
                                    <path d="M22.5 38.5 L34.5 51.5" stroke="#181c23" stroke-width="1.3" stroke-linecap="round" opacity="0.62"/>
                                    <path d="M41.5 38.5 L29.5 51.5" stroke="#b2bac6" stroke-width="1.05" stroke-linecap="round" opacity="0.44"/>
                                    <path d="M19.5 34.5 C17.5 39.5 16.5 44 16.2 47.5" stroke="#c2cad5" stroke-width="1.1" stroke-linecap="round" opacity="0.4"/>
                                    <path d="M44.5 34.5 C46.5 39.5 47.5 44 47.8 47.5" stroke="#171b22" stroke-width="1.2" stroke-linecap="round" opacity="0.55"/>
                                </svg>
                            </span>
                            <span class="vp-coin-face vp-coin-back">
                                <svg viewBox="0 0 64 64" fill="none">
                                    <defs>
                                        <clipPath id="vp-coin-clip">
                                            <path d="M32 2.4 C41.2 2.1 49.4 5.9 54.8 12.6 C60.1 19.2 62.2 27.6 61.1 36.2 C60 44.7 55.5 52.6 48.2 57.4 C41 62.1 31.6 62.8 23.2 60.4 C14.9 58 7.8 52.1 4.4 44.1 C1.1 36.1 1.7 26.6 5.8 18.8 C9.9 11 17.5 5.4 26 3.2 C28 2.7 30 2.5 32 2.4 Z"/>
                                        </clipPath>
                                    </defs>
                                    <g clip-path="url(#vp-coin-clip)">
                                        <rect x="0" y="0" width="32" height="64" fill="#5b626e"/>
                                        <rect x="32" y="0" width="32" height="64" fill="#232830"/>
                                    </g>
                                    <path d="M32 2.4 C41.2 2.1 49.4 5.9 54.8 12.6 C60.1 19.2 62.2 27.6 61.1 36.2 C60 44.7 55.5 52.6 48.2 57.4 C41 62.1 31.6 62.8 23.2 60.4 C14.9 58 7.8 52.1 4.4 44.1 C1.1 36.1 1.7 26.6 5.8 18.8 C9.9 11 17.5 5.4 26 3.2 C28 2.7 30 2.5 32 2.4 Z" stroke="#9da5b2" stroke-opacity="0.45" stroke-width="1.3"/>
                                    <circle cx="32" cy="32" r="24.4" stroke="#13161b" stroke-width="1.5" opacity="0.7"/>
                                    <circle cx="32" cy="32" r="23.2" stroke="#b8c0cc" stroke-width="0.9" stroke-dasharray="1.8 2.7" opacity="0.5"/>
                                    <line x1="32" y1="9" x2="32" y2="55" stroke="#c8cfd9" stroke-width="0.8" opacity="0.35"/>
                                    <rect x="9.5" y="26" width="45" height="12" rx="2" fill="#1b1f26" fill-opacity="0.84" stroke="#a6aeb9" stroke-opacity="0.55" stroke-width="0.9"/>
                                    <text x="32" y="34.1" text-anchor="middle" fill="#e1e6ee" font-family="Georgia, serif" font-size="6.2" font-weight="700" letter-spacing="0.75">BRAAVOS</text>
                                    <text x="32" y="21.4" text-anchor="middle" fill="#d0d7e2" font-family="Georgia, serif" font-size="6.5" font-weight="600" letter-spacing="2.2" opacity="0.9">V·M</text>
                                    <text x="32" y="47.2" text-anchor="middle" fill="#d0d7e2" font-family="Georgia, serif" font-size="6.5" font-weight="600" letter-spacing="2.2" opacity="0.9">V·D</text>
                                </svg>
                            </span>
                        </span>
                    </button>
                    <div class="vp-copy">
                        <p class="vp-title">All men must die.</p>
                        <p class="vp-error" hidden role="alert"></p>
                    </div>
                </div>
                        <form class="vp-form" autocomplete="off">
                            <input type="text" class="vp-answer" placeholder="Speak the words…" aria-label="Response" spellcheck="false" autocomplete="off" />
                            <button type="submit" class="vp-play">Answer</button>
                            <button type="button" class="vp-decline"${scoresUnlocked ? "" : " hidden"}>View scores</button>
                        </form>
                </div>
                <div class="vp-welcome" hidden role="status" aria-live="polite">
                    <p class="vp-welcome-main">You may now play this Easter game!</p>
                    <p class="vp-welcome-hint">And always remember, you may find more things hidden within things.</p>
                </div>
            </div>`;
        const vpCard = promptEl.querySelector(".vp-card");
        const vpQuote = promptEl.querySelector(".vp-quote");
        const vpQuoteLine = promptEl.querySelector(".vp-quote-line");
        const vpQuoteCite = promptEl.querySelector(".vp-quote cite");
        const vpClue = promptEl.querySelector(".vp-clue");
        const vpWelcome = promptEl.querySelector(".vp-welcome");
        const vpWelcomeMain = promptEl.querySelector(".vp-welcome-main");
        const vpWelcomeHint = promptEl.querySelector(".vp-welcome-hint");
        const vpClose = promptEl.querySelector(".vp-close");
        const vpForm = promptEl.querySelector(".vp-form");
        const vpAnswer = promptEl.querySelector(".vp-answer");
        const vpError = promptEl.querySelector(".vp-error");
        const vpCoin = promptEl.querySelector(".vp-coin");
        const vpDecline = promptEl.querySelector(".vp-decline");
        const QUOTE_TEXT = "I am a Man of Fortune, and I must seek my Fortune";
        const QUOTE_CITE = "— Henry Avery, 1694";
        const WELCOME_MAIN = "You may now play this Easter game!";
        const WELCOME_HINT = "And always remember, you may find more things hidden within things.";
        const SECRET_MAIN = "Oh, good for you — you actually figured this out.";
        const SECRET_HINT = "Fair warning: you might want to take this run a little more seriously.";
        const inkReveal = (el, text, { startMs = 0, stepMs = 32 } = {}) => {
            el.removeAttribute("aria-label");
            const sr = document.createElement("span");
            sr.className = "vp-sr";
            sr.textContent = text;
            const wrap = document.createElement("span");
            wrap.setAttribute("aria-hidden", "true");
            const chars = [...text];
            chars.forEach((ch, i) => {
                const span = document.createElement("span");
                span.className = "vp-ch";
                span.style.setProperty("--i", String(i));
                span.style.setProperty("--d", `${startMs}ms`);
                span.style.setProperty("--step", `${stepMs}ms`);
                span.textContent = ch;
                wrap.append(span);
            });
            el.replaceChildren(sr, wrap);
            return startMs + chars.length * stepMs;
        };
        let vpStage = "closed";
        let pendingSecretCode = "";
        let vpHoldTimer = 0;
        let vpFadeTimer = 0;
        let vpDustRaf = 0;
        let vpDustCanvas = null;
        let vpSnapCleanup = null;
        const clearPromptTimers = () => {
            clearTimeout(vpHoldTimer);
            clearTimeout(vpFadeTimer);
            cancelAnimationFrame(vpDustRaf);
            vpHoldTimer = 0;
            vpFadeTimer = 0;
            vpDustRaf = 0;
            vpSnapCleanup?.();
            vpSnapCleanup = null;
            vpDustCanvas?.remove();
            vpDustCanvas = null;
            vpQuote.style.opacity = "";
            vpWelcome.style.opacity = "";
        };
        const snapDissolve = (panelEl, lineEls, { fadeCard = false, onDone }) => {
            cancelAnimationFrame(vpDustRaf);
            vpDustRaf = 0;
            vpSnapCleanup?.();
            vpSnapCleanup = null;
            vpDustCanvas?.remove();
            vpDustCanvas = null;

            const cardRect = vpCard.getBoundingClientRect();
            const w = Math.ceil(cardRect.width);
            const h = Math.ceil(cardRect.height);
            if (!w || !h) return onDone();

            const dpr = Math.min(devicePixelRatio || 1, 2);
            const pw = Math.round(w * dpr);
            const ph = Math.round(h * dpr);
            const sample = document.createElement("canvas");
            sample.width = pw;
            sample.height = ph;
            const sctx = sample.getContext("2d");
            if (!sctx) return onDone();
            sctx.setTransform(dpr, 0, 0, dpr, 0, 0);

            for (const lineEl of lineEls) {
                const cs = getComputedStyle(lineEl);
                const chars = [...lineEl.querySelectorAll(".vp-ch")];
                if (!chars.length) continue;
                const groups = [];
                for (const ch of chars) {
                    const r = ch.getBoundingClientRect();
                    if (!r.width && !r.height) continue;
                    const last = groups[groups.length - 1];
                    if (last && Math.abs(r.top - last.top) <= 10) {
                        last.chars.push(ch.textContent);
                        last.left = Math.min(last.left, r.left - cardRect.left);
                        last.right = Math.max(last.right, r.right - cardRect.left);
                        last.topPx = Math.min(last.topPx, r.top - cardRect.top);
                        last.bottomPx = Math.max(last.bottomPx, r.bottom - cardRect.top);
                    } else {
                        groups.push({
                            top: r.top,
                            chars: [ch.textContent],
                            left: r.left - cardRect.left,
                            right: r.right - cardRect.left,
                            topPx: r.top - cardRect.top,
                            bottomPx: r.bottom - cardRect.top,
                        });
                    }
                }
                sctx.font = cs.font;
                sctx.fillStyle = cs.color;
                sctx.textAlign = "center";
                sctx.textBaseline = "middle";
                for (const g of groups) {
                    const text = g.chars.join("").trim();
                    if (!text) continue;
                    sctx.fillText(text, (g.left + g.right) / 2, (g.topPx + g.bottomPx) / 2);
                }
            }

            const imgData = sctx.getImageData(0, 0, pw, ph);
            const byteLen = imgData.data.length;

            // Preferred path: run the entire Thanos-snap particle sim inside Blood WebAssembly at Retina DPR.
            if (wasmEngine) {
                let handle = 0;
                let outPtr = 0;
                try {
                    const srcPtr = wasmEngine.blood_alloc(byteLen, 16) >>> 0;
                    if (srcPtr) {
                        try {
                            new Uint8Array(wasmEngine.memory.buffer).set(imgData.data, srcPtr);
                            const seed = (Math.floor(performance.now() * 1000) ^ (pw * 73856093) ^ (ph * 19349663)) >>> 0;
                            handle = wasmEngine.voyage_snap_open(srcPtr, byteLen, pw, ph, dpr, seed);
                        } finally {
                            wasmEngine.blood_free(srcPtr, byteLen);
                        }
                    }
                    if (handle) {
                        outPtr = wasmEngine.blood_alloc(byteLen, 16) >>> 0;
                        if (outPtr) {
                            const canvas = document.createElement("canvas");
                            canvas.className = "vp-dust";
                            canvas.dataset.engine = "blood-wasm";
                            canvas.width = pw;
                            canvas.height = ph;
                            const ctx = canvas.getContext("2d");
                            if (!ctx) {
                                wasmEngine.voyage_snap_close(handle);
                                wasmEngine.blood_free(outPtr, byteLen);
                                handle = 0;
                                outPtr = 0;
                                return onDone();
                            }
                            let frameImg = null;
                            let wasmImgBuf = null;
                            let wasmImgData = null;
                            let closed = false;
                            const release = () => {
                                if (closed) return;
                                closed = true;
                                try { wasmEngine.voyage_snap_close(handle); } catch {}
                                try { wasmEngine.blood_free(outPtr, byteLen); } catch {}
                            };
                            const drawWasm = (prog) => {
                                wasmEngine.voyage_snap_step(handle, prog, outPtr, byteLen, pw, ph);
                                if (wasmImgData !== false) {
                                    if (!wasmImgData || wasmImgBuf !== wasmEngine.memory.buffer) {
                                        try {
                                            wasmImgBuf = wasmEngine.memory.buffer;
                                            wasmImgData = new ImageData(new Uint8ClampedArray(wasmImgBuf, outPtr, byteLen), pw, ph);
                                        } catch {
                                            wasmImgData = false;
                                        }
                                    }
                                    if (wasmImgData) {
                                        ctx.putImageData(wasmImgData, 0, 0);
                                        return;
                                    }
                                }
                                if (!frameImg) frameImg = ctx.createImageData(pw, ph);
                                frameImg.data.set(new Uint8Array(wasmEngine.memory.buffer, outPtr, byteLen));
                                ctx.putImageData(frameImg, 0, 0);
                            };
                            drawWasm(0);
                            vpDustCanvas = canvas;
                            vpCard.append(canvas);
                            vpSnapCleanup = release;
                            panelEl.style.opacity = "0";
                            const duration = 1200;
                            const t0 = performance.now();
                            const tick = (now) => {
                                const prog = Math.min(1, (now - t0) / duration);
                                if (fadeCard && prog >= 0.55 && !promptEl.classList.contains("fading")) {
                                    promptEl.classList.add("fading");
                                }
                                try {
                                    drawWasm(prog);
                                } catch {
                                    vpDustRaf = 0;
                                    vpSnapCleanup = null;
                                    release();
                                    vpDustCanvas?.remove();
                                    vpDustCanvas = null;
                                    panelEl.style.opacity = "";
                                    onDone();
                                    return;
                                }
                                if (prog >= 1) {
                                    vpDustRaf = 0;
                                    vpSnapCleanup = null;
                                    release();
                                    vpDustCanvas?.remove();
                                    vpDustCanvas = null;
                                    panelEl.style.opacity = "";
                                    onDone();
                                    return;
                                }
                                vpDustRaf = requestAnimationFrame(tick);
                            };
                            vpDustRaf = requestAnimationFrame(tick);
                            return;
                        }
                        wasmEngine.voyage_snap_close(handle);
                        handle = 0;
                    }
                } catch {
                    if (handle) { try { wasmEngine.voyage_snap_close(handle); } catch {} }
                    if (outPtr) { try { wasmEngine.blood_free(outPtr, byteLen); } catch {} }
                    vpDustCanvas?.remove();
                    vpDustCanvas = null;
                    vpSnapCleanup = null;
                    panelEl.style.opacity = "";
                }
            }

            const img = imgData.data;
            const particles = [];
            let minX = w;
            let maxX = 0;
            const step = 2;
            for (let y = 0; y < ph; y += step) {
                for (let x = 0; x < pw; x += step) {
                    const idx = (y * pw + x) * 4;
                    const a = img[idx + 3];
                    if (a <= 36) continue;
                    const lx = x / dpr;
                    const ly = y / dpr;
                    if (lx < minX) minX = lx;
                    if (lx > maxX) maxX = lx;
                    particles.push({
                        x: lx,
                        y: ly,
                        r: img[idx],
                        g: img[idx + 1],
                        b: img[idx + 2],
                        a: a / 255,
                        size: 1.5 + Math.random() * 1.3,
                        vx: 38 + Math.random() * 92,
                        vy: -14 - Math.random() * 34,
                        curl: (Math.random() - 0.5) * 26,
                        phase: Math.random() * Math.PI * 2,
                        delay: 0,
                    });
                }
            }
            if (!particles.length) return onDone();

            const spanX = Math.max(1, maxX - minX);
            for (const p of particles) {
                p.delay = ((maxX - p.x) / spanX) * 0.44 + Math.random() * 0.28;
            }

            const canvas = document.createElement("canvas");
            canvas.className = "vp-dust";
            canvas.width = pw;
            canvas.height = ph;
            const ctx = canvas.getContext("2d");
            if (!ctx) return onDone();
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            vpDustCanvas = canvas;
            vpCard.append(canvas);

            const draw = (prog) => {
                ctx.clearRect(0, 0, w, h);
                for (let i = 0; i < particles.length; i++) {
                    const p = particles[i];
                    if (prog <= p.delay) {
                        ctx.fillStyle = `rgba(${p.r},${p.g},${p.b},${p.a.toFixed(3)})`;
                        ctx.fillRect(p.x, p.y, p.size, p.size);
                        continue;
                    }
                    const u = Math.min(1, (prog - p.delay) / Math.max(0.18, 1 - p.delay));
                    const alpha = p.a * (1 - u) * (1 - u * 0.35);
                    if (alpha <= 0.015) continue;
                    const ease = u * u;
                    const px = p.x + p.vx * ease + Math.sin(u * 5 + p.phase) * p.curl * u;
                    const py = p.y + p.vy * ease;
                    const sz = p.size * (1 - u * 0.45);
                    const warm = u * 0.55;
                    const r = Math.round(p.r + (214 - p.r) * warm);
                    const g = Math.round(p.g + (168 - p.g) * warm);
                    const b = Math.round(p.b + (92 - p.b) * warm);
                    ctx.fillStyle = `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
                    ctx.fillRect(px, py, sz, sz);
                }
            };

            draw(0);
            panelEl.style.opacity = "0";

            const duration = 1200;
            const t0 = performance.now();
            const tick = (now) => {
                const prog = Math.min(1, (now - t0) / duration);
                if (fadeCard && prog >= 0.55 && !promptEl.classList.contains("fading")) {
                    promptEl.classList.add("fading");
                }
                draw(prog);
                if (prog >= 1) {
                    vpDustRaf = 0;
                    vpDustCanvas?.remove();
                    vpDustCanvas = null;
                    panelEl.style.opacity = "";
                    onDone();
                    return;
                }
                vpDustRaf = requestAnimationFrame(tick);
            };
            vpDustRaf = requestAnimationFrame(tick);
        };
        const showClue = () => {
            if (vpStage === "closed" || vpStage === "welcome" || vpStage === "secret") return;
            clearPromptTimers();
            vpStage = "clue";
            promptEl.dataset.stage = "clue";
            vpQuote.hidden = true;
            vpClue.hidden = false;
            vpAnswer.focus({ preventScroll: true });
        };
        const getPromptFocusable = () =>
            [...promptEl.querySelectorAll('button:not([hidden]), input:not([hidden]), [href], [tabindex]:not([tabindex="-1"])')].filter(
                (el) => !el.disabled && !el.closest("[hidden]") && el.getClientRects().length > 0
            );
        const openPrompt = () => {
            clearPromptTimers();
            vpStage = "quote";
            promptEl.dataset.stage = "quote";
            pendingSecretCode = "";
            promptEl.classList.remove("unlocked", "fading", "secret");
            vpQuote.hidden = false;
            vpClue.hidden = true;
            vpWelcome.hidden = true;
            vpClose.hidden = false;
            vpDecline.hidden = !scoresUnlocked;
            vpError.hidden = true;
            vpAnswer.value = "";
            vpCoin.classList.remove("flipped");
            vpCoin.setAttribute("aria-pressed", "false");
            vpCoin.setAttribute("aria-label", COIN_FRONT_LABEL);
            const line1End = inkReveal(vpQuoteLine, QUOTE_TEXT, { startMs: 120, stepMs: 32 });
            const quoteEnd = inkReveal(vpQuoteCite, QUOTE_CITE, { startMs: line1End + 220, stepMs: 32 });
            promptEl.hidden = false;
            vpCard.focus({ preventScroll: true });
            if (still.matches) {
                vpHoldTimer = setTimeout(showClue, Math.max(4500, quoteEnd + 1800));
            } else {
                vpHoldTimer = setTimeout(() => {
                    snapDissolve(vpQuote, [vpQuoteLine, vpQuoteCite], { fadeCard: false, onDone: showClue });
                }, quoteEnd + 1800);
            }
        };
        const closePrompt = ({ restoreFocus = false } = {}) => {
            clearPromptTimers();
            vpStage = "closed";
            pendingSecretCode = "";
            delete promptEl.dataset.stage;
            promptEl.hidden = true;
            promptEl.classList.remove("unlocked", "fading", "secret");
            vpQuote.hidden = false;
            vpClue.hidden = true;
            vpClose.hidden = false;
            vpWelcome.hidden = true;
            vpError.hidden = true;
            if (restoreFocus && emblemBtn.isConnected && !emblemBtn.hidden) {
                emblemBtn.focus({ preventScroll: true });
            }
        };
        const finishUnlock = () => {
            if (vpStage !== "welcome") return;
            clearPromptTimers();
            closePrompt();
            enterExplore(false);
        };
        const finishSecretUnlock = () => {
            if (vpStage !== "secret") return;
            const code = pendingSecretCode;
            pendingSecretCode = "";
            clearPromptTimers();
            closePrompt();
            enterExplore(true, code);
        };
        const openSecretPrompt = (code) => {
            if (vpStage === "secret") return;
            pendingSecretCode = code;
            clearPromptTimers();
            vpStage = "secret";
            promptEl.dataset.stage = "secret";
            promptEl.classList.remove("fading");
            promptEl.classList.add("unlocked", "secret");
            vpQuote.hidden = true;
            vpClue.hidden = true;
            vpClose.hidden = true;
            vpError.hidden = true;
            const mainEnd = inkReveal(vpWelcomeMain, SECRET_MAIN, { startMs: 120, stepMs: 28 });
            const secretEnd = inkReveal(vpWelcomeHint, SECRET_HINT, { startMs: mainEnd + 260, stepMs: 26 });
            vpWelcome.hidden = false;
            promptEl.hidden = false;
            vpCard.focus({ preventScroll: true });
            if (still.matches) {
                vpHoldTimer = setTimeout(finishSecretUnlock, Math.max(5500, secretEnd + 2200));
            } else {
                vpHoldTimer = setTimeout(() => {
                    snapDissolve(vpWelcome, [vpWelcomeMain, vpWelcomeHint], { fadeCard: true, onDone: finishSecretUnlock });
                }, secretEnd + 2200);
            }
        };
        islandsEl.before(promptEl);

        // Silent Straw Hat mark shown beside Easter Egg scores with no tooltip or explanation.
        const STRAW_HAT_SVG = `<svg class="lb-strawhat" viewBox="0 0 28 18" width="22" height="14" aria-hidden="true"><path d="M2 12.6c4.2-1.9 20-1.9 24 0 .6.3.4 1.1-.3 1.3-5.8 1.5-17.6 1.5-23.4 0-.7-.2-.9-1-.3-1.3Z" fill="#e5b84b" stroke="#6b4b12" stroke-width="1.2" stroke-linejoin="round"/><path d="M6.6 11.2c.2-4.8 3.1-8.1 7.4-8.1s7.2 3.3 7.4 8.1" fill="#f3c95b" stroke="#6b4b12" stroke-width="1.2"/><path d="M6.7 9.6c3.8-.9 10.8-.9 14.6 0l.2 2c-4-.9-11-.9-15 0l.2-2Z" fill="#d93829" stroke="#7d1911" stroke-width="0.9"/></svg>`;

        // Laugh Tale Bounty Reward card shown above the collapsed project list after a secret run.
        const rewardCard = document.createElement("section");
        rewardCard.className = "reward-card";
        rewardCard.hidden = true;
        rewardCard.setAttribute("aria-label", "Laugh Tale reward");
        rewardCard.innerHTML = `
            <div class="reward-crest" aria-hidden="true">
                <svg viewBox="0 0 64 64" fill="none">
                    <path d="M12 30h40v20a4 4 0 0 1-4 4H16a4 4 0 0 1-4-4V30Z" fill="#7b4a2b" stroke="#2f3645" stroke-width="2"/>
                    <path d="M12 30c0-8 9-14 20-14s20 6 20 14H12Z" fill="#a86432" stroke="#2f3645" stroke-width="2"/>
                    <path d="M12 38h40" stroke="#e0b35a" stroke-width="4"/>
                    <rect x="27" y="32" width="10" height="12" rx="2" fill="#e0b35a" stroke="#2f3645" stroke-width="1.8"/>
                    <circle cx="32" cy="38" r="1.8" fill="#2f3645"/>
                    <path d="M21 15l4-7 7 5 7-5 4 7-2 4H23l-2-4Z" fill="#ffd873" stroke="#855e1e" stroke-width="1.6" stroke-linejoin="round"/>
                </svg>
            </div>
            <div class="reward-content">
                <p class="reward-eyebrow">Laugh Tale Reached · Secret Voyage</p>
                <div class="reward-head">
                    <h3>Pirate King of Vss Log</h3>
                    <span class="reward-bounty"></span>
                </div>
                <p class="reward-body"></p>
            </div>
            <div class="reward-actions">
                <button type="button" class="reward-replay">Sail again</button>
            </div>
            <button type="button" class="reward-close" aria-label="Close reward">×</button>`;
        islandsEl.before(rewardCard);

        const bountyEl = rewardCard.querySelector(".reward-bounty");
        const rewardBody = rewardCard.querySelector(".reward-body");
        const rewardEyebrow = rewardCard.querySelector(".reward-eyebrow");

        function hideReward() {
            rewardCard.hidden = true;
        }

        function showReward(run) {
            const stats = run ?? currentRunStats();
            const bounty = run?.score ?? computeScore(stats.timeMs, stats.distancePx);
            kingUnlocked = true;
            secretRun = false;
            if (bounty > bestBounty) bestBounty = bounty;
            sea.classList.add("king");
            try {
                localStorage.setItem("grandline-reward", "1");
                localStorage.setItem("grandline-bounty", String(bestBounty));
                localStorage.removeItem("voyage-secret");
            } catch {}
            rewardEyebrow.textContent = laughTaleUnlocked ? "Laugh Tale Reached · Secret Voyage" : "Secret Voyage Complete";
            bountyEl.textContent = formatBounty(bounty);
            rewardBody.textContent = `Charted all ${islands.length} islands in ${formatTime(stats.timeMs)} over ${formatDistance(stats.distancePx)}. Your ship now sails with the Pirate King's golden crest.`;
            rewardCard.hidden = false;
            burstSplash();
            showToast(
                laughTaleUnlocked
                    ? "Laugh Tale reached — Pirate King crest unlocked!"
                    : "Pirate King crest unlocked — finish under 30s to reach Laugh Tale!",
            );
        }

        rewardCard.querySelector(".reward-close").addEventListener("click", hideReward);
        rewardCard.querySelector(".reward-replay").addEventListener("click", () => enterExplore(true));

        // Grand Line Leaderboard card (global Cloudflare Pages KV with automatic localStorage fallback).
        const lbCard = document.createElement("section");
        lbCard.className = "leaderboard-card";
        lbCard.hidden = true;
        lbCard.setAttribute("aria-label", "Grand Line Leaderboard");
        lbCard.innerHTML = `
            <div class="lb-head">
                <div>
                    <p class="lb-eyebrow">Grand Line Rankings</p>
                    <div class="lb-title-row">
                        <h3>Voyage Leaderboard</h3>
                        <span class="lb-mode">Local board</span>
                    </div>
                </div>
                <div class="lb-sorts" role="group" aria-label="Sort leaderboard">
                    <button type="button" class="lb-sort" data-sort="score" aria-pressed="true">Score</button>
                    <button type="button" class="lb-sort" data-sort="time" aria-pressed="false">Fastest</button>
                    <button type="button" class="lb-sort" data-sort="distance" aria-pressed="false">Shortest</button>
                </div>
                <button type="button" class="lb-close" aria-label="Close leaderboard">×</button>
            </div>
            <div class="lb-submit" hidden>
                <div class="lb-run-stats">
                    <span class="lb-stat"><strong>Score</strong> <span class="lb-run-score"></span></span>
                    <span class="lb-stat"><strong>Time</strong> <span class="lb-run-time"></span></span>
                    <span class="lb-stat"><strong>Distance</strong> <span class="lb-run-dist"></span></span>
                </div>
                <form class="lb-form">
                    <input type="text" class="lb-name" maxlength="20" placeholder="Sailor name" aria-label="Sailor name" autocomplete="nickname">
                    <button type="submit" class="lb-post">Post score</button>
                </form>
            </div>
            <p class="lb-posted" hidden role="status"></p>
            <div class="lb-table-wrap">
                <table class="lb-table">
                    <thead>
                        <tr>
                            <th scope="col">#</th>
                            <th scope="col">Sailor</th>
                            <th scope="col">Score</th>
                            <th scope="col">Time</th>
                            <th scope="col">Distance</th>
                        </tr>
                    </thead>
                    <tbody class="lb-rows"></tbody>
                </table>
                <p class="lb-empty">No voyages charted yet — post the first score!</p>
            </div>`;
        rewardCard.after(lbCard);

        const lbModeEl = lbCard.querySelector(".lb-mode");
        const lbSubmitEl = lbCard.querySelector(".lb-submit");
        const lbRunScoreEl = lbCard.querySelector(".lb-run-score");
        const lbRunTimeEl = lbCard.querySelector(".lb-run-time");
        const lbRunDistEl = lbCard.querySelector(".lb-run-dist");
        const lbForm = lbCard.querySelector(".lb-form");
        const lbNameInput = lbCard.querySelector(".lb-name");
        const lbPostBtn = lbCard.querySelector(".lb-post");
        const lbPostedEl = lbCard.querySelector(".lb-posted");
        const lbRowsEl = lbCard.querySelector(".lb-rows");
        const lbEmptyEl = lbCard.querySelector(".lb-empty");
        const lbSortBtns = [...lbCard.querySelectorAll(".lb-sort")];

        let lbEntries = [];
        let lbMode = "local";
        let lbSort = "score";
        let lbMyId = "";
        let lbRun = null;
        let lbEtag = "";
        let lbFetchedAt = 0;
        const LB_CLIENT_TTL_MS = 15_000;

        try {
            lbNameInput.value = localStorage.getItem("grandline-sailor") ?? "";
        } catch {}

        const readLocalBoard = () => {
            try {
                const parsed = JSON.parse(localStorage.getItem("grandline-leaderboard") ?? "[]");
                return Array.isArray(parsed) ? parsed : [];
            } catch {
                return [];
            }
        };

        const writeLocalBoard = (entries) => {
            try {
                localStorage.setItem("grandline-leaderboard", JSON.stringify(entries.slice(0, MAX_LEADERBOARD)));
            } catch {}
        };

        function renderLeaderboard() {
            lbModeEl.textContent = lbMode === "global" ? "Global board" : "Local board";
            lbModeEl.dataset.mode = lbMode;
            const sorted = sortLeaderboard(lbEntries, lbSort).slice(0, MAX_LEADERBOARD);
            lbRowsEl.replaceChildren();
            lbEmptyEl.hidden = sorted.length > 0;
            lbCard.querySelector(".lb-table").hidden = sorted.length === 0;
            sorted.forEach((entry, i) => {
                const tr = document.createElement("tr");
                tr.className = "lb-row";
                if (entry.secret) tr.classList.add("secret");
                if (lbMyId && entry.id === lbMyId) tr.classList.add("mine");
                if (i < 3) tr.dataset.rank = String(i + 1);

                const rankTd = document.createElement("td");
                rankTd.className = "lb-col-rank";
                rankTd.textContent = `#${i + 1}`;

                const nameTd = document.createElement("td");
                nameTd.className = "lb-col-name";
                nameTd.textContent = sanitizeName(entry.name);

                const scoreTd = document.createElement("td");
                scoreTd.className = "lb-col-score";
                if (entry.secret) {
                    const wrap = document.createElement("span");
                    wrap.className = "lb-score-wrap";
                    const val = document.createElement("span");
                    val.textContent = formatBounty(entry.score);
                    wrap.append(val);
                    wrap.insertAdjacentHTML("beforeend", STRAW_HAT_SVG);
                    scoreTd.append(wrap);
                } else {
                    scoreTd.textContent = formatBounty(entry.score);
                }

                const timeTd = document.createElement("td");
                timeTd.className = "lb-col-time";
                timeTd.textContent = formatTime(entry.timeMs);

                const distTd = document.createElement("td");
                distTd.className = "lb-col-dist";
                distTd.textContent = formatDistance(entry.distancePx);

                tr.append(rankTd, nameTd, scoreTd, timeTd, distTd);
                lbRowsEl.append(tr);
            });
        }

        function updateSubmitStrip() {
            const showForm = Boolean(lbRun && !lbRun.submitted);
            lbSubmitEl.hidden = !showForm;
            if (showForm) {
                lbRunScoreEl.classList.toggle("secret", Boolean(lbRun.secret));
                lbRunScoreEl.textContent = formatBounty(lbRun.score);
                if (lbRun.secret) lbRunScoreEl.insertAdjacentHTML("beforeend", ` ${STRAW_HAT_SVG}`);
                lbRunTimeEl.textContent = formatTime(lbRun.timeMs);
                lbRunDistEl.textContent = formatDistance(lbRun.distancePx);
            }
            if (lbRun?.submitted) {
                lbPostedEl.hidden = false;
                lbPostedEl.textContent = lbRun.rank
                    ? `Posted to the ${lbMode === "global" ? "global" : "local"} leaderboard — ranked #${lbRun.rank}!`
                    : `Posted to the ${lbMode === "global" ? "global" : "local"} leaderboard!`;
            } else {
                lbPostedEl.hidden = true;
            }
        }

        async function fetchLeaderboard(force = false) {
            if (!force && lbMode === "global" && lbFetchedAt && Date.now() - lbFetchedAt < LB_CLIENT_TTL_MS) {
                renderLeaderboard();
                return;
            }
            try {
                const headers = { accept: "application/json" };
                if (lbEtag) headers["if-none-match"] = lbEtag;
                const res = await fetch("/api/leaderboard", { headers });
                if (res.status === 304) {
                    lbFetchedAt = Date.now();
                    lbMode = "global";
                    renderLeaderboard();
                    return;
                }
                const ct = res.headers.get("content-type") ?? "";
                if (res.ok && ct.includes("application/json")) {
                    const data = await res.json();
                    if (data?.ok && Array.isArray(data.entries)) {
                        lbMode = "global";
                        lbEntries = data.entries;
                        lbEtag = res.headers.get("etag") ?? "";
                        lbFetchedAt = Date.now();
                        renderLeaderboard();
                        return;
                    }
                }
            } catch {}
            lbMode = "local";
            lbEntries = readLocalBoard();
            renderLeaderboard();
        }

        async function requestRunToken(code = "") {
            const gen = ++tokenGen;
            try {
                const res = await fetch("/api/leaderboard/start", {
                    method: "POST",
                    headers: { "content-type": "application/json", accept: "application/json" },
                    body: code ? JSON.stringify({ code }) : "{}",
                });
                const ct = res.headers.get("content-type") ?? "";
                if (res.ok && ct.includes("application/json")) {
                    const data = await res.json();
                    if (gen === tokenGen && data?.ok && typeof data.token === "string" && data.token) {
                        runToken = data.token;
                        try {
                            localStorage.setItem("voyage-token", runToken);
                        } catch {}
                    }
                }
            } catch {}
        }

        async function submitScore(rawName, run) {
            const name = sanitizeName(rawName);
            try {
                localStorage.setItem("grandline-sailor", name);
            } catch {}
            lbPostBtn.disabled = true;
            let posted = false;
            const submittedToken = runToken;
            if (submittedToken) {
                try {
                    const res = await fetch("/api/leaderboard", {
                        method: "POST",
                        headers: { "content-type": "application/json", accept: "application/json" },
                        body: JSON.stringify({
                            name,
                            timeMs: run.timeMs,
                            distancePx: run.distancePx,
                            token: submittedToken,
                        }),
                    });
                    const ct = res.headers.get("content-type") ?? "";
                    if (res.ok && ct.includes("application/json")) {
                        const data = await res.json();
                        if (data?.ok && data.entry) {
                            lbMode = "global";
                            lbEntries = Array.isArray(data.entries)
                                ? data.entries
                                : sortLeaderboard([...lbEntries.filter((e) => e.id !== data.entry.id), data.entry], "score").slice(0, MAX_LEADERBOARD);
                            lbMyId = data.entry.id ?? "";
                            if (Array.isArray(data.entries)) {
                                lbEtag = res.headers.get("etag") ?? lbEtag;
                                lbFetchedAt = Date.now();
                            }
                            run.rank = data.rank ?? null;
                            if (runToken === submittedToken) {
                                runToken = "";
                                try {
                                    localStorage.removeItem("voyage-token");
                                } catch {}
                            }
                            posted = true;
                        }
                    } else if (res.status !== 404 && res.status !== 503 && ct.includes("application/json")) {
                        const data = await res.json().catch(() => null);
                        lbPostBtn.disabled = false;
                        lbPostedEl.hidden = false;
                        lbPostedEl.textContent = data?.error ?? "Unable to submit score right now.";
                        showToast(data?.error ?? "Unable to submit score right now.");
                        return;
                    }
                } catch {}
            }

            if (!posted) {
                const entry = {
                    id: globalThis.crypto?.randomUUID?.() ?? `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                    name,
                    timeMs: run.timeMs,
                    distancePx: run.distancePx,
                    distanceKm: Number((run.distancePx / 100).toFixed(1)),
                    score: computeScore(run.timeMs, run.distancePx),
                    secret: Boolean(run.secret),
                    createdAt: Date.now(),
                };
                const next = sortLeaderboard([...readLocalBoard(), entry], "score").slice(0, MAX_LEADERBOARD);
                writeLocalBoard(next);
                lbMode = "local";
                lbEntries = next;
                lbMyId = entry.id;
                run.rank = next.findIndex((e) => e.id === entry.id) + 1 || null;
            }

            run.submitted = true;
            if (run === completedRun) saveCompletedRun();
            lbPostBtn.disabled = false;
            updateSubmitStrip();
            renderLeaderboard();
            showToast(run.rank ? `Score posted — ranked #${run.rank}!` : "Score posted to the leaderboard!");
        }

        function openLeaderboard(run = lbRun) {
            lbRun = run ?? null;
            lbCard.hidden = false;
            updateSubmitStrip();
            fetchLeaderboard();
        }

        function hideLeaderboard() {
            lbCard.hidden = true;
        }

        lbCard.querySelector(".lb-close").addEventListener("click", hideLeaderboard);
        lbSortBtns.forEach((btn) => {
            btn.addEventListener("click", () => {
                lbSort = btn.dataset.sort;
                lbSortBtns.forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
                renderLeaderboard();
            });
        });
        lbForm.addEventListener("submit", (event) => {
            event.preventDefault();
            if (!lbRun || lbRun.submitted) return;
            submitScore(lbNameInput.value, lbRun);
        });
        seaScoresBtn.addEventListener("click", () => {
            closePrompt();
            if (lbCard.hidden) openLeaderboard(completedRun);
            else hideLeaderboard();
        });
        vpCoin.addEventListener("click", () => {
            const flipped = vpCoin.classList.toggle("flipped");
            vpCoin.setAttribute("aria-pressed", String(flipped));
            vpCoin.setAttribute("aria-label", flipped ? COIN_BACK_LABEL : COIN_FRONT_LABEL);
        });
        vpClose.addEventListener("click", () => {
            closePrompt({ restoreFocus: true });
        });
        vpQuote.addEventListener("click", () => {
            showClue();
        });
        vpWelcome.addEventListener("click", () => {
            if (vpStage === "secret") finishSecretUnlock();
            else finishUnlock();
        });
        promptEl.addEventListener("click", (event) => {
            if (event.target !== promptEl) return;
            if (vpStage === "secret") finishSecretUnlock();
            else if (vpStage === "welcome") finishUnlock();
            else closePrompt({ restoreFocus: true });
        });
        document.addEventListener("keydown", (event) => {
            if (promptEl.hidden) return;
            if (event.key === "Tab") {
                const focusable = getPromptFocusable();
                if (!focusable.length) {
                    event.preventDefault();
                    vpCard.focus({ preventScroll: true });
                    return;
                }
                const first = focusable[0];
                const last = focusable[focusable.length - 1];
                const active = document.activeElement;
                if (event.shiftKey) {
                    if (active === first || active === vpCard || !promptEl.contains(active)) {
                        event.preventDefault();
                        last.focus({ preventScroll: true });
                    }
                } else if (active === last || !promptEl.contains(active)) {
                    event.preventDefault();
                    first.focus({ preventScroll: true });
                }
                return;
            }
            if (vpStage === "secret") {
                if (event.key === "Escape" || event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    finishSecretUnlock();
                }
            } else if (vpStage === "welcome") {
                if (event.key === "Escape" || event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    finishUnlock();
                }
            } else if (
                vpStage === "quote" &&
                (event.key === "Enter" || event.key === " ") &&
                !event.target?.closest?.("button, a, input, textarea, select")
            ) {
                event.preventDefault();
                showClue();
            } else if (event.key === "Escape") {
                event.preventDefault();
                closePrompt({ restoreFocus: true });
            }
        });
        vpAnswer.addEventListener("input", () => {
            vpError.hidden = true;
        });
        vpForm.addEventListener("submit", (event) => {
            event.preventDefault();
            if (vpStage === "welcome" || vpStage === "secret") return;
            const normalized = vpAnswer.value.toLowerCase().replace(/[^a-z]/g, "");
            if (hashCode(normalized) === GATE_HASH) {
                unlockGame();
                clearPromptTimers();
                vpStage = "welcome";
                promptEl.dataset.stage = "welcome";
                vpAnswer.value = "";
                vpError.hidden = true;
                vpQuote.hidden = true;
                vpClue.hidden = true;
                vpClose.hidden = true;
                const mainEnd = inkReveal(vpWelcomeMain, WELCOME_MAIN, { startMs: 120, stepMs: 30 });
                const welcomeEnd = inkReveal(vpWelcomeHint, WELCOME_HINT, { startMs: mainEnd + 260, stepMs: 28 });
                vpWelcome.hidden = false;
                promptEl.classList.add("unlocked");
                if (still.matches) {
                    vpHoldTimer = setTimeout(finishUnlock, Math.max(5500, welcomeEnd + 2200));
                } else {
                    vpHoldTimer = setTimeout(() => {
                        snapDissolve(vpWelcome, [vpWelcomeMain, vpWelcomeHint], { fadeCard: true, onDone: finishUnlock });
                    }, welcomeEnd + 2200);
                }
            } else {
                vpError.textContent = "Not today.";
                vpError.hidden = false;
                vpAnswer.focus({ preventScroll: true });
            }
        });
        function exitExplore() {
            clearTimeout(collapseTimer);
            collapseTimer = 0;
            stopWhale();
            unmountLaughTale();
            exploreMode = false;
            secretRun = false;
            saveSecretCode("");
            tokenGen++;
            runToken = "";
            completedRun = null;
            laughTaleUnlocked = false;
            laughTaleFact = null;
            if (!hasUnclaimedPint()) {
                laughTalePint = null;
                pintBannerClaimedVisible = false;
            }
            hideReward();
            hideLeaderboard();
            try {
                localStorage.setItem("voyage-mode", "off");
                localStorage.removeItem("voyage-secret");
                localStorage.removeItem("voyage-token");
                localStorage.removeItem("voyage-completed-run");
                localStorage.removeItem("laughtale-unlocked");
                localStorage.removeItem("laughtale-fact");
                if (!hasUnclaimedPint()) localStorage.removeItem("laughtale-pint");
            } catch {}
            updateLaughTalePint(laughTalePint);
        }

        islandsViewBtn.addEventListener("click", () => {
            preferredView = "islands";
            try {
                localStorage.setItem("projects-view", "islands");
            } catch {}
            closePrompt();
            if (exploreMode) exitExplore();
            hideLeaderboard();
            hideReward();
            collapsed = false;
            sea.classList.remove("collapsed", "scattered");
            clearScatterStyles();
            stop();
            closeLog(false);
            docked = 0;
            showProgress();
            help();
            chart();
            fog.resize();
            fog.sync();
            sync();
        });

        listViewBtn.addEventListener("click", () => {
            preferredView = "list";
            try {
                localStorage.setItem("projects-view", "list");
            } catch {}
            closePrompt();
            if (exploreMode) exitExplore();
            closeLog(false);
            applyCollapsed(true, { openBoard: false });
            chart();
            fog.resize();
            fog.sync();
            sync();
        });

        exploreViewBtn.addEventListener("click", () => {
            closePrompt();
            if (exploreMode && !collapsed) return;
            enterExplore(false);
        });

        vpDecline.addEventListener("click", () => {
            closePrompt();
            openLeaderboard(completedRun);
        });

        let lastStatus = "";
        let lastHint = "";
        let lastProx = "";
        let lastTarget = null;
        let lastPulse = "";

        function sync() {
            hud.hidden = !exploreMode;
            hud.dataset.secret = secretRun ? "true" : "";
            seaScoresBtn.hidden = !scoresUnlocked;
            vpDecline.hidden = !scoresUnlocked;
            toggleBtn.setAttribute("aria-checked", String(exploreMode));
            shuffleBtn.hidden = !exploreMode;
            const showExploreTab = gameUnlocked || exploreMode;
            emblemBtn.hidden = showExploreTab;
            exploreViewBtn.hidden = !showExploreTab;
            islandsViewBtn.setAttribute("aria-pressed", String(!exploreMode && !collapsed));
            listViewBtn.setAttribute("aria-pressed", String(collapsed));
            exploreViewBtn.setAttribute("aria-pressed", String(exploreMode && !collapsed));
            const idx = nextTarget();
            const found = islands.filter((el) => (exploreMode ? revealed : explored).has(el.dataset.name)).length;
            if (idx < 0) {
                if (lastTarget !== "") {
                    lastTarget = "";
                    poseBtn.dataset.target = "";
                }
                if (lastProx !== "") {
                    lastProx = "";
                    hud.dataset.proximity = "";
                }
                if (lastHint !== "") {
                    lastHint = "";
                    hintEl.textContent = "";
                }
                const nextStatus = exploreMode ? "All found!" : "All explored!";
                if (lastStatus !== nextStatus) {
                    lastStatus = nextStatus;
                    statusEl.textContent = nextStatus;
                }
                return;
            }
            const name = islands[idx].dataset.name;
            if (lastTarget !== name) {
                lastTarget = name;
                poseBtn.dataset.target = name;
            }
            const spot = targetSpot(idx);
            if (!spot) return;
            const dist = Math.hypot(spot.x - at.x, spot.y - at.y);
            goal = (Math.atan2(spot.y - at.y, spot.x - at.x) * 180) / Math.PI + 90;
            const nextStatus = `${found}/${islands.length} ${exploreMode ? "found" : "explored"}`;
            if (lastStatus !== nextStatus) {
                lastStatus = nextStatus;
                statusEl.textContent = nextStatus;
            }
            let nextHint = "";
            let nextProx = "";
            let nextPulse = "2.6s";
            if (exploreMode) {
                if (dist <= 340) {
                    nextHint = "Nearby!";
                    nextProx = "near";
                    nextPulse = "0.85s";
                } else if (dist <= 760) {
                    nextHint = "Getting closer";
                    nextProx = "warm";
                    nextPulse = "1.6s";
                } else {
                    nextHint = "Far away";
                    nextProx = "far";
                    nextPulse = "2.8s";
                }
            }
            if (lastHint !== nextHint) {
                lastHint = nextHint;
                hintEl.textContent = nextHint;
            }
            if (lastProx !== nextProx) {
                lastProx = nextProx;
                hud.dataset.proximity = nextProx;
            }
            if (lastPulse !== nextPulse) {
                lastPulse = nextPulse;
                hud.style.setProperty("--pulse", nextPulse);
            }
            if (still.matches) {
                angle = goal;
                vel = 0;
                needle.setAttribute("transform", `rotate(${angle.toFixed(2)} 40 40)`);
                poseBtn.dataset.angle = String(Math.round(((angle % 360) + 360) % 360));
            } else if (!raf) {
                last = performance.now();
                raf = requestAnimationFrame(stepNeedle);
            }
        }

        let toastTimer = 0;
        const toastEl = document.createElement("div");
        toastEl.className = "voyage-toast";
        toastEl.setAttribute("role", "status");
        toastEl.setAttribute("aria-live", "polite");
        document.body.append(toastEl);

        function showToast(msg) {
            clearTimeout(toastTimer);
            toastEl.textContent = msg;
            toastEl.classList.add("show");
            toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2600);
        }

        function nudgeNeedle(impulse) {
            if (still.matches) return;
            vel += impulse;
            if (!raf) {
                last = performance.now();
                raf = requestAnimationFrame(stepNeedle);
            }
        }

        function burstSplash() {
            if (still.matches) return;
            document.dispatchEvent(
                new CustomEvent("splash", {
                    detail: {
                        x: innerWidth / 2 + scrollX,
                        y: innerHeight / 2 + scrollY,
                        wide: 52,
                        push: 2.8,
                        foam: 0.7,
                    },
                }),
            );
        }

        function resetHunt() {
            stopWhale();
            unmountLaughTale();
            laughTaleUnlocked = false;
            laughTaleFact = null;
            if (!hasUnclaimedPint()) {
                laughTalePint = null;
                pintBannerClaimedVisible = false;
            }
            updateLaughTalePint(laughTalePint);
            pendingStats = null;
            seed = makeSeed(seed);
            huntOrder = buildHuntOrder(seed);
            revealed.clear();
            explored.clear();
            runElapsedMs = 0;
            sailedPx = 0;
            runStart = performance.now();
            completedRun = null;
            tokenGen++;
            runToken = "";
            if (islands[0]?.dataset.name) revealed.add(islands[0].dataset.name);
            try {
                localStorage.setItem("voyage-seed", String(seed));
                localStorage.removeItem("revealed-islands");
                localStorage.removeItem("explored-islands");
                localStorage.removeItem("voyage-elapsed-ms");
                localStorage.removeItem("voyage-distance-px");
                localStorage.removeItem("voyage-token");
                localStorage.removeItem("voyage-completed-run");
                localStorage.removeItem("laughtale-unlocked");
                localStorage.removeItem("laughtale-fact");
                if (!hasUnclaimedPint()) localStorage.removeItem("laughtale-pint");
            } catch {}
            fog.clearTrail();
        }

        function enterExplore(fromSecret, code = "") {
            clearTimeout(collapseTimer);
            collapseTimer = 0;
            if (fromSecret) {
                if (code) saveSecretCode(code);
                if (!secretCode) fromSecret = false;
            } else {
                saveSecretCode("");
            }
            closePrompt();
            hideReward();
            hideLeaderboard();
            runElapsedMs = 0;
            runStart = performance.now();
            sailedPx = 0;
            completedRun = null;
            tokenGen++;
            if (exploreMode) {
                secretRun = Boolean(fromSecret);
                collapsed = false;
                resetHunt();
                try {
                    if (secretRun) localStorage.setItem("voyage-secret", "1");
                    else localStorage.removeItem("voyage-secret");
                } catch {}
                stop();
                closeLog(false);
                docked = 0;
                scatter();
                showProgress();
                help();
                chart();
                fog.resize();
                fog.sync();
                sync();
                requestRunToken(secretRun ? secretCode : "");
                burstSplash();
                showToast(
                    secretRun
                        ? "Secret Grand Line unlocked — find all 8 islands to claim the reward!"
                        : "The sea shifts — a new Grand Line awaits!",
                );
                return;
            }
            exploreMode = true;
            secretRun = Boolean(fromSecret);
            resetHunt();
            collapsed = false;
            try {
                localStorage.setItem("voyage-mode", "on");
                if (secretRun) localStorage.setItem("voyage-secret", "1");
                else localStorage.removeItem("voyage-secret");
            } catch {}
            stop();
            closeLog(false);
            docked = 0;
            scatter();
            showProgress();
            help();
            chart();
            fog.resize();
            fog.sync();
            sync();
            requestRunToken(secretRun ? secretCode : "");
            burstSplash();
            showToast(
                secretRun
                    ? "Secret Grand Line unlocked — find all 8 islands to claim the reward!"
                    : "The Log Pose has locked on — follow it through the fog!",
            );
        }

        emblemBtn.addEventListener("click", () => {
            if (gameUnlocked) {
                enterExplore(false);
                return;
            }
            if (!promptEl.hidden) {
                closePrompt({ restoreFocus: true });
            } else {
                openPrompt();
            }
        });

        poseBtn.addEventListener("click", () => {
            if (!exploreMode) return enterExplore(false);
            const idx = nextTarget();
            if (idx < 0) return;
            const spot = targetSpot(idx);
            if (!spot) return;
            const dist = Math.hypot(spot.x - at.x, spot.y - at.y) || 1;
            const hop = Math.min(dist, 260);
            const to = {
                x: Math.max(50, Math.min(sea.clientWidth - 50, at.x + ((spot.x - at.x) / dist) * hop)),
                y: Math.max(150, Math.min(sea.clientHeight - 40, at.y + ((spot.y - at.y) / dist) * hop)),
            };
            closeLog(false);
            docked = -1;
            ship.focus({ preventScroll: true });
            sail(to, { watch: true });
        });

        toggleBtn.addEventListener("click", () => {
            clearTimeout(collapseTimer);
            collapseTimer = 0;
            exploreMode = !exploreMode;
            if (!exploreMode) {
                exitExplore();
            }
            collapsed = exploreMode ? allFound() : preferredView === "list";
            if (exploreMode) {
                try {
                    localStorage.setItem("voyage-mode", "on");
                } catch {}
            }
            stop();
            closeLog(false);
            docked = 0;
            scatter();
            showProgress();
            help();
            chart();
            fog.resize();
            fog.sync();
            sync();
        });

        shuffleBtn.addEventListener("click", () => {
            clearTimeout(collapseTimer);
            collapseTimer = 0;
            collapsed = false;
            if (secretRun && !secretCode) {
                secretRun = false;
                try {
                    localStorage.removeItem("voyage-secret");
                } catch {}
            }
            hideReward();
            hideLeaderboard();
            runStart = performance.now();
            sailedPx = 0;
            runElapsedMs = 0;
            completedRun = null;
            resetHunt();
            stop();
            closeLog(false);
            docked = 0;
            scatter();
            showProgress();
            help();
            chart();
            fog.resize();
            fog.sync();
            sync();
            requestRunToken(secretRun ? secretCode : "");
            burstSplash();
        });

        // Hashed secret keyboard triggers (no plaintext codes shipped to the browser).
        const SECRET_LENS = [10, 9, 8, 7];
        const SECRET_FULL = new Set([
            "1e01a5a2ec2b690f",
            "1c1cc54725eb1af1",
            "4c533c2728772a85",
            "cb588e0f832c21fb",
        ]);
        const SECRET_PREFIXES = new Set([
            "493e6f78819d7e35", "e7d6206d47d1904e", "a2a7bc00a290b96d", "988f025ebfead0e3",
            "8fc3291a97bdad15", "dd97413fae16b9f0", "23accafcc6b0a147", "d921f89b7813db31",
            "b15e46dd2fdde92e", "956f097cd58ee26f", "fd14f12484b207e9", "b3802bf47765d8fb",
            "e413f8b94ab48b80", "11cb438fca83c9bb", "4369ba52470f39b0", "801b49ecb576261b",
            "4b374c51b71554bb", "5af248b45162af3a", "f93d9da0cdf0fe9f", "895e9422161d0ab8",
            "2e5e08070b260331", "bd715fdf0e326cf5", "897a3b44ac4be21a", "670662ecb6f9bb17",
            "7bf43c1bad5e997e", "ffbe969a8a26091c",
        ]);
        let buffer = [];
        let lastKeyAt = 0;
        let chargeTimer = 0;

        addEventListener("keydown", (event) => {
            if (event.metaKey || event.ctrlKey || event.altKey) return;
            if (event.target?.closest?.("input, textarea, [contenteditable]")) return;
            const raw = event.key;
            const key = raw.length === 1 ? raw.toLowerCase() : raw;
            if (document.activeElement === ship && KEYS[key]) return;
            if (key.length > 1 && !key.startsWith("Arrow")) return;

            const now = performance.now();
            if (now - lastKeyAt > 2200) buffer = [];
            lastKeyAt = now;
            buffer.push(key);
            if (buffer.length > 12) buffer = buffer.slice(-12);

            let bestPrefix = 0;
            let matchedCode = "";
            for (const len of SECRET_LENS) {
                if (buffer.length < len) continue;
                const joined = buffer.slice(buffer.length - len).join("|");
                if (SECRET_FULL.has(hashCode(joined))) {
                    matchedCode = joined;
                    break;
                }
            }
            if (!matchedCode) {
                for (let len = Math.min(buffer.length, 9); len >= 2; len--) {
                    const joined = buffer.slice(buffer.length - len).join("|");
                    if (SECRET_PREFIXES.has(hashCode(joined))) {
                        bestPrefix = len;
                        break;
                    }
                }
            }

            clearTimeout(chargeTimer);
            if (matchedCode) {
                buffer = [];
                delete hud.dataset.charge;
                delete emblemBtn.dataset.charge;
                delete exploreViewBtn.dataset.charge;
                emblemBtn.style.removeProperty("transform");
                exploreViewBtn.style.removeProperty("transform");
                openSecretPrompt(matchedCode);
            } else if (bestPrefix >= 2) {
                if (exploreMode) {
                    hud.dataset.charge = String(bestPrefix);
                    nudgeNeedle((bestPrefix % 2 ? 1 : -1) * 460);
                } else if (emblemBtn.hidden) {
                    exploreViewBtn.dataset.charge = String(bestPrefix);
                } else {
                    emblemBtn.dataset.charge = String(bestPrefix);
                    emblemBtn.style.transform = `rotate(${(bestPrefix % 2 ? 1 : -1) * 20}deg) scale(1.16)`;
                }
                chargeTimer = setTimeout(() => {
                    delete hud.dataset.charge;
                    delete emblemBtn.dataset.charge;
                    delete exploreViewBtn.dataset.charge;
                    emblemBtn.style.removeProperty("transform");
                    exploreViewBtn.style.removeProperty("transform");
                }, 1600);
            } else {
                delete hud.dataset.charge;
                delete emblemBtn.dataset.charge;
                delete exploreViewBtn.dataset.charge;
                emblemBtn.style.removeProperty("transform");
                exploreViewBtn.style.removeProperty("transform");
            }
        });

        try {
            console.log(
                "%c\u2693 Log Pose%c Some voyages are hidden in plain sight.",
                "background:#0c6a82;color:#fff;padding:2px 6px;border-radius:4px;font-weight:600",
                "color:inherit",
            );
        } catch {}

        new IntersectionObserver(
            ([entry]) => hud.classList.toggle("away", !entry.isIntersecting),
            { threshold: 0.08 },
        ).observe(sea);

        return { sync, nudgeNeedle, showReward, hideReward, openLeaderboard, hideLeaderboard, requestRunToken };
    }

    const guide = sea.querySelector(".sea-guide");

    const help = () => {
        guide.querySelector(".sea-help").textContent = collapsed
            ? !exploreMode
                ? `Scroll through all ${islands.length} projects below or click any row for details.`
                : kingUnlocked
                  ? `All ${islands.length} islands charted — scroll through the projects or click any row for details.`
                  : `All ${islands.length} islands charted — scroll through the projects below. Rumor says a secret word unlocks Laugh Tale...`
            : exploreMode
              ? phone.matches
                  ? "Follow the Log Pose — tap anywhere in the fog to sail."
                  : "Follow the Log Pose through the fog — click the water or steer with arrow keys."
              : phone.matches
                ? "Tap an island to sail there."
                : "Click an island to sail there, or click the water and steer with the arrow keys.";
    };
    guide.hidden = false;
    scatter();
    help();
    phone.addEventListener("change", help);
    showProgress();
    void sea.offsetHeight;
    sea.classList.add("charted");
    fog = createFog();
    pose = createHud();
    if (laughTalePint) updateLaughTalePint(laughTalePint);
    if (collapsed && exploreMode) {
        if (laughTaleUnlocked) mountLaughTale();
        pose.openLeaderboard(completedRun);
    } else if (exploreMode && !runToken && runElapsedMs === 0 && sailedPx === 0) {
        pose.requestRunToken(secretRun ? secretCode : "");
    }

    new ResizeObserver(chart).observe(sea);
    islands.forEach((island) => visible.observe(island));

    // ---------------------------------------------------------------------------
    // Opening drop: a water bead swells, necks, pinches off and plunges into the sea,
    // stirring a real wave and waking every island and word radially outward from impact.

    const root = document.documentElement;
    const clamp = (x, a = 0, b = 1) => Math.min(Math.max(x, a), b);
    const mix = (a, b, t) => a + (b - a) * t;
    const springAt = (t, w) => (t <= 0 ? 0 : 1 - Math.exp(-w * t) * (1 + w * t));
    const ring = (t, w, z) => (t <= 0 ? 0 : Math.exp(-z * w * t) * Math.sin(w * Math.sqrt(1 - z * z) * t));
    const svgEl = (tag, attrs = {}) => {
        const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
        for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
        return el;
    };

    function loosenWords(selectors) {
        const items = [];
        const kept = [];
        for (const selector of selectors) {
            for (const host of document.querySelectorAll(selector)) {
                const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
                const nodes = [];
                while (walk.nextNode()) {
                    if (walk.currentNode.data.trim()) nodes.push(walk.currentNode);
                }
                for (const node of nodes) {
                    const parts = [];
                    for (const word of node.data.match(/\s+|\S+/g)) {
                        if (!word.trim()) {
                            parts.push(document.createTextNode(word));
                            continue;
                        }
                        const span = document.createElement("span");
                        span.style.display = "inline-block";
                        span.textContent = word;
                        parts.push(span);
                        items.push({ el: span, kind: "word", box: null });
                    }
                    node.replaceWith(...parts);
                    kept.push([node, parts]);
                }
            }
        }
        for (const item of items) item.box = item.el.getBoundingClientRect();
        return {
            items,
            restore() {
                for (const [node, parts] of kept) {
                    parts[0].before(node);
                    for (const part of parts) part.remove();
                }
            },
        };
    }

    function makeDrop() {
        const x0 = Math.round(innerWidth / 2);
        const firstIsland = islands[0]?.getBoundingClientRect();
        const ideal = firstIsland && firstIsland.top > 120 && firstIsland.top < innerHeight * 0.9 ? firstIsland.top - 36 : innerHeight * 0.42;
        const y0 = Math.round(clamp(ideal, innerHeight * 0.28, innerHeight * 0.56));

        // Teardrop outline in its own viewBox units (right half, tip to foot).
        const CX = 512;
        const TIP = 297.48;
        const FOOT = 748.02;
        const TALL = FOOT - TIP;
        const half = [];
        const lean = Math.atan2(-10.11, 17.25);
        for (let i = 0; i <= 8; i++) {
            const a = mix(-Math.PI / 2, lean, i / 8);
            half.push([20 * Math.cos(a), 317.48 + 20 * Math.sin(a)]);
        }
        for (let i = 1; i < 12; i++) half.push([mix(17.25, 136.24, i / 12), mix(307.37, 509.99, i / 12)]);
        for (let i = 0; i <= 34; i++) {
            const a = mix(lean, Math.PI / 2, i / 34);
            half.push([158 * Math.cos(a), 590.02 + 158 * Math.sin(a)]);
        }
        const outline = (points) => {
            const right = points.map(([x, y]) => `${(CX + x).toFixed(2)} ${y.toFixed(2)}`);
            const left = points.map(([x, y]) => `${(CX - x).toFixed(2)} ${y.toFixed(2)}`).reverse();
            return `M${right.join("L")}L${left.join("L")}Z`;
        };
        const circle = (y, r) =>
            r > 0.5
                ? `M${(CX - r).toFixed(2)} ${y.toFixed(2)}a${r.toFixed(2)} ${r.toFixed(2)} 0 1 0 ${(2 * r).toFixed(2)} 0a${r.toFixed(2)} ${r.toFixed(2)} 0 1 0 ${(-2 * r).toFixed(2)} 0Z`
                : "";

        const DROP_H = phone.matches ? 34 : 44;
        const pxScale = DROP_H / TALL;
        const unit = TALL / DROP_H;
        const PINCH = 0.44;
        const FALL = phone.matches ? 48 : 64;
        const GRAVITY = 2800;
        const v0 = 85 * unit;
        const g = GRAVITY * unit;
        const far = FALL * unit;
        const flight = (Math.sqrt(v0 * v0 + 2 * g * far) - v0) / g;
        const HIT = PINCH + flight;
        const speed = v0 + g * flight;
        const GAP = 84;
        const SIZE = 0.95;
        const ceiling = FOOT - far - TALL * SIZE - GAP;
        const W = 41;
        const Z = 0.25;
        const give = Math.min(0.58, speed / (W * TALL));

        const overlay = svgEl("svg", { class: "sea-drop", "aria-hidden": "true" });
        const defs = svgEl("defs");
        const grad = svgEl("linearGradient", { id: "sea-drop-fill", x1: "0", y1: "0", x2: "0", y2: "1" });
        grad.append(
            svgEl("stop", { offset: "0%", style: "stop-color: var(--drop-top)" }),
            svgEl("stop", { offset: "48%", style: "stop-color: var(--drop-mid)" }),
            svgEl("stop", { offset: "100%", style: "stop-color: var(--drop-bot)" }),
        );
        defs.append(grad);
        const rings = [0, 1].map(() => svgEl("ellipse", { class: "drop-ring", cx: x0, cy: y0, rx: 0, ry: 0, opacity: 0 }));
        const group = svgEl("g", { transform: `translate(${(x0 - CX * pxScale).toFixed(2)} ${(y0 - FOOT * pxScale).toFixed(2)}) scale(${pxScale.toFixed(5)})` });
        const path = svgEl("path", { class: "drop-body", fill: "url(#sea-drop-fill)", d: "", opacity: "0" });
        group.append(path);
        overlay.append(defs, ...rings, group);
        document.body.append(overlay);

        function hanging(t) {
            const k = clamp(t / PINCH);
            const grow = 1 - (1 - k) ** 2.3;
            const size = SIZE * (0.08 + 0.92 * grow);
            const t0 = clamp((k - 0.14) / 0.72);
            const tear = t0 * t0 * (3 - 2 * t0);
            const sag = 0.36 * k * k + 0.64 * k ** 4.2;
            const tip = ceiling + GAP * sag;
            const bodyH = mix(316, TALL, tear) * size;
            const neck = 30 * (1 - k) ** (2 / 3) * tear * clamp((k - 0.18) / 0.25);
            const capR = 20 * tear * (1 - 0.25 * k);
            const points = [];
            if (tip - ceiling > 1.5 && capR > 0.5) {
                for (let i = 0; i <= 6; i++) {
                    const a = mix(-Math.PI / 2, 0, i / 6);
                    points.push([capR * Math.cos(a), ceiling + capR * Math.sin(a)]);
                }
                for (let i = 1; i < 14; i++) {
                    const f = i / 14;
                    const y = mix(ceiling, tip, f);
                    const waist = Math.sin(f * Math.PI);
                    const r = mix(capR, neck, clamp(f * 2.2)) * (1 - 0.55 * waist * k) + neck * 0.55 * waist * k;
                    points.push([Math.max(neck * (1 - 0.25 * waist), r * (1 - k * 0.65 * f)), y]);
                }
            }
            for (const [x, y0p] of half) {
                const s = clamp((y0p - TIP) / TALL);
                const sphereX = 2 * 158 * Math.sqrt(Math.max(0, s * (1 - s)));
                const bx = mix(sphereX, x, tear) * size;
                const y = tip + s * bodyH;
                const hold = neck * Math.exp(-Math.max(0, y - tip) / 72);
                points.push([Math.hypot(bx, hold), y]);
            }
            return outline(points);
        }

        function leftovers(u) {
            let d = "";
            const back = 1 - u / 0.11;
            if (back > 0) d += circle(ceiling + 4 * back, 15 * back * back);
            const y = ceiling + GAP * 0.55 + (g * u * u) / 2;
            const r = 18 * clamp(u / 0.025);
            if (y < TIP + 48) d += circle(y, r);
            return d;
        }

        function loose(t) {
            const u = t - PINCH;
            const down = Math.min(0, -far + v0 * u + (g * u * u) / 2);
            const hit = t - HIT;
            const size = mix(SIZE, 1, springAt(u, 40));
            const sink = hit > 0 ? hit * hit * 1800 : 0;
            return (
                outline(
                    half.map(([x, y]) => {
                        const up = (FOOT - y) / TALL;
                        const late = hit - up * 0.026;
                        const air = 0.07 * ring(u, 46, 0.12) * (hit > 0 ? Math.exp(-hit * 40) : 1);
                        const tall = 1 + air - give * ring(late, W, Z);
                        const wide = tall ** -0.62;
                        const skin = 1 + 0.085 * ring(late, 92, 0.13) * Math.sin(up * Math.PI * 2.4);
                        return [x * size * wide * skin, FOOT + down + sink - (FOOT - y) * size * tall];
                    }),
                ) + leftovers(u)
            );
        }

        const type = loosenWords([".sea-greeting h1", ".sea-greeting p", ".sea-title"]);
        const place = (o, box) => {
            const dx = box.left + box.width / 2 - x0;
            const dy = box.top + box.height / 2 - y0;
            const r = Math.hypot(dx, dy) || 1;
            return { ...o, box, r, nx: dx / r, ny: dy / r, on: -1 };
        };

        const items = type.items.map((item) => place(item, item.box));
        const pushEl = (el, kind) => {
            if (!el) return;
            const box = el.getBoundingClientRect();
            if (box.width || box.height) items.push(place({ el, kind }, box));
        };
        for (const el of document.querySelectorAll(".header .logo, .header .menu li, .sea-greeting .social-icons a, .sea-guide, .home-blog > h2, .home-blog .post-row, .footer")) {
            pushEl(el, "el");
        }
        pushEl(sea.querySelector(".sea-view-toggle"), "el");
        pushEl(sea.querySelector(".sea-emblem"), "el");
        pushEl(sea.querySelector(".sea-route"), "route");
        if (!collapsed) {
            pushEl(sea.querySelector(".sea-fog"), "route");
            pushEl(ship, "ship");
        }
        const hudEl = sea.querySelector(".voyage-hud");
        if (hudEl && !hudEl.hidden) pushEl(hudEl, "el");
        const seaScoresEl = sea.querySelector(".sea-scores-btn");
        if (seaScoresEl && !seaScoresEl.hidden) pushEl(seaScoresEl, "el");
        const promptBoxEl = sea.querySelector(".voyage-prompt");
        if (promptBoxEl && !promptBoxEl.hidden) pushEl(promptBoxEl, "el");
        const pintBannerEl = sea.querySelector(".lt-pint-banner");
        if (pintBannerEl && !pintBannerEl.hidden) pushEl(pintBannerEl, "el");
        const rewardEl = sea.querySelector(".reward-card");
        if (rewardEl && !rewardEl.hidden) pushEl(rewardEl, "el");
        const lbEl = sea.querySelector(".leaderboard-card");
        if (lbEl && !lbEl.hidden) pushEl(lbEl, "el");
        for (const island of islands) {
            pushEl(island.querySelector(".island-art"), "island");
            pushEl(island.querySelector(".island-text"), "el");
        }

        // Calibrate wave speed from in-viewport items so below-the-fold blog rows don't compress the archipelago wave.
        const visibleRs = items.filter((i) => i.box.bottom > 0 && i.box.top < innerHeight).map((i) => i.r);
        const edge = Math.max(260, visibleRs.length ? Math.max(...visibleRs) : Math.hypot(innerWidth * 0.55, innerHeight * 0.65));
        const WAVE = 0.48;
        const pace = edge / WAVE;
        for (const item of items) {
            item.at = HIT + Math.min(item.r / pace, 0.56);
            item.push = 5.5 * Math.sqrt(110 / (110 + item.r));
        }

        const maxRing = Math.min(innerWidth * 0.46, 360);
        let splashed = false;
        let dropHidden = true;
        const ringHidden = [true, true];
        const resetStyles = (item) => {
            const props = item.kind === "ship" ? ["opacity", "scale", "filter"] : ["opacity", "translate", "scale", "filter"];
            for (const k of props) item.el.style.removeProperty(k);
        };

        return {
            length: HIT + 0.56 + 0.72,
            paint(t) {
                if (t <= 0) {
                    if (!dropHidden) {
                        path.setAttribute("d", "");
                        path.setAttribute("opacity", "0");
                        dropHidden = true;
                    }
                } else if (t < PINCH) {
                    path.setAttribute("d", hanging(t));
                    path.setAttribute("opacity", (t < 0.09 ? t / 0.09 : 1).toFixed(3));
                    dropHidden = false;
                } else if (t < HIT + 0.2) {
                    path.setAttribute("d", loose(t));
                    const hit = Math.max(0, t - HIT);
                    const fade = (1 - clamp((hit - 0.04) / 0.16)) ** 1.5;
                    path.setAttribute("opacity", fade.toFixed(3));
                    dropHidden = false;
                } else if (!dropHidden) {
                    path.setAttribute("d", "");
                    path.setAttribute("opacity", "0");
                    dropHidden = true;
                }

                if (t >= HIT && !splashed) {
                    splashed = true;
                    document.dispatchEvent(
                        new CustomEvent("splash", {
                            detail: { x: x0 + scrollX, y: y0 + scrollY, wide: 42, push: 2.6, foam: 0.6 },
                        }),
                    );
                }

                rings.forEach((el, idx) => {
                    const u = t - HIT - idx * 0.09;
                    if (u <= 0 || u > 0.78) {
                        if (!ringHidden[idx]) {
                            el.setAttribute("opacity", "0");
                            ringHidden[idx] = true;
                        }
                        return;
                    }
                    ringHidden[idx] = false;
                    const rx = 8 + maxRing * (1 - Math.exp(-u * 4.2));
                    const alpha = (1 - clamp(u / 0.78)) ** 1.7 * (idx ? 0.55 : 1);
                    el.setAttribute("rx", rx.toFixed(1));
                    el.setAttribute("ry", (rx * 0.34).toFixed(1));
                    el.setAttribute("stroke-width", mix(2.4, 0.8, clamp(u / 0.78)).toFixed(2));
                    el.setAttribute("opacity", alpha.toFixed(3));
                });

                for (const i of items) {
                    const u = t - i.at;
                    const s = i.el.style;
                    if (u <= 0) {
                        if (i.on !== 0) {
                            resetStyles(i);
                            s.opacity = "0";
                            i.on = 0;
                        }
                        continue;
                    }
                    if (u > 0.7) {
                        if (i.on !== 2) {
                            resetStyles(i);
                            i.on = 2;
                        }
                        continue;
                    }
                    i.on = 1;
                    const w0 = 1 - Math.exp(-u * 13);
                    const wake = w0 * w0;
                    const glint = 1.5 * wake * Math.exp(-u * 8.5) * Math.sqrt(200 / (200 + i.r));
                    const swing = ring(u, 25, 0.38) * i.push;
                    s.opacity = wake.toFixed(3);
                    if (i.kind === "route") {
                        continue;
                    }
                    if (i.kind === "ship") {
                        // Never touch ship.style.translate — the map positions the ship with it.
                        s.scale = (0.9 + 0.1 * wake + 0.04 * ring(u, 22, 0.42)).toFixed(4);
                        s.filter = `brightness(${(1 + glint * 0.3).toFixed(3)})`;
                        continue;
                    }
                    if (i.kind === "island") {
                        const rise = (1 - springAt(u, 14)) * 24;
                        s.translate = `${(swing * i.nx * 0.7).toFixed(3)}px ${(rise + swing * (i.ny * 0.7 + 0.5)).toFixed(3)}px`;
                        s.scale = (0.88 + 0.12 * wake + 0.045 * ring(u, 22, 0.42)).toFixed(4);
                        s.filter = `brightness(${(1 + glint * 0.35).toFixed(3)})`;
                        continue;
                    }
                    const tx = swing * i.nx * 0.7;
                    const ty = swing * (i.ny * 0.7 + 0.5);
                    s.translate = `${tx.toFixed(3)}px ${ty.toFixed(3)}px`;
                }
            },
            end() {
                overlay.remove();
                type.restore();
                for (const item of items) resetStyles(item);
            },
        };
    }

    function skipIntro() {
        root.classList.remove("sea-intro", "sea-intro-run");
    }

    function playIntro() {
        if (still.matches) return skipIntro();
        if (!docks.length) chart();
        const show = makeDrop();
        try {
            sessionStorage.setItem("vss-intro", "1");
        } catch {}

        const startW = innerWidth;
        const startH = innerHeight;
        const startedAt = performance.now();
        let introRaf = 0;
        let t = -0.06;
        let prev = 0;
        let rush = 0;
        let left = false;
        let done = false;
        let was = null;

        root.classList.add("sea-intro-run");
        show.paint(0);
        root.classList.remove("sea-intro");

        const onMove = (e) => {
            const moved = was && Math.hypot(e.screenX - was[0], e.screenY - was[1]) > 4;
            was = [e.screenX, e.screenY];
            if (moved && performance.now() - startedAt > 120 && e.target.closest?.("a, button")) leave();
        };
        const onKey = (e) => {
            if (e.metaKey || e.ctrlKey || e.altKey || ["Shift", "Meta", "Control", "Alt"].includes(e.key)) return;
            leave();
        };
        const onResize = () => {
            if (innerWidth !== startW || Math.abs(innerHeight - startH) > 80) cut();
        };
        const interruptEvents = ["pointerdown", "wheel", "touchstart"];

        function cleanup() {
            removeEventListener("pointermove", onMove);
            for (const type of interruptEvents) removeEventListener(type, leave);
            removeEventListener("keydown", onKey);
            removeEventListener("resize", onResize);
            still.removeEventListener("change", cut);
        }
        function cut() {
            if (done) return;
            done = true;
            cancelAnimationFrame(introRaf);
            cleanup();
            show.end();
            root.classList.remove("sea-intro", "sea-intro-run");
        }
        function leave() {
            if (done || left) return;
            left = true;
            rush = Math.max(1, (show.length - t) / 0.09);
        }
        function step(ms) {
            introRaf = requestAnimationFrame(step);
            if (!prev) {
                prev = ms;
                return;
            }
            t += Math.min((ms - prev) / 1000, 0.034) * (rush || 1);
            prev = ms;
            if (t <= 0) return;
            if (t >= show.length) return cut();
            show.paint(t);
        }

        addEventListener("pointermove", onMove, { passive: true });
        for (const type of interruptEvents) addEventListener(type, leave, { passive: true });
        addEventListener("keydown", onKey);
        addEventListener("resize", onResize);
        still.addEventListener("change", cut);
        introRaf = requestAnimationFrame(step);
    }

    if (root.classList.contains("sea-intro")) {
        const late = new Promise((done) => setTimeout(done, 800, "late"));
        Promise.race([document.fonts.ready, late]).then(async (how) => {
            if (document.hidden) await new Promise((seen) => document.addEventListener("visibilitychange", seen, { once: true }));
            if (how === "late" || !root.classList.contains("sea-intro")) return skipIntro();
            playIntro();
        });
    }
})();
