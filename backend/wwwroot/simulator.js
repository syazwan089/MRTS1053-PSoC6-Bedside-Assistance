// A browser session represents a single boot. Device durations never include wall-clock time.
// Plain HTTP on the lab LAN may lack the secure-context randomUUID method.
export function uuid() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    return Array.from(bytes, (v,i) => ([4,6,8,10].includes(i) ? "-" : "") + v.toString(16).padStart(2,"0")).join("");
}

export const uptime = () => Math.floor(performance.now());
export const defaultThreshold = 60;
const temperatures = [
    23.9,24,24.2,24.15,24.03,24.08,24.32,24.5,24.43,24.24,
    24.16,24.2,24.36,24.4,24.34,24.39,24.64,24.78,24.74,24.58,
    24.46,24.52,24.49,24.26,24.18,24.22,24.34,24.54,24.51,24.46,24.6
];
const levels = [
    21,24,19,26,36,27,22,31,23,21,29,43,39,26,30,22,
    18,21,33,24,30,47,35,27,33,31,23,20,29,24,28
];
export function createBench(offset = 0) {
    const bootId = uuid();
    let heat = 0, spike = 0, phase = 0;
    const samples = [];
    function reset(threshold) {
        const end = Date.now();
        phase = heat = spike = 0;
        samples.length = 0;
        for (let i=0; i<levels.length; i++) {
            samples.push({time:end-(levels.length-1-i)*10000, bootId, temperatureC:temperatures[(i+offset)%levels.length]+offset/20,
                soundRms:levels[(i+offset)%levels.length], soundThresholdRms:threshold});
        }
    }
    function simulate(kind, threshold) {
        if (kind === "reset") return reset(threshold);
        if (kind === "warm") heat = Math.min(6,heat+1.2);
        if (kind === "sound") spike = Math.max(78, threshold+18);
        const last = samples.at(-1);
        if (kind === "threshold") {
            last.soundThresholdRms = threshold;
            return;
        }
        phase++;
        const temperatureC = temperatures[(phase+20+offset)%levels.length] + heat + offset/20;
        const soundRms = spike || levels[(phase+6+offset)%levels.length];
        heat *= .86;
        spike = 0;
        samples.push({time:Date.now(), bootId, temperatureC, soundRms, soundThresholdRms:threshold});
        while (samples.length>31) samples.shift();
    }
    reset(defaultThreshold);
    return {samples, simulate, bootId, uuid, uptime, defaultThreshold};
}
