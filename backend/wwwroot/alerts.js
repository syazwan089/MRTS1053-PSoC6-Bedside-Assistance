// The board owns escalation. One audio loop per dashboard covers all open beds.
export function alertTracker() {
    let previous = new Set();
    return calls => {
        const overdue = calls.filter(c=>c.escalated);
        const chime = calls.some(c=>!c.escalated && !c.acknowledged && !previous.has(c.id));
        previous = new Set(calls.map(c=>c.id));
        const mode = overdue.some(c=>!c.acknowledged) ? "escalation" : overdue.length ? "reminder" : null;
        return {chime,mode,count:overdue.length};
    };
}

const patterns = {
    call: {notes:[[0,523],[.22,784]], length:.65, volume:.12},
    escalation: {notes:[[0,880],[.25,659],[.50,880]], length:.20, volume:.16, period:2.70},
    reminder: {notes:[[0,523],[.24,659]], length:.55, volume:.055, period:10}
};

// Include the pause in the buffer so polling and browser timers cannot alter the beat.
export function toneBuffer(context,kind) {
    const {notes,length,volume,period}=patterns[kind];
    const rate=context.sampleRate;
    const seconds=period ?? notes.at(-1)[0]+length;
    const buffer=context.createBuffer(1,Math.round(rate*seconds),rate);
    const samples=buffer.getChannelData(0);
    for (const [offset,hz] of notes) {
        const first=Math.round(offset*rate);
        for (let i=0;i<Math.round(length*rate);i++) {
            const t=i/rate;
            const envelope=Math.min(1,t/.014)*Math.exp(-4*t/length)*Math.min(1,(length-t)/.04);
            samples[first+i]+=volume*envelope*Math.sin(2*Math.PI*hz*t);
        }
    }
    return buffer;
}

export function alarmPlayer(context) {
    const buffers=new Map();
    let loop, chime, preview, mode, started;
    function play(kind, repeat=false, delay=0) {
        if (!buffers.has(kind)) buffers.set(kind,toneBuffer(context,kind));
        const voice=context.createBufferSource();
        voice.buffer=buffers.get(kind);
        voice.loop=repeat;
        voice.connect(context.destination);
        voice.start(context.currentTime+delay);
        return voice;
    }
    return {
        sync(next) {
            if (next.mode!==mode) {
                loop?.stop();
                loop=null;
                if (next.mode) {
                    preview?.stop();
                    chime?.stop();
                    const delay=mode==="escalation" && next.mode==="reminder" ? 10 : 0;
                    started=context.currentTime+delay;
                    loop=play(next.mode,true,delay);
                }
                mode=next.mode;
            }
            if (next.chime) {
                chime?.stop();
                const phase=mode ? (context.currentTime-started)%patterns[mode].period : 0;
                // Place a new call in the quiet part of an existing alarm.
                const wait=mode && phase>=0 && phase<.85 ? .85-phase : 0;
                chime=play("call",false,wait);
            }
        },
        stop() {
            loop?.stop();
            chime?.stop();
            preview?.stop();
            loop=chime=preview=mode=null;
        },
        preview(kind) {
            if (loop) return false;
            preview?.stop();
            preview=play(kind);
            return true;
        }
    };
}

export function installAlerts(button, notify) {
    let context, player, current=[], pendingFollowUp=false;
    const track=alertTracker();
    let muted = localStorage.wardMuted==="yes";
    const ready = () => context?.state==="running";
    function update() {
        const on = !muted && ready();
        button.setAttribute("aria-pressed",String(on));
        button.title = on ? "Mute call sounds" : "Enable call sounds";
        button.setAttribute("aria-label",button.title);
    }
    function sync(calls) {
        current=calls;
        if (muted || !ready()) return;
        player.sync(track(calls));
        if (pendingFollowUp && !calls.length && player.preview("reminder")) pendingFollowUp=false;
    }
    async function unlock() {
        try {
            if (!context) {
                context=new AudioContext();
                player=alarmPlayer(context);
                context.onstatechange=()=>{update();sync(current);};
            }
            if (!ready()) await context.resume();
            update();
            return ready();
        } catch {
            notify("Audio unavailable. Check browser sound permissions.");
            return false;
        }
    }
    button.onclick=async()=>{
        muted=!muted && ready();
        localStorage.wardMuted=muted?"yes":"no";
        if (muted) {
            player.stop();
            update();
            notify("Call sounds muted on this dashboard");
        } else if (await unlock()) {
            sync(current);
            notify("Call sounds on · Preview in Settings");
        }
    };
    async function activate(event) {
        if (muted || ready() || button.contains(event.target) || event.target.closest("[data-preview]")) return;
        if (await unlock()) sync(current);
    }
    document.addEventListener("click",activate);
    update();
    return {sync, followUp(pending=true){
        pendingFollowUp=pending;
        if(pending) sync(current);
    }, async preview(kind) {
        if (!(await unlock())) return;
        if (!player.preview(kind)) notify("Mute the current alarm before previewing sounds.");
    }};
}
