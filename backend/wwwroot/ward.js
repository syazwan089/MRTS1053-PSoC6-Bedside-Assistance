import {liveWindow} from "./telemetry.js?ward=2";
import {incidentStatus} from "./incidents.js?ward=2";

export const demoBeds = ["BED-02","BED-03","BED-04","BED-05"];
let assignments={}, disconnected=new Set();
export function updateBeds(beds,removed=[]) {
    assignments=beds;
    disconnected=new Set(removed);
}
export function assigned(id) { return Object.hasOwn(assignments,id); }
export function inWard(id,source) {
    if (source?.incidents?.some(call=>!call.attended)) return true;
    if (disconnected.has(id)) return false;
    // The original firmware used this shared identifier before hardware enrollment.
    if (id==="P6-01") return !!source?.samples?.length && performance.now()<source.staleAt;
    return true;
}
export function label(id) {
    if (id==="P6-01") return disconnected.size || Object.values(assignments).includes(1) ? "Original P6-01" : "Bed 01";
    if (Object.hasOwn(assignments,id)) return "Bed "+String(assignments[id]).padStart(2,"0");
    return id.replace(/^BED-/, "Bed ");
}

export function simulation(id, calls, events) {
    const records = events.filter(e=>e.bedId===id);
    const visits = new Map(records.filter(e=>e.kind==="attend").map(e=>[e.callId,e]));
    const start = records.find(e=>e.kind==="call" && !visits.has(e.callId));
    const ledger = calls.filter(c=>c.bedId===id);
    const call = ledger.find(c=>c.id===start?.callId);
    const has = kind => !!call && records.some(e=>e.callId===call.id && e.kind===kind);
    return {records, visits, start, ledger, call, has,
        threshold:records.find(e=>e.kind==="threshold" || e.kind==="reset")?.threshold ?? 60};
}

export function tile(id, source, demo) {
    const readings = demo ? source.samples : liveWindow(source.samples);
    const last = readings.at(-1);
    const call = demo ? source.call : source.incidents.find(c=>!c.attended);
    const stale = !demo && (!last || source.failed || performance.now()>=source.staleAt);
    const escalated = call && (demo ? source.has("escalate") : call.escalated);
    const warning = demo ? last.soundRms > source.threshold : last?.state==="WARNING";
    const state = call ? "critical" : stale || source.error ? "waiting" :
        last?.state==="CRITICAL" ? "critical" : warning ? "warning" : "normal";
    const title = call ? (escalated ? "Escalated" : "Assistance call") :
        source.error ? "Ledger unavailable" : stale ? (last?"Stale":"Waiting") :
        state==="critical" ? "Critical" : warning ? "Sound warning" : "Normal";
    const detail = call ? (demo ? call.acknowledgedAt ? "Acknowledged" :
        source.has("silence") ? "Silenced locally" : "Awaiting caregiver" : incidentStatus(call)) : "";
    return {id,demo,readings,last,call,state,title,detail,stale,escalated};
}

const glyph = name => '<svg aria-hidden="true"><use href="/icons.svg#'+name+'"/></svg>';
function spark(samples,key) {
    const values = samples.slice(-30).map(x=>x[key]);
    const valid = values.filter(Number.isFinite);
    if (valid.length<2) return "";
    const low = Math.min(...valid), span = Math.max(...valid)-low || 1;
    let path="", previous;
    values.forEach((v,i)=>{
        if (!Number.isFinite(v)) { previous=null; return; }
        const x = i*140/(values.length-1), y = 32-(v-low)*27/span;
        const mid = (previous?.x+x)/2;
        path += previous ? ' C'+mid+' '+previous.y+' '+mid+' '+y+' '+x+' '+y : ' M'+x+' '+y;
        previous={x,y};
    });
    return '<svg class="spark" aria-hidden="true" viewBox="0 0 140 37" preserveAspectRatio="none"><path vector-effect="non-scaling-stroke" d="'+path+'"/></svg>';
}

function metric(t,key,icon,name,unit) {
    const value=t.last?.[key];
    return '<span class="metric '+icon+'"><span>'+glyph(icon)+name+'</span><strong>'+
        (value==null?"—":value.toFixed(key==="temperatureC"?1:0))+
        ' <small>'+unit+'</small></strong>'+spark(t.readings,key)+'</span>';
}

export function paintBeds(container, tiles, select) {
    for (const el of [...container.children]) if (!tiles.some(t=>t.id===el.dataset.id)) el.remove();
    for (const t of tiles) {
        let card = [...container.children].find(c=>c.dataset.id===t.id);
        if (!card) {
            card=document.createElement("button");
            card.className="card bed-tile";
            card.dataset.id=t.id;
            card.onclick=()=>select(t.id,t.demo);
            container.append(card);
        }
        const signature=JSON.stringify([label(t.id),t.title,t.detail,t.last,t.stale]);
        if (card.dataset.signature===signature) continue;
        card.dataset.signature=signature;
        card.dataset.state=t.state;
        card.innerHTML='<span class="tile-head"><span class="bed-icon">'+glyph(t.call?"call":"bed")+
            '</span><span><b></b><small></small></span><span class="condition"><i class="dot"></i></span>'+glyph("right")+
            '</span><span class="metrics">'+metric(t,"temperatureC","temp","Temperature","°C")+
            metric(t,"soundRms","sound","Sound","RMS")+'</span><span class="tile-note"></span>';
        card.querySelector("b").textContent=label(t.id);
        const mic=card.querySelector("small");
        const recording=!t.demo && !t.stale && t.last?.ledMode==="RECORDING";
        mic.classList.toggle("mic-live",recording);
        mic.textContent=t.demo?"Simulated":(recording?"● Recording · ":"Live board · ")+t.id;
        card.querySelector(".condition").append(t.title);
        const note = [t.detail, t.stale ? "No fresh readings" : "", t.last ? "Threshold "+t.last.soundThresholdRms+" RMS" : "",
            !t.demo && t.last ? "Last reading "+new Date(t.last.time).toLocaleTimeString("en-GB") : ""];
        card.querySelector(".tile-note").textContent=note.filter(Boolean).join(" · ");
    }
}
