// Opens the built site in Chrome, on a clock that only moves when a test says so.
import { createReadStream, existsSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { chromium } from "playwright-core";

const SITE = process.env.SITE ?? new URL("../blood/site", import.meta.url).pathname;
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".webp": "image/webp" };

const server = createServer((request, response) => {
    let file = join(SITE, normalize(new URL(request.url, "http://site").pathname));
    if (file.endsWith("/")) file += "index.html";
    if (!existsSync(file)) return response.writeHead(404).end();
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(response);
});

let browser;
let defaultWebgl = false;

export async function start({ webgl = false } = {}) {
    defaultWebgl = webgl;
    await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
    // The sea is drawn without a graphics card here, which is slow but looks the same.
    const args = webgl ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : [];
    const executablePath = process.env.CHROME;
    browser = await chromium.launch({ args, ...(executablePath ? { executablePath } : { channel: "chrome" }) });
}

export async function stop() {
    await browser?.close();
    server.close();
}

// Runs in the page before its own scripts.
function takeOverClock(webgl) {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, options) {
        if (type === "webgl2" && !webgl) return null;
        const context = getContext.call(this, type, { ...options, failIfMajorPerformanceCaveat: false });
        if (type !== "webgl2" || !context) return context;
        // Only the last frame of a run is painted, since painting is the slow part.
        const paint = context.drawArrays.bind(context);
        context.drawArrays = (...shape) => {
            if (window.skipPainting && !context.getParameter(context.FRAMEBUFFER_BINDING)) return;
            paint(...shape);
        };
        return context;
    };

    let now = 1000;
    let waiting = [];
    let id = 0;
    const later = (run, delay) => waiting.push({ id: ++id, run, at: now + delay }) && id;
    const forget = (which) => (waiting = waiting.filter((each) => each.id !== which));
    performance.now = () => now;
    window.requestAnimationFrame = (run) => later(run, 0);
    window.cancelAnimationFrame = forget;
    window.setTimeout = (run, delay = 0) => later(run, delay);
    window.clearTimeout = forget;
    window.frames60 = (count, { paint = true } = {}) => {
        for (let i = 0; i < count; i++) {
            window.skipPainting = !paint || i < count - 1;
            now += 1000 / 60;
            const due = waiting.filter((each) => each.at <= now);
            waiting = waiting.filter((each) => each.at > now);
            for (const { run } of due) run(now);
        }
    };
}

export async function open(path = "/", { intro = false, webgl = defaultWebgl, ...options } = {}) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(takeOverClock, webgl);
    if (!intro) await page.addInitScript(() => sessionStorage.setItem("vss-intro", "1"));
    await page.route((url) => url.hostname !== "127.0.0.1", (route) => route.abort());
    await page.goto(`http://127.0.0.1:${server.address().port}${path}`);
    await page.locator(".ship.ready, body:not(:has(.ship))").first().waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => {}));
    const frames = (count, frameOptions) =>
        page.evaluate(([count, frameOptions]) => window.frames60(count, frameOptions), [count, frameOptions]);
    if (!intro) await frames(2);
    return { page, frames, errors, close: () => context.close() };
}
