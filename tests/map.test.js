import assert from "node:assert/strict";
import { availableParallelism } from "node:os";
import { after, before, describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { open, start, stop } from "./browser.js";
import { ISLANDS, island, startMiniGame, startSecretGame } from "./map-helpers.js";

describe("map", { concurrency: Math.min(4, availableParallelism()) }, () => {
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

test("the ship sails past the islands one by one", async () => {
    const { page, close } = await open();
    await island(page, "Bloodpress").locator("> a").evaluate((link) => link.click());
    const passed = await page.evaluate(() => {
        const seen = [];
        for (let i = 0; i < 120 && !document.querySelector(".log:not([hidden])"); i++) {
            window.frames60(5);
            const name = document.querySelector(".island.passing")?.dataset.name;
            if (name && name !== seen.at(-1)) seen.push(name);
        }
        return seen;
    });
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

    await page.evaluate(() => {
        for (let i = 0; i < 160; i++) {
            window.frames60(5);
            if (document.querySelector(".sea").classList.contains("collapsed")) break;
            const closeBtn = [...document.querySelectorAll(".log-close")].find((el) => el.offsetParent !== null);
            if (closeBtn) closeBtn.click();
        }
    });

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

test("completing a secret Easter Egg run awards the Pirate King crest and shows the secret popup before starting", async () => {
    const { page, frames, errors, close } = await open("/");
    for (const key of ["o", "n", "e", "p", "i", "e", "c", "e"]) await page.keyboard.press(key);
    await frames(2);
    const secretPrompt = page.locator(".voyage-prompt.secret");
    await secretPrompt.waitFor({ state: "visible" });
    assert.equal(await secretPrompt.getAttribute("data-stage"), "secret");
    const popupText = await secretPrompt.locator(".vp-welcome").textContent();
    assert.match(popupText, /good for you/i);
    assert.match(popupText, /more seriously/i);
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), false, "run waits for popup dismissal");
    await secretPrompt.locator(".vp-welcome").click();
    await page.locator(".sea.scattered").waitFor({ state: "attached" });
    await frames(2);
    assert.equal(await page.locator(".voyage-hud").getAttribute("data-secret"), "true");

    // Pre-reveal 7 of 8 islands with elapsed time > 30s (applied via init script so pagehide doesn't overwrite it).
    await page.addInitScript((names) => {
        if (sessionStorage.getItem("test-slow-secret") === "1") return;
        sessionStorage.setItem("test-slow-secret", "1");
        localStorage.setItem("revealed-islands", JSON.stringify(names));
        localStorage.setItem("voyage-elapsed-ms", "35000");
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

    await page.evaluate(() => {
        for (let i = 0; i < 160; i++) {
            window.frames60(5);
            if (document.querySelector(".sea").classList.contains("collapsed")) break;
            const closeBtn = [...document.querySelectorAll(".log-close")].find((el) => el.offsetParent !== null);
            if (closeBtn) closeBtn.click();
        }
    });

    const reward = await page.evaluate(() => ({
        visible: !document.querySelector(".reward-card").hidden,
        eyebrow: document.querySelector(".reward-eyebrow").textContent,
        bounty: document.querySelector(".reward-bounty").textContent,
        king: document.querySelector(".sea").classList.contains("king"),
        saved: localStorage.getItem("grandline-reward"),
        secretCleared: localStorage.getItem("voyage-secret"),
        laughTaleCount: document.querySelectorAll(".island.laugh-tale").length,
    }));
    assert.equal(reward.visible, true, "Secret voyage reward card shown");
    assert.equal(reward.eyebrow, "Secret Voyage Complete", "slow secret run does not claim Laugh Tale");
    assert.equal(reward.laughTaleCount, 0, "slow secret run does not mount Laugh Tale");
    assert.match(reward.bounty, /฿\s[\d,]+/, `bounty formatted (${reward.bounty})`);
    assert.equal(reward.king, true, "Pirate King crest unlocked");
    assert.equal(reward.saved, "1");
    assert.equal(reward.secretCleared, null);

    await page.locator(".reward-close").click();
    assert.equal(await page.locator(".reward-card").isVisible(), false);

    // A riddle-free secret completion also unlocks direct Explore after leaving Explore mode.
    assert.equal(await page.evaluate(() => localStorage.getItem("voyage-unlocked")), "1");
    await page.locator('.sea-view-btn[data-view="list"]').click();
    await frames(2);
    assert.equal(await page.locator(".sea-emblem").isVisible(), false, "emblem stays hidden after secret completion");
    assert.equal(await page.locator('.sea-view-btn[data-view="explore"]').isVisible(), true, "Explore tab stays available");

    // Pirate King crest persists after reload.
    await page.reload();
    await page.locator(".ship.ready").waitFor({ state: "attached" });
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("king")), true);
    assert.deepEqual(errors, []);
    await close();
});

const SECRET_KEYS_CODE = "o|n|e|p|i|e|c|e";

async function completeLastIslandFast(page) {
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
}

test("Sail again restarts a secret run with the verified code and can finish at Laugh Tale", async () => {
    const { page, frames, errors, close } = await open("/");
    const startBodies = [];
    let tokenNo = 0;
    await page.route("**/api/leaderboard/start", async (route) => {
        const body = route.request().postDataJSON();
        startBodies.push(body);
        tokenNo++;
        const secret = body?.code === SECRET_KEYS_CODE;
        return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, token: `${secret ? "secret" : "normal"}-restart-tok-${tokenNo}.sig` }),
        });
    });
    let laughTaleBody = null;
    await page.route("**/api/rewards/laugh-tale", async (route) => {
        laughTaleBody = route.request().postDataJSON();
        return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
                ok: true,
                fact: { id: 1, title: "Restart", body: "Secret again." },
                pintJackpot: { won: false },
            }),
        });
    });

    await startSecretGame(page);
    await frames(4);
    for (let i = 0; i < 40; i++) {
        if (startBodies.length >= 1) break;
        await page.waitForTimeout(25);
    }
    assert.equal(startBodies[0]?.code, SECRET_KEYS_CODE);
    const firstToken = await page.evaluate(() => localStorage.getItem("voyage-token"));
    assert.equal(firstToken, "secret-restart-tok-1.sig");

    await page.addInitScript((names) => {
        if (sessionStorage.getItem("test-slow-secret-restart") === "1") return;
        sessionStorage.setItem("test-slow-secret-restart", "1");
        localStorage.setItem("revealed-islands", JSON.stringify(names));
        localStorage.setItem("voyage-elapsed-ms", "35000");
    }, ISLANDS.slice(0, -1));
    await page.reload();
    await page.locator(".ship.ready").waitFor();
    await frames(4);

    await completeLastIslandFast(page);
    await page.evaluate(() => {
        for (let i = 0; i < 160; i++) {
            window.frames60(5);
            if (document.querySelector(".sea").classList.contains("collapsed")) break;
            const closeBtn = [...document.querySelectorAll(".log-close")].find((el) => el.offsetParent !== null);
            if (closeBtn) closeBtn.click();
        }
    });
    await page.locator(".reward-card").waitFor({ state: "visible" });

    const beforeReplay = startBodies.length;
    await page.locator(".reward-replay").click();
    for (let i = 0; i < 40; i++) {
        if (startBodies.length > beforeReplay) break;
        await page.waitForTimeout(25);
    }
    assert.equal(startBodies.length, beforeReplay + 1, "Sail again requests a fresh run token");
    assert.equal(startBodies.at(-1)?.code, SECRET_KEYS_CODE, "Sail again keeps the verified secret code");
    assert.equal(await page.locator(".voyage-hud").getAttribute("data-secret"), "true");
    let replayedToken = "";
    for (let i = 0; i < 40; i++) {
        replayedToken = await page.evaluate(() => localStorage.getItem("voyage-token") ?? "");
        if (replayedToken === "secret-restart-tok-2.sig") break;
        await page.waitForTimeout(25);
    }
    assert.equal(replayedToken, "secret-restart-tok-2.sig");

    // Finish the restarted run under 30s: Laugh Tale must accept the freshly issued secret token.
    await page.evaluate((names) => {
        localStorage.setItem("revealed-islands", JSON.stringify(names));
        localStorage.setItem("voyage-elapsed-ms", "12000");
        localStorage.setItem("voyage-distance-px", "5500");
    }, ISLANDS.slice(0, -1));
    await page.reload();
    await page.locator(".ship.ready").waitFor();
    await frames(4);
    await completeLastIslandFast(page);
    for (let i = 0; i < 60; i++) {
        await frames(15);
        if (laughTaleBody) break;
    }
    assert.equal(laughTaleBody?.token, "secret-restart-tok-2.sig", "finished Sail again run uses its secret token");

    assert.deepEqual(errors, []);
    await close();
});

test("New sea during an active secret run keeps requesting a secret token with the verified code", async () => {
    const { page, frames, errors, close } = await open("/");
    const startBodies = [];
    await page.route("**/api/leaderboard/start", async (route) => {
        const body = route.request().postDataJSON();
        startBodies.push(body);
        return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, token: body?.code ? "secret-shuffle-tok.sig" : "normal-shuffle-tok.sig" }),
        });
    });

    await startSecretGame(page);
    await frames(4);
    for (let i = 0; i < 40; i++) {
        if (startBodies.length >= 1) break;
        await page.waitForTimeout(25);
    }
    assert.equal(startBodies[0]?.code, SECRET_KEYS_CODE);

    const beforeShuffle = startBodies.length;
    await page.locator(".hud-shuffle").click();
    for (let i = 0; i < 40; i++) {
        if (startBodies.length > beforeShuffle) break;
        await page.waitForTimeout(25);
    }
    assert.equal(startBodies.length, beforeShuffle + 1, "New sea requests a fresh run token");
    assert.equal(startBodies.at(-1)?.code, SECRET_KEYS_CODE, "New sea keeps the verified secret code");
    assert.equal(await page.locator(".voyage-hud").getAttribute("data-secret"), "true");

    assert.deepEqual(errors, []);
    await close();
});

test("resumed secret run without sessionStorage code keeps secret status, and New sea downgrades cleanly", async () => {
    const { page, frames, errors, close } = await open("/");
    const startBodies = [];
    let laughTaleBody = null;
    await page.route("**/api/leaderboard/start", async (route) => {
        const body = route.request().postDataJSON();
        startBodies.push(body);
        return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
                ok: true,
                token: body?.code === SECRET_KEYS_CODE ? "resumed-secret-tok.sig" : "downgraded-normal-tok.sig",
            }),
        });
    });
    await page.route("**/api/rewards/laugh-tale", async (route) => {
        laughTaleBody = route.request().postDataJSON();
        return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
                ok: true,
                fact: { id: 1, title: "Resumed", body: "Kept secret across browser reopen." },
                pintJackpot: { won: false },
            }),
        });
    });

    await startSecretGame(page);
    await frames(4);
    for (let i = 0; i < 40; i++) {
        if ((await page.evaluate(() => localStorage.getItem("voyage-token"))) === "resumed-secret-tok.sig") break;
        await page.waitForTimeout(25);
    }

    // Simulate reopening the browser (sessionStorage cleared, localStorage voyage-token preserved).
    await page.evaluate((names) => {
        sessionStorage.removeItem("voyage-secret-code");
        localStorage.setItem("revealed-islands", JSON.stringify(names));
        localStorage.setItem("voyage-elapsed-ms", "12000");
        localStorage.setItem("voyage-distance-px", "5500");
    }, ISLANDS.slice(0, -1));
    await page.reload();
    await page.locator(".ship.ready").waitFor();
    await frames(4);
    assert.equal(await page.locator(".voyage-hud").getAttribute("data-secret"), "true", "saved secret runToken keeps secretRun active");

    // Clicking New sea with no sessionStorage code must drop secret status so UI matches the new non-secret token.
    const beforeShuffle = startBodies.length;
    await page.locator(".hud-shuffle").click();
    for (let i = 0; i < 40; i++) {
        if (startBodies.length > beforeShuffle) break;
        await page.waitForTimeout(25);
    }
    assert.equal(startBodies.at(-1)?.code, undefined, "New sea without secret code requests a normal token");
    assert.equal(await page.locator(".voyage-hud").getAttribute("data-secret"), "", "UI drops secret status on downgrade");

    // Verify a resumed secret run can actually finish under 30s and call Laugh Tale with its saved token.
    await page.addInitScript((names) => {
        if (sessionStorage.getItem("test-resumed-lt") === "1") return;
        sessionStorage.setItem("test-resumed-lt", "1");
        sessionStorage.removeItem("voyage-secret-code");
        localStorage.setItem("voyage-mode", "on");
        localStorage.setItem("voyage-secret", "1");
        localStorage.setItem("voyage-token", "resumed-secret-tok.sig");
        localStorage.setItem("revealed-islands", JSON.stringify(names));
        localStorage.setItem("voyage-elapsed-ms", "12000");
        localStorage.setItem("voyage-distance-px", "5500");
    }, ISLANDS.slice(0, -1));
    await page.reload();
    await page.locator(".ship.ready").waitFor();
    await frames(4);
    assert.equal(await page.locator(".voyage-hud").getAttribute("data-secret"), "true");
    await completeLastIslandFast(page);
    for (let i = 0; i < 60; i++) {
        await frames(15);
        if (laughTaleBody) break;
    }
    assert.equal(laughTaleBody?.token, "resumed-secret-tok.sig", "resumed secret run finishes at Laugh Tale with saved secret token");

    assert.deepEqual(errors, []);
    await close();
});

test("unclaimed Laugh Tale drink reward survives List view, New sea, and reload in a claim banner", async () => {
    const { page, frames, errors, close } = await open("/");
    let claimBody = null;
    await page.route("**/api/leaderboard/start", async (route) =>
        route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, token: "banner-secret-tok.sig" }),
        }),
    );
    await page.route("**/api/rewards/laugh-tale", async (route) =>
        route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
                ok: true,
                fact: { id: 3, title: "Saved Pour", body: "Come back for your drink." },
                pintJackpot: {
                    won: true,
                    claimed: false,
                    winnerName: null,
                    pintwiseId: null,
                    pintwiseUrl: "https://pintwise.pages.dev/",
                    claimToken: "banner-claim-tok.sig",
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
                pintwiseId: "pw-99",
                pintwiseUrl: "https://pintwise.pages.dev/",
            }),
        });
    });

    await startSecretGame(page);
    await frames(4);
    for (let i = 0; i < 40; i++) {
        if ((await page.evaluate(() => localStorage.getItem("voyage-token"))) === "banner-secret-tok.sig") break;
        await page.waitForTimeout(25);
    }
    await page.evaluate((names) => {
        localStorage.setItem("grandline-sailor", "Nami");
        localStorage.setItem("revealed-islands", JSON.stringify(names));
        localStorage.setItem("voyage-elapsed-ms", "12000");
        localStorage.setItem("voyage-distance-px", "5500");
    }, ISLANDS.slice(0, -1));
    await page.reload();
    await page.locator(".ship.ready").waitFor();
    await frames(4);
    await completeLastIslandFast(page);

    for (let i = 0; i < 60; i++) {
        await frames(15);
        if (await page.locator("#log-laugh-tale:visible").count()) break;
    }
    assert.equal(await page.locator(".lt-pint-banner").isVisible(), false, "banner stays hidden while Laugh Tale log is open");

    // Close Laugh Tale without claiming, switch to List view, reload, and claim from banner.
    await page.locator("#log-laugh-tale .lt-continue").click();
    await frames(4);
    assert.equal(await page.locator(".lt-pint-banner").isVisible(), true, "banner appears when Laugh Tale log closes");
    assert.equal(await page.locator(".lt-pint-banner .lt-pint-note").isVisible(), true, "coffee alternative note shown in banner");
    assert.match(await page.locator(".lt-pint-banner .lt-pint-note").textContent(), /Don't worry if you don't drink beer — you can get a coffee/i);

    await page.locator('.sea-view-btn[data-view="list"]').click();
    await frames(2);
    assert.equal(await page.locator(".lt-pint-banner").isVisible(), true, "banner survives switching to List view");

    await page.reload();
    await page.locator(".ship.ready").waitFor({ state: "attached" });
    assert.equal(await page.locator(".lt-pint-banner").isVisible(), true, "banner survives reload");
    assert.equal(await page.locator(".lt-pint-banner .lt-pint-name").inputValue(), "Nami");

    // Also survives clicking Explore / New sea.
    await page.locator('.sea-view-btn[data-view="explore"]').click();
    await frames(2);
    assert.equal(await page.locator(".lt-pint-banner").isVisible(), true, "banner survives starting a new Explore run");

    await page.locator(".lt-pint-banner .lt-pint-submit").click();
    await page.locator(".lt-pint-banner .lt-pint-status:visible").waitFor();
    assert.deepEqual(claimBody, { token: "banner-claim-tok.sig", name: "Nami" });
    assert.match(await page.locator(".lt-pint-banner .lt-pint-status").textContent(), /Logged on Pintwise! Vikas owes Nami 1 pint/);
    assert.equal(await page.locator(".lt-pint-banner .lt-pint-status a").getAttribute("href"), "https://pintwise.pages.dev/");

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
        await page.evaluate(() => {
            for (let i = 0; i < 160; i++) {
                window.frames60(5);
                if (document.querySelector(".sea").classList.contains("collapsed")) break;
                const closeBtn = [...document.querySelectorAll(".log-close")].find((el) => el.offsetParent !== null);
                if (closeBtn) closeBtn.click();
            }
        });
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

test("mini-game prompt hides View scores before clearing, and clearing unlocks both Scores and direct Explore", async () => {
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

    // Once the player has finished their first Easter game, Scores and direct Explore become available (no riddle emblem).
    await page.evaluate(() => localStorage.setItem("voyage-first-cleared", "1"));
    await page.reload();
    await page.locator(".ship.ready").waitFor({ state: "attached" });
    assert.equal(await page.locator(".sea-scores-btn").isVisible(), true);
    assert.equal(await page.locator(".sea-emblem").isVisible(), false, "Log Pose emblem hidden after unlock");
    assert.equal(await page.locator('.sea-view-btn[data-view="explore"]').isVisible(), true, "direct Explore tab visible");

    // Scores button toggles leaderboard open and closed without starting Explore mode.
    await page.locator(".sea-scores-btn").click();
    await frames(2);
    assert.equal(await page.locator(".voyage-hud").isVisible(), false);
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), false);
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("collapsed")), false, "Scores leaves island view unchanged");
    assert.equal(await page.locator(".leaderboard-card").isVisible(), true);
    assert.equal(await page.locator(".lb-submit").isVisible(), false);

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

    // Starting the mini-game via Log Pose unlocks Explore directly (hiding the emblem).
    await startMiniGame(page, "valar morghulis");
    await frames(2);
    assert.equal(await page.evaluate(() => localStorage.getItem("voyage-unlocked")), "1");
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), true);
    assert.equal(await page.locator(".voyage-hud").isVisible(), true);
    assert.equal(await page.locator(".sea-emblem").isVisible(), false, "emblem hidden after unlocking once");
    assert.equal(await page.locator('.sea-view-btn[data-view="explore"]').isVisible(), true, "Explore tab revealed");
    assert.equal(await page.locator('.sea-view-btn[data-view="explore"]').getAttribute("aria-pressed"), "true");

    await listBtn.click();
    await frames(2);
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), false);
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("collapsed")), true);
    assert.equal(await page.locator(".voyage-hud").isVisible(), false);
    assert.equal(await listBtn.getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator(".sea-emblem").isVisible(), false, "emblem stays hidden in List view");
    assert.equal(await page.locator('.sea-view-btn[data-view="explore"]').isVisible(), true, "Explore tab stays visible in List view");

    // Reloading keeps Explore unlocked and clicking it enters Explore directly without any riddle popup.
    await page.reload();
    await page.locator(".ship.ready").waitFor({ state: "attached" });
    assert.equal(await page.locator(".sea-emblem").isVisible(), false);
    assert.equal(await page.locator('.sea-view-btn[data-view="explore"]').isVisible(), true);
    await page.locator('.sea-view-btn[data-view="explore"]').click();
    await frames(2);
    assert.equal(await page.locator(".voyage-prompt").isVisible(), false, "no riddle popup on re-entry");
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("scattered")), true);
    assert.equal(await page.locator(".voyage-hud").isVisible(), true);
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
    const secretWelcome = page.locator(".voyage-prompt.secret .vp-welcome");
    await secretWelcome.waitFor({ state: "visible" });
    assert.equal(issuedToken, "", "token request waits until secret popup is dismissed");
    await secretWelcome.click();
    await page.locator(".sea.scattered").waitFor({ state: "attached" });
    await frames(4);
    assert.equal(issuedToken, "signed-secret-tok.abc", "secret voyage requests a signed token on start");
    for (let i = 0; i < 40; i++) {
        if ((await page.evaluate(() => localStorage.getItem("voyage-token"))) === "signed-secret-tok.abc") break;
        await page.waitForTimeout(25);
    }
    await page.evaluate((names) => {
        localStorage.setItem("revealed-islands", JSON.stringify(names));
        localStorage.setItem("voyage-elapsed-ms", "35000");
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
    await page.evaluate(() => {
        for (let i = 0; i < 160; i++) {
            window.frames60(5);
            if (document.querySelector(".sea").classList.contains("collapsed")) break;
            const closeBtn = [...document.querySelectorAll(".log-close")].find((el) => el.offsetParent !== null);
            if (closeBtn) closeBtn.click();
        }
    });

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

test("finishing all 8 islands under 30s on a normal (1st easter) run unlocks Laugh Tale with the fact only (no drink)", async () => {
    const { page, frames, errors, close } = await open("/");
    let factRequested = false;
    await page.route("**/api/leaderboard/start", async (route) =>
        route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, token: "fast-normal-tok.sig" }),
        }),
    );
    await page.route("**/api/rewards/laugh-tale", async (route) => {
        factRequested = true;
        return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
                ok: true,
                fact: { id: 1, title: "Normal Fact", body: "You found Laugh Tale without the secret phrase." },
                pintJackpot: { won: false },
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
    for (let i = 0; i < 60; i++) {
        await frames(15);
        if (await page.locator(".sea-whale:visible").count()) sawWhale = true;
        if (await page.locator("#log-laugh-tale:visible").count()) break;
    }

    assert.equal(sawWhale, true, "blue whale surfaced on normal < 30s run");
    assert.equal(factRequested, true, "normal < 30s run requests the Laugh Tale fact");
    assert.equal(await page.locator("#log-laugh-tale").isVisible(), true);
    assert.equal(await page.locator(".lt-fact-title").textContent(), "Normal Fact");
    assert.equal(await page.locator(".lt-fact-body").textContent(), "You found Laugh Tale without the secret phrase.");
    assert.equal(await page.locator("#log-laugh-tale .lt-hint").isVisible(), true, "2nd easter hint shown on normal Laugh Tale");
    assert.match(await page.locator("#log-laugh-tale .lt-hint").textContent(), /Grand Line.*typing.*treasure/i);
    assert.equal(await page.locator("#log-laugh-tale .lt-pint").isVisible(), false, "no drink reward on normal run");
    assert.equal(await page.locator(".lt-pint-banner").isVisible(), false, "no drink banner on normal run");

    await page.locator("#log-laugh-tale .lt-continue").click();
    await frames(4);
    assert.equal(await page.evaluate(() => document.querySelector(".sea").classList.contains("collapsed")), true);
    assert.equal(await page.locator(".island").count(), 9, "Laugh Tale stays as the 9th island");
    assert.equal(await page.locator(".lt-pint-banner").isVisible(), false, "no drink banner after closing normal Laugh Tale");
    assert.deepEqual(errors, []);
    await close();
});

test("finishing all 8 islands under 30s on a 2nd easter run summons the blue whale to Laugh Tale and reveals the D1 fact", async () => {
    const { page, frames, errors, close } = await open("/");
    let factRequested = false;
    await page.route("**/api/leaderboard/start", async (route) =>
        route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, token: "fast-secret-tok.sig" }),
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

    await startSecretGame(page);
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
    for (let i = 0; i < 60; i++) {
        await frames(15);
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

test("reaching Laugh Tale on a 2nd easter run automatically grants a drink to log on Pintwise", async () => {
    const { page, frames, errors, close } = await open("/");
    let claimBody = null;
    await page.route("**/api/leaderboard/start", async (route) =>
        route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, token: "secret-run-tok.sig" }),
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
                    claimToken: "laughtale-claim-tok.sig",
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

    await startSecretGame(page);
    await frames(4);
    for (let i = 0; i < 40; i++) {
        if ((await page.evaluate(() => localStorage.getItem("voyage-token"))) === "secret-run-tok.sig") break;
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

    for (let i = 0; i < 60; i++) {
        await frames(15);
        if (await page.locator("#log-laugh-tale:visible").count()) break;
    }

    const ltPint = page.locator("#log-laugh-tale .lt-pint");
    assert.equal(await page.locator("#log-laugh-tale .lt-hint").isVisible(), false, "2nd easter hint hidden on secret run");
    assert.equal(await ltPint.isVisible(), true, "automatic drink reward banner shown");
    assert.match(await ltPint.locator(".lt-pint-eyebrow").textContent(), /Laugh Tale Reward/);
    assert.doesNotMatch(await ltPint.textContent(), /1,000|jackpot/i);
    assert.match(await ltPint.locator(".lt-pint-heading").textContent(), /Vikas owes you a drink!/);
    assert.equal(await ltPint.locator(".lt-pint-note").isVisible(), true, "coffee alternative note shown");
    assert.match(await ltPint.locator(".lt-pint-note").textContent(), /Don't worry if you don't drink beer — you can get a coffee/i);
    assert.equal(await ltPint.locator(".lt-pint-name").inputValue(), "Sanji", "prefilled from grandline-sailor");

    await ltPint.locator(".lt-pint-submit").click();
    await ltPint.locator(".lt-pint-status:visible").waitFor();
    assert.deepEqual(claimBody, { token: "laughtale-claim-tok.sig", name: "Sanji" });
    assert.equal(await ltPint.locator(".lt-pint-form").isVisible(), false, "form hides after claiming");
    assert.match(await ltPint.locator(".lt-pint-status").textContent(), /Logged on Pintwise! Vikas owes Sanji 1 pint/);
    const link = ltPint.locator(".lt-pint-status a");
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
    assert.equal(await page.locator('.sea-view-btn[data-view="explore"]').isVisible(), true, "Explore remains unlocked after exiting Explore");
    assert.equal(await page.locator(".sea-emblem").isVisible(), false, "Log Pose emblem hidden once unlocked");

    // In the locked state, focused .vp-close + Enter during the quote stage closes the prompt and restores focus to .sea-emblem.
    await page.evaluate(() => {
        localStorage.removeItem("voyage-first-cleared");
        localStorage.removeItem("voyage-unlocked");
        localStorage.removeItem("grandline-reward");
    });
    await page.reload();
    await page.locator(".ship.ready").waitFor({ state: "attached" });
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

    // Lock the game again while keeping viewport tiny so the riddle popup itself is exercised.
    await page.evaluate(() => {
        localStorage.removeItem("voyage-first-cleared");
        localStorage.removeItem("voyage-unlocked");
    });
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
        return {
            overflowY: cs.overflowY,
            canScroll,
            scrolledTop,
            topCardVisible: topCardRect.top >= 0,
            topCloseVisible: topCloseRect.top >= 0,
            answerVisible: answerRect.top >= 0 && answerRect.bottom <= innerHeight,
            playVisible: playRect.top >= 0 && playRect.bottom <= innerHeight,
        };
    });

    assert.equal(scrollCheck.overflowY, "auto");
    assert.equal(scrollCheck.topCardVisible, true, "top of popup card is not clipped above scrollTop 0");
    assert.equal(scrollCheck.topCloseVisible, true, "close button is reachable at top of scroll");
    assert.equal(scrollCheck.canScroll, true, "clue stage overflows and scrolls at 320x256");
    assert.ok(scrollCheck.scrolledTop > 0, "overlay actually scrolls down");
    assert.equal(scrollCheck.answerVisible, true, "answer input reachable after scrolling");
    assert.equal(scrollCheck.playVisible, true, "Answer button reachable after scrolling");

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
    await page.locator(".vp-card").evaluate((el) => el.getAnimations().forEach((a) => a.finish()));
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
});
