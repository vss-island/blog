import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { open, start, stop } from "./browser.js";

const ISLANDS = ["Synapse", "Ohara", "Punk Records", "Harald", "Poneglyph", "Tortoise", "Kozuki"];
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

for (const colorScheme of ["light", "dark"]) {
    test(`the pointer makes waves in the ${colorScheme} sea`, async () => {
        const shots = async (moves) => {
            const { page, frames, errors, close } = await open("/", { colorScheme });
            for (let i = 0; i < 16; i++) {
                if (moves) await page.mouse.move(760 + i * 14, 180 + i * 6);
                await frames(1);
            }
            await frames(12);
            const pictures = [await page.screenshot({ clip: NEAR }), await page.screenshot({ clip: FAR })];
            assert.deepEqual(errors, []);
            await close();
            return pictures;
        };
        const [calm, stirred] = await Promise.all([shots(false), shots(true)]);
        const { page, close } = await open("/about/");
        const [near, far] = [await change(page, calm[0], stirred[0]), await change(page, calm[1], stirred[1])];
        assert.ok(near > 3, `waves around the pointer, change ${near}`);
        assert.ok(far < 0.5, `calm water elsewhere, change ${far}`);
        await close();
    });
}

test("the ship sails past the islands one by one", async () => {
    const { page, frames, close } = await open();
    await island(page, "Kozuki").locator("> a").evaluate((link) => link.click());
    const passed = [];
    for (let i = 0; i < 120 && (await page.locator(".log:visible").count()) === 0; i++) {
        await frames(5);
        const name = await page.evaluate(() => document.querySelector(".island.passing")?.dataset.name);
        if (name && name !== passed.at(-1)) passed.push(name);
    }
    assert.deepEqual(passed, ISLANDS.slice(0, -1));
    assert.ok(await page.locator("#log-kozuki").isVisible());
    await close();
});
