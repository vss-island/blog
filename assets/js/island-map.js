// The sea on the home page as a small game. You sail the ship between the islands, and each one
// opens its log when you arrive. The route's points are the .way elements, which the stylesheet positions.
(() => {
    const sea = document.querySelector(".sea");
    const [route, pulse] = sea.querySelectorAll(".sea-route path");
    const ship = sea.querySelector(".ship");
    const islands = [...sea.querySelectorAll(".island")];
    const logs = islands.map((island) => island.querySelector(".log"));
    const phone = matchMedia("(max-width: 759px)");
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    const KEYS = {
        ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
        a: [-1, 0], d: [1, 0], w: [0, -1], s: [0, 1],
    };
    const SPEED = 380; // Pixels a second.
    const NEAR = 64; // How close to a dock counts as arriving.

    let docks = [];
    let at = { x: 0, y: 0 };
    let speed = { x: 0, y: 0 };
    let docked = 0; // The island the ship is at, or -1 on the open sea.
    let open = -1;
    let frame = 0;
    let steering = false;
    const held = new Set();

    // Which islands you have been to, kept for your next visit where the browser allows it.
    const explored = new Set();
    try {
        for (const name of JSON.parse(localStorage.getItem("explored-islands")) ?? []) explored.add(name);
    } catch {}

    function showProgress() {
        islands.forEach((island) => island.classList.toggle("explored", explored.has(island.dataset.name)));
        const found = islands.filter((island) => explored.has(island.dataset.name)).length;
        sea.querySelector(".sea-count").textContent =
            found === islands.length ? `You've explored all ${found} islands.` : `${found} of ${islands.length} islands explored.`;
    }

    function explore(i) {
        const { name } = islands[i].dataset;
        if (explored.has(name)) return;
        explored.add(name);
        try {
            localStorage.setItem("explored-islands", JSON.stringify([...explored]));
        } catch {}
        showProgress();
    }

    // A smooth segment from b to c. Handles scale with the segment, so short hops don't kink.
    const curve = (a, b, c, d) => {
        const reach = Math.min(64, Math.hypot(c[0] - b[0], c[1] - b[1]) * 0.36);
        const handle = (from, to, sign, [x, y]) => {
            const size = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
            return `${x + (sign * reach * (to[0] - from[0])) / size} ${y + (sign * reach * (to[1] - from[1])) / size}`;
        };
        return `C${handle(a, c, 1, b)} ${handle(b, d, -1, c)} ${c[0]} ${c[1]}`;
    };

    function place(x, y) {
        const turn = x - at.x;
        if (Math.abs(turn) > 0.5) ship.classList.toggle("west", turn < 0);
        at = { x, y };
        ship.style.translate = `${x}px ${y}px`;
        sea.dispatchEvent(new CustomEvent("wake", { bubbles: true, detail: at }));
    }

    function chart() {
        const box = sea.getBoundingClientRect();
        const points = [];
        docks = [];
        for (const way of sea.querySelectorAll(".way")) {
            const { x, y } = way.getBoundingClientRect();
            const point = [x - box.x, y - box.y];
            if (getComputedStyle(way).getPropertyValue("--dock").trim() === "1") docks.push({ x: point[0], y: point[1] });
            points.push(point);
        }
        let path = `M${points[0]}`;
        for (let i = 1; i < points.length; i++) {
            path += curve(points[i - 2] ?? points[i - 1], points[i - 1], points[i], points[i + 1] ?? points[i]);
        }
        route.setAttribute("d", path);
        pulse.setAttribute("d", path);

        // A new layout moves the docks, so a ship at one moves with it.
        if (docked >= 0) {
            stop();
            place(docks[docked].x, docks[docked].y);
            ship.classList.remove("west");
        }
        ship.classList.add("ready");
    }

    function stop() {
        cancelAnimationFrame(frame);
        frame = 0;
        speed = { x: 0, y: 0 };
    }

    // Sails to a point in a gentle curve, then calls `arrived`.
    function sail(to, arrived) {
        stop();
        const from = at;
        const distance = Math.hypot(to.x - from.x, to.y - from.y);
        if (still.matches || distance < 1) {
            place(to.x, to.y);
            return arrived?.();
        }
        const bend = Math.min(60, distance * 0.15);
        const duration = Math.min(1700, 450 + distance * 1.6);
        const start = performance.now();
        const step = (now) => {
            const t = Math.min(1, Math.max(0, (now - start) / duration));
            const eased = t * t * (3 - 2 * t);
            place(from.x + (to.x - from.x) * eased, from.y + (to.y - from.y) * eased + Math.sin(Math.PI * eased) * bend);
            if (t < 1) {
                frame = requestAnimationFrame(step);
            } else {
                frame = 0;
                arrived?.();
            }
        };
        frame = requestAnimationFrame(step);
    }

    function closeLog(giveFocus) {
        if (open < 0) return;
        const island = islands[open];
        logs[open].hidden = true;
        island.classList.remove("open");
        open = -1;
        if (giveFocus && document.activeElement !== ship) island.querySelector("a").focus({ preventScroll: true });
    }

    function openLog(i, takeFocus) {
        if (open !== i) closeLog(false);
        open = i;
        logs[i].hidden = false;
        islands[i].classList.add("open");
        explore(i);
        // With a mouse or a finger the ship keeps the arrow keys. From the keyboard, the log is read next.
        (takeFocus ? logs[i] : ship).focus({ preventScroll: true });
        // On phones the log covers the bottom of the screen, so the island moves up instead.
        const [target, block] = phone.matches ? [islands[i], "start"] : [logs[i], "nearest"];
        target.scrollIntoView({ block, behavior: still.matches ? "auto" : "smooth" });
    }

    function visit(i, takeFocus) {
        steering = false;
        if (open !== i) closeLog(false);
        docked = i;
        sail(docks[i], () => openLog(i, takeFocus));
    }

    // Steering: the ship picks up speed while a key is held and glides to a stop after.
    function steer() {
        if (frame && steering) return;
        stop();
        steering = true;
        let last = performance.now();
        const step = (now) => {
            const seconds = Math.min(0.05, Math.max(0, (now - last) / 1000));
            last = now;
            let [x, y] = [0, 0];
            for (const key of held) {
                x += KEYS[key][0];
                y += KEYS[key][1];
            }
            const size = Math.hypot(x, y) || 1;
            const ease = 1 - Math.exp(-seconds * 5);
            speed.x += ((x / size) * SPEED - speed.x) * ease;
            speed.y += ((y / size) * SPEED - speed.y) * ease;
            place(
                Math.max(50, Math.min(sea.clientWidth - 50, at.x + speed.x * seconds)),
                Math.max(150, Math.min(sea.clientHeight - 30, at.y + speed.y * seconds)),
            );
            keepInView();

            const near = docks.findIndex((dock) => Math.hypot(dock.x - at.x, dock.y - at.y) < NEAR);
            if (near !== docked) {
                docked = near;
                if (near >= 0) openLog(near, false);
                else closeLog(false);
            }
            if (held.size || Math.hypot(speed.x, speed.y) > 6) {
                frame = requestAnimationFrame(step);
            } else {
                frame = 0;
                steering = false;
            }
        };
        frame = requestAnimationFrame(step);
    }
    function keepInView() {
        const y = at.y + sea.getBoundingClientRect().top;
        const past = Math.min(0, y - 170) + Math.max(0, y - innerHeight + 130);
        if (past) scrollBy({ top: past, behavior: "instant" });
    }

    islands.forEach((island, i) => {
        island.querySelector("a").addEventListener("click", (event) => {
            if (event.ctrlKey || event.metaKey || event.shiftKey) return; // Still a link, for a new tab.
            event.preventDefault();
            visit(i, event.detail === 0);
        });
        logs[i].querySelector(".log-close").addEventListener("click", () => closeLog(true));
        logs[i].querySelector(".log-next").addEventListener("click", (event) => visit((i + 1) % islands.length, event.detail === 0));
    });

    // A click on open water sends the ship there and gives you the arrow keys.
    sea.addEventListener("click", (event) => {
        if (event.target.closest("a, button, .log, .sea-greeting, .sea-guide")) return;
        const box = sea.getBoundingClientRect();
        const to = { x: event.clientX - box.x, y: Math.max(150, event.clientY - box.y) };
        const near = docks.findIndex((dock) => Math.hypot(dock.x - to.x, dock.y - to.y) < NEAR);
        steering = false;
        ship.focus({ preventScroll: true });
        if (near >= 0) return visit(near, false);
        closeLog(false);
        docked = -1;
        sail(to);
    });

    sea.addEventListener("keydown", (event) => {
        if (event.key === "Escape") return closeLog(true);
        const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
        if (!KEYS[key] || document.activeElement !== ship || event.ctrlKey || event.metaKey || event.altKey) return;
        event.preventDefault();
        held.add(key);
        steer();
    });
    addEventListener("keyup", (event) => held.delete(event.key.length === 1 ? event.key.toLowerCase() : event.key));
    ship.addEventListener("blur", () => held.clear());

    // On phones, the ship follows you down the page until you open a log.
    const visible = new IntersectionObserver((entries) => {
        if (!phone.matches || !docks.length || open >= 0) return;
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            docked = islands.indexOf(entry.target);
            sail(docks[docked]);
        }
    }, { rootMargin: "-50% 0px -50% 0px" });

    const guide = sea.querySelector(".sea-guide");
    const help = () => {
        guide.querySelector(".sea-help").textContent = phone.matches
            ? "Tap an island to sail there."
            : "Click an island to sail there, or click the water and steer with the arrow keys.";
    };
    guide.hidden = false;
    help();
    phone.addEventListener("change", help);
    showProgress();

    new ResizeObserver(chart).observe(sea);
    islands.forEach((island) => visible.observe(island));
})();
