export const ISLANDS = ["Synapse", "Ohara", "Punk Records", "Harald", "Poneglyph", "Tortoise", "Kozuki", "Bloodpress"];
export const island = (page, name) => page.locator(`.island[data-name="${name}"]`);

export const startMiniGame = async (page, phrase = "ValarMorghulis") => {
    const exploreBtn = page.locator('.sea-view-btn[data-view="explore"]');
    if (await exploreBtn.isVisible().catch(() => false)) {
        await exploreBtn.click();
        await page.locator(".sea.scattered").waitFor({ state: "attached", timeout: 5000 });
        return;
    }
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

export const startSecretGame = async (page, keys = ["o", "n", "e", "p", "i", "e", "c", "e"]) => {
    for (const key of keys) await page.keyboard.press(key);
    const welcome = page.locator(".voyage-prompt.secret .vp-welcome");
    await welcome.waitFor({ state: "visible", timeout: 5000 });
    await welcome.click();
    await page.locator(".sea.scattered").waitFor({ state: "attached", timeout: 5000 });
};
