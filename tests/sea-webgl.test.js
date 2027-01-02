import assert from "node:assert/strict";
import { availableParallelism } from "node:os";
import { after, before, describe, test } from "node:test";
import { open, start, stop } from "./browser.js";
import { ISLANDS, island, startMiniGame } from "./map-helpers.js";

describe("sea-webgl", { concurrency: Math.min(2, availableParallelism()) }, () => {
before(() => start({ webgl: true }));
after(stop);

// How much the picture changes, from 0 to 255, inside a part of the page.
const change = (page, one, two) =>
    page.evaluate(async (pictures) => {
        const [a, b] = await Promise.all(pictures.map(async (picture) => {
            const image = new Image();
            image.src = `data:image/png;base64,${picture}`;
            await image.decode();
            const paper = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }).getContext("2d");
            paper.drawImage(image, 0, 0);
            return paper.getImageData(0, 0, image.width, image.height).data;
        }));
        return a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / (a.length * 0.75);
    }, [one, two].map((picture) => picture.toString("base64")));

const NEAR = { x: 740, y: 150, width: 260, height: 160 };
const FAR = { x: 1050, y: 330, width: 200, height: 100 };

// How much the water changes when the pointer moves over it, near the pointer and far from it.
async function stir(colorScheme, prepare = async () => {}) {
    const shots = async (moves) => {
        const { page, frames, errors, close } = await open("/", { colorScheme, webgl: true });
        await prepare(page);
        for (let i = 0; i < 16; i++) {
            if (moves) await page.mouse.move(760 + i * 14, 180 + i * 6);
            await frames(1, { paint: false });
        }
        await frames(12);
        const pictures = [await page.screenshot({ clip: NEAR }), await page.screenshot({ clip: FAR })];
        assert.equal(await page.evaluate(() => document.querySelector(".sea-water").getContext("webgl2").getError()), 0);
        assert.deepEqual(errors, []);
        await close();
        return pictures;
    };
    const [calm, stirred] = await Promise.all([shots(false), shots(true)]);
    const { page, close } = await open("/about/", { webgl: false });
    const [near, far] = [await change(page, calm[0], stirred[0]), await change(page, calm[1], stirred[1])];
    await close();
    assert.ok(near > 3, `waves around the pointer, change ${near}`);
    assert.ok(far < 0.5, `calm water elsewhere, change ${far}`);
}

for (const colorScheme of ["light", "dark"]) test(`the pointer makes waves in the ${colorScheme} sea`, () => stir(colorScheme));

test("the waves come back after the browser took the graphics card away", () =>
    stir("light", async (page) => {
        await page.evaluate(() => {
            const canvas = document.querySelector(".sea-water");
            window.happened = [];
            for (const name of ["webglcontextlost", "webglcontextrestored"]) canvas.addEventListener(name, () => window.happened.push(name));
            window.card = canvas.getContext("webgl2").getExtension("WEBGL_lose_context");
            window.card.loseContext();
        });
        const wait = (count) => page.waitForFunction((count) => window.happened.length === count, count, { polling: 100, timeout: 15000 });
        await wait(1);
        await page.evaluate(() => window.card.restoreContext());
        await wait(2);
    }));

test("first visit plays the water drop and wakes islands radially", async () => {
    const { page, frames, errors, close } = await open("/", { intro: true, webgl: true });
    await page.locator(".sea-drop").waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.classList.contains("sea-intro-run")));

    // Mid-pinch: droplet is drawn and islands are still asleep.
    await frames(25);
    assert.ok((await page.locator(".sea-drop .drop-body").getAttribute("d"))?.length > 20, "droplet path is active");
    assert.equal(await island(page, "Synapse").locator(".island-art").evaluate((el) => getComputedStyle(el).opacity), "0");
    assert.equal(await island(page, "Bloodpress").locator(".island-art").evaluate((el) => getComputedStyle(el).opacity), "0");

    // Mid-wave: islands closer to the impact wake before islands further away.
    await frames(33);
    const mid = await page.evaluate(() => ({
        ohara: Number(getComputedStyle(document.querySelector('.island[data-name="Ohara"] .island-art')).opacity),
        synapse: Number(getComputedStyle(document.querySelector('.island[data-name="Synapse"] .island-art')).opacity),
        bloodpress: Number(getComputedStyle(document.querySelector('.island[data-name="Bloodpress"] .island-art')).opacity),
    }));
    assert.ok(mid.ohara > mid.synapse, `Ohara (${mid.ohara}) should wake before Synapse (${mid.synapse})`);
    assert.ok(mid.ohara > mid.bloodpress, `Ohara (${mid.ohara}) should wake before Bloodpress (${mid.bloodpress})`);

    // Completion: overlay is gone, classes cleared, islands restored, ship intact.
    await frames(80);
    assert.equal(await page.locator(".sea-drop").count(), 0);
    const state = await page.evaluate(() => ({
        introClass: document.documentElement.classList.contains("sea-intro"),
        runClass: document.documentElement.classList.contains("sea-intro-run"),
        islands: [...document.querySelectorAll(".island .island-art")].map((el) => ({
            opacity: getComputedStyle(el).opacity,
            translate: el.style.translate,
            scale: el.style.scale,
            filter: el.style.filter,
        })),
        shipTranslate: document.querySelector(".ship").style.translate,
        shipRect: (() => {
            const r = document.querySelector(".ship").getBoundingClientRect();
            return { x: r.x, y: r.y };
        })(),
        glError: document.querySelector(".sea-water").getContext("webgl2").getError(),
    }));
    assert.equal(state.introClass, false);
    assert.equal(state.runClass, false);
    for (const item of state.islands) {
        assert.equal(item.opacity, "1");
        assert.equal(item.translate, "");
        assert.equal(item.scale, "");
        assert.equal(item.filter, "");
    }
    assert.ok(state.shipTranslate.length > 0, "ship stayed at its dock");
    assert.ok(state.shipRect.x > 0 && state.shipRect.y > 0, `ship is on screen (${state.shipRect.x}, ${state.shipRect.y})`);
    assert.equal(state.glError, 0);
    assert.deepEqual(errors, []);
    await close();
});

test("the water drop impact stirs a real wave in the WebGL2 sea", async () => {
    const { page, frames, errors, close } = await open("/", { intro: true, webgl: true });
    await page.locator(".sea-drop").waitFor();
    const clip = await page.evaluate(() => {
        const first = document.querySelector(".island").getBoundingClientRect();
        const y0 = Math.round(Math.min(Math.max(first.top - 36, innerHeight * 0.28), innerHeight * 0.56));
        return { x: Math.round(innerWidth / 2) - 140, y: y0 - 60, width: 280, height: 120 };
    });

    // Just before impact (no mouse movement).
    await frames(25);
    const before = await page.screenshot({ clip });
    // After drop lands and ripple propagates across the water.
    await frames(26);
    const after = await page.screenshot({ clip });

    const { page: probe, close: closeProbe } = await open("/about/", { webgl: false });
    const diff = await change(probe, before, after);
    await closeProbe();

    assert.ok(diff > 3, `water splash changed pixels by ${diff}`);
    assert.equal(await page.evaluate(() => document.querySelector(".sea-water").getContext("webgl2").getError()), 0);
    assert.deepEqual(errors, []);
    await close();
});

test("default home page hides the side HUD with a subtle inline compass emblem; clicking it launches Explore mode", async () => {
    const { page, frames, errors, close } = await open("/", { reducedMotion: "reduce", webgl: true });
    const initial = await page.evaluate(() => ({
        scattered: document.querySelector(".sea").classList.contains("scattered"),
        collapsed: document.querySelector(".sea").classList.contains("collapsed"),
        hudHidden: document.querySelector(".voyage-hud").hidden,
        emblemVisible: Boolean(document.querySelector(".sea-title .sea-emblem")?.getBoundingClientRect().width),
        routeOpacity: getComputedStyle(document.querySelector(".sea-route")).opacity,
        allVisible: [...document.querySelectorAll(".island")].every(
            (el) => !el.classList.contains("uncharted") && getComputedStyle(el.querySelector(".float")).opacity === "1",
        ),
    }));
    assert.equal(initial.scattered, false);
    assert.equal(initial.collapsed, false);
    assert.equal(initial.hudHidden, true, "no floating side HUD on default landing");
    assert.equal(initial.emblemVisible, true, "subtle inline compass emblem rendered beside Projects");
    assert.equal(initial.routeOpacity, "1");
    assert.equal(initial.allVisible, true);
    assert.equal(await page.locator(".sea-scores-btn").isVisible(), false, "Scores button hidden until Log Pose is clicked");
    assert.equal(await page.locator(".sea-emblem").getAttribute("aria-label"), "Try your luck");
    const hoverTip = await page.locator(".sea-emblem").evaluate((el) => getComputedStyle(el, "::after").content);
    assert.ok(hoverTip.includes("Try your luck"), `expected curiosity hover tooltip, got ${hoverTip}`);

    await page.locator(".sea-emblem").click();
    await page.locator(".voyage-prompt").waitFor({ state: "visible" });
    assert.equal(await page.locator(".voyage-prompt .vp-quote").isVisible(), true, "Uncharted epigraph visible");
    assert.ok((await page.locator(".voyage-prompt .vp-quote .vp-ch").count()) > 20, "epigraph renders letter-by-letter spans");
    assert.equal(await page.locator(".voyage-prompt .vp-clue").isVisible(), false, "clue waits until quote fades out");
    assert.ok(
        (await page.locator(".voyage-prompt .vp-quote").textContent()).includes("I am a Man of Fortune, and I must seek my Fortune"),
        "Henry Avery quote shown before the clue"
    );
    assert.equal(await page.locator(".voyage-prompt .vp-quote-line .vp-sr").textContent(), "I am a Man of Fortune, and I must seek my Fortune");
    assert.equal(await page.locator(".voyage-prompt .vp-quote-line").getAttribute("aria-label"), null);
    assert.equal(await page.locator(".voyage-prompt .vp-quote cite .vp-sr").textContent(), "— Henry Avery, 1694");
    assert.equal(await page.locator(".voyage-prompt .vp-quote cite").getAttribute("aria-label"), null);
    await frames(115);
    assert.equal(await page.locator(".voyage-prompt .vp-quote").isVisible(), true, "reduced-motion quote stays readable past 1.9s");
    assert.equal(await page.locator(".voyage-prompt .vp-clue").isVisible(), false, "clue waits for full reduced-motion reading window");
    await frames(170);
    await page.locator(".voyage-prompt .vp-clue").waitFor({ state: "visible", timeout: 4000 });
    assert.equal(await page.locator(".voyage-prompt .vp-quote").isVisible(), false, "quote fades out before clue appears");
    assert.equal(await page.locator(".vp-title").textContent(), "All men must die.");
    const coin = page.locator('.voyage-prompt .vp-coin[data-sigil="braavos-coin"]');
    assert.equal(await coin.isVisible(), true, "Braavosi iron coin visible in prompt");
    assert.equal(await coin.getAttribute("aria-pressed"), "false");
    assert.ok((await coin.getAttribute("aria-label")).includes("hooded Faceless Man"));
    await coin.click();
    assert.equal(await coin.getAttribute("aria-pressed"), "true");
    assert.ok((await coin.getAttribute("aria-label")).includes("BRAAVOS"), "flipped coin exposes BRAAVOS inscription to screen readers");
    assert.equal(await coin.evaluate((el) => el.classList.contains("flipped")), true);
    assert.equal(await page.locator(".voyage-prompt").isVisible(), true, "flipping coin keeps prompt open");
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), false, "flipping coin does not start Explore mode");
    await coin.click();
    assert.equal(await coin.getAttribute("aria-pressed"), "false");
    assert.ok((await coin.getAttribute("aria-label")).includes("hooded Faceless Man"));
    assert.equal(await page.locator(".sea-scores-btn").isVisible(), false, "Scores button stays hidden until first Easter game is cleared");
    assert.equal(await page.locator(".vp-decline").isVisible(), false, "View scores button inside popup stays hidden until first Easter game is cleared");
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), false, "not in Explore mode until answered");
    await page.locator(".vp-answer").fill("hello");
    await page.locator(".vp-play").click();
    assert.equal(await page.locator(".vp-error").textContent(), "Not today.");
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), false, "wrong phrase keeps mini-game locked");
    await page.locator(".vp-answer").fill("VaLaR mOrGhUlIs");
    await page.locator(".vp-play").click();
    const welcome = page.locator(".voyage-prompt .vp-welcome");
    await welcome.waitFor({ state: "visible" });
    assert.ok((await welcome.locator(".vp-ch").count()) > 20, "welcome renders letter-by-letter spans");
    const welcomeText = await welcome.textContent();
    assert.ok(welcomeText.includes("You may now play this Easter game!"), "welcome message shown");
    assert.ok(welcomeText.includes("And always remember, you may find more things hidden within things."), "hidden-within-things hint shown");
    assert.equal(await welcome.locator(".vp-welcome-main .vp-sr").textContent(), "You may now play this Easter game!");
    assert.equal(await welcome.locator(".vp-welcome-main").getAttribute("aria-label"), null);
    assert.equal(await welcome.locator(".vp-welcome-hint .vp-sr").textContent(), "And always remember, you may find more things hidden within things.");
    assert.equal(await welcome.locator(".vp-welcome-hint").getAttribute("aria-label"), null);
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), false, "Explore mode waits until popup fades");
    await frames(140);
    assert.equal(await welcome.isVisible(), true, "reduced-motion welcome stays readable past 2.3s");
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), false, "Explore mode still waits during reduced-motion welcome");
    await frames(200);
    await page.locator(".voyage-prompt").waitFor({ state: "hidden", timeout: 6000 });
    await page.locator(".sea.scattered").waitFor({ state: "attached", timeout: 5000 });
    assert.equal(await page.locator(".sea-scores-btn").isVisible(), false, "Scores button remains hidden during the first Easter game");
    await frames(2);
    const info = await page.evaluate(() => {
        const sea = document.querySelector(".sea");
        const fog = sea.querySelector("canvas.sea-fog");
        const pose = sea.querySelector(".log-pose");
        const hud = sea.querySelector(".voyage-hud");
        const route = sea.querySelector(".sea-route");
        const toggle = sea.querySelector(".hud-toggle");
        const ship = sea.querySelector(".ship").getBoundingClientRect();
        const items = [...sea.querySelectorAll(".island")].map((el) => {
            const r = el.querySelector("a").getBoundingClientRect();
            return {
                name: el.dataset.name,
                uncharted: el.classList.contains("uncharted"),
                pointerEvents: getComputedStyle(el).pointerEvents,
                floatOpacity: getComputedStyle(el.querySelector(".float")).opacity,
                rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, cx: r.left + r.width / 2, cy: r.top + r.height / 2 },
            };
        });
        let overlaps = 0;
        let minCenterDist = Infinity;
        for (let i = 0; i < items.length; i++) {
            for (let j = i + 1; j < items.length; j++) {
                const a = items[i].rect;
                const b = items[j].rect;
                if (a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top) overlaps++;
                minCenterDist = Math.min(minCenterDist, Math.hypot(a.cx - b.cx, a.cy - b.cy));
            }
        }
        const target = items.find((i) => i.name === pose.dataset.target);
        const shipCx = ship.left + ship.width / 2;
        const shipCy = ship.top + ship.height / 2;
        const expectedAngle = target
            ? (((Math.atan2(target.rect.cy - shipCy, target.rect.cx - shipCx) * 180) / Math.PI + 90) % 360 + 360) % 360
            : null;
        return {
            hudHidden: hud.hidden,
            secret: hud.dataset.secret,
            toast: document.querySelector(".voyage-toast")?.classList.contains("show") ?? false,
            scattered: sea.classList.contains("scattered"),
            toggleChecked: toggle.getAttribute("aria-checked"),
            routeOpacity: getComputedStyle(route).opacity,
            fogBox: fog ? fog.getBoundingClientRect().toJSON() : null,
            fogGlError: fog ? fog.getContext("webgl2").getError() : -1,
            overlaps,
            minCenterDist,
            hint: sea.querySelector(".pose-hint")?.textContent ?? "",
            targetName: pose.dataset.target,
            needleAngle: Number(pose.dataset.angle),
            expectedAngle,
            items,
        };
    });

    assert.equal(info.hudHidden, false);
    assert.equal(info.secret, "", "emblem click launches a normal Explore run");
    assert.equal(info.toast, true);
    assert.equal(info.scattered, true);
    assert.equal(info.toggleChecked, "true");
    assert.equal(info.routeOpacity, "0");
    assert.ok(info.fogBox && info.fogBox.width > 100 && info.fogBox.height > 100, "fog canvas rendered");
    assert.equal(info.fogGlError, 0);
    assert.equal(info.overlaps, 0, "no scattered islands overlap");
    assert.ok(info.minCenterDist >= 420, `scattered islands well separated (${Math.round(info.minCenterDist)}px)`);
    assert.ok(["Far away", "Getting closer", "Nearby!"].includes(info.hint), `Log Pose shows proximity hint (${info.hint})`);

    for (const s of info.items) {
        if (s.name === "Synapse") {
            assert.equal(s.uncharted, false, "Synapse starts visible");
            assert.equal(s.floatOpacity, "1", "Synapse artwork visible");
        } else {
            assert.equal(s.uncharted, true, `${s.name} starts uncharted`);
            assert.equal(s.floatOpacity, "0", `${s.name} artwork hidden under fog`);
            assert.equal(s.pointerEvents, "none", `${s.name} not clickable through fog`);
        }
    }

    assert.ok(info.targetName && info.targetName !== "Synapse", `Log Pose targets an unfound island (${info.targetName})`);
    const angleDiff = Math.abs((((info.needleAngle - info.expectedAngle) % 360) + 540) % 360 - 180);
    assert.ok(angleDiff < 25, `Log Pose angle (${info.needleAngle}) points near ${info.targetName} (${info.expectedAngle})`);
    assert.deepEqual(errors, []);
    await close();
});

test("secret keyboard triggers (onepiece and Konami code) charge the emblem/Explore tab, show the secret popup, and launch a secret run", async () => {
    const { page, frames, errors, close } = await open("/", { webgl: true });
    for (const key of ["o", "n", "e"]) await page.keyboard.press(key);
    assert.equal(await page.locator(".sea-emblem").getAttribute("data-charge"), "3", "emblem charges up mid-code");

    for (const key of ["p", "i", "e", "c", "e"]) await page.keyboard.press(key);
    await frames(4);
    const secretPrompt = page.locator(".voyage-prompt.secret");
    await secretPrompt.waitFor({ state: "visible" });
    assert.equal(await secretPrompt.getAttribute("data-stage"), "secret");
    assert.match(await secretPrompt.locator(".vp-welcome").textContent(), /good for you.*more seriously/is);
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), false);
    await secretPrompt.locator(".vp-welcome").click();
    await page.locator(".sea.scattered").waitFor({ state: "attached" });
    await frames(4);
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), true);
    assert.equal(await page.evaluate(() => document.querySelector(".voyage-hud").hidden), false);
    assert.equal(await page.locator(".voyage-hud").getAttribute("data-secret"), "true");
    assert.equal(await page.locator(".sea-emblem").getAttribute("data-charge"), null);
    assert.equal(await page.locator(".voyage-toast.show").count(), 1);
    assert.equal(await page.evaluate(() => document.querySelector("canvas.sea-fog").getContext("webgl2").getError()), 0);
    assert.deepEqual(errors, []);
    await close();

    const konami = await open("/", { webgl: false });
    await konami.page.evaluate(() => localStorage.setItem("voyage-unlocked", "1"));
    await konami.page.reload();
    await konami.page.locator(".ship.ready").waitFor({ state: "attached" });
    for (const key of ["ArrowUp", "ArrowUp"]) await konami.page.keyboard.press(key);
    assert.equal(await konami.page.locator('.sea-view-btn[data-view="explore"]').getAttribute("data-charge"), "2", "Explore tab charges when emblem is hidden");
    for (const key of ["ArrowDown", "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight", "b", "a"]) {
        await konami.page.keyboard.press(key);
    }
    await konami.frames(4);
    const konamiPrompt = konami.page.locator(".voyage-prompt.secret");
    await konamiPrompt.waitFor({ state: "visible" });
    await konamiPrompt.locator(".vp-welcome").click();
    await konami.page.locator(".sea.scattered").waitFor({ state: "attached" });
    await konami.frames(4);
    assert.equal(await konami.page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), true);
    assert.equal(await konami.page.locator(".voyage-hud").getAttribute("data-secret"), "true");
    assert.equal(await konami.page.locator('.sea-view-btn[data-view="explore"]').getAttribute("data-charge"), null);
    assert.deepEqual(konami.errors, []);
    await konami.close();
});

test("following the Log Pose through Fog of War reveals the target island, clears fog, and persists across reloads", async () => {
    const { page, frames, errors, close } = await open("/", { webgl: true });
    await startMiniGame(page);
    await frames(2);
    const firstTarget = await page.locator(".log-pose").getAttribute("data-target");
    assert.ok(firstTarget && firstTarget !== "Synapse");

    const spot = await page.evaluate((name) => {
        const sea = document.querySelector(".sea").getBoundingClientRect();
        const el = document.querySelector(`.island[data-name="${name}"] a`).getBoundingClientRect();
        return { x: el.left + el.width / 2 - sea.left, y: el.top + el.height / 2 - sea.top };
    }, firstTarget);

    await page.evaluate(({ x, y }) => {
        const sea = document.querySelector(".sea");
        const box = sea.getBoundingClientRect();
        sea.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: box.left + x, clientY: box.top + y }));
    }, spot);

    await page.evaluate((name) => {
        const el = document.querySelector(`.island[data-name="${name}"]`);
        for (let i = 0; i < 120 && el.classList.contains("uncharted"); i++) {
            window.frames60(5, { paint: false });
        }
    }, firstTarget);
    await frames(30);

    const nextTarget = await page.locator(".log-pose").getAttribute("data-target");
    assert.equal(await island(page, firstTarget).evaluate((el) => el.classList.contains("uncharted")), false, `${firstTarget} revealed`);
    assert.notEqual(nextTarget, firstTarget, "Log Pose rotates to a different unfound island");
    assert.equal(await page.evaluate(() => document.querySelector("canvas.sea-fog").getContext("webgl2").getError()), 0);

    await page.reload();
    await page.locator(".ship.ready").waitFor();
    assert.equal(await island(page, firstTarget).evaluate((el) => el.classList.contains("uncharted")), false, `${firstTarget} persists across reload`);
    assert.deepEqual(errors, []);
    await close();
});

test("side toggle disables Explore mode back to the classic grid, hides the HUD, and New sea reshuffles", async () => {
    const { page, frames, errors, close } = await open("/", { reducedMotion: "reduce", webgl: true });
    await startMiniGame(page);
    await frames(2);
    const seedBefore = await page.evaluate(() => localStorage.getItem("voyage-seed"));

    // Toggle OFF -> Classic mode with side HUD completely hidden.
    await page.locator(".hud-toggle").click();
    await frames(2);
    const classic = await page.evaluate(() => ({
        scattered: document.querySelector(".sea").classList.contains("scattered"),
        hudHidden: document.querySelector(".voyage-hud").hidden,
        routeOpacity: getComputedStyle(document.querySelector(".sea-route")).opacity,
        allVisible: [...document.querySelectorAll(".island")].every(
            (el) => !el.classList.contains("uncharted") && getComputedStyle(el.querySelector(".float")).opacity === "1" && !el.style.left,
        ),
    }));
    assert.equal(classic.scattered, false);
    assert.equal(classic.hudHidden, true);
    assert.equal(classic.routeOpacity, "1");
    assert.equal(classic.allVisible, true);

    // Persists across reload.
    await page.reload();
    await page.locator(".ship.ready").waitFor();
    assert.equal(await page.evaluate(() => document.querySelector(".voyage-hud").hidden), true);

    // Re-enter via inline emblem & click New sea -> seed changes and islands re-scatter.
    await startMiniGame(page);
    await page.locator(".hud-shuffle").click();
    await frames(2);
    const shuffled = await page.evaluate(() => ({
        scattered: document.querySelector(".sea").classList.contains("scattered"),
        seed: localStorage.getItem("voyage-seed"),
        unchartedCount: [...document.querySelectorAll(".island.uncharted")].length,
        glError: document.querySelector("canvas.sea-fog").getContext("webgl2").getError(),
    }));
    assert.equal(shuffled.scattered, true);
    assert.notEqual(shuffled.seed, seedBefore, "New sea picked a new seed");
    assert.equal(shuffled.unchartedCount, 7, "New sea resets discovery to Synapse");
    assert.equal(shuffled.glError, 0);
    assert.deepEqual(errors, []);
    await close();
});

test("water-drop intro runs cleanly in Explore mode with Fog of War and Log Pose HUD", async () => {
    const { page, frames, errors, close } = await open("/", { intro: true, webgl: true });
    await page.evaluate(() => localStorage.setItem("voyage-mode", "on"));
    await page.reload();
    await page.locator(".sea-drop").waitFor();
    await frames(140);
    assert.equal(await page.locator(".sea-drop").count(), 0);
    const state = await page.evaluate(() => {
        const hud = document.querySelector(".voyage-hud");
        for (const c of hud.getAnimations()) if (c instanceof CSSTransition) c.finish();
        return {
            hudOpacity: getComputedStyle(hud).opacity,
            shipTranslate: document.querySelector(".ship").style.translate,
            fogError: document.querySelector("canvas.sea-fog").getContext("webgl2").getError(),
            seaError: document.querySelector("canvas.sea-water").getContext("webgl2").getError(),
        };
    });
    assert.equal(state.hudOpacity, "1");
    assert.ok(state.shipTranslate.length > 0);
    assert.equal(state.fogError, 0);
    assert.equal(state.seaError, 0);
    assert.deepEqual(errors, []);
    await close();
});

test("fog clears and all islands collapse into the scrollable project list once found", async () => {
    const { page, frames, errors, close } = await open("/", { webgl: true });
    await page.evaluate((names) => {
        localStorage.setItem("voyage-mode", "on");
        localStorage.setItem("revealed-islands", JSON.stringify(names));
    }, ISLANDS);
    await page.reload();
    await page.locator(".ship.ready").waitFor({ state: "attached" });
    await frames(60);

    const list = await page.evaluate(() => {
        const sea = document.querySelector(".sea");
        const rects = [...sea.querySelectorAll(".island")].map((el) => el.getBoundingClientRect());
        return {
            collapsed: sea.classList.contains("collapsed"),
            scattered: sea.classList.contains("scattered"),
            uncharted: sea.querySelectorAll(".island.uncharted").length,
            target: sea.querySelector(".log-pose").dataset.target,
            aligned: rects.every((r) => Math.abs(r.left - rects[0].left) < 2),
            increasing: rects.every((r, i) => i === 0 || r.top > rects[i - 1].top),
            fogError: sea.querySelector("canvas.sea-fog").getContext("webgl2").getError(),
        };
    });
    assert.equal(list.collapsed, true);
    assert.equal(list.scattered, false);
    assert.equal(list.uncharted, 0);
    assert.equal(list.target, "");
    assert.equal(list.aligned, true, "all project rows aligned in one column");
    assert.equal(list.increasing, true, "all project rows stacked vertically");
    assert.equal(list.fogError, 0);

    // Clicking a row expands its log inline.
    await island(page, "Ohara").locator("> a").click();
    assert.equal(await page.locator("#log-ohara").isVisible(), true);
    assert.equal(await page.locator("#log-ohara").evaluate((el) => getComputedStyle(el).position), "relative");
    assert.deepEqual(errors, []);
    await close();
});

test("Blood WASM v2 accelerates sea layout, fog noise/trail, scatter, and route sampling", async () => {
    const { page, frames, errors, close } = await open("/", { reducedMotion: "reduce", webgl: true });
    await page.waitForFunction(() => document.querySelector(".sea")?.dataset.wasm === "blood", null, { polling: 100, timeout: 10000 });

    // Trigger resize so sea layout() and Classic chart() run with WASM loaded.
    await page.setViewportSize({ width: 1200, height: 900 });
    await frames(2);
    await page.waitForFunction(() => document.querySelector(".sea-water")?.dataset.wasm === "blood", null, { polling: 100, timeout: 10000 });
    await page.waitForFunction(() => document.querySelector(".sea")?.dataset.routeEngine === "blood-wasm", null, { polling: 100, timeout: 10000 });
    const classicState = await page.evaluate(() => ({
        seaWasm: document.querySelector(".sea-water")?.dataset.wasm || "",
        routeEngine: document.querySelector(".sea")?.dataset.routeEngine || "",
        seaGlError: document.querySelector(".sea-water").getContext("webgl2").getError(),
    }));
    assert.equal(classicState.seaWasm, "blood");
    assert.equal(classicState.routeEngine, "blood-wasm");
    assert.equal(classicState.seaGlError, 0);

    // Enter Explore mode and sail so scatter(), fog noise, and fog trail stamping run with WASM.
    await startMiniGame(page);
    await frames(2);
    await page.locator(".log-pose").click();
    await frames(10);
    const exploreState = await page.evaluate(() => ({
        scatterEngine: document.querySelector(".islands")?.dataset.scatterEngine || "",
        fogWasm: document.querySelector("canvas.sea-fog")?.dataset.wasm || "",
        fogStampWasm: document.querySelector("canvas.sea-fog")?.dataset.fogStampWasm || "",
        fogGlError: document.querySelector("canvas.sea-fog").getContext("webgl2").getError(),
        tourDistance: Number(document.querySelector(".islands")?.dataset.tourDistance || "0"),
    }));
    assert.equal(exploreState.scatterEngine, "blood-wasm");
    assert.equal(exploreState.fogWasm, "blood");
    assert.equal(exploreState.fogStampWasm, "blood");
    assert.equal(exploreState.fogGlError, 0);
    assert.ok(Math.abs(exploreState.tourDistance - 6000) <= 5, `expected ~6000px tour, got ${exploreState.tourDistance}`);
    assert.deepEqual(errors, []);
    await close();
});
});
