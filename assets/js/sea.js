// The sea behind every page. A small simulation carries the waves that the ship and the pointer make.
// The water at the top of the page is lit from it, and a grid of dots rides on it down the whole page.
// The graphics card does all of this, so the page stays free to scroll. Without a usable one there is
// only the plain background.
(() => {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", { antialias: false, depth: false, powerPreference: "low-power", failIfMajorPerformanceCaveat: true });
    // Lets the simulation store heights that aren't whole numbers. A lost graphics card forgets it.
    const allowHeights = () => gl.getExtension("EXT_color_buffer_float") ?? gl.getExtension("EXT_color_buffer_half_float");
    if (!gl || !allowHeights()) return;

    const still = matchMedia("(prefers-reduced-motion: reduce)");
    const WORDS = "h1, h2, h3, h4, p, li, pre, table, .social-icons, .post-meta, .island-text, .share-buttons, .paginav, .footer";
    const SPARE = 160; // Painted beyond the window, so scrolling doesn't outrun the drawing.
    const CELL = [4, 2]; // Pixels to a cell of the simulation. The sea is seen at a low angle, so it is squashed.
    const PATCH = 12; // Pixels to a cell of the map that keeps the water calm around words.
    const STEP = 1000 / 60;
    const CALM = 4500; // How long the water keeps moving after something stirs it.

    const VERSION = "#version 300 es\nprecision highp float;\n";
    const SHEET = `${VERSION}
        in vec4 dot_;
        void main() { gl_Position = vec4(dot_.xy, 0.0, 1.0); }`;

    // One step of the waves. Red is the height, green the height before, blue the foam.
    const WAVES = `${VERSION}
        uniform sampler2D waves;
        uniform ivec2 poolSize;
        uniform vec2 cell;
        uniform float top;
        uniform ivec2 shift;
        uniform vec4 path[2]; // Where the ship and the pointer went, from and to.
        uniform vec3 stir[2]; // How wide, how hard, how much foam.
        out vec4 next;

        vec4 at(ivec2 spot, ivec2 lim) { return texelFetch(waves, clamp(spot, ivec2(0), lim), 0); }

        void main() {
            ivec2 lim = poolSize - 1;
            ivec2 spot = ivec2(gl_FragCoord.xy) + shift;
            vec4 here = at(spot, lim);
            if (any(lessThan(spot, ivec2(0))) || any(greaterThanEqual(spot, poolSize))) here = vec4(0.0);
            vec4 around = (at(spot + ivec2(1, 0), lim) + at(spot - ivec2(1, 0), lim) + at(spot + ivec2(0, 1), lim) + at(spot - ivec2(0, 1), lim)) / 4.0;

            float height = (2.0 * here.r - here.g + 1.3 * (around.r - here.r)) * 0.991;
            height = mix(height, around.r, 0.015);
            float foam = mix(here.b, around.b, 0.12) * 0.98 + max(0.0, height - 0.35) * 0.03; // Tall crests break.

            vec2 place = vec2(gl_FragCoord.x * cell.x, top + gl_FragCoord.y * cell.y) * vec2(1.0, 2.0);
            for (int i = 0; i < 2; i++) {
                vec2 from = path[i].xy * vec2(1.0, 2.0), to = path[i].zw * vec2(1.0, 2.0);
                vec2 way = to - from;
                float along = clamp(dot(place - from, way) / max(dot(way, way), 0.001), 0.0, 1.0);
                vec2 diff = place - from - way * along;
                float invW = 1.0 / stir[i].x;
                float away = dot(diff, diff) * invW * invW;
                float near = exp(-away);
                height -= near * (1.0 - away) * stir[i].y; // As much water rises around it as sinks under it.
                foam += near * stir[i].z;
            }
            // Waves run out at the edges of the pool instead of bouncing back.
            vec2 edge = min(gl_FragCoord.xy, vec2(poolSize) - gl_FragCoord.xy);
            height *= smoothstep(0.0, 12.0, min(edge.x, edge.y) + 6.0);
            next = vec4(clamp(height, -3.0, 3.0), here.r, min(foam, 1.0), 1.0);
        }`;

    // The water itself: rolling swell and fine chop that get smaller towards the horizon, lit from above.
    const WATER = `${VERSION}
        uniform sampler2D waves, calm;
        uniform vec2 view, cell, invPool;
        uniform float top, time, scale, depth;
        uniform vec3 crest, deep;
        uniform float glow;
        out vec4 paint;

        const vec3 SUN = vec3(-0.3695857, -0.6570412, 0.6570412);
        const vec2 WAY[16] = vec2[16](
            vec2(0.3894183, 0.9210610),
            vec2(0.3349882, -0.9422223),
            vec2(-0.8834547, 0.4685167),
            vec2(0.9679197, 0.2512598),
            vec2(-0.5440211, -0.8390715),
            vec2(-0.1656042, 0.9861923),
            vec2(0.7882521, -0.6153525),
            vec2(-0.9969001, -0.0786782),
            vec2(0.6819636, 0.7313861),
            vec2(-0.0088513, -0.9999608),
            vec2(-0.6689098, 0.7433436),
            vec2(0.9953511, -0.0963129),
            vec2(-0.7990215, -0.6013025),
            vec2(0.1830357, 0.9831063),
            vec2(0.5290827, -0.8485703),
            vec2(-0.9633202, 0.2683545)
        );

        float hash(vec2 p) {
            p = fract(p * vec2(0.1031, 0.1030));
            p += dot(p, p.yx + 33.33);
            return fract((p.x + p.y) * p.x);
        }

        float noise(vec2 p) {
            vec2 i = floor(p), f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
        }

        // Sixteen waves with sharp crests, from long swell to fine ripples. Each one pushes the next ones
        // together at its crest, as real waves do. Returns the slope and the height.
        vec3 swell(vec2 p) {
            vec3 sum = vec3(0.0);
            float often = 1.0, weight = 1.0, speed = 1.3, all = 0.0;
            for (int i = 0; i < 16; i++) {
                vec2 way = WAY[i];
                float phase = dot(way, p) * often + time * speed;
                float wave = exp(sin(phase) - 1.0);
                float steep = wave * cos(phase);
                p -= way * steep * weight * 0.34;
                sum += vec3(way * steep * often, wave) * weight;
                all += weight;
                weight *= 0.8;
                often *= 1.2;
                speed *= 1.07;
            }
            return sum / all;
        }

        void main() {
            vec2 place = vec2(gl_FragCoord.x / scale, top + view.y - gl_FragCoord.y / scale);
            if (place.y > depth) discard;
            float level = texture(calm, vec2(place.x / view.x, place.y / depth)).r;
            if (level < 0.01) discard;

            float far = 0.5 + place.y * 0.0007;
            vec2 p = vec2((place.x - view.x / 2.0) / far, log(far) / 0.0007 * 2.0);
            vec3 sea = swell(p * 0.026);
            vec2 slope = sea.xy * 1.5;
            float height = (sea.z - 0.42) * 3.0;

            vec2 spot = (vec2(place.x, place.y - top) / cell) * invPool;
            vec2 one = invPool;
            vec4 made = texture(waves, spot);
            vec2 lean = vec2(texture(waves, spot + vec2(one.x, 0)).r - texture(waves, spot - vec2(one.x, 0)).r,
                             texture(waves, spot + vec2(0, one.y)).r - texture(waves, spot - vec2(0, one.y)).r);
            slope += lean * 3.4;
            height += made.r;

            // Light catches the slopes that face it, and glints where they face it exactly.
            float facing = dot(normalize(vec3(-slope, 1.0)), SUN);
            float sheen = smoothstep(0.72, 1.0, facing);
            float f = max(0.0, facing);
            float f2 = f * f;
            float f4 = f2 * f2;
            float f8 = f4 * f4;
            float f16 = f8 * f8;
            float f32 = f16 * f16;
            float f64 = f32 * f32;
            float glint = f64 * f16 * f8 * f2;
            float shade = (1.0 - smoothstep(0.0, 0.8, facing)) * 0.8 + (1.0 - smoothstep(-0.8, 0.1, height)) * 0.2;

            // Foam breaks into flecks as it fades.
            float flecks = 0.0;
            if (made.b > 0.01) {
                float torn = noise(place * vec2(0.16, 0.34)) * 0.6 + noise(place * vec2(0.42, 0.85) + 9.0) * 0.4;
                flecks = smoothstep(-0.05, 0.3, made.b - torn * 0.9) * min(0.85, made.b + 0.25);
            }

            float bright = clamp(sheen * 0.3 + glint * 0.7 + smoothstep(0.05, 0.6, made.r) * 0.35, 0.0, 1.0) * glow;
            // Near words the swell calms down, but the wake of the ship still shows.
            float wake = max(level, min(1.0, level * 2.0 + 0.3) * min(1.0, abs(made.r) * 3.0 + length(lean) * 6.0));
            bright = max(bright * wake, flecks * min(1.0, level + 0.7));
            float dark = clamp(shade * 0.5, 0.0, 1.0) * wake;
            paint = vec4(deep * dark * (1.0 - bright) + crest * bright, dark + bright - dark * bright);
        }`;

    // Each dot is a point: x, y, size and how bright it may get.
    const DOT = `${VERSION}
        in vec4 dot_;
        uniform sampler2D waves;
        uniform vec2 view, cell, invPool;
        uniform float top, time, scale;
        out vec2 middle;
        out float reach, alpha;

        void main() {
            float x = dot_.x, y = dot_.y;
            float lift = (sin(x * 0.008 + time * 0.7) + sin(y * 0.021 - time * 0.9 + x * 0.004) + sin((x - y) * 0.005 + time * 0.4)) / 3.0;
            lift += clamp(textureLod(waves, (vec2(x, y - top) / cell) * invPool, 0.0).r, -1.0, 1.0) * 2.0;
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
    const PAINT = `${VERSION}
        uniform vec3 colour;
        in vec2 middle;
        in float reach, alpha;
        out vec4 paint;

        void main() {
            vec2 cover = clamp(reach + 0.5 - abs(gl_FragCoord.xy - middle), 0.0, 1.0);
            float ink = alpha * cover.x * cover.y;
            paint = vec4(colour * ink, ink);
        }`;

    canvas.className = "sea-water";
    canvas.setAttribute("aria-hidden", "true");
    document.body.prepend(canvas);

    let waves, water, dot; // The three programs.
    let sheet, points; // Their corners and dots.
    let calm;
    let pools = []; // The simulation reads one and writes the other.
    let size = [0, 0];
    let rows = [];
    let dots = 0;
    let depth = 0;
    let width = 0;
    let pageHeight = 0;
    let height = 0;
    let top = 0;
    let shift = 0;
    let topInView = true;
    let clock = 4000; // Only runs while the sea does, so it never jumps after a pause.
    let owed = 0; // Time the simulation still has to catch up on.
    let stirred = -CALM;
    let last = 0;
    let frame = 0;
    let sharpness = Math.min(devicePixelRatio, 1.5);
    let slow = { frames: 0, time: 0 };
    const pathBuf = new Float32Array(8);
    const stirBuf = new Float32Array(6);
    const pixelBuf = new Uint8Array(4);

    function program(vertex, fragment) {
        const made = gl.createProgram();
        for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            gl.attachShader(made, shader);
        }
        gl.bindAttribLocation(made, 0, "dot_");
        gl.linkProgram(made);
        const uniform = {};
        for (let i = 0; i < gl.getProgramParameter(made, gl.ACTIVE_UNIFORMS); i++) {
            const name = gl.getActiveUniform(made, i).name.replace("[0]", "");
            uniform[name] = gl.getUniformLocation(made, name);
        }
        return { made, uniform };
    }

    function texture(filter) {
        const made = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, made);
        for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, filter);
        for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, name, gl.CLAMP_TO_EDGE);
        return made;
    }

    // Runs again if the browser takes the graphics card away for a while.
    function prepare() {
        allowHeights();
        waves = program(SHEET, WAVES);
        water = program(SHEET, WATER);
        dot = program(DOT, PAINT);
        sheet = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, sheet);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 0, 0, 3, -1, 0, 0, -1, 3, 0, 0]), gl.STATIC_DRAW);
        points = gl.createBuffer();
        gl.enableVertexAttribArray(0);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        calm = texture(gl.LINEAR);
        pools = [0, 1].map(() => ({ picture: texture(gl.LINEAR), target: gl.createFramebuffer() }));
        size = [0, 0];
    }

    // Water near words is calmer, so the text stays easy to read.
    function quiet(x, y, words, reach) {
        let level = 1;
        for (const box of words) {
            const dx = Math.max(box.left - x, 0, x - box.right);
            const dy = Math.max(box.top - y, 0, y - box.bottom);
            level = Math.min(level, 0.1 + Math.hypot(dx, dy) / reach);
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
        depth = document.querySelector(".sea")?.offsetHeight ?? 0;

        rows = [];
        const spots = [];
        for (let y = 40; y < pageHeight; ) {
            const near = Math.min(1, y / 1300);
            const gap = 15 + near * 11;
            const strength = Math.min(1, y / 260) * Math.max(0.5, Math.min(1, 1 - (y - depth + 160) / 320));
            const nearby = words.filter((box) => box.top < y + 40 && box.bottom > y - 40);
            rows.push({ y, first: spots.length / 4 });
            for (let x = (width / 2) % gap; x < width; x += gap) {
                spots.push(x, y, 1 + near * 0.9, strength * quiet(x, y, nearby, 40));
            }
            y += 9 + near * 9;
        }
        dots = spots.length / 4;
        gl.bindBuffer(gl.ARRAY_BUFFER, points);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(spots), gl.STATIC_DRAW);

        const [across, down] = [Math.ceil(width / PATCH), Math.max(1, Math.ceil(depth / PATCH))];
        const levels = new Uint8Array(across * down);
        for (let row = 0; row < down; row++) {
            const y = ((row + 0.5) * depth) / down;
            const strength = Math.min(1, y / 320) * Math.min(1, (depth - y) / 260);
            const nearby = words.filter((box) => box.top < y + 90 && box.bottom > y - 90);
            for (let i = 0; i < across; i++) {
                levels[row * across + i] = 255 * strength * quiet(((i + 0.5) * width) / across, y, nearby, 90);
            }
        }
        gl.bindTexture(gl.TEXTURE_2D, calm);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, across, down, 0, gl.RED, gl.UNSIGNED_BYTE, levels);

        height = 0;
        recolour();
        fit();
    }

    // The canvas only ever grows, so a phone's address bar sliding away doesn't redo the work.
    function fit() {
        const needed = Math.min(pageHeight, innerHeight + 2 * SPARE);
        if (needed > height) {
            height = needed;
            canvas.width = width * sharpness;
            canvas.height = height * sharpness;
            canvas.style.width = `${width}px`;
            canvas.style.height = `${height}px`;
            flood();
        }
        follow(true);
    }

    // Still water, in a pool that covers the canvas.
    function flood() {
        const wanted = [Math.ceil(width / CELL[0]), Math.ceil(height / CELL[1])];
        if (`${wanted}` === `${size}`) return;
        size = wanted;
        for (const { picture, target } of pools) {
            gl.bindTexture(gl.TEXTURE_2D, picture);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, ...size, 0, gl.RGBA, gl.HALF_FLOAT, null);
            gl.bindFramebuffer(gl.FRAMEBUFFER, target);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, picture, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
        }
    }

    function recolour() {
        const read = (name) => {
            canvas.style.color = `var(${name})`;
            return getComputedStyle(canvas).color.match(/[\d.]+/g).slice(0, 3).map((part) => part / 255);
        };
        gl.useProgram(dot.made);
        gl.uniform3f(dot.uniform.colour, ...read("--light"));
        gl.useProgram(water.made);
        gl.uniform3f(water.uniform.crest, ...read("--crest"));
        gl.uniform3f(water.uniform.deep, ...read("--deep"));
        gl.uniform1f(water.uniform.glow, parseFloat(getComputedStyle(canvas).getPropertyValue("--glow")));
    }

    // Moves the canvas only when the window nears its edge. In between, it scrolls with the page.
    function follow(always) {
        const lowest = pageHeight - height;
        const wanted = Math.round(Math.max(0, Math.min(scrollY - (height - innerHeight) / 2, lowest)) / CELL[1]) * CELL[1];
        const room = Math.min(scrollY - top, top + height - scrollY - innerHeight);
        if (always || (room < SPARE / 2 && wanted !== top)) {
            shift += (wanted - top) / CELL[1];
            top = wanted;
            canvas.style.top = `${top}px`;
            if (shift) step([]);
            draw();
        }
    }

    function use({ made, uniform }, buffer) {
        gl.useProgram(made);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, pools[0].picture);
        gl.uniform1i(uniform.waves, 0);
        if (uniform.invPool) gl.uniform2f(uniform.invPool, 1 / size[0], 1 / size[1]);
        if (uniform.poolSize) gl.uniform2i(uniform.poolSize, size[0], size[1]);
        gl.uniform2f(uniform.cell, ...CELL);
        gl.uniform1f(uniform.top, top);
        gl.uniform2f(uniform.view, width, height);
        gl.uniform1f(uniform.time, clock / 1000);
        gl.uniform1f(uniform.scale, sharpness);
    }

    // Moves the waves on by one step, with what stirred them since the last one.
    function step(stirs) {
        use(waves, sheet);
        pathBuf.fill(-9999);
        stirBuf[0] = 1;
        stirBuf[1] = 0;
        stirBuf[2] = 0;
        stirBuf[3] = 1;
        stirBuf[4] = 0;
        stirBuf[5] = 0;
        stirs.forEach((each, i) => {
            pathBuf.set(each.path, i * 4);
            stirBuf.set(each.stir, i * 3);
        });
        gl.uniform4fv(waves.uniform.path, pathBuf);
        gl.uniform3fv(waves.uniform.stir, stirBuf);
        gl.uniform2i(waves.uniform.shift, 0, shift);
        shift = 0;
        gl.bindFramebuffer(gl.FRAMEBUFFER, pools[1].target);
        gl.viewport(0, 0, ...size);
        gl.disable(gl.BLEND);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        pools.reverse();
    }

    function findRow(y) {
        let lo = 0;
        let hi = rows.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (rows[mid].y > y) hi = mid;
            else lo = mid + 1;
        }
        return rows[lo]?.first ?? dots;
    }

    function draw() {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clear(gl.COLOR_BUFFER_BIT);
        if (top < depth) {
            use(water, sheet);
            gl.uniform1f(water.uniform.depth, depth);
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_2D, calm);
            gl.uniform1i(water.uniform.calm, 1);
            const cut = Math.max(0, Math.floor((top + height - depth) * sharpness));
            if (cut > 0) {
                gl.enable(gl.SCISSOR_TEST);
                gl.scissor(0, cut, canvas.width, Math.max(0, canvas.height - cut));
            }
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            if (cut > 0) gl.disable(gl.SCISSOR_TEST);
        }
        use(dot, points);
        gl.enable(gl.BLEND);
        const first = findRow(top - 20);
        const end = findRow(top + height + 20);
        gl.drawArrays(gl.POINTS, first, end - first);
    }

    // Beside the text of a long page the water rests until something stirs it.
    const moving = () => !still.matches && !document.hidden && (topInView || clock - stirred < CALM);

    function run() {
        if (frame || !moving()) return;
        last = performance.now();
        slow = { frames: -10, time: 0 };
        frame = requestAnimationFrame(tick);
    }

    function tick(now) {
        frame = 0;
        const passed = Math.max(0, now - last);
        const spent = Math.min(passed, 100);
        last = now;
        clock += spent;
        owed = Math.min(owed + spent, 5 * STEP);
        const steps = Math.floor(owed / STEP);
        for (let i = 0; i < steps; i++) step([ship, pointer].map((each) => each.next(steps - i)));
        owed -= steps * STEP;
        draw();
        ease(passed);
        if (moving()) frame = requestAnimationFrame(tick);
    }

    // How long the graphics card takes for one picture. Reading a pixel back makes it finish first.
    function cost() {
        const start = performance.now();
        draw();
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixelBuf);
        return performance.now() - start;
    }

    // A graphics card that can't keep up gets fewer pixels to fill. Browsers also slow pages down to
    // save power, and fewer pixels wouldn't help then, so the card itself is timed before that.
    function ease(passed) {
        if (++slow.frames <= 0 || passed > 1000) return;
        slow.time += passed;
        if (slow.frames < 50) return;
        if (slow.time / slow.frames > 22 && sharpness > 1 && cost() > 12) {
            sharpness = Math.max(1, sharpness - 0.5);
            height = 0;
            fit();
        }
        slow = { frames: 0, time: 0 };
    }

    const REST = { path: [-9999, -9999, -9999, -9999], stir: [1, 0, 0] };

    // Something that moves through the water. The faster it goes, the more it stirs.
    function mover(wide, push, foam) {
        let from = null;
        let to = null;
        return {
            go(x, y) {
                if (still.matches) return;
                if (!from || Math.hypot(x - to.x, y - to.y) > 400) from = { x, y };
                to = { x, y };
                stirred = clock;
                run();
            },
            // Its way since the last step, shared out over the steps still to come.
            next(left) {
                if (!to) return REST;
                const start = from;
                from = { x: start.x + (to.x - start.x) / left, y: start.y + (to.y - start.y) / left };
                const pace = Math.sqrt(Math.min(1, Math.hypot(from.x - start.x, (from.y - start.y) * 2) / 9));
                return { path: [start.x, start.y, from.x, from.y], stir: [wide, push * pace, foam * pace] };
            },
        };
    }

    // The pointer lets a drop fall every so often, and each one sends out a ring.
    function dripper(apart, wide, push) {
        let from = null;
        let drops = [];
        return {
            go(x, y) {
                if (still.matches || (from && Math.hypot(x - from.x, y - from.y) < apart)) return;
                from = { x, y };
                drops = [...drops, from].slice(-6);
                stirred = clock;
                run();
            },
            splash(x, y, size = wide, force = push, foam = 0) {
                if (still.matches) return;
                drops = [...drops, { x, y, wide: size, push: force, foam }].slice(-6);
                stirred = clock;
                run();
            },
            next() {
                const drop = drops.shift();
                return drop
                    ? { path: [drop.x, drop.y, drop.x, drop.y], stir: [drop.wide ?? wide, drop.push ?? push, drop.foam ?? 0] }
                    : REST;
            },
        };
    }

    const ship = mover(18, 0.5, 0.17);
    const pointer = dripper(80, 24, 1.5);
    document.addEventListener("wake", ({ detail }) => ship.go(detail.x, detail.y));
    document.addEventListener("pointermove", ({ pageX, pageY }) => pointer.go(pageX, pageY));
    document.addEventListener("splash", ({ detail }) =>
        pointer.splash(detail.x, detail.y, detail.wide ?? 42, detail.push ?? 2.6, detail.foam ?? 0.6),
    );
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
    document.addEventListener("visibilitychange", run);

    const sea = document.querySelector(".sea");
    if (sea) {
        new IntersectionObserver(([entry]) => {
            topInView = entry.isIntersecting;
            run();
        }).observe(sea);
    }
    run();
})();
