export const staleAfterMs = 15000;
export const time = ms => new Date(ms).toLocaleTimeString("en-GB");

export function thresholdStatus(command, sample, unavailable) {
    if (!command) return "Command service unavailable";
    const value = command.soundThresholdRms + " RMS";
    if (command.status === "pending") return "Awaiting board · " + value;
    if (command.status === "rejected") return "Board rejected · " + value;
    if (unavailable || !sample) return "Waiting for fresh telemetry";
    if (command.status !== "applied") return "Adjust threshold · 20–200 RMS";
    // A reboot or local slider gesture can supersede a successful command.
    if (sample.soundThresholdRms === command.soundThresholdRms) return "Board confirmed · " + value;
    if (sample.time < Date.parse(command.observedAt)) return "Waiting for telemetry · " + value;
    return "Last remote setting · " + value;
}

// Anchor to the latest receipt so loss of connectivity leaves the last plot visible.
// Keep the retained history intact for the ledger, including earlier boots.
export function liveWindow(history) {
    if (!history.length) return [];
    const last = history.at(-1);
    const cutoff = last.time - 5 * 60_000;
    let start = history.length - 1;
    while (start > 0) {
        const prev = history[start-1];
        if (prev.bootId !== last.bootId || prev.time < cutoff || prev.time > history[start].time) break;
        --start;
    }
    return history.slice(start);
}

const fields = {
    temperature: { key: "temperatureC", precision: 1, unit: "°C", span: 1.2 },
    sound: { key: "soundRms", precision: 0, unit: "RMS", span: 40 }
};
let nextId = 0;

// Horizontal tangents at extrema keep the curve within actual sample bounds.
function curve(points) {
    const slopes = points.map(([x,y], i) => {
        if (!i || i === points.length - 1) return 0;
        const [px,py] = points[i-1], [nx,ny] = points[i+1];
        if (x===px || nx===x) return 0;
        const a = (y-py)/(x-px), b = (ny-y)/(nx-x);
        return a*b > 0 ? 2*a*b/(a+b) : 0;
    });
    let path = 'M' + points[0];
    for (let i=1; i<points.length; i++) {
        const [px,py] = points[i-1], [x,y] = points[i], d = (x-px)/3;
        path += ` C${px+d},${py+slopes[i-1]*d} ${x-d},${y-slopes[i]*d} ${x},${y}`;
    }
    return path;
}

export class Chart {
    constructor(element, type) {
        this.element = element;
        this.type = type;
        this.field = fields[type];
        this.id = 'shade' + (++nextId);
        this.samples = [];
        this.observer = new ResizeObserver(() => this.draw());
        this.observer.observe(element);
        element.tabIndex = 0;
        element.setAttribute("role", "group");
        element.onpointermove = e => {
            if (!this.positions?.length) return;
            const pointer = e.clientX - element.getBoundingClientRect().left;
            this.inspect(this.positions.reduce((best,x,i) =>
                Math.abs(x-pointer) < Math.abs(this.positions[best]-pointer) ? i : best, 0));
        };
        element.onpointerleave = element.onblur = () => this.inspect(null);
        element.onkeydown = e => {
            if (e.key === "Escape") return this.inspect(null);
            if (!["ArrowLeft","ArrowRight"].includes(e.key)) return;
            e.preventDefault();
            this.inspect(Math.max(0, Math.min(this.samples.length-1,
                (this.selected ?? this.samples.length) + (e.key === "ArrowLeft" ? -1 : 1))));
        };
    }

    inspect(i) {
        const tip = this.element.querySelector(".tooltip");
        if (!tip) return;
        this.selected = i;
        const s = this.samples[i];
        tip.hidden = !s;
        const marker = this.element.querySelector(".marker");
        marker.style.display = s ? "" : "none";
        if (!s) return;
        const x = this.positions[i];
        marker.setAttribute("transform", `translate(${x} 0)`);
        const {key, unit, precision} = this.field;
        const value = s[key]?.toFixed(precision) ?? "—";
        tip.textContent = `${time(s.time)} · ${value} ${unit}`;
        tip.style.left = Math.max(0, Math.min(this.element.clientWidth-tip.offsetWidth,x-tip.offsetWidth/2))+"px";
    }

    draw(samples = this.samples) {
        const previousBoot = this.samples.at(-1)?.bootId;
        const changed = this.samples !== samples;
        this.samples = samples;
        const el = this.element, width = el.clientWidth, height = el.clientHeight;
        if (!width || !height) return;
        const {key, precision, span} = this.field;
        const sound = this.type === "sound";
        const values = samples.map(s => s[key]).filter(Number.isFinite);
        if (sound) values.push(...samples.map(s => s.soundThresholdRms));
        const low = Math.min(...values), high = Math.max(...values);
        const step = Math.ceil(Math.max(span, high-low) / 3 * 10**precision) / 10**precision;
        const min = sound ? Math.max(0,high-3*step) : (low+high-3*step)/2;
        const left = 5, right = width-(sound && high>=1000 ? 44 : 34), top = 13, bottom = height-25;
        const start = samples[0]?.time, end = Math.max(...samples.map(s => s.time));
        const x = t => end > start ? left+(right-left)*(t-start)/(end-start) : (left+right)/2;
        const y = v => bottom-(v-min)*(bottom-top)/(3*step);
        this.positions = samples.map(s => x(s.time));
        el.setAttribute("aria-label", `${this.type} chart. ${samples.length} samples. Use arrow keys to inspect.`);
        if (!samples.some(s => Number.isFinite(s[key]))) {
            el.innerHTML = '<p class="sub">No readings available</p>';
            return;
        }
        let svg = `<defs><linearGradient id="${this.id}" x2="0" y2="1">
            <stop stop-color="var(--accent)" stop-opacity=".23"/>
            <stop offset="1" stop-color="var(--accent)" stop-opacity=".01"/></linearGradient></defs>`;
        for (let i=0; i<4; i++) {
            const v = min+step*i;
            svg += `<path d="M${left} ${y(v)}H${right}" stroke="#dfe2ec" stroke-dasharray="3 3"/>
                <text x="${width}" y="${y(v)+4}" text-anchor="end">${v.toFixed(precision)}</text>`;
        }
        const seconds = end-start < 240000;
        const labels = end===start ? 1 : (width<350 || seconds ? 3 : 5);
        for (let i=0; i<labels; i++) {
            const t = start+(end-start)*i/Math.max(1,labels-1);
            const anchor = labels===1 ? 'middle' : i===0 ? 'start' : i===labels-1 ? 'end' : 'middle';
            svg += `<text x="${x(t)}" y="${height-2}" text-anchor="${anchor}">${time(t).slice(0,seconds?8:5)}</text>`;
        }
        const groups = [];
        let previous, reference = "", group;
        for (const sample of samples) {
            const px = x(sample.time);
            const join = previous && previous.bootId === sample.bootId && sample.time >= previous.time
                && sample.time-previous.time < staleAfterMs;
            if (sound) reference += (join ? 'H'+px+'V' : 'M'+px+' ')+y(sample.soundThresholdRms);
            if (!join || !Number.isFinite(previous[key])) {
                group = [];
                groups.push(group);
            }
            if (Number.isFinite(sample[key])) group.push([px,y(sample[key])]);
            previous = sample;
        }
        if (sound) {
            if (samples.length === 1) reference = `M${left} ${y(previous.soundThresholdRms)}H${right}`;
            svg += `<path d="${reference}" stroke="#508ffe" stroke-opacity=".7" stroke-dasharray="5 5" stroke-width="1.5"/>`;
        }
        for (const points of groups) {
            if (!points.length) continue;
            const path = curve(points);
            const [cx,cy] = points.at(-1);
            svg += `<path class="area" d="${path} L${cx},${bottom+4} H${points[0][0]}Z" fill="url(#${this.id})"/>
                    <path class="trace" d="${path}" pathLength="1"/>`;
            if (points.length===1 || points===groups.at(-1))
                svg += `<circle cx="${cx}" cy="${cy}" r="7" fill="var(--accent)" opacity=".17"/>
                    <circle cx="${cx}" cy="${cy}" r="4.8" fill="var(--accent)" stroke="white" stroke-width="2"/>`;
        }
        const motion = changed && previousBoot===previous.bootId && !document.body.classList.contains("quiet")
            && !matchMedia("(prefers-reduced-motion: reduce)").matches;
        const oldPaths = motion ? [...el.querySelectorAll(".trace,.area")] : [];
        el.innerHTML = `<svg aria-hidden="true">${svg}<path class="marker" d="M0 0V${bottom}" stroke="#565b76"/></svg><span class="tooltip" role="status" hidden></span>`;
        // Interpolate only identical path structures within one uninterrupted boot.
        const newPaths = el.querySelectorAll(".trace,.area");
        if (newPaths.length===2 && oldPaths.length===2 && CSS.supports("d",'path("M0 0")')) {
            newPaths.forEach((path,i) => {
                const from = oldPaths[i].getAttribute("d"), to = path.getAttribute("d");
                if (from!==to && from.split("C").length===to.split("C").length)
                    path.animate([{d:`path("${from}")`},{d:`path("${to}")`}],{duration:400,easing:"ease-out"});
            });
        }
        this.inspect(this.selected);
        setTimeout(() => el.classList.add("ready"),900);
    }
}
