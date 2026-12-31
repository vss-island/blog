// The sea on the home page as a small game. You sail the ship along the route, past one island after
// another, and the one you chose opens its log when you arrive. The route's points are the .way elements, which the stylesheet positions.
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
    const CRUISE = 460; // Speed along the route, in pixels a second. Long trips go faster.
    const LONGEST = 5.5; // Seconds, about, for the longest trip.
    const SAMPLE = 6; // Pixels between the points the route is measured at.

    let docks = [];
    let middles = []; // The point of the route right in front of each island.
    let course = []; // Points along the route, a fixed distance apart.
    let pace = 0; // How fast the ship looks to be going, from 0 to 1.
    let bow = 0; // How far ahead of its middle the ship cuts the water. Negative when it faces west.
    let moved = 0; // When the ship last moved.
    let settling = 0;
    let at = { x: 0, y: 0 };
    let speed = { x: 0, y: 0 };
    let docked = 0; // The island the ship is at, or -1 on the open sea.
    let open = -1;
    let frame = 0;
    let steering = false;
    let landing = null; // What happens when the ship arrives.
    let chosen = false; // Whether the ship is on a trip you asked for.
    let watching = false; // Whether the page follows the ship.
    let wandered = false; // Whether you scrolled away during this trip.
    let scrolled = 0; // Where the page was left. Anywhere else means that you scrolled.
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
        const now = performance.now();
        const seconds = Math.min(0.1, Math.max(0.004, (now - moved) / 1000));
        const turn = x - at.x;
        const fast = Math.min(1, Math.hypot(turn, y - at.y) / seconds / 600);
        moved = now;
        if (Math.abs(turn) > 0.5) ship.classList.toggle("west", turn < 0);
        const ahead = ship.clientWidth * (ship.classList.contains("west") ? -0.3 : 0.3);
        bow += (ahead - bow) * (1 - Math.exp(-seconds * 9));
        at = { x, y };
        ship.style.translate = `${x}px ${y}px`;
        surge(pace + (fast - pace) * (1 - Math.exp(-seconds * 7)));
        sea.dispatchEvent(new CustomEvent("wake", { bubbles: true, detail: { x: x + bow, y } }));
        islands.forEach((island, i) => {
            island.classList.toggle("passing", frame > 0 && gap(middles[i], at) < NEAR * 1.6);
        });
        ship.classList.add("sailing");
        clearTimeout(settling);
        settling = setTimeout(settle, 120);
    }

    // The faster the ship goes, the higher its bow and the water it throws up.
    function surge(to) {
        pace = to;
        ship.style.setProperty("--pace", still.matches ? 0 : pace.toFixed(3));
    }

    // Lets the bow back down once the ship stands still. The stylesheet makes that gradual.
    function settle() {
        surge(0);
        ship.classList.remove("sailing");
        islands.forEach((island) => island.classList.remove("passing"));
    }

    function chart() {
        const box = sea.getBoundingClientRect();
        const points = [];
        docks = [];
        middles = [];
        for (const way of sea.querySelectorAll(".way")) {
            const { x, y } = way.getBoundingClientRect();
            const point = [x - box.x, y - box.y];
            if (getComputedStyle(way).getPropertyValue("--dock").trim() === "1") docks.push({ x: point[0], y: point[1] });
            points.push(point);
        }
        for (let i = 0; i < points.length; i += 2) {
            middles.push({ x: (points[i][0] + points[i + 1][0]) / 2, y: (points[i][1] + points[i + 1][1]) / 2 });
        }
        let path = `M${points[0]}`;
        for (let i = 1; i < points.length; i++) {
            path += curve(points[i - 2] ?? points[i - 1], points[i - 1], points[i], points[i + 1] ?? points[i]);
        }
        route.setAttribute("d", path);
        pulse.setAttribute("d", path);
        const length = route.getTotalLength();
        const parts = Math.max(1, Math.round(length / SAMPLE));
        course = Array.from({ length: parts + 1 }, (_, i) => {
            const { x, y } = route.getPointAtLength((length * i) / parts);
            return { x, y };
        });

        // A new layout moves the docks, so a ship at one moves with it.
        if (docked >= 0) {
            const arrived = landing;
            stop();
            place(docks[docked].x, docks[docked].y);
            ship.classList.remove("west");
            arrived?.();
        }
        ship.classList.add("ready");
    }

    function stop() {
        cancelAnimationFrame(frame);
        frame = 0;
        chosen = false;
        landing = null;
        speed = { x: 0, y: 0 };
    }

    const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const smooth = (t) => t * t * (3 - 2 * t);
    const closest = (points, spot) => points.reduce((best, point, i) => (gap(point, spot) < gap(points[best], spot) ? i : best), 0);

    // The way to a point: onto the route, along it past every island in between, and off it again.
    function plot(to) {
        const [first, last] = [closest(course, at), closest(course, to)];
        const steps = Math.max(1, Math.abs(last - first), Math.ceil(gap(at, to) / SAMPLE));
        const blend = Math.min(1, 240 / (Math.abs(last - first) * SAMPLE || 1));
        const [join, leave] = [course[first], course[last]];
        const way = [];
        for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const spot = course[Math.round(first + (last - first) * t)];
            const off = 1 - smooth(Math.min(1, t / blend));
            const out = smooth(Math.max(0, 1 - (1 - t) / blend));
            way.push({
                x: spot.x + (at.x - join.x) * off + (to.x - leave.x) * out,
                y: spot.y + (at.y - join.y) * off + (to.y - leave.y) * out,
            });
        }
        return way;
    }

    // Sails to a point, slowing down past each island on the way, then calls `arrived`.
    function sail(to, { arrived, longest = LONGEST, watch = false } = {}) {
        stop();
        if (still.matches || gap(at, to) < 1) {
            place(to.x, to.y);
            return arrived?.();
        }
        const way = plot(to);
        const marks = [0];
        for (let i = 1; i < way.length; i++) marks.push(marks[i - 1] + gap(way[i - 1], way[i]));
        const total = marks.at(-1);
        const passed = middles
            .map((middle) => closest(way, middle))
            .filter((i, n) => gap(way[i], middles[n]) < NEAR / 2 && marks[i] > 90 && total - marks[i] > 90)
            .map((i) => marks[i]);
        const cruise = Math.max(CRUISE, (total * 1.35) / longest);

        // The page keeps up with the ship if you were watching it, until you scroll away yourself.
        const { top } = sea.getBoundingClientRect();
        chosen = watch;
        landing = arrived;
        wandered = false;
        watching = watch && at.y + top > 0 && at.y + top < innerHeight;
        if (watching) scrollTo({ top: scrollY, behavior: "instant" }); // Ends a smooth scroll that is still going.
        scrolled = scrollY;

        let [sailed, i, last] = [0, 0, performance.now()];
        const step = (now) => {
            const seconds = Math.min(0.05, Math.max(0, (now - last) / 1000));
            last = now;
            const ends = Math.min(1, 0.16 + sailed / 130, 0.1 + (total - sailed) / 170);
            const beside = Math.max(0, ...passed.map((mark) => Math.exp(-(((sailed - mark) / 80) ** 2))));
            sailed = Math.min(total, sailed + cruise * ends * (1 - beside * 0.6) * seconds);
            while (i < way.length - 2 && marks[i + 1] < sailed) i++;
            const t = Math.min(1, (sailed - marks[i]) / (marks[i + 1] - marks[i] || 1));
            place(way[i].x + (way[i + 1].x - way[i].x) * t, way[i].y + (way[i + 1].y - way[i].y) * t);
            if (watching && Math.abs(scrollY - scrolled) >= 2) {
                watching = false;
                wandered = true;
            }
            if (watching) keepInView();
            scrolled = scrollY;
            if (total - sailed > 0.5) {
                frame = requestAnimationFrame(step);
            } else {
                frame = 0;
                chosen = false;
                place(to.x, to.y);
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
        if (wandered) return; // The page stays where you put it.
        // On phones the log covers the bottom of the screen, so the island moves up instead.
        const [target, block] = phone.matches ? [islands[i], "start"] : [logs[i], "nearest"];
        target.scrollIntoView({ block, behavior: still.matches ? "auto" : "smooth" });
    }

    function visit(i, takeFocus) {
        steering = false;
        wandered = false;
        if (open !== i) closeLog(false);
        docked = i;
        sail(docks[i], { arrived: () => openLog(i, takeFocus), watch: true });
    }

    // Steering: the ship picks up speed while a key is held and glides to a stop after.
    function steer() {
        if (frame && steering) return;
        stop();
        steering = true;
        wandered = false;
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

    // A click on open water sends the ship there, along the route, and gives you the arrow keys.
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
        sail(to, { watch: true });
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
        if (!phone.matches || !docks.length || open >= 0 || chosen) return;
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            docked = islands.indexOf(entry.target);
            sail(docks[docked], { longest: 1.2 });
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
