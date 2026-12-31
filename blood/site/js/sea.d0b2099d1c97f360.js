// The sea of light behind every page: a grid of dots seen at a low angle, lifted by slow
// waves. The pointer and the ship send ripples through it. The graphics card works out the waves,
// so the page stays free to scroll. Without a usable one there are no dots, only the plain background.
(() => {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl", { antialias: false, depth: false, powerPreference: "low-power", failIfMajorPerformanceCaveat: true });
    if (!gl) return;

    const still = matchMedia("(prefers-reduced-motion: reduce)");
    const WORDS = "h1, h2, h3, h4, p, li, pre, table, .home-info .social-icons, .post-meta, .island-text, .share-buttons, .paginav, .footer";
    const RIPPLE = 2600;
    const RIPPLES = 10;
    const SPARE = 240; // Painted beyond the window, so scrolling doesn't outrun the drawing.

    // Each dot is a point: x, y, size and how bright it may get.
    const DOT = `
        precision highp float;
        attribute vec4 dot_;
        uniform vec2 view;
        uniform float top, time, scale;
        uniform vec3 ripples[${RIPPLES}];
        varying vec2 middle;
        varying float reach, alpha;

        void main() {
            float x = dot_.x, y = dot_.y;
            float lift = (sin(x * 0.008 + time * 0.7) + sin(y * 0.021 - time * 0.9 + x * 0.004) + sin((x - y) * 0.005 + time * 0.4)) / 3.0;
            for (int i = 0; i < ${RIPPLES}; i++) {
                float age = ripples[i].z;
                float away = abs(length(vec2(x - ripples[i].x, (y - ripples[i].y) * 2.0)) - age * 130.0);
                if (age >= 0.0 && away < 60.0) lift += cos(away * 0.05) * (1.0 - age / 2.6) * 0.9 * (1.0 - away / 60.0);
            }
            float strength = dot_.w * (0.38 + lift * 0.5);
            float side = dot_.z * (1.0 + max(0.0, lift) * 0.9);
            vec2 at = vec2(x, y - top - lift * 7.0) + side / 2.0;

            alpha = strength < 0.06 ? 0.0 : min(1.0, strength + 0.08);
            reach = side * scale / 2.0;
            middle = vec2(at.x, view.y - at.y) * scale;
            gl_PointSize = ceil(side * scale) + 2.0;
            gl_Position = vec4(at.x / view.x * 2.0 - 1.0, 1.0 - at.y / view.y * 2.0, 0.0, 1.0);
        }`;

    // A square with soft edges, so dots glide between pixels instead of jumping.
    const PAINT = `
        precision highp float;
        uniform vec3 colour;
        varying vec2 middle;
        varying float reach, alpha;

        void main() {
            vec2 cover = clamp(reach + 0.5 - abs(gl_FragCoord.xy - middle), 0.0, 1.0);
            float ink = alpha * cover.x * cover.y;
            gl_FragColor = vec4(colour * ink, ink);
        }`;

    canvas.className = "sea-water";
    canvas.setAttribute("aria-hidden", "true");
    document.body.prepend(canvas);

    let uniform = {};
    let rows = [];
    let ripples = [];
    let dots = 0;
    let width = 0;
    let pageHeight = 0;
    let height = 0;
    let top = 0;
    let topInView = true;
    let clock = 4000; // Only runs while the sea does, so it never jumps after a pause.
    let last = 0;
    let frame = 0;

    // Runs again if the browser takes the graphics card away for a while.
    function prepare() {
        const program = gl.createProgram();
        for (const [type, source] of [[gl.VERTEX_SHADER, DOT], [gl.FRAGMENT_SHADER, PAINT]]) {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            gl.attachShader(program, shader);
        }
        gl.bindAttribLocation(program, 0, "dot_");
        gl.linkProgram(program);
        gl.useProgram(program);
        uniform = Object.fromEntries(["view", "top", "time", "scale", "ripples", "colour"].map((name) => [name, gl.getUniformLocation(program, name)]));
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }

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

        const range = document.createRange();
        const words = [...document.querySelectorAll(WORDS)].map((el) => {
            range.selectNodeContents(el);
            const { left, right, top, bottom } = range.getBoundingClientRect();
            return { left, right, top: top + scrollY, bottom: bottom + scrollY };
        });
        const depth = document.querySelector(".sea")?.offsetHeight ?? 0;

        rows = [];
        const points = [];
        for (let y = 40; y < pageHeight; ) {
            const near = Math.min(1, y / 1300);
            const gap = 15 + near * 11;
            const strength = Math.min(1, y / 260) * Math.max(0.5, Math.min(1, 1 - (y - depth + 160) / 320));
            const nearby = words.filter((box) => box.top < y + 40 && box.bottom > y - 40);
            rows.push({ y, first: points.length / 4 });
            for (let x = (width / 2) % gap; x < width; x += gap) {
                points.push(x, y, 1 + near * 0.9, strength * quiet(x, y, nearby));
            }
            y += 9 + near * 9;
        }
        dots = points.length / 4;
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points), gl.STATIC_DRAW);
        height = 0;
        recolour();
        fit();
    }

    // The canvas only ever grows, so a phone's address bar sliding away doesn't redo the work.
    function fit() {
        const needed = Math.min(pageHeight, innerHeight + 2 * SPARE);
        if (needed > height) {
            height = needed;
            const scale = Math.min(devicePixelRatio, 2);
            canvas.width = width * scale;
            canvas.height = height * scale;
            canvas.style.width = `${width}px`;
            canvas.style.height = `${height}px`;
            gl.viewport(0, 0, canvas.width, canvas.height);
            gl.uniform2f(uniform.view, width, height);
            gl.uniform1f(uniform.scale, scale);
        }
        follow(true);
    }

    function recolour() {
        canvas.style.color = "var(--light)";
        const [red, green, blue] = getComputedStyle(canvas).color.match(/[\d.]+/g).map((part) => part / 255);
        gl.uniform3f(uniform.colour, red, green, blue);
    }

    // Moves the canvas only when the window nears its edge. In between, it scrolls with the page.
    function follow(always) {
        const lowest = pageHeight - height;
        const wanted = Math.max(0, Math.min(scrollY - (height - innerHeight) / 2, lowest));
        const room = Math.min(scrollY - top, top + height - scrollY - innerHeight);
        if (always || (room < SPARE / 2 && wanted !== top)) {
            top = wanted;
            canvas.style.top = `${top}px`;
            draw();
        }
    }

    function draw() {
        ripples = ripples.filter((ripple) => clock - ripple.start < RIPPLE);
        const waves = new Float32Array(RIPPLES * 3).fill(-1);
        ripples.forEach(({ x, y, start }, i) => waves.set([x, y, (clock - start) / 1000], i * 3));
        gl.uniform3fv(uniform.ripples, waves);
        gl.uniform1f(uniform.top, top);
        gl.uniform1f(uniform.time, clock / 1000);

        const first = rows.find((row) => row.y > top - 20)?.first ?? dots;
        const end = rows.find((row) => row.y > top + height + 20)?.first ?? dots;
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawArrays(gl.POINTS, first, end - first);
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
        clock += Math.max(0, Math.min(now - last, 100));
        last = now;
        draw();
        if (moving()) frame = requestAnimationFrame(tick);
    }

    // The pointer and the ship each leave their own trail, so neither crowds out the other.
    function trail() {
        let from = { x: 0, y: 0 };
        return (x, y) => {
            if (still.matches || Math.hypot(x - from.x, y - from.y) < 70) return;
            from = { x, y };
            ripples.push({ x, y, start: clock });
            if (ripples.length > RIPPLES) ripples.shift();
            run();
        };
    }

    const shipTrail = trail();
    const pointerTrail = trail();
    document.addEventListener("wake", ({ detail }) => shipTrail(detail.x, detail.y));
    document.addEventListener("pointermove", ({ pageX, pageY }) => pointerTrail(pageX, pageY));
    addEventListener("scroll", () => follow(false), { passive: true });

    canvas.addEventListener("webglcontextlost", (event) => {
        event.preventDefault();
        cancelAnimationFrame(frame);
        frame = 0;
    });
    canvas.addEventListener("webglcontextrestored", () => {
        prepare();
        layout();
        run();
    });

    prepare();
    layout();
    new ResizeObserver(layout).observe(document.body);
    addEventListener("resize", () => (document.documentElement.clientWidth === width ? fit() : layout()));
    document.fonts.ready.then(layout);
    new MutationObserver(() => {
        recolour();
        draw();
    }).observe(document.documentElement, { attributeFilter: ["data-theme"] });
    still.addEventListener("change", run);

    const sea = document.querySelector(".sea");
    if (sea) {
        new IntersectionObserver(([entry]) => {
            topInView = entry.isIntersecting;
            run();
        }).observe(sea);
    }
    run();
})();
