// Draws the light trail between the islands and flies the ship along it.
// The route's points are the .way elements, which the stylesheet positions.
(() => {
    const sea = document.querySelector(".sea");
    const [route, pulse] = sea.querySelectorAll(".sea-route path");
    const ship = sea.querySelector(".ship");
    const islands = [...sea.querySelectorAll(".island")];
    const phone = matchMedia("(max-width: 759px)");
    const still = matchMedia("(prefers-reduced-motion: reduce)");

    let docks = [];
    let length = 0;
    let position = 0;
    let current = 0;
    let frame = 0;

    // A smooth segment from b to c. Handles scale with the segment, so short hops don't kink.
    const curve = (a, b, c, d) => {
        const reach = Math.min(64, Math.hypot(c[0] - b[0], c[1] - b[1]) * 0.36);
        const handle = (from, to, sign, [x, y]) => {
            const size = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
            return `${x + (sign * reach * (to[0] - from[0])) / size} ${y + (sign * reach * (to[1] - from[1])) / size}`;
        };
        return `C${handle(a, c, 1, b)} ${handle(b, d, -1, c)} ${c[0]} ${c[1]}`;
    };

    function place(at) {
        position = at;
        const { x, y } = route.getPointAtLength(at);
        ship.style.translate = `${x}px ${y}px`;
        sea.dispatchEvent(new CustomEvent("wake", { bubbles: true, detail: { x, y } }));
    }

    function draw() {
        const box = sea.getBoundingClientRect();
        const points = [];
        const dockPoints = [];
        for (const way of sea.querySelectorAll(".way")) {
            const { x, y } = way.getBoundingClientRect();
            if (getComputedStyle(way).getPropertyValue("--dock").trim() === "1") dockPoints.push(points.length);
            points.push([x - box.x, y - box.y]);
        }

        const progress = length ? position / length : 0;
        let path = `M${points[0]}`;
        docks = dockPoints[0] === 0 ? [0] : [];
        for (let i = 1; i < points.length; i++) {
            path += curve(points[i - 2] ?? points[i - 1], points[i - 1], points[i], points[i + 1] ?? points[i]);
            if (dockPoints.includes(i)) {
                route.setAttribute("d", path);
                docks.push(route.getTotalLength());
            }
        }
        route.setAttribute("d", path);
        pulse.setAttribute("d", path);
        length = route.getTotalLength();

        // Mid-voyage, keep the same share of the route; otherwise stay docked.
        place(frame ? progress * length : docks[current]);
        if (frame) sail(current);
        ship.classList.add("ready");
    }

    function sail(to) {
        current = to;
        cancelAnimationFrame(frame);
        frame = 0;
        const from = position;
        const distance = docks[to] - from;
        if (still.matches || Math.abs(distance) < 1) return place(docks[to]);

        const duration = Math.min(2600, 500 + Math.abs(distance) * 2);
        const start = performance.now();
        const step = (now) => {
            const t = Math.min(1, Math.max(0, (now - start) / duration));
            const before = route.getPointAtLength(position).x;
            place(from + distance * (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2));
            const dx = route.getPointAtLength(position).x - before;
            if (Math.abs(dx) > 0.5) ship.classList.toggle("west", dx < 0);
            frame = t < 1 ? requestAnimationFrame(step) : 0;
        };
        frame = requestAnimationFrame(step);
    }

    // With a pointer or keyboard, the ship visits the island you point at.
    islands.forEach((island, i) => {
        island.addEventListener("pointerenter", (event) => event.pointerType === "mouse" && sail(i));
        island.addEventListener("focusin", () => sail(i));
    });

    // On phones, it follows you down the page.
    const visible = new IntersectionObserver((entries) => {
        if (!phone.matches || !docks.length) return;
        for (const entry of entries) {
            if (entry.isIntersecting) sail(islands.indexOf(entry.target));
        }
    }, { rootMargin: "-50% 0px -50% 0px" });

    // Turning reduced motion on mid-voyage docks the ship at once.
    still.addEventListener("change", () => sail(current));

    new ResizeObserver(draw).observe(sea);
    islands.forEach((island) => visible.observe(island));
})();
