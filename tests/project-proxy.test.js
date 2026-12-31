// Every project's docs are shown at vsslog.dev/<project>, and nothing may send a visitor on to GitHub.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, test } from "node:test";

const FUNCTIONS = new URL("../functions/", import.meta.url);
const PAGES = "https://vss-island.github.io";
const realFetch = globalThis.fetch;
afterEach(() => (globalThis.fetch = realFetch));

// Answers like GitHub Pages: a folder without its last slash is sent on to the address with one.
async function open(address, path) {
    const asked = [];
    globalThis.fetch = async (request) => {
        asked.push(request.url);
        const url = new URL(request.url);
        if (url.pathname.endsWith("/")) return new Response("docs");
        return new Response(null, { status: 301, headers: { location: `${PAGES}${url.pathname}/${url.search}` } });
    };
    const { onRequest } = await import(new URL(`${address}/[[path]].js`, FUNCTIONS));
    const segments = path.split("?")[0].split("/").slice(2).filter(Boolean);
    // Cloudflare drops the last slash from `params`.
    const response = await onRequest({ request: new Request(`https://vsslog.dev${path}`), params: { path: segments.length ? segments : undefined } });
    return { response, asked };
}

const linked = [...readFileSync(new URL("../data/projects.yaml", import.meta.url), "utf8").matchAll(/^ +site: (.*)$/gm)].map((match) => match[1]);

test("every project links to its address on this site", () => {
    assert.ok(linked.length > 0);
    const addresses = readdirSync(FUNCTIONS);
    for (const site of linked) assert.ok(addresses.includes(site.replaceAll("/", "")) && /^\/[^/]+\/$/.test(site), site);
});

for (const site of linked.filter((site) => site.startsWith("/"))) {
    const address = site.replaceAll("/", "");

    test(`${site} shows the docs without leaving`, async () => {
        const { response, asked } = await open(address, site);
        assert.equal(response.status, 200);
        assert.equal(await response.text(), "docs");
        assert.ok(asked[0].startsWith(`${PAGES}/`));
    });

    test(`a folder in ${site} stays on this site`, async () => {
        const { response } = await open(address, `${site}guide?a=1`);
        assert.equal(response.status, 301);
        assert.equal(response.headers.get("location"), `https://vsslog.dev${site}guide/?a=1`);
        assert.equal((await open(address, `${site}guide/?a=1`)).response.status, 200);
    });
}
