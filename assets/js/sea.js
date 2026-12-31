// The sea of light behind the islands: a grid of dots seen at a low angle, lifted by
// slow waves. The pointer and the ship send ripples through it.
(() => {
    const sea = document.querySelector(".sea");
    const canvas = sea.querySelector(".sea-water");
    const ink = canvas.getContext("2d");
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    const SHADES = 6;
    const FRAME = 1000 / 30;

    let dots = [];
    let ripples = [];
    let colour = "";
    let visible = false;
    let frame = 0;
    let last = 0;
    let lastRipple = { x: 0, y: 0 };

    // Dots near words are dimmed so the text stays easy to read.
    function quiet(x, y, words) {
        let level = 1;
        for (const box of words) {
            const dx = Math.max(box.left - x, 0, x - box.right);
            const dy = Math.max(box.top - y, 0, y - box.bottom);
            level = Math.min(level, 0.12 + Math.hypot(dx, dy) / 40);
        }
        return level;
    }

    function layout() {
        const { width, height, left, top } = sea.getBoundingClientRect();
        const scale = Math.min(devicePixelRatio, 2);
        canvas.width = width * scale;
        canvas.height = height * scale;
        ink.scale(scale, scale);

        const words = [...sea.querySelectorAll(".sea-greeting h1, .sea-greeting p, .social-icons, .sea-title, .island-text")].map((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            const box = range.getBoundingClientRect();
            return { left: box.left - left, right: box.right - left, top: box.top - top, bottom: box.bottom - top };
        });

        dots = [];
        for (let y = 40; y < height; ) {
            const near = y / height;
            const gap = 15 + near * 11;
            const edge = Math.min(1, y / 260, (height - y) / 160);
            for (let x = (width / 2) % gap; x < width; x += gap) {
                dots.push({ x, y, size: 1 + near * 0.9, level: edge * quiet(x, y, words) });
            }
            y += 9 + near * 9;
        }
        recolour();
        draw(still.matches ? 4000 : performance.now());
    }

    function recolour() {
        colour = getComputedStyle(sea).getPropertyValue("--light");
    }

    function draw(now) {
        const { width, height } = sea.getBoundingClientRect();
        const t = now / 1000;
        ink.clearRect(0, 0, width, height);
        ripples = ripples.filter((ripple) => now - ripple.start < 2600);
        const shades = Array.from({ length: SHADES }, () => new Path2D());

        for (const { x, y, size, level } of dots) {
            let lift = Math.sin(x * 0.008 + t * 0.7) + Math.sin(y * 0.021 - t * 0.9 + x * 0.004) + Math.sin((x - y) * 0.005 + t * 0.4);
            lift /= 3;
            for (const ripple of ripples) {
                const age = (now - ripple.start) / 1000;
                const reach = Math.hypot(x - ripple.x, (y - ripple.y) * 2) - age * 130;
                if (Math.abs(reach) < 60) lift += Math.cos(reach * 0.05) * (1 - age / 2.6) * 0.9 * (1 - Math.abs(reach) / 60);
            }
            const strength = level * (0.38 + lift * 0.5);
            if (strength < 0.06) continue;
            const side = size * (1 + Math.max(0, lift) * 0.9);
            shades[Math.min(SHADES - 1, Math.floor(strength * SHADES))].rect(x, y - lift * 7, side, side);
        }

        ink.fillStyle = colour;
        shades.forEach((shade, i) => {
            ink.globalAlpha = (i + 1) / SHADES;
            ink.fill(shade);
        });
    }

    function tick(now) {
        frame = requestAnimationFrame(tick);
        if (now - last < FRAME) return;
        last = now;
        draw(now);
    }

    function run() {
        cancelAnimationFrame(frame);
        frame = 0;
        if (visible && !still.matches) frame = requestAnimationFrame(tick);
    }

    function ripple(x, y) {
        if (still.matches || Math.hypot(x - lastRipple.x, y - lastRipple.y) < 70) return;
        lastRipple = { x, y };
        ripples.push({ x, y, start: performance.now() });
        if (ripples.length > 10) ripples.shift();
    }

    sea.addEventListener("wake", ({ detail }) => ripple(detail.x, detail.y));
    sea.addEventListener("pointermove", (event) => {
        const box = sea.getBoundingClientRect();
        ripple(event.clientX - box.left, event.clientY - box.top);
    });

    new ResizeObserver(layout).observe(sea);
    document.fonts.ready.then(layout);
    new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
        run();
    }).observe(sea);
    new MutationObserver(() => {
        recolour();
        if (!frame) draw(4000);
    }).observe(document.documentElement, { attributeFilter: ["data-theme"] });
    still.addEventListener("change", () => {
        run();
        draw(4000);
    });
})();
