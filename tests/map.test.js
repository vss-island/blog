import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { open, start, stop } from "./browser.js";

const ISLANDS = ["Synapse", "Ohara", "Punk Records", "Harald", "Poneglyph", "Tortoise", "Kozuki", "Bloodpress"];
const island = (page, name) => page.locator(`.island[data-name="${name}"]`);

before(start);
after(stop);

// How an island looks: how far its drawing is lifted, and whether its ring is lit.
const looks = (page, name) =>
    island(page, name).evaluate((element) => {
        for (const change of element.getAnimations({ subtree: true })) if (change instanceof CSSTransition) change.finish();
        const probe = document.createElement("i");
        probe.style.color = "var(--signal)";
        element.append(probe);
        const signal = getComputedStyle(probe).color;
        probe.remove();
        return {
            lift: new DOMMatrix(getComputedStyle(element.querySelector(".float > svg")).transform).f,
            lit: getComputedStyle(element.querySelector(".pad")).stroke === signal,
        };
    });
const AT_REST = { lift: 0, lit: false };
const HOVERED = { lift: -10, lit: true };

test("every island lifts and lights up while the pointer is on it", async () => {
    const { page, close, errors } = await open();
    for (const name of ISLANDS) {
        assert.deepEqual(await looks(page, name), AT_REST, `${name} before`);
        await island(page, name).locator(".island-art").hover();
        assert.deepEqual(await looks(page, name), HOVERED, `${name} under the pointer`);
        await page.mouse.move(5, 5);
        assert.deepEqual(await looks(page, name), AT_REST, `${name} after`);
    }
    assert.deepEqual(errors, []);
    await close();
});

test("the empty space around the ship doesn't block the island beside it", async () => {
    const { page, close } = await open();
    const spot = await page.evaluate(() => {
        const link = document.querySelector(".island a").getBoundingClientRect();
        const ship = document.querySelector(".ship").getBoundingClientRect();
        return { x: link.left + 3, y: ship.top + 6, overlap: ship.right - link.left };
    });
    assert.ok(spot.overlap > 4, "the ship's box reaches over the island");
    await page.mouse.move(spot.x, spot.y);
    assert.deepEqual(await looks(page, "Synapse"), HOVERED);
    await close();
});

test("an island stays lit under the pointer while the ship sails past it", async () => {
    const { page, frames, close } = await open();
    await island(page, "Ohara").locator(".island-art").hover();
    await island(page, "Punk Records").locator("> a").evaluate((link) => link.click());
    for (let i = 0; i < 12; i++) {
        await frames(15);
        assert.ok(await island(page, "Ohara").locator("> a").evaluate((link) => link.matches(":hover")), `after ${(i + 1) * 15} frames`);
        assert.deepEqual(await looks(page, "Ohara"), HOVERED);
    }
    await close();
});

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
        const { page, frames, errors, close } = await open("/", { colorScheme });
        await prepare(page);
        for (let i = 0; i < 16; i++) {
            if (moves) await page.mouse.move(760 + i * 14, 180 + i * 6);
            await frames(1);
        }
        await frames(12);
        const pictures = [await page.screenshot({ clip: NEAR }), await page.screenshot({ clip: FAR })];
        assert.equal(await page.evaluate(() => document.querySelector(".sea-water").getContext("webgl2").getError()), 0);
        assert.deepEqual(errors, []);
        await close();
        return pictures;
    };
    const [calm, stirred] = await Promise.all([shots(false), shots(true)]);
    const { page, close } = await open("/about/");
    const [near, far] = [await change(page, calm[0], stirred[0]), await change(page, calm[1], stirred[1])];
    await close();
    assert.ok(near > 3, `waves around the pointer, change ${near}`);
    assert.ok(far < 0.5, `calm water elsewhere, change ${far}`);
}

for (const colorScheme of ["light", "dark"]) test(`the pointer makes waves in the ${colorScheme} sea`, () => stir(colorScheme));

test("the ship sails past the islands one by one", async () => {
    const { page, frames, close } = await open();
    await island(page, "Bloodpress").locator("> a").evaluate((link) => link.click());
    const passed = [];
    for (let i = 0; i < 120 && (await page.locator(".log:visible").count()) === 0; i++) {
        await frames(5);
        const name = await page.evaluate(() => document.querySelector(".island.passing")?.dataset.name);
        if (name && name !== passed.at(-1)) passed.push(name);
    }
    assert.deepEqual(passed, ISLANDS.slice(0, -1));
    assert.ok(await page.locator("#log-bloodpress").isVisible());
    await close();
});

test("on a phone, a trip you chose isn't cut short when the page scrolls along", async () => {
    const { page, frames, close } = await open("/", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const sail = async () => {
        for (let i = 0; i < 80 && (await page.locator(".log:visible").count()) === 0; i++) await frames(10);
    };
    await island(page, "Bloodpress").scrollIntoViewIfNeeded();
    await island(page, "Bloodpress").locator("> a").tap();
    await sail();
    await page.locator("#log-bloodpress .log-next").tap();
    await sail();
    assert.ok(await page.locator("#log-synapse").isVisible());
    await close();
});

test("the page follows the ship until you scroll away", async () => {
    const { page, frames, close } = await open();
    await island(page, "Bloodpress").locator("> a").evaluate((link) => link.click());
    for (let i = 0; i < 28; i++) await frames(10);
    assert.ok((await page.evaluate(() => scrollY)) > 100, "the page follows");
    await page.evaluate(() => scrollTo(0, 0));
    await frames(200);
    assert.ok(await page.locator("#log-bloodpress").evaluate((log) => !log.hidden), "the ship has arrived");
    await page.waitForTimeout(400); // Long enough for a smooth scroll to show.
    assert.equal(await page.evaluate(() => scrollY), 0, "the page stays where you put it");
    await close();
});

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

test("a trip still ends at its island when the window changes size on the way", async () => {
    const { page, frames, close } = await open();
    await island(page, "Bloodpress").locator("> a").evaluate((link) => link.click());
    await frames(60);
    await page.setViewportSize({ width: 900, height: 900 });
    await page.locator("#log-bloodpress").waitFor({ timeout: 5000 });
    await close();
});

// What each project is built with, as its repository says.
const USES = {
    Synapse: ["TypeScript"], Ohara: ["Rust", "SQLite"], "Punk Records": ["Go", "PostgreSQL"], Harald: ["Rust"],
    Poneglyph: ["Rust"], Tortoise: ["Rust"], Kozuki: ["Blood"], Bloodpress: ["Blood"],
};

for (const [device, options] of Object.entries({
    desktop: {},
    tablet: { viewport: { width: 760, height: 900 } },
    phone: { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true },
})) test(`every card shows what its project uses at its side on a ${device}`, async () => {
    const { page, close } = await open("/", { reducedMotion: "reduce", ...options });
    for (const name of ISLANDS) {
        await island(page, name).locator("> a").evaluate((link) => link.click());
        const card = island(page, name).locator(".log");
        assert.ok(await card.isVisible(), name);
        assert.deepEqual(await card.locator(".log-uses li").allInnerTexts(), USES[name], name);
        const fits = await card.evaluate((log) => {
            const box = log.getBoundingClientRect();
            const uses = log.querySelector(".log-uses");
            const side = uses.getBoundingClientRect();
            return {
                onScreen: box.left >= 0 && box.right <= innerWidth,
                atTheSide: side.left > box.left + box.width / 2 && side.right < box.right,
                clearOfClose: side.top >= log.querySelector(".log-close").getBoundingClientRect().bottom,
                pictures: [...uses.querySelectorAll("li")].every((li) => li.querySelector("svg").getBoundingClientRect().height > 40),
                names: uses.scrollWidth <= uses.clientWidth,
            };
        });
        assert.ok(await card.locator(".log-next").evaluate((button) => {
            button.scrollIntoView({ block: "nearest" });
            const { left, top, width, height } = button.getBoundingClientRect();
            return [0.1, 0.5, 0.9].every((part) => document.elementFromPoint(left + width * part, top + height / 2) === button);
        }), `${name}: nothing covers its button`);
        for (const [what, right] of Object.entries(fits)) assert.ok(right, `${name}: ${what}`);
    }
    await close();
});

test("first visit plays the water drop and wakes islands radially", async () => {
    const { page, frames, errors, close } = await open("/", { intro: true });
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
    const { page, frames, errors, close } = await open("/", { intro: true });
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

    const { page: probe, close: closeProbe } = await open("/about/");
    const diff = await change(probe, before, after);
    await closeProbe();

    assert.ok(diff > 3, `water splash changed pixels by ${diff}`);
    assert.equal(await page.evaluate(() => document.querySelector(".sea-water").getContext("webgl2").getError()), 0);
    assert.deepEqual(errors, []);
    await close();
});

test("reduced motion and in-session navigation skip the intro; reload replays it", async () => {
    // Reduced motion skips the intro completely.
    const reduced = await open("/", { intro: true, reducedMotion: "reduce" });
    await reduced.frames(5);
    assert.equal(await reduced.page.locator(".sea-drop").count(), 0);
    assert.equal(await island(reduced.page, "Ohara").locator(".island-art").evaluate((el) => getComputedStyle(el).opacity), "1");
    await reduced.close();

    // First visit plays, navigating away and back skips, reload replays.
    const { page, frames, errors, close } = await open("/", { intro: true });
    const base = new URL(page.url()).origin;
    await page.locator(".sea-drop").waitFor();
    await frames(140);
    assert.equal(await page.locator(".sea-drop").count(), 0);
    assert.equal(await page.evaluate(() => sessionStorage.getItem("vss-intro")), "1");

    await page.goto(`${base}/about/`);
    await page.goto(`${base}/`);
    await page.locator(".ship.ready").waitFor();
    await frames(10);
    assert.equal(await page.locator(".sea-drop").count(), 0, "in-session return skips intro");

    await page.reload();
    await page.locator(".sea-drop").waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.classList.contains("sea-intro-run")), "reload replays intro");
    assert.deepEqual(errors, []);
    await close();
});

test("user interaction rushes and finishes the intro cleanly", async () => {
    const { page, frames, errors, close } = await open("/", { intro: true });
    await page.locator(".sea-drop").waitFor();
    await frames(15);
    await page.keyboard.press("Space");
    await frames(14);
    assert.equal(await page.locator(".sea-drop").count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains("sea-intro-run")), false);
    const opacities = await page.evaluate(() =>
        [...document.querySelectorAll(".island .island-art")].map((el) => getComputedStyle(el).opacity),
    );
    for (const opacity of opacities) assert.equal(opacity, "1");
    assert.deepEqual(errors, []);
    await close();
});

test("default home page hides the side HUD with a subtle inline compass emblem; clicking it launches Explore mode", async () => {
    const { page, frames, errors, close } = await open("/", { reducedMotion: "reduce" });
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

test("secret keyboard triggers (onepiece and Konami code) charge the emblem and launch a secret run", async () => {
    const { page, frames, errors, close } = await open("/");
    for (const key of ["o", "n", "e"]) await page.keyboard.press(key);
    assert.equal(await page.locator(".sea-emblem").getAttribute("data-charge"), "3", "emblem charges up mid-code");

    for (const key of ["p", "i", "e", "c", "e"]) await page.keyboard.press(key);
    await frames(4);
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), true);
    assert.equal(await page.evaluate(() => document.querySelector(".voyage-hud").hidden), false);
    assert.equal(await page.locator(".voyage-hud").getAttribute("data-secret"), "true");
    assert.equal(await page.locator(".sea-emblem").getAttribute("data-charge"), null);
    assert.equal(await page.locator(".voyage-toast.show").count(), 1);
    assert.equal(await page.evaluate(() => document.querySelector("canvas.sea-fog").getContext("webgl2").getError()), 0);
    assert.deepEqual(errors, []);
    await close();

    const konami = await open("/");
    for (const key of ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight", "b", "a"]) {
        await konami.page.keyboard.press(key);
    }
    await konami.frames(4);
    assert.equal(await konami.page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), true);
    assert.equal(await konami.page.locator(".voyage-hud").getAttribute("data-secret"), "true");
    assert.deepEqual(konami.errors, []);
    await konami.close();
});

const startMiniGame = async (page, phrase = "ValarMorghulis") => {
    await page.locator(".sea-emblem").click();
    const quote = page.locator(".voyage-prompt .vp-quote");
    await page.locator(".voyage-prompt").waitFor({ state: "visible" });
    if (await quote.isVisible().catch(() => false)) {
        await quote.click().catch(() => {});
    }
    await page.locator(".vp-answer").waitFor({ state: "visible" });
    await page.locator(".vp-answer").fill(phrase);
    await page.locator(".vp-play").click();
    const welcome = page.locator(".voyage-prompt .vp-welcome");
    if (await welcome.isVisible().catch(() => false)) {
        await welcome.click().catch(() => {});
    }
    await page.locator(".sea.scattered").waitFor({ state: "attached", timeout: 5000 });
};

test("following the Log Pose through Fog of War reveals the target island, clears fog, and persists across reloads", async () => {
    const { page, frames, errors, close } = await open("/");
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

    for (let i = 0; i < 120; i++) {
        await frames(5);
        const found = await island(page, firstTarget).evaluate((el) => !el.classList.contains("uncharted"));
        if (found) break;
    }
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
    const { page, frames, errors, close } = await open("/", { reducedMotion: "reduce" });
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
    const { page, frames, errors, close } = await open("/", { intro: true });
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
    const { page, frames, errors, close } = await open("/");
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

test("finding the final island in a normal run collapses the list with a Laugh Tale hint, and New sea replays", async () => {
    const { page, frames, errors, close } = await open("/");
    await page.evaluate((names) => {
        localStorage.setItem("voyage-mode", "on");
        localStorage.setItem("revealed-islands", JSON.stringify(names));
    }, ISLANDS.slice(0, -1));
    await page.reload();
    await page.locator(".ship.ready").waitFor();
    await frames(4);

    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), true);
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("collapsed")), false);

    const lastTarget = await page.locator(".log-pose").getAttribute("data-target");
    assert.equal(lastTarget, "Bloodpress");

    const spot = await page.evaluate((name) => {
        const sea = document.querySelector(".sea").getBoundingClientRect();
        const el = document.querySelector(`.island[data-name="${name}"] a`).getBoundingClientRect();
        return { x: el.left + el.width / 2 - sea.left, y: el.top + el.height / 2 - sea.top };
    }, lastTarget);
    await page.evaluate(({ x, y }) => {
        const sea = document.querySelector(".sea");
        const box = sea.getBoundingClientRect();
        sea.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: box.left + x, clientY: box.top + y }));
    }, spot);

    for (let i = 0; i < 160; i++) {
        await frames(5);
        if (await page.evaluate(() => document.querySelector(".sea").classList.contains("collapsed"))) break;
        if (await page.locator(".log-close:visible").count()) await page.locator(".log-close:visible").click();
    }

    const done = await page.evaluate(() => ({
        collapsed: document.querySelector(".sea").classList.contains("collapsed"),
        scattered: document.querySelector(".sea").classList.contains("scattered"),
        rewardHidden: document.querySelector(".reward-card").hidden,
        king: document.querySelector(".sea").classList.contains("king"),
        help: document.querySelector(".sea-help").textContent,
        listHeight: document.querySelector(".islands").getBoundingClientRect().height,
    }));
    assert.equal(done.collapsed, true, "collapsed into project list after final island");
    assert.equal(done.scattered, false);
    assert.equal(done.rewardHidden, true, "normal run does not show the secret bounty card");
    assert.equal(done.king, false);
    assert.match(done.help, /secret word.*Laugh Tale/i);
    assert.ok(done.listHeight < 1100, `collapsed list is compact (${Math.round(done.listHeight)}px)`);

    // Clicking New sea un-collapses back into the randomized Explore mini-game.
    await page.locator(".hud-shuffle").click();
    await frames(4);
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("collapsed")), false);
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), true);
    assert.equal(await page.locator(".island.uncharted").count(), 7);
    assert.deepEqual(errors, []);
    await close();
});

test("completing a secret Easter Egg run awards the Laugh Tale bounty reward and permanent Pirate King crest", async () => {
    const { page, frames, errors, close } = await open("/");
    for (const key of ["o", "n", "e", "p", "i", "e", "c", "e"]) await page.keyboard.press(key);
    await frames(2);
    assert.equal(await page.locator(".voyage-hud").getAttribute("data-secret"), "true");

    // Pre-reveal 7 of 8 islands while keeping the active secret run across reload.
    await page.evaluate((names) => {
        localStorage.setItem("revealed-islands", JSON.stringify(names));
    }, ISLANDS.slice(0, -1));
    await page.reload();
    await page.locator(".ship.ready").waitFor();
    await frames(4);
    assert.equal(await page.locator(".voyage-hud").getAttribute("data-secret"), "true");

    const spot = await page.evaluate(() => {
        const sea = document.querySelector(".sea").getBoundingClientRect();
        const el = document.querySelector('.island[data-name="Bloodpress"] a').getBoundingClientRect();
        return { x: el.left + el.width / 2 - sea.left, y: el.top + el.height / 2 - sea.top };
    });
    await page.evaluate(({ x, y }) => {
        const sea = document.querySelector(".sea");
        const box = sea.getBoundingClientRect();
        sea.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: box.left + x, clientY: box.top + y }));
    }, spot);

    for (let i = 0; i < 160; i++) {
        await frames(5);
        if (await page.evaluate(() => document.querySelector(".sea").classList.contains("collapsed"))) break;
        if (await page.locator(".log-close:visible").count()) await page.locator(".log-close:visible").click();
    }

    const reward = await page.evaluate(() => ({
        visible: !document.querySelector(".reward-card").hidden,
        bounty: document.querySelector(".reward-bounty").textContent,
        king: document.querySelector(".sea").classList.contains("king"),
        saved: localStorage.getItem("grandline-reward"),
        secretCleared: localStorage.getItem("voyage-secret"),
    }));
    assert.equal(reward.visible, true, "Laugh Tale reward card shown");
    assert.match(reward.bounty, /฿\s[\d,]+/, `bounty formatted (${reward.bounty})`);
    assert.equal(reward.king, true, "Pirate King crest unlocked");
    assert.equal(reward.saved, "1");
    assert.equal(reward.secretCleared, null);

    await page.locator(".reward-close").click();
    assert.equal(await page.locator(".reward-card").isVisible(), false);

    // Pirate King crest persists after reload.
    await page.reload();
    await page.locator(".ship.ready").waitFor({ state: "attached" });
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("king")), true);
    assert.deepEqual(errors, []);
    await close();
});

test("normal completion opens the leaderboard, saves locally, ranks runs, and supports sorting", async () => {
    const { page, frames, errors, close } = await open("/");
    await page.evaluate((names) => {
        localStorage.setItem("voyage-mode", "on");
        localStorage.setItem("revealed-islands", JSON.stringify(names));
        localStorage.setItem("voyage-elapsed-ms", "15000");
        localStorage.setItem("voyage-distance-px", "5400");
    }, ISLANDS.slice(0, -1));
    await page.reload();
    await page.locator(".ship.ready").waitFor();
    await frames(4);

    const sailToLast = async () => {
        const spot = await page.evaluate(() => {
            const sea = document.querySelector(".sea").getBoundingClientRect();
            const el = document.querySelector('.island[data-name="Bloodpress"] a').getBoundingClientRect();
            return { x: el.left + el.width / 2 - sea.left, y: el.top + el.height / 2 - sea.top };
        });
        await page.evaluate(({ x, y }) => {
            const sea = document.querySelector(".sea");
            const box = sea.getBoundingClientRect();
            sea.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: box.left + x, clientY: box.top + y }));
        }, spot);
        for (let i = 0; i < 160; i++) {
            await frames(5);
            if (await page.evaluate(() => document.querySelector(".sea").classList.contains("collapsed"))) break;
            if (await page.locator(".log-close:visible").count()) await page.locator(".log-close:visible").click();
        }
    };

    await sailToLast();
    await page.locator(".leaderboard-card").waitFor({ state: "visible" });
    assert.equal(await page.locator(".sea-scores-btn").isVisible(), true, "Scores button unlocks after clearing the first Easter game");
    assert.equal(await page.evaluate(() => localStorage.getItem("voyage-first-cleared")), "1");
    assert.equal(await page.locator(".lb-submit").isVisible(), true);
    assert.match(await page.locator(".lb-run-dist").textContent(), /km$/);
    assert.match(await page.locator(".lb-run-time").textContent(), /\d+:\d{2}/);

    await page.locator(".lb-name").fill("Nami");
    await page.locator(".lb-post").click();
    await page.locator(".lb-posted").waitFor({ state: "visible" });
    assert.match(await page.locator(".lb-posted").textContent(), /#1/);
    assert.equal(await page.locator(".lb-mode").textContent(), "Local board");
    assert.equal(await page.locator(".lb-row").count(), 1);

    // Reload with a slower but shorter second run so Fastest and Shortest reorder entries differently.
    await page.evaluate((names) => {
        localStorage.setItem("revealed-islands", JSON.stringify(names));
        localStorage.setItem("voyage-elapsed-ms", "95000");
        localStorage.setItem("voyage-distance-px", "1400");
    }, ISLANDS.slice(0, -1));
    await page.reload();
    await page.locator(".ship.ready").waitFor();
    await frames(4);
    await sailToLast();
    await page.locator(".lb-submit").waitFor({ state: "visible" });
    await page.locator(".lb-name").fill("Brook");
    await page.locator(".lb-post").click();
    await page.locator(".lb-posted").waitFor({ state: "visible" });

    assert.deepEqual(await page.locator(".lb-col-name").allInnerTexts(), ["Nami", "Brook"]);
    await page.locator('.lb-sort[data-sort="distance"]').click();
    assert.deepEqual(await page.locator(".lb-col-name").allInnerTexts(), ["Brook", "Nami"]);
    await page.locator('.lb-sort[data-sort="time"]').click();
    assert.deepEqual(await page.locator(".lb-col-name").allInnerTexts(), ["Nami", "Brook"]);
    await page.locator('.lb-sort[data-sort="score"]').click();
    assert.deepEqual(await page.locator(".lb-col-name").allInnerTexts(), ["Nami", "Brook"]);
    assert.equal(await page.locator(".lb-row.mine .lb-col-name").textContent(), "Brook");

    // Persistence check after reload (view-only mode).
    await page.reload();
    await page.locator(".ship.ready").waitFor({ state: "attached" });
    await page.locator(".leaderboard-card").waitFor({ state: "visible" });
    assert.equal(await page.locator(".lb-submit").isVisible(), false);
    assert.equal(await page.locator(".lb-row").count(), 2);
    assert.deepEqual(errors, []);
    await close();
});

test("every randomized sea keeps the exact same 6000 px Log Pose tour distance with no overlaps", async () => {
    const { page, frames, errors, close } = await open("/", { reducedMotion: "reduce" });
    await startMiniGame(page);
    await frames(2);

    const tourDistances = [];
    for (let run = 0; run < 4; run++) {
        if (run > 0) {
            await page.locator(".hud-shuffle").click();
            await frames(2);
        }
        const check = await page.evaluate(() => {
            const islandsEl = document.querySelector(".islands");
            const order = (islandsEl.dataset.huntOrder ?? "").split(",").filter(Boolean);
            const names = ["Synapse", ...order];
            const rects = new Map();
            for (const el of islandsEl.querySelectorAll(".island")) {
                const r = el.querySelector("a").getBoundingClientRect();
                rects.set(el.dataset.name, {
                    left: r.left,
                    top: r.top,
                    right: r.right,
                    bottom: r.bottom,
                    cx: r.left + r.width / 2,
                    cy: r.top + r.height / 2,
                });
            }
            let domTour = 0;
            for (let i = 0; i < names.length - 1; i++) {
                const a = rects.get(names[i]);
                const b = rects.get(names[i + 1]);
                domTour += Math.hypot(b.cx - a.cx, b.cy - a.cy);
            }
            const list = [...rects.values()];
            let overlaps = 0;
            let minCenterDist = Infinity;
            for (let i = 0; i < list.length; i++) {
                for (let j = i + 1; j < list.length; j++) {
                    const a = list[i];
                    const b = list[j];
                    if (a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top) overlaps++;
                    minCenterDist = Math.min(minCenterDist, Math.hypot(a.cx - b.cx, a.cy - b.cy));
                }
            }
            return {
                seed: localStorage.getItem("voyage-seed"),
                reported: Number(islandsEl.dataset.tourDistance),
                domTour: Math.round(domTour),
                overlaps,
                minCenterDist: Math.round(minCenterDist),
            };
        });
        assert.equal(check.overlaps, 0, `seed ${check.seed}: zero overlaps`);
        assert.ok(check.minCenterDist >= 420, `seed ${check.seed}: minCenterDist ${check.minCenterDist} >= 420`);
        assert.ok(Math.abs(check.domTour - 6000) <= 4, `seed ${check.seed}: domTour ${check.domTour} ~= 6000`);
        tourDistances.push(check.domTour);
    }
    assert.deepEqual(errors, []);
    await close();
});

test("declining the mini-game prompt opens the scoreboard without changing the view or starting Explore mode", async () => {
    const { page, frames, errors, close } = await open("/", { reducedMotion: "reduce" });
    assert.equal(await page.locator(".sea-scores-btn").isVisible(), false);
    assert.equal(await page.locator(".voyage-prompt").isVisible(), false);
    assert.equal(await page.locator(".voyage-hud").isVisible(), false);

    await page.locator(".sea-emblem").click();
    await page.locator(".voyage-prompt").waitFor({ state: "visible" });
    assert.equal(await page.locator(".sea-scores-btn").isVisible(), false, "Scores stays hidden before first Easter game is cleared");
    assert.equal(await page.locator(".voyage-hud").isVisible(), false);
    await frames(280);
    await page.locator(".voyage-prompt .vp-clue").waitFor({ state: "visible", timeout: 4000 });
    assert.equal(await page.locator(".vp-decline").isVisible(), false, "View scores stays hidden before first Easter game is cleared");

    // Once the player has finished their first Easter game, Scores and View scores become available.
    await page.evaluate(() => localStorage.setItem("voyage-first-cleared", "1"));
    await page.reload();
    await page.locator(".ship.ready").waitFor({ state: "attached" });
    assert.equal(await page.locator(".sea-scores-btn").isVisible(), true);

    await page.locator(".sea-emblem").click();
    await page.locator(".voyage-prompt").waitFor({ state: "visible" });
    assert.equal(await page.locator(".voyage-hud").isVisible(), false);

    await frames(280);
    await page.locator(".vp-decline").waitFor({ state: "visible", timeout: 4000 });
    await page.locator(".vp-decline").click();
    await frames(2);
    assert.equal(await page.locator(".voyage-prompt").isVisible(), false);
    assert.equal(await page.locator(".voyage-hud").isVisible(), false);
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), false);
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("collapsed")), false, "Log Pose decline leaves island view unchanged");
    assert.equal(await page.locator(".leaderboard-card").isVisible(), true);
    assert.equal(await page.locator(".lb-submit").isVisible(), false);

    // Scores button toggles leaderboard closed and open.
    await page.locator(".sea-scores-btn").click();
    assert.equal(await page.locator(".leaderboard-card").isVisible(), false);
    await page.locator(".sea-scores-btn").click();
    assert.equal(await page.locator(".leaderboard-card").isVisible(), true);

    assert.deepEqual(errors, []);
    await close();
});

test("Islands / List toggle switches between classic map and project list, persists across reloads, and keeps Log Pose for the mini-game", async () => {
    const { page, frames, errors, close } = await open("/", { reducedMotion: "reduce" });
    const islandsBtn = page.locator('.sea-view-btn[data-view="islands"]');
    const listBtn = page.locator('.sea-view-btn[data-view="list"]');

    assert.equal(await islandsBtn.getAttribute("aria-pressed"), "true");
    assert.equal(await listBtn.getAttribute("aria-pressed"), "false");
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("collapsed")), false);

    // Toggle to List view: calm project list without opening leaderboard or starting the mini-game.
    await listBtn.click();
    await frames(2);
    assert.equal(await listBtn.getAttribute("aria-pressed"), "true");
    assert.equal(await islandsBtn.getAttribute("aria-pressed"), "false");
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("collapsed")), true);
    assert.equal(await page.locator(".leaderboard-card").isVisible(), false);
    assert.equal(await page.locator(".voyage-hud").isVisible(), false);

    // Inline row log opens in List view.
    await island(page, "Ohara").locator("> a").click();
    assert.equal(await page.locator("#log-ohara").isVisible(), true);

    // Persists List view across reloads.
    await page.reload();
    await page.locator(".ship.ready").waitFor({ state: "attached" });
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("collapsed")), true);
    assert.equal(await listBtn.getAttribute("aria-pressed"), "true");

    // Toggle back to Islands view.
    await islandsBtn.click();
    await frames(2);
    assert.equal(await islandsBtn.getAttribute("aria-pressed"), "true");
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("collapsed")), false);
    assert.equal(await page.locator(".leaderboard-card").isVisible(), false);

    // Starting the mini-game via Log Pose works, and clicking List cleanly exits back to List view.
    await startMiniGame(page, "valar morghulis");
    await frames(2);
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), true);
    assert.equal(await page.locator(".voyage-hud").isVisible(), true);

    await listBtn.click();
    await frames(2);
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), false);
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("collapsed")), true);
    assert.equal(await page.locator(".voyage-hud").isVisible(), false);
    assert.equal(await listBtn.getAttribute("aria-pressed"), "true");
    assert.deepEqual(errors, []);
    await close();
});

test("secret run submits to the global leaderboard API with a silent Straw Hat score mark", async () => {
    const { page, frames, errors, close } = await open("/");
    const serverEntries = [];
    let issuedToken = "";
    let receivedToken = "";
    await page.route("**/api/leaderboard/start", async (route) => {
        const body = route.request().postDataJSON();
        assert.equal(body?.secret, undefined, "client must not send plaintext secret flag");
        issuedToken = body?.code === "o|n|e|p|i|e|c|e" ? "signed-secret-tok.abc" : "signed-normal-tok.abc";
        return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, token: issuedToken }),
        });
    });
    await page.route("**/api/leaderboard", async (route) => {
        if (route.request().method() === "GET") {
            return route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({ ok: true, mode: "global", entries: serverEntries }),
            });
        }
        const body = route.request().postDataJSON();
        receivedToken = body.token;
        const entry = {
            id: "srv-1",
            name: body.name,
            timeMs: body.timeMs,
            distancePx: body.distancePx,
            distanceKm: Number((body.distancePx / 100).toFixed(1)),
            score: 4_200_000_000,
            secret: body.token === "signed-secret-tok.abc",
            createdAt: Date.now(),
        };
        serverEntries.push(entry);
        return route.fulfill({
            status: 201,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, mode: "global", entry, rank: 1, entries: serverEntries }),
        });
    });

    for (const key of ["o", "n", "e", "p", "i", "e", "c", "e"]) await page.keyboard.press(key);
    await frames(4);
    assert.equal(issuedToken, "signed-secret-tok.abc", "secret voyage requests a signed token on start");
    for (let i = 0; i < 40; i++) {
        if ((await page.evaluate(() => localStorage.getItem("voyage-token"))) === "signed-secret-tok.abc") break;
        await page.waitForTimeout(25);
    }
    await page.evaluate((names) => {
        localStorage.setItem("revealed-islands", JSON.stringify(names));
        localStorage.setItem("voyage-elapsed-ms", "12000");
        localStorage.setItem("voyage-distance-px", "6000");
    }, ISLANDS.slice(0, -1));
    await page.reload();
    await page.locator(".ship.ready").waitFor();
    await frames(4);

    const spot = await page.evaluate(() => {
        const sea = document.querySelector(".sea").getBoundingClientRect();
        const el = document.querySelector('.island[data-name="Bloodpress"] a').getBoundingClientRect();
        return { x: el.left + el.width / 2 - sea.left, y: el.top + el.height / 2 - sea.top };
    });
    await page.evaluate(({ x, y }) => {
        const sea = document.querySelector(".sea");
        const box = sea.getBoundingClientRect();
        sea.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: box.left + x, clientY: box.top + y }));
    }, spot);
    for (let i = 0; i < 160; i++) {
        await frames(5);
        if (await page.evaluate(() => document.querySelector(".sea").classList.contains("collapsed"))) break;
        if (await page.locator(".log-close:visible").count()) await page.locator(".log-close:visible").click();
    }

    await page.locator(".leaderboard-card").waitFor({ state: "visible" });
    assert.equal(await page.locator(".lb-run-score.secret .lb-strawhat").count(), 1, "silent Straw Hat shown beside secret run score preview");
    await page.locator(".lb-name").fill("Gol D. Roger");
    await page.locator(".lb-post").click();
    await page.locator(".lb-posted").waitFor({ state: "visible" });

    assert.equal(receivedToken, "signed-secret-tok.abc", "submit includes the signed run token");
    assert.equal(await page.locator(".lb-mode").textContent(), "Global board");
    const hatCheck = await page.evaluate(() => {
        const hat = document.querySelector(".lb-row.secret .lb-col-score .lb-strawhat");
        return {
            exists: Boolean(hat),
            hasTitle: hat?.hasAttribute("title") ?? false,
            hasAriaLabel: hat?.hasAttribute("aria-label") ?? false,
            secretTextMatches: !/secret|easter|pirate king/i.test(document.querySelector(".lb-row.secret")?.textContent ?? ""),
        };
    });
    assert.equal(hatCheck.exists, true, "Straw Hat SVG rendered next to Easter Egg score");
    assert.equal(hatCheck.hasTitle, false, "no title tooltip explaining the Straw Hat");
    assert.equal(hatCheck.hasAriaLabel, false, "no aria-label explaining the Straw Hat");
    assert.equal(hatCheck.secretTextMatches, true, "no explanatory text on the secret row");
    assert.equal(serverEntries.length, 1);
    assert.equal(serverEntries[0].secret, true);
    const hasPlaintextCode = await page.evaluate(async () => {
        const script = document.querySelector('script[src*="island-map"]');
        if (!script) return false;
        const text = await (await fetch(script.src)).text();
        return /onepiece|setsail|konami|"grandline"|\["g",\s*"r",\s*"a"/i.test(text);
    });
    assert.equal(hasPlaintextCode, false, "no plaintext secret words shipped in client JS bundle");
    assert.deepEqual(errors, []);
    await close();
});

test("finishing all 8 islands under 30s summons the blue whale to the hidden 9th island Laugh Tale and reveals the D1 fact", async () => {
    const { page, frames, errors, close } = await open("/");
    let factRequested = false;
    await page.route("**/api/leaderboard/start", async (route) =>
        route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, token: "fast-run-tok.sig" }),
        }),
    );
    await page.route("**/api/rewards/laugh-tale", async (route) => {
        factRequested = true;
        return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
                ok: true,
                fact: { id: 1, title: "Grand Line Lore", body: "I wrote a custom Bloodpress theme for this blog." },
            }),
        });
    });

    await startMiniGame(page);
    await frames(4);

    await page.evaluate((names) => {
        localStorage.setItem("revealed-islands", JSON.stringify(names));
        localStorage.setItem("voyage-elapsed-ms", "12000");
        localStorage.setItem("voyage-distance-px", "5500");
    }, ISLANDS.slice(0, -1));
    await page.reload();
    await page.locator(".ship.ready").waitFor();
    await frames(4);

    const spot = await page.evaluate(() => {
        const sea = document.querySelector(".sea").getBoundingClientRect();
        const el = document.querySelector('.island[data-name="Bloodpress"] a').getBoundingClientRect();
        return { x: el.left + el.width / 2 - sea.left, y: el.top + el.height / 2 - sea.top };
    });
    await page.evaluate(({ x, y }) => {
        const sea = document.querySelector(".sea");
        const box = sea.getBoundingClientRect();
        sea.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: box.left + x, clientY: box.top + y }));
    }, spot);

    let sawWhale = false;
    for (let i = 0; i < 160; i++) {
        await frames(5);
        if (await page.locator(".sea-whale:visible").count()) sawWhale = true;
        if (await page.locator("#log-laugh-tale:visible").count()) break;
    }

    assert.equal(sawWhale, true, "blue whale surfaced to escort the ship");
    assert.equal(factRequested, true, "requested private D1 fact from /api/rewards/laugh-tale");
    assert.equal(await page.locator("#log-laugh-tale").isVisible(), true);
    assert.equal(await page.locator(".lt-fact-title").textContent(), "Grand Line Lore");
    assert.equal(await page.locator(".lt-fact-body").textContent(), "I wrote a custom Bloodpress theme for this blog.");

    await page.locator("#log-laugh-tale .lt-continue").click();
    await frames(4);
    const listInfo = await page.evaluate(() => {
        const names = [...document.querySelectorAll(".island")].map((el) => el.dataset.name);
        return {
            collapsed: document.querySelector(".sea").classList.contains("collapsed"),
            names,
            lbVisible: !document.querySelector(".leaderboard-card").hidden,
        };
    });
    assert.equal(listInfo.collapsed, true);
    assert.equal(listInfo.names.length, 9, "hidden 9th island stays in the collapsed list");
    assert.equal(listInfo.names.at(-1), "Laugh Tale");
    assert.equal(listInfo.lbVisible, true);
    assert.deepEqual(errors, []);
    await close();
});

test("fresh normal Explore run resets Classic discoveries", async () => {
    const { page, frames, errors, close } = await open("/", { reducedMotion: "reduce" });
    await island(page, "Ohara").locator("> a").click();
    await island(page, "Punk Records").locator("> a").click();
    const classicExplored = await page.evaluate(() => JSON.parse(localStorage.getItem("explored-islands") ?? "[]"));
    assert.ok(classicExplored.includes("Ohara") && classicExplored.includes("Punk Records"));

    await startMiniGame(page);
    await frames(2);

    const state = await page.evaluate(() => ({
        uncharted: document.querySelectorAll(".island.uncharted").length,
        synapseUncharted: document.querySelector('.island[data-name="Synapse"]').classList.contains("uncharted"),
        explored: localStorage.getItem("explored-islands"),
        revealed: localStorage.getItem("revealed-islands"),
    }));
    assert.equal(state.uncharted, 7, "all islands except Synapse are reset when entering Explore mode");
    assert.equal(state.synapseUncharted, false, "Synapse starts visible");
    assert.equal(state.explored, null);
    assert.equal(state.revealed, null);
    assert.deepEqual(errors, []);
    await close();
});

test("reload after completing a run restores the unsubmitted score form", async () => {
    const { page, frames, errors, close } = await open("/", { reducedMotion: "reduce" });
    await page.evaluate((names) => {
        localStorage.setItem("voyage-mode", "on");
        localStorage.setItem("revealed-islands", JSON.stringify(names));
        localStorage.setItem("voyage-elapsed-ms", "35000");
        localStorage.setItem("voyage-distance-px", "5800");
    }, ISLANDS.slice(0, -1));
    await page.reload();
    await page.locator(".ship.ready").waitFor();
    await frames(2);

    const spot = await page.evaluate(() => {
        const sea = document.querySelector(".sea").getBoundingClientRect();
        const el = document.querySelector('.island[data-name="Bloodpress"] a').getBoundingClientRect();
        return { x: el.left + el.width / 2 - sea.left, y: el.top + el.height / 2 - sea.top };
    });
    await page.evaluate(({ x, y }) => {
        const sea = document.querySelector(".sea");
        const box = sea.getBoundingClientRect();
        sea.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: box.left + x, clientY: box.top + y }));
    }, spot);
    await frames(2);
    await page.locator(".leaderboard-card").waitFor({ state: "visible" });
    assert.equal(await page.locator(".lb-submit").isVisible(), true);
    const beforeScore = await page.locator(".lb-run-score").textContent();

    await page.reload();
    await page.locator(".ship.ready").waitFor({ state: "attached" });
    await page.locator(".leaderboard-card").waitFor({ state: "visible" });
    assert.equal(await page.locator(".lb-submit").isVisible(), true, "submission form restored after reload");
    assert.equal(await page.locator(".lb-run-score").textContent(), beforeScore);
    assert.deepEqual(errors, []);
    await close();
});

test("failed start token request falls back to the local leaderboard on submit", async () => {
    const { page, frames, errors, close } = await open("/", { reducedMotion: "reduce" });
    let postAttempted = false;
    await page.route("**/api/leaderboard/start", (route) => route.abort("failed"));
    await page.route("**/api/leaderboard", async (route) => {
        if (route.request().method() === "GET") {
            return route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({ ok: true, mode: "global", entries: [] }),
            });
        }
        postAttempted = true;
        return route.fulfill({
            status: 401,
            contentType: "application/json",
            body: JSON.stringify({ ok: false, error: "Invalid or missing voyage token" }),
        });
    });

    await startMiniGame(page);
    await frames(2);
    assert.equal(await page.evaluate(() => localStorage.getItem("voyage-token")), null);

    await page.addInitScript((names) => {
        if (sessionStorage.getItem("test-seeded") === "1") return;
        sessionStorage.setItem("test-seeded", "1");
        localStorage.setItem("revealed-islands", JSON.stringify(names));
        localStorage.setItem("voyage-elapsed-ms", "35000");
        localStorage.setItem("voyage-distance-px", "6000");
    }, ISLANDS.slice(0, -1));
    await page.reload();
    await page.locator(".ship.ready").waitFor();
    await frames(2);

    const spot = await page.evaluate(() => {
        const sea = document.querySelector(".sea").getBoundingClientRect();
        const el = document.querySelector('.island[data-name="Bloodpress"] a').getBoundingClientRect();
        return { x: el.left + el.width / 2 - sea.left, y: el.top + el.height / 2 - sea.top };
    });
    await page.evaluate(({ x, y }) => {
        const sea = document.querySelector(".sea");
        const box = sea.getBoundingClientRect();
        sea.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: box.left + x, clientY: box.top + y }));
    }, spot);
    await frames(2);
    await page.locator(".lb-submit").waitFor({ state: "visible" });
    await page.locator(".lb-name").fill("Robin");
    await page.locator(".lb-post").click();
    await page.locator(".lb-posted").waitFor({ state: "visible" });

    assert.equal(postAttempted, false, "must skip unauthenticated POST when runToken is empty");
    assert.equal(await page.locator(".lb-mode").textContent(), "Local board");
    assert.equal(await page.locator(".lb-row").count(), 1);
    assert.deepEqual(errors, []);
    await close();
});

test("reduced-motion Log Pose hops discover nearby islands instantaneously", async () => {
    const { page, frames, errors, close } = await open("/", { reducedMotion: "reduce" });
    await startMiniGame(page);
    await frames(2);
    const target = await page.locator(".log-pose").getAttribute("data-target");
    assert.ok(target && target !== "Synapse");

    let discovered = false;
    for (let i = 0; i < 12; i++) {
        await page.locator(".log-pose").click();
        await frames(1);
        if (await island(page, target).evaluate((el) => !el.classList.contains("uncharted"))) {
            discovered = true;
            break;
        }
    }
    assert.equal(discovered, true, `reduced-motion Log Pose sailing discovered ${target}`);
    assert.deepEqual(errors, []);
    await close();
});

test("collapsed ship cannot be focused or steered and mobile collapsed rows keep artwork first", async () => {
    const { page, frames, errors, close } = await open("/", {
        reducedMotion: "reduce",
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
    });
    await page.evaluate((names) => {
        localStorage.setItem("voyage-mode", "on");
        localStorage.setItem("revealed-islands", JSON.stringify(names));
    }, ISLANDS);
    await page.reload();
    await page.locator(".ship.ready").waitFor({ state: "attached" });
    await frames(2);

    const check = await page.evaluate(() => {
        const ship = document.querySelector(".ship");
        const before = ship.style.translate;
        ship.focus();
        const focused = document.activeElement === ship;
        const vis = getComputedStyle(ship).visibility;
        const evenOrder = getComputedStyle(document.querySelector(".island:nth-child(even) .island-art")).order;
        return { before, focused, vis, evenOrder };
    });
    assert.equal(check.vis, "hidden", "collapsed ship is visibility: hidden");
    assert.equal(check.focused, false, "collapsed ship cannot receive focus");
    assert.equal(check.evenOrder, "0", "mobile collapsed even island artwork stays on the left");

    await page.keyboard.press("ArrowRight");
    await frames(3);
    assert.equal(await page.evaluate(() => document.querySelector(".ship").style.translate), check.before);
    assert.deepEqual(errors, []);
    await close();
});

test("winning the 1-in-1,000 Laugh Tale beer jackpot lets the player log a pint on Pintwise", async () => {
    const { page, frames, errors, close } = await open("/");
    let claimBody = null;
    await page.route("**/api/leaderboard/start", async (route) =>
        route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, token: "jackpot-tok.sig" }),
        }),
    );
    await page.route("**/api/rewards/laugh-tale", async (route) =>
        route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
                ok: true,
                fact: { id: 2, title: "Lucky Pour", body: "You caught the golden barrel." },
                pintJackpot: {
                    won: true,
                    claimed: false,
                    winnerName: null,
                    pintwiseId: null,
                    pintwiseUrl: "https://pintwise.pages.dev/",
                },
            }),
        }),
    );
    await page.route("**/api/rewards/pint-claim", async (route) => {
        claimBody = route.request().postDataJSON();
        return route.fulfill({
            status: 201,
            contentType: "application/json",
            body: JSON.stringify({
                ok: true,
                winnerName: claimBody.name,
                pintwiseId: "pw-42",
                pintwiseUrl: "https://pintwise.pages.dev/",
            }),
        });
    });

    await startMiniGame(page);
    await frames(4);
    for (let i = 0; i < 40; i++) {
        if ((await page.evaluate(() => localStorage.getItem("voyage-token"))) === "jackpot-tok.sig") break;
        await page.waitForTimeout(25);
    }

    await page.evaluate((names) => {
        localStorage.setItem("grandline-sailor", "Sanji");
        localStorage.setItem("revealed-islands", JSON.stringify(names));
        localStorage.setItem("voyage-elapsed-ms", "12000");
        localStorage.setItem("voyage-distance-px", "5500");
    }, ISLANDS.slice(0, -1));
    await page.reload();
    await page.locator(".ship.ready").waitFor();
    await frames(4);

    const spot = await page.evaluate(() => {
        const sea = document.querySelector(".sea").getBoundingClientRect();
        const el = document.querySelector('.island[data-name="Bloodpress"] a').getBoundingClientRect();
        return { x: el.left + el.width / 2 - sea.left, y: el.top + el.height / 2 - sea.top };
    });
    await page.evaluate(({ x, y }) => {
        const sea = document.querySelector(".sea");
        const box = sea.getBoundingClientRect();
        sea.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: box.left + x, clientY: box.top + y }));
    }, spot);

    for (let i = 0; i < 160; i++) {
        await frames(5);
        if (await page.locator("#log-laugh-tale:visible").count()) break;
    }

    assert.equal(await page.locator(".lt-pint").isVisible(), true, "beer jackpot banner shown");
    assert.equal(await page.locator(".lt-pint-name").inputValue(), "Sanji", "prefilled from grandline-sailor");

    await page.locator(".lt-pint-submit").click();
    await page.locator(".lt-pint-status:visible").waitFor();
    assert.deepEqual(claimBody, { token: "jackpot-tok.sig", name: "Sanji" });
    assert.equal(await page.locator(".lt-pint-form").isVisible(), false, "form hides after claiming");
    assert.match(await page.locator(".lt-pint-status").textContent(), /Logged on Pintwise! Vikas owes Sanji 1 pint/);
    const link = page.locator(".lt-pint-status a");
    assert.equal(await link.getAttribute("href"), "https://pintwise.pages.dev/");
    assert.equal(await link.textContent(), "View on Pintwise ↗");

    assert.deepEqual(errors, []);
    await close();
});

test("completed-run fallback persists voyage-first-cleared and prompt focus returns on close", async () => {
    const { page, errors, close } = await open("/", { reducedMotion: "reduce" });

    // Seed a completed run without voyage-first-cleared, reload so the fallback runs,
    // then clear voyage-completed-run (simulating new run / exit Explore) and reload again.
    await page.evaluate(() => {
        localStorage.setItem("voyage-mode", "on");
        localStorage.setItem(
            "voyage-completed-run",
            JSON.stringify({ timeMs: 60000, distancePx: 1200, score: 5000, secret: false, submitted: false })
        );
        localStorage.removeItem("voyage-first-cleared");
    });
    await page.reload();
    await page.locator(".ship.ready").waitFor({ state: "attached" });
    assert.equal(await page.evaluate(() => localStorage.getItem("voyage-first-cleared")), "1");
    assert.equal(await page.locator(".sea-scores-btn").isVisible(), true);

    await page.evaluate(() => {
        localStorage.setItem("voyage-mode", "off");
        localStorage.removeItem("voyage-completed-run");
    });
    await page.reload();
    await page.locator(".ship.ready").waitFor({ state: "attached" });
    assert.equal(await page.locator(".sea-scores-btn").isVisible(), true, "Scores remains unlocked after exiting Explore");

    // Focused .vp-close + Enter during the quote stage closes the prompt and restores focus to .sea-emblem.
    await page.locator(".sea-emblem").click();
    await page.locator(".voyage-prompt").waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("vp-card")), true, "opening prompt focuses card");
    await page.locator(".vp-close").focus();
    await page.keyboard.press("Enter");
    await page.locator(".voyage-prompt").waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("sea-emblem")), true, "closing prompt restores focus to emblem");

    // Escape also closes and restores focus to .sea-emblem; Tab traps focus inside the dialog during quote stage.
    await page.locator(".sea-emblem").click();
    await page.locator(".voyage-prompt").waitFor({ state: "visible" });
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("vp-close")), true);
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("vp-close")), true, "Tab wraps inside modal");
    await page.keyboard.press("Escape");
    await page.locator(".voyage-prompt").waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("sea-emblem")), true);

    assert.deepEqual(errors, []);
    await close();
});

test("mini-game popup scrolls cleanly on a very short 320x256 viewport", async () => {
    const { page, errors, close } = await open("/", {
        reducedMotion: "reduce",
        viewport: { width: 320, height: 256 },
    });
    await page.evaluate(() => localStorage.setItem("voyage-first-cleared", "1"));
    await page.reload();
    await page.locator(".ship.ready").waitFor({ state: "attached" });

    await page.locator(".sea-emblem").click();
    await page.locator(".voyage-prompt").waitFor({ state: "visible" });
    await page.locator(".voyage-prompt .vp-quote").click();
    await page.locator(".voyage-prompt .vp-clue").waitFor({ state: "visible" });

    const scrollCheck = await page.evaluate(() => {
        const overlay = document.querySelector(".voyage-prompt");
        const card = document.querySelector(".vp-card");
        const closeBtn = document.querySelector(".vp-close");
        const cs = getComputedStyle(overlay);
        overlay.scrollTop = 0;
        const topCardRect = card.getBoundingClientRect();
        const topCloseRect = closeBtn.getBoundingClientRect();
        const canScroll = overlay.scrollHeight > overlay.clientHeight;
        overlay.scrollTop = overlay.scrollHeight;
        const scrolledTop = overlay.scrollTop;
        const answerRect = document.querySelector(".vp-answer").getBoundingClientRect();
        const playRect = document.querySelector(".vp-play").getBoundingClientRect();
        const declineRect = document.querySelector(".vp-decline").getBoundingClientRect();
        return {
            overflowY: cs.overflowY,
            canScroll,
            scrolledTop,
            topCardVisible: topCardRect.top >= 0,
            topCloseVisible: topCloseRect.top >= 0,
            answerVisible: answerRect.top >= 0 && answerRect.bottom <= innerHeight,
            playVisible: playRect.top >= 0 && playRect.bottom <= innerHeight,
            declineVisible: declineRect.top >= 0 && declineRect.bottom <= innerHeight,
        };
    });

    assert.equal(scrollCheck.overflowY, "auto");
    assert.equal(scrollCheck.topCardVisible, true, "top of popup card is not clipped above scrollTop 0");
    assert.equal(scrollCheck.topCloseVisible, true, "close button is reachable at top of scroll");
    assert.equal(scrollCheck.canScroll, true, "clue stage overflows and scrolls at 320x256");
    assert.ok(scrollCheck.scrolledTop > 0, "overlay actually scrolls down");
    assert.equal(scrollCheck.answerVisible, true, "answer input reachable after scrolling");
    assert.equal(scrollCheck.playVisible, true, "Answer button reachable after scrolling");
    assert.equal(scrollCheck.declineVisible, true, "View scores button reachable after scrolling");

    await page.locator(".vp-answer").scrollIntoViewIfNeeded();
    await page.locator(".vp-answer").fill("valarmorghulis");
    await page.locator(".vp-play").scrollIntoViewIfNeeded();
    await page.locator(".vp-play").click();
    await page.locator(".voyage-prompt .vp-welcome").waitFor({ state: "visible" });

    assert.deepEqual(errors, []);
    await close();
});

test("Blood WebAssembly engine loads and drives the Thanos-snap dust disintegration", async () => {
    const { page, frames, errors, close } = await open("/", { reducedMotion: "no-preference", colorScheme: "dark", deviceScaleFactor: 2 });
    const deadline = Date.now() + 10_000;
    let wasmState = "";
    while (Date.now() < deadline) {
        wasmState = await page.evaluate(() => document.querySelector(".sea")?.dataset.wasm || "");
        if (wasmState === "blood") break;
        await delay(50);
    }
    assert.equal(wasmState, "blood", "Blood WebAssembly engine loaded");

    await page.locator(".sea-emblem").click();
    await page.locator(".voyage-prompt .vp-quote").waitFor({ state: "visible" });
    await frames(295);
    const snap = await page.evaluate(() => {
        const card = document.querySelector(".vp-card").getBoundingClientRect();
        const canvas = document.querySelector(".vp-dust");
        if (!canvas) return null;
        const ctx = canvas.getContext("2d");
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let lit = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i] > 20) lit++;
        return { engine: canvas.dataset.engine, lit, width: canvas.width, expectedWidth: Math.round(Math.ceil(card.width) * 2) };
    });
    assert.ok(snap, "dust canvas mounted during snap");
    assert.equal(snap.engine, "blood-wasm", "Thanos-snap uses compiled Blood WASM");
    assert.equal(snap.width, snap.expectedWidth, "Blood WASM dust canvas renders at 2x Retina DPR");
    assert.ok(snap.lit > 50, `Blood WASM rendered non-zero dust pixels (${snap.lit})`);

    // Interrupting a snap mid-animation tears down cleanly with no leaked dust canvas or errors.
    await page.keyboard.press("Escape");
    await page.locator(".voyage-prompt").waitFor({ state: "hidden" });
    assert.equal(await page.locator(".vp-dust").count(), 0, "interrupting snap removes dust canvas");

    // Re-open, run full snap into clue, answer, run welcome snap, and verify needle advances via WASM.
    await page.locator(".sea-emblem").click();
    await page.locator(".voyage-prompt .vp-quote").waitFor({ state: "visible" });
    await page.locator(".vp-quote").click();
    await page.locator(".voyage-prompt .vp-clue").waitFor({ state: "visible" });
    await page.locator(".vp-answer").fill("valarmorghulis");
    await page.locator(".vp-play").click();
    await page.locator(".voyage-prompt .vp-welcome").waitFor({ state: "visible" });
    await frames(440);
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), true);
    await frames(80);
    const pose = await page.evaluate(() => {
        const sea = document.querySelector(".sea").getBoundingClientRect();
        const poseEl = document.querySelector(".log-pose");
        const targetName = poseEl.dataset.target;
        const shipEl = document.querySelector(".ship").getBoundingClientRect();
        const targetEl = document.querySelector(`.island[data-name="${targetName}"] a`).getBoundingClientRect();
        const shipX = shipEl.left + shipEl.width / 2 - sea.left;
        const shipY = shipEl.top + shipEl.height / 2 - sea.top;
        const targetX = targetEl.left + targetEl.width / 2 - sea.left;
        const targetY = targetEl.top + targetEl.height / 2 - sea.top;
        const expected = (((Math.atan2(targetY - shipY, targetX - shipX) * 180) / Math.PI + 90) % 360 + 360) % 360;
        const rawAngle = poseEl.getAttribute("data-angle");
        const angle = Number(rawAngle);
        const transform = document.querySelector(".pose-needle")?.getAttribute("transform") || "";
        const angularDiff = Math.abs(((angle - expected + 540) % 360) - 180);
        return { rawAngle, angle, expected, angularDiff, transform, targetName };
    });
    assert.ok(pose.targetName && pose.targetName !== "Synapse", "Log Pose targets an uncharted island");
    assert.ok(pose.rawAngle !== null && pose.rawAngle !== "" && Number.isFinite(pose.angle), "Log Pose angle is finite");
    assert.ok(pose.transform.startsWith("rotate("), "Log Pose needle transform updated via Blood WASM");
    assert.ok(
        pose.angularDiff < 15,
        `Log Pose needle converged toward ${pose.targetName} (got ${pose.angle}°, expected ${pose.expected.toFixed(1)}°)`
    );
    assert.deepEqual(errors, []);
    await close();
});
