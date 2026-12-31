import assert from "node:assert/strict";
import { after, before, test } from "node:test";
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
        const wait = (count) => page.waitForFunction((count) => window.happened.length === count, count, { polling: 100, timeout: 5000 });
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
