// The sea of light behind every page: a grid of dots seen at a low angle, lifted by slow
// waves. The pointer and the ship send ripples through it.
(() => {
    const canvas = document.createElement("canvas");
    const ink = canvas.getContext("2d");
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    const WORDS = "h1, h2, h3, h4, p, li, pre, table, .home-info .social-icons, .post-meta, .island-text, .share-buttons, .paginav, .footer";
    const SHADES = 6;
    const FRAME = 1000 / 30;
    const RIPPLE = 2600;
    const SPARE = 240; // Painted beyond the window, so scrolling doesn't outrun the drawing.

    canvas.className = "sea-water";
    canvas.setAttribute("aria-hidden", "true");
    document.body.prepend(canvas);

    let rows = [];
    let ripples = [];
    let colour = "";
    let width = 0;
    let pageHeight = 0;
    let height = 0;
    let topInView = true;
    let clock = 4000; // Only runs while the sea does, so it never jumps after a pause.
    let last = 0;
    let frame = 0;

    // Dots near words are dimmed so the text stays easy to read.
    function quiet(x, y, words) {
        let level = 1;
        for (const box of words) {
            const dx = Math.max(box.left - x, 0, x - box.right);
            const dy = Math.max(box.top - y, 0, y - box.bottom);
            level = Math.min(level, 0.1 + Math.hypot(dx, dy) / 40);
        }
        return level;
    }

    function layout() {
        width = document.documentElement.clientWidth;
        pageHeight = Math.max(document.body.offsetHeight, innerHeight);
        height = Math.min(pageHeight, innerHeight + 2 * SPARE);
        const scale = Math.min(devicePixelRatio, 2);
        canvas.width = width * scale;
        canvas.height = height * scale;
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
        ink.setTransform(scale, 0, 0, scale, 0, 0);

        const range = document.createRange();
        const words = [...document.querySelectorAll(WORDS)].map((el) => {
            range.selectNodeContents(el);
            const { left, right, top, bottom } = range.getBoundingClientRect();
            return { left, right, top: top + scrollY, bottom: bottom + scrollY };
        });
        const depth = document.querySelector(".sea")?.offsetHeight ?? 0;

        rows = [];
        for (let y = 40; y < pageHeight; ) {
            const near = Math.min(1, y / 1300);
            const gap = 15 + near * 11;
            const strength = Math.min(1, y / 260) * Math.max(0.5, Math.min(1, 1 - (y - depth + 160) / 320));
            const nearby = words.filter((box) => box.top < y + 40 && box.bottom > y - 40);
            const dots = [];
            for (let x = (width / 2) % gap; x < width; x += gap) {
                dots.push({ x, level: strength * quiet(x, y, nearby) });
            }
            rows.push({ y, size: 1 + near * 0.9, dots });
            y += 9 + near * 9;
        }
        recolour();
        draw();
    }

    function recolour() {
        colour = getComputedStyle(document.documentElement).getPropertyValue("--light");
    }

    function draw() {
        const top = Math.max(0, Math.min(scrollY - SPARE, pageHeight - height));
        const t = clock / 1000;
        canvas.style.top = `${top}px`;
        ink.clearRect(0, 0, width, height);
        ripples = ripples.filter((ripple) => clock - ripple.start < RIPPLE);
        const shades = Array.from({ length: SHADES }, () => new Path2D());

        for (const { y, size, dots } of rows) {
            if (y < top - 20 || y > top + height + 20) continue;
            for (const { x, level } of dots) {
                let lift = Math.sin(x * 0.008 + t * 0.7) + Math.sin(y * 0.021 - t * 0.9 + x * 0.004) + Math.sin((x - y) * 0.005 + t * 0.4);
                lift /= 3;
                for (const ripple of ripples) {
                    const age = (clock - ripple.start) / 1000;
                    const reach = Math.abs(Math.hypot(x - ripple.x, (y - ripple.y) * 2) - age * 130);
                    if (reach < 60) lift += Math.cos(reach * 0.05) * (1 - (age * 1000) / RIPPLE) * 0.9 * (1 - reach / 60);
                }
                const strength = level * (0.38 + lift * 0.5);
                if (strength < 0.06) continue;
                const side = size * (1 + Math.max(0, lift) * 0.9);
                shades[Math.min(SHADES - 1, Math.floor(strength * SHADES))].rect(x, y - top - lift * 7, side, side);
            }
        }

        ink.fillStyle = colour;
        shades.forEach((shade, i) => {
            ink.globalAlpha = (i + 1) / SHADES;
            ink.fill(shade);
        });
    }

    // Beside the text of a long page the water rests until something stirs it.
    const moving = () => !still.matches && (topInView || ripples.length > 0);

    function run() {
        if (frame || !moving()) return;
        last = performance.now();
        frame = requestAnimationFrame(tick);
    }

    function tick(now) {
        frame = 0;
        if (now - last >= FRAME) {
            clock += Math.min(now - last, 100);
            last = now;
            draw();
        }
        if (moving()) frame = requestAnimationFrame(tick);
    }

    // The pointer and the ship each leave their own trail, so neither crowds out the other.
    function trail() {
        let from = { x: 0, y: 0 };
        return (x, y) => {
            if (still.matches || Math.hypot(x - from.x, y - from.y) < 70) return;
            from = { x, y };
            ripples.push({ x, y, start: clock });
            if (ripples.length > 10) ripples.shift();
            run();
        };
    }

    const shipTrail = trail();
    const pointerTrail = trail();
    document.addEventListener("wake", ({ detail }) => shipTrail(detail.x, detail.y));
    document.addEventListener("pointermove", ({ pageX, pageY }) => pointerTrail(pageX, pageY));
    addEventListener("scroll", () => frame || draw(), { passive: true });

    new ResizeObserver(layout).observe(document.body);
    addEventListener("resize", layout);
    document.fonts.ready.then(layout);
    new MutationObserver(() => {
        recolour();
        draw();
    }).observe(document.documentElement, { attributeFilter: ["data-theme"] });
    still.addEventListener("change", run);

    const top = document.querySelector(".sea");
    if (top) {
        new IntersectionObserver(([entry]) => {
            topInView = entry.isIntersecting;
            run();
        }).observe(top);
    }
    run();
})();
