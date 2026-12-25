import {manageBeds} from "./manage-beds.js?v=2";
import {workspace} from "./workspace.js";
import {bedBrief} from "./bed-brief.js";
import {developerTools} from "./inspector.js";
import {healthPanel} from "./health.js?v=2";
import {installAlerts} from "./alerts.js?v=4";
import { incidentFacts, incidentLabel, incidentRows, incidentStatus } from "./incidents.js?ward=3";
import { Chart, liveWindow, staleAfterMs, thresholdStatus, time } from "./telemetry.js?ward=2";
import {createBench} from "./simulator.js?ward=2";
import {boardWizard} from "./setup.js?v=5";
import {assigned,inWard,updateBeds,demoBeds, label, paintBeds, simulation, tile} from "./ward.js?ward=5";

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const icon = name => `<svg aria-hidden="true"><use href="/icons.svg#${name}"/></svg>`;
const modal = $("dialog");
const slider = $("#threshold");
const routeFor = id => "/api/v1/devices/"+encodeURIComponent(id);
let remoteCommand, submitting = false;
let incidents = [], incidentFailed = false;
import {voicePanel,recordingSeconds} from "./voice.js?v=7";
let openIncident, voice;
const openCalls = () => incidents.filter(c=>!c.attended);
const charts = Object.fromEntries(["temperature","sound"].map(type =>
    [type, new Chart($("#"+type+"-chart"), type)]));
const eventsPath = "/api/simulator/events";
const smallScreen = matchMedia("(max-width:930px)");
const settings = localStorage;
const eventStyles = {
    call: ["Assistance requested","call","#ff374d"],
    silence: ["Alert silenced","silence","#d98100"],
    attend: ["Attendance recorded","attend","#19ad5c"],
    escalate: ["Call escalated","escalate","#ff374d"],
    ack: ["Call acknowledged","attend","#17ab59"],
    threshold: ["Threshold changed","slider","#007aff"],
    sound: ["Sound simulated","sound","#007aff"],
    warm: ["Thermistor warmed","temp","#ff5a32"],
    reset: ["Sensors reset","reset","#6557dc"],
    result: ["Board response","chip","#007aff"],
    sample: ["Telemetry received","chip","#007aff"]
};
const devices = new Map();
const sims = new Map();
const deadlines = new Map();
let allCalls=[], allEvents=[], filter="All", discoveryFailed=false;
let simulated = settings.source==="sim" && !!settings.wardBed;
let bed = settings.wardBed || "P6-01";
let bench, models=[];
function ensureDevice(id) {
    if (!devices.has(id)) devices.set(id,{samples:[],incidents:[],staleAt:0,failed:true,error:true});
}
function ensureSim(id) {
    if (!sims.has(id)) sims.set(id,createBench(sims.size*5));
}
ensureDevice("P6-01");
demoBeds.forEach(ensureSim);
if (simulated) ensureSim(bed);
else ensureDevice(bed);
let quiet = settings.quiet === "yes";
let calls = [], events = [], board = [], rows = [], pending = [], active, attended;
let boardFailed = false, queueFailed = false, hasRead = false, staleAt = 0;
let threshold = 60, dragging = false, saving = false, revision = 0;
let page, detailChart, toastTimer, lastGraph, lastQueue, lastRows;
bench = sims.get(demoBeds[0]);

function toast(text) {
    const el = $("#toast");
    el.textContent = text;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
}
function animate(el) {
    if (!quiet && !matchMedia("(prefers-reduced-motion:reduce)").matches)
        el.animate([{opacity:.35,transform:"translateY(5px)"}, {opacity:1,transform:"translateY(0)"}],
            {duration:320,easing:"ease-out"});
}
function text(selector, value) {
    const el = $(selector);
    if (el.textContent !== value) {
        el.textContent = value;
        animate(el);
    }
}
function details(items) {
    const container = document.createElement("div");
    for (const [name,value] of items) {
        const line = document.createElement("div");
        line.className = "detail";
        const title = document.createElement("span"), data = document.createElement("b");
        title.textContent = name;
        data.textContent = value ?? "Unknown";
        line.append(title,data);
        container.append(line);
    }
    return container;
}
function duration(ms) {
    if (!Number.isFinite(ms) || ms<0) return "Unknown";
    return ms<1000 ? ms+" ms" : (ms/1000).toFixed(1)+" s";
}
function uptime(ms) {
    if (ms == null) return "Unknown";
    return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60]
        .map(v=>String(v).padStart(2,"0")).join(":");
}
function since(start,end) {
    return duration(Date.parse(end)-Date.parse(start));
}
function callFacts(call) {
    const entry = events.find(e => e.callId===call.id && e.kind==="call");
    const visit = attended.get(call.id);
    const sameBoot = entry && visit && entry.bootId===visit.bootId;
    return [
        ["Bed",call.bedId],
        ["Call ID",call.id],
        ["Server receipt",new Date(call.createdAt).toLocaleString()],
        ...(call.acknowledgedAt ? [
            ["Acknowledgment",new Date(call.acknowledgedAt).toLocaleString()],
            ["Caregiver response · server",since(call.createdAt,call.acknowledgedAt)],
            ["Device confirmation","Unknown"]
        ] : [["Status",visit ? "Direct bedside attendance" : "Awaiting caregiver"]]),
        ["Call uptime · device",uptime(entry?.uptimeMs)],
        ["Attendance uptime · device",uptime(visit?.uptimeMs)],
        ["Call to attendance · device",sameBoot ? duration(visit.uptimeMs-entry.uptimeMs) : "Unknown"],
        ["Wait before upload · device","Unknown"]
    ];
}
function show(title,body) {
    expand(false);
    closeMenu();
    $("#modal-title").textContent = title;
    $("#modal-body").replaceChildren(body);
    modal.showModal();
}
modal.onclose = () => {
    openIncident = voice = null;
    $("#modal-body").replaceChildren();
    detailChart?.observer.disconnect();
    detailChart = null;
};
$("#close-modal").onclick = () => modal.close();
modal.onclick = e => { if (e.target===modal && !modal.matches(":hover")) modal.close(); };

async function request(path, options={}) {
    const response = await fetch(path,{cache:"no-store",signal:AbortSignal.timeout(5000),...options});
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
}
const audio=installAlerts($("#alert-sound"),toast);
import {historyPanel,carePanel} from "./care.js?v=5";
const inspector=developerTools(request,()=>({
    bed, name:label(bed), simulated, samples:simulated ? bench.samples : board,
    calls,events,incidents, failed:simulated ? queueFailed : incidentFailed,
    fresh:!simulated && !boardFailed && performance.now()<staleAt
}));
const health=healthPanel($("#health"),request,icon);
const recent=historyPanel(showCall);
const care=carePanel(request,toast,audio,item=>{
    const call=devices.get(item.device)?.incidents.find(c=>c.callId===item.callId);
    if(!call) return toast("Call unavailable. Check the ledger.");
    if(inWard(item.device,devices.get(item.device)) && (simulated || bed!==item.device)) selectBed(item.device,false,false);
    showCall(call);
});
function refreshModel() {
    const audible=[];
    models = [];
    for (const [id,source] of devices) {
        if(inWard(id,source)) models.push(tile(id,source,false));
        for (const c of source.incidents) if (!c.attended)
            audible.push({id:c.callId,escalated:c.escalated,acknowledged:!!c.acknowledgedAt});
        if (simulated || id!==bed) continue;
        board=source.samples;
        boardFailed=source.failed;
        staleAt=source.staleAt;
        incidents=source.incidents;
        incidentFailed=source.error;
        remoteCommand=source.remote;
    }
    for (const [id,sim] of sims) {
        const data=simulation(id,allCalls,allEvents);
        if (sim.samples.at(-1).soundThresholdRms!==data.threshold)
            sim.simulate("threshold",data.threshold);
        if (demoBeds.includes(id) || settings["ward-demo-"+id]==="yes") models.push(tile(id,{...data,samples:sim.samples,error:queueFailed},true));
        if (data.call && (demoBeds.includes(id) || settings["ward-demo-"+id]==="yes" || (simulated && bed===id)))
            audible.push({id:data.call.id,escalated:data.has("escalate"),acknowledged:!!data.call.acknowledgedAt});
        if (data.call && data.start.bootId===sim.bootId && !data.has("escalate") && !deadlines.has(data.call.id)) {
            const target=data.call.id;
            const timer=setTimeout(async()=>{
                const latest=simulation(id,allCalls,allEvents);
                if (latest.call?.id===target && !latest.has("escalate")) {
                    const input={eventId:sim.uuid(),bootId:sim.bootId,uptimeMs:sim.uptime(),kind:"escalate",bedId:id,callId:target};
                    try { await request(eventsPath,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input)}); }
                    catch { /* Reconcile on the next successful poll. */ }
                }
                deadlines.delete(target);
                await refresh();
            },Math.max(0,10000+data.start.uptimeMs-sim.uptime()));
            deadlines.set(target,timer);
        }
        if (!simulated || id!==bed) continue;
        bench=sim;
        calls=data.ledger;
        events=data.records;
        attended=data.visits;
        active=data.call;
        pending=calls.filter(c=>!c.acknowledgedAt && !attended.has(c.id));
        threshold=data.threshold;
    }
    const overdue=audible.filter(c=>c.escalated).length;
    $("#overdue").hidden=!overdue;
    text("#overdue",overdue+" overdue call"+(overdue===1?"":"s"));
    audio.sync(audible);
}
function has(kind) {
    return active && events.some(e=>e.callId===active.id && e.kind===kind);
}
async function refresh() {
    const current = ++revision;
    const [queue,stream,list,setup] = await Promise.allSettled([
        request("/api/calls"),request(eventsPath),request("/api/v1/devices"),request("/api/v1/setup")]);
    if (current!==revision) return;

    care.refresh();
    discoveryFailed=!list.value;
    list.value?.forEach(ensureDevice);
    const updates=await Promise.all([...devices.keys()].map(async id=>{
        const [history,remote,ledger]=await Promise.allSettled(["telemetry","threshold","incidents"]
            .map(key=>request(routeFor(id)+"/"+key)));
        return {id,history:history.value,remote:remote.value,ledger:ledger.value};
    }));
    if (current!==revision) return;
    if (setup.value) updateBeds(setup.value.beds,setup.value.disconnected);
    for (const {id,history,remote,ledger} of updates) {
        const device=devices.get(id);
        device.failed=!history;
        device.error=!ledger;
        device.remote=remote;
        if (ledger) device.incidents=ledger;
        if (history) {
            device.samples=history.samples.map(s=>({...s,time:Date.parse(s.receivedAt)}));
            const age=device.samples.length ? Math.max(0,Date.parse(history.serverTime)-device.samples.at(-1).time) : Infinity;
            device.staleAt=performance.now()+staleAfterMs-age;
        }
    }
    queueFailed=!queue.value || !stream.value;
    if (!queueFailed) {
        allCalls=queue.value;
        allEvents=stream.value;
        hasRead=true;
        for (const c of allCalls) ensureSim(c.bedId);
    }
    if (!simulated && !inWard(bed,devices.get(bed))) {
        const legacy=bed==="P6-01";
        const next=[...devices.keys()].find(assigned)??[...devices.keys()].find(id=>inWard(id,devices.get(id)));
        bed=settings.wardBed=next??demoBeds[0];
        simulated=!next;
        settings.source=simulated?"sim":"live";
        lastGraph=lastQueue=lastRows=null;
        if(["overview","calls","ledger"].includes(page)) {
            if (!legacy || !next) location.hash="ward";
            else {
                $("h1").textContent=page==="overview"?label(bed):$("h1").textContent;
                document.title=$("h1").textContent+" · Bedside";
            }
        }
        layout();
    }
    const previous=openCalls()[0]?.callId;
    refreshModel();
    if (!simulated && openCalls()[0] && openCalls()[0].callId!==previous && page==="overview") expand(true);
    if (openIncident && modal.open) {
        const updated=incidents.find(c=>c.callId===openIncident.callId);
        if (updated && JSON.stringify(updated)!==JSON.stringify(openIncident)) {
            openIncident=updated;
            paintCall($(".call-sheet"),updated);
        }
        voice?.refresh(openIncident);
    }
    render();
}
async function poll() {
    try { await refresh(); } finally { setTimeout(poll,2500); }
}
async function acknowledge(call) {
    if (call.callId) {
        try {
            const id = call.callId.split("/").map(encodeURIComponent).join("/");
            const recorded = await request("/api/v1/incidents/"+id+"/acknowledgments",{method:"POST"});
            toast(recorded.attended ? "Already attended · Action logged" : incidentStatus(recorded));
        } catch {
            toast("Could not verify acknowledgment. Check Calls before retrying.");
        }
        await refresh();
        return;
    }
    try {
        await request(`/api/calls/${call.id}/acknowledgement`,{method:"PUT"});
        toast("Acknowledged · "+call.bedId);
        await refresh();
    } catch { toast("Could not confirm acknowledgment. Check Calls."); }
}
async function act(kind) {
    if (saving) return toast("Saving the previous action…");
    clearTimeout(toastTimer);
    $("#toast").classList.remove("show");
    if (kind==="call" && active) { window.scrollTo(0,0); return expand(true); }
    if (["attend","silence","escalate"].includes(kind) && !active) return toast("No active simulator call");
    if (kind==="silence" && has("silence")) return toast("Alert already silenced");
    const input = {eventId:bench.uuid(),bootId:bench.bootId,uptimeMs:bench.uptime(),kind};
    input.bedId = bed;
    const target=bench;
    if (["attend","silence","escalate"].includes(kind)) input.callId = active.id;
    if (kind==="threshold") input.threshold = (220-Number(slider.value));
    saving = true;
    slider.disabled = true;
    try {
        const options = {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input)};
        await request(eventsPath,options).catch(e=>{
            if (e.message==="409" || e.message==="400") throw e;
            return request(eventsPath,options);
        });
        if (!simulated || target!==bench) return;
        if (kind==="reset") threshold = bench.defaultThreshold;
        if (kind==="threshold") threshold = input.threshold;
        if (["sound","warm","reset","threshold"].includes(kind)) bench.simulate(kind,threshold);
        if (kind==="call") { window.scrollTo(0,0); expand(true); }
        else {
            expand(false);
            toast(eventStyles[kind][0]+(kind==="threshold" ? " · "+threshold+" RMS" : ""));
        }
    } catch (e) {
        toast(e.message==="409" ? "Call already updated. Refreshing…" : "Could not verify the event. Check the ledger.");
    } finally {
        saving = false;
        await refresh();
    }
}

function snapshot() {
    const samples = simulated ? bench.samples : liveWindow(board);
    const last = samples.at(-1);
    const stale = !simulated && last && performance.now()>=staleAt;
    const unavailable = !simulated && (boardFailed || !last || stale);
    const state = simulated ? (active ? "critical" : last.soundRms>threshold ? "warning" : "normal") :
        last?.state.toLowerCase() ?? "waiting";
    const status = unavailable ? (boardFailed ? "Board unavailable" : stale ? "Telemetry stale" : "Waiting for data")
        : state==="critical" ? (simulated && has("escalate") ? "Call escalated" : "Assistance call")
        : state==="warning" ? "Sound warning" : "System normal";
    const source = simulated ? label(bed)+" · Simulator" : bed;
    let insight = unavailable ? "Waiting for fresh readings from the board."
        : state==="critical" ? "An assistance call is active at the bedside."
        : state==="warning" ? "The room sound level triggered a warning."
        : last.soundRms==null || last.temperatureC==null ? "Some sensor readings are unavailable."
        : last.soundRms>last.soundThresholdRms ? "Sound is above the latest threshold."
        : "Sound is within the set threshold. No active alert.";
    if (!simulated && openCalls().length) {
        const call = openCalls()[0];
        return {last,samples,source,state:"critical",status:call.escalated?"Call escalated":"Assistance call",
            unavailable,insight:incidentStatus(call)};
    }
    return {last,samples,source,state,status,unavailable,insight};
}
function expand(open) {
    $("#island").classList.toggle("open",open);
    $("#status").setAttribute("aria-expanded",open);
    $("#activity").inert = !open;
}
$("#status").onclick = () => expand(!$("#island").classList.contains("open"));
document.addEventListener("click",e=>{if (!e.target.closest(".island,.dock,#new-call")) expand(false);});
function renderStatus(s) {
    const {last,state,source,unavailable,status} = s;
    const recording=!unavailable && state!=="critical" && last?.ledMode==="RECORDING";
    $("#island").classList.toggle("capturing",page!=="ward" && recording);
    if (page!=="ward") text("#state",recording?"Recording":status);
    $("#date").textContent = new Date().toLocaleDateString("en-GB",{dateStyle:"full"});
    const live = !simulated && openCalls()[0];
    if (page!=="ward") $("#island").dataset.state = unavailable && !live ? "waiting" : state;
    const connection = queueFailed ? "Ledger unavailable" : hasRead ? "PostgreSQL connected" : "Connecting…";
    text("#database",connection);
    $(".database").dataset.state = queueFailed || !hasRead ? "waiting" : "normal";
    const outside=models.filter(t=>!t.demo && t.call && (simulated || t.id!==bed));
    const link=$("#other-calls");
    link.hidden=!outside.length || page==="ward";
    if (!link.hidden) link.textContent=outside.map(t=>t.id+" · "+t.title).join("  /  ")+"   ›";
    $(".toolbar a").onclick=null;
    if (page==="ward") return renderWard();
    const detail = simulated ? (active ? [active.bedId, active.acknowledgedAt ? "Acknowledged" : "Pending",
        has("silence") ? "Silenced" : "Fast blink"].join(" · ") : "Simulated room readings") :
        last ? `Last state ${last.state} · ${time(last.time)}` : "No samples received";
    $("#status-detail").textContent = source+" · "+(live ? incidentStatus(live) : detail);
    const call = simulated ? active : live;
    const action = $("#status-action");
    action.textContent = call ? (call.acknowledgedAt ? "View call" : "Acknowledge") : "View readings";
    action.onclick = () => {
        expand(false);
        if (call && !call.acknowledgedAt) acknowledge(call);
        else if (call) showCall(call);
        else showDevice(s);
    };
    const count = simulated ? pending.length : openCalls().length;
    $("#badge").hidden = !count;
    $("#badge").textContent = count;
    $(".toolbar a").toggleAttribute("data-alert",count>0);
    const alerts = [];
    if (simulated ? queueFailed : incidentFailed)
        alerts.push("Call history unavailable. Displayed records may be out of date.");
    if (!simulated && last) {
        if(page!=="intelligence") alerts.push(`${bed} · ${unavailable?"Last state":"State"} ${last.state} · ${new Date(last.time).toLocaleString()} · ${last.soundThresholdRms} RMS threshold`+
            (unavailable?" · Telemetry stale":""));
        if (last.queuePressure) alerts.push("Outbox capacity reached · Check device history for missing events.");
    }
    let banner;
    if (call && page!=="calls") {
        banner = live ? incidentLabel(call)+" · "+incidentStatus(call) :
            [call.bedId,has("escalate")?"Escalated":"Assistance requested",
            call.acknowledgedAt?"Acknowledged":"Awaiting caregiver",has("silence")?"Silenced":""].filter(Boolean).join(" · ");
        alerts.unshift(banner);
    }
    const key = JSON.stringify([alerts,call?.callId,call?.id]);
    if ($("#alerts").dataset.key!==key) {
        $("#alerts").dataset.key = key;
        $("#alerts").replaceChildren(...alerts.map(message=>{
            const line = document.createElement("div");
            line.className = "alert";
            line.textContent = message;
            if (message===banner) {
                line.classList.add("call-banner");
                if (!call.acknowledgedAt) line.append(ackButton(call));
            }
            return line;
        }));
    }
}
function paintSlider(value) {
    slider.value = 220-(value ?? 200);
    $(".range").style.setProperty("--fill", Math.max(0,Math.min(100,(200-(value??200))/1.8))+"%");
    $(".range svg").style.color = value>171 ? "#66728a" : "white";
    slider.setAttribute("aria-valuetext",value==null ? "Unavailable" : value+" RMS");
    text("#threshold-value",value==null ? "—" : value+" RMS");
}
slider.oninput = () => {
    dragging = true;
    paintSlider((220-Number(slider.value)));
};
async function sendThreshold(soundThresholdRms) {
    const deviceId=bed;
    const thresholdPath=routeFor(deviceId)+"/threshold";
    const commandId = bench.uuid();
    submitting = true;
    slider.disabled = true;
    const options = {method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({commandId,soundThresholdRms})};
    try {
        const queued = await request(thresholdPath,options).catch(() => request(thresholdPath,options));
        if (queued.commandId !== commandId) throw new Error("Mismatched command");
        toast("Queued " + soundThresholdRms + " RMS for "+deviceId);
    } catch {
        toast("Could not verify threshold request. Check Live Board.");
    } finally {
        await refresh();
        submitting = false;
        render();
    }
}
for (const button of $$(".sensitivity-options button")) button.onclick=()=>{
    if (slider.disabled || !Number(button.dataset.rms)) return;
    paintSlider(Number(button.dataset.rms));
    slider.onchange();
};
slider.onchange = () => {
    if (slider.disabled) return;
    dragging = false;
    if (simulated) act("threshold");
    else sendThreshold((220-Number(slider.value)));
};

function renderThreshold(s) {
    const pending = remoteCommand?.status==="pending";
    slider.disabled = s.state==="critical" || saving || (!simulated && (submitting || !remoteCommand || pending || s.unavailable));
    if (slider.disabled) dragging=false;
    if (!dragging) paintSlider(s.last?.soundThresholdRms);
    const auto=$("#calibrate");
    const rms=simulated ? Math.max(20,Math.ceil(s.last.soundRms*1.5)) : s.last?.recommendedRms;
    auto.dataset.rms=rms>0 && rms<=200 && !s.unavailable ? rms : "";
    auto.textContent=auto.dataset.rms ? (simulated?"Demo":"Apply auto")+" · "+rms+" RMS" : "Auto unavailable";
    for (const b of $$(".sensitivity-options button")) {
        b.disabled=slider.disabled || !b.dataset.rms;
        b.setAttribute("aria-pressed",String(Number(b.dataset.rms)===s.last?.soundThresholdRms));
    }
    if (s.state==="critical") return text("#range-info","Locked during a call · Swipe left to right to attend");
    if (simulated) return text("#range-info","Simulated · Auto uses the latest sample");
    $("#range-info").textContent = submitting ? "Sending request…"
        : thresholdStatus(remoteCommand, s.last, s.unavailable);
}

function renderWard() {
    const physical=models.filter(t=>!t.demo), demos=models.filter(t=>t.demo);
    const open=models.filter(t=>t.call);
    const attention=models.filter(t=>t.state!=="normal");
    const focus=open.find(t=>!t.demo) || open[0] || attention[0] || physical[0] || demos[0];
    const offline=physical.filter(t=>t.stale).length;
    const failed=discoveryFailed || queueFailed || physical.some(t=>devices.get(t.id).error);
    const summary=[physical.length-offline+" live",demos.length+" simulated",open.length+" open call"+(open.length===1?"":"s")];
    if (offline) summary.push(offline+" offline");
    text("#ward-summary",summary.join("   ·   "));
    text("#state",open.length ? open.length+" open call"+(open.length===1?"":"s") :
        failed ? "Sync unavailable" : offline ? "Board offline" : attention.length ? "Needs attention" : "Ward normal");
    $("#island").dataset.state=open.length ? "critical" : failed || offline ? "waiting" : attention.length ? "warning" : "normal";
    $("#status-detail").textContent=label(focus.id)+" · "+focus.title+(focus.demo?" · Simulated":"");
    $("#status-action").textContent="View "+label(focus.id);
    $("#status-action").onclick=()=>selectBed(focus.id,focus.demo,true);
    $(".toolbar a").onclick=e=>{
        e.preventDefault();
        selectBed(focus.id,focus.demo,false);
        location.hash="calls";
    };
    $("#badge").hidden=!open.length;
    $("#badge").textContent=open.length;
    $(".toolbar a").toggleAttribute("data-alert",!!open.length);
    $("#alerts").textContent=failed?"Some ward records are unavailable. Displayed states may be out of date.":"";
    delete $("#alerts").dataset.key;
    $("#physical").hidden=filter==="Simulated";
    $("#demos").hidden=$("#demo-title").hidden=filter==="Live";
    paintBeds($("#physical"),physical,selectBed);
    paintBeds($("#demos"),demos,selectBed);
}
function render() {
    const options=[...[...devices.keys()].filter(id=>inWard(id,devices.get(id))).map(id=>["live:"+id,label(id)===id?"Live · "+id:label(id)+" · Live "+id]),
        ...[...sims.keys()].map(id=>["sim:"+id,id==="BED-01"?"Legacy simulator · BED-01":label(id)+" · Simulated"])];
    care.beds(options,bed);
    const picker=$("#bed-select");
    if (picker.dataset.list!==JSON.stringify(options)) {
        picker.dataset.list=JSON.stringify(options);
        picker.replaceChildren(...options.map(([key,name])=>new Option(name,key)));
    }
    picker.value=(simulated?"sim:":"live:")+bed;
    inspector.update();
    const s = snapshot();
    renderStatus(s);
    if (page==="ward") return;
    if (page==="overview") {
        const brief=bedBrief({snapshot:s,history:simulated?calls:incidents,visits:attended,
            demo:simulated,escalated:simulated && has("escalate"),reminders:care.pendingFor(bed),
            failed:simulated?queueFailed:incidentFailed});
        text("#brief-title",brief.title);
        text("#insight",brief.detail);
        text("#brief-board",brief.board);
        $("#brief-board").dataset.tone=simulated?"demo":s.unavailable?"stale":"live";
        text("#brief-call small",brief.callLabel);
        text("#brief-call strong",brief.callValue);
        text("#brief-reminders strong",brief.reminderValue);
        $("#brief-call").onclick=()=>{
            if (brief.call && !(simulated?queueFailed:incidentFailed)) showCall(brief.call);
            else location.hash="calls";
        };
        renderThreshold(s);
        recent(bed,simulated?calls:incidents,attended??new Map());
        const id = JSON.stringify([s.source,s.samples]);
        if (id!==lastGraph) {
            lastGraph = id;
            for (const [type,chart] of Object.entries(charts)) {
                const {key,precision} = chart.field;
                text("#"+type+"-value",s.last?.[key]?.toFixed(precision) ?? "—");
                chart.draw(s.samples);
            }
            detailChart?.draw(s.samples);
        }
    }
    if (page==="ledger" || page==="overview") renderLedger();
    $("#events").classList.toggle("with-alert",page==="overview" && !!$("#alerts").childElementCount);
    if (page==="calls") renderQueue();

}

function renderLedger() {
    const byId = new Map(calls.map(c=>[c.id,c]));
    const created = new Set(events.filter(e=>e.kind==="call").map(e=>e.callId));
    rows = [];
    if (simulated) {
        rows.push(...events);
        for (const c of calls) {
            if (!created.has(c.id)) rows.push({kind:"call",callId:c.id,receivedAt:c.createdAt});
            if (c.acknowledgedAt) rows.push({kind:"ack",callId:c.id,receivedAt:c.acknowledgedAt});
        }
    } else {
        rows = board.map(s=>({...s,kind:"sample",uptimeMs:s.deviceUptimeMs}));
        rows.push(...incidents.flatMap(incidentRows));
    }
    rows.sort((a,b)=>Date.parse(b.receivedAt)-Date.parse(a.receivedAt));
    if (page==="overview") rows = rows.slice(0,1);
    const key = JSON.stringify([page,simulated,rows]);
    if (lastRows===key) return;
    lastRows = key;
    const history = $("#history");
    history.classList.toggle("compact",page==="overview");
    history.innerHTML = '<div class="row head"><span class="title">Event</span><span class="clock">Device uptime</span><span class="clock">Server time</span></div>';
    if (!rows.length) {
        history.insertAdjacentHTML("beforeend",'<p class="row sub">No events recorded yet.</p>');
        return;
    }
    for (const e of rows) {
        const [name,glyph,color] = eventStyles[e.kind];
        const call = byId.get(e.callId);
        const button = document.createElement("button");
        button.className = "row";
        button.innerHTML = `<span class="event-icon" style="color:${color}">${icon(glyph)}</span><span class="title"></span>
            <span class="clock"><em>Device uptime</em>${uptime(e.uptimeMs)}</span><span class="clock"><em>Server time</em>${time(e.receivedAt)}</span>`;
        const detail = call?.bedId ?? (e.threshold ? e.threshold+" RMS" : e.state);
        const label = button.querySelector(".title");
        label.textContent = name;
        if (detail) {
            const extra = document.createElement("span");
            extra.className = "event-detail";
            extra.textContent = detail;
            label.append(extra);
        }
        button.onclick = () => {
            const incident = !simulated && incidents.find(c=>c.callId===e.callId);
            if (incident) return showCall(incident);
            const current = calls.find(c=>c.id===e.callId);
            show(name,details([["Event ID",e.eventId],["Boot ID",e.bootId],["Device uptime",uptime(e.uptimeMs)],
                ["Server receipt",new Date(e.receivedAt).toLocaleString()],
                ...(current ? callFacts(current) : e.kind==="sample" ? sensorFacts(e) : [])]));
        };
        history.append(button);
    }
    animate(history.firstElementChild.nextElementSibling);
}
function ackButton(call) {
    const button = document.createElement("button");
    button.className = "pill";
    button.textContent = "Acknowledge";
    button.setAttribute("aria-label","Acknowledge call from "+(call.deviceId ?? call.bedId));
    button.onclick = async () => {
        button.disabled = true;
        await acknowledge(call);
        button.disabled = false;
    };
    return button;
}
function paintCall(sheet,call) {
    const live=!!call.callId;
    const done=live ? call.attended : attended.has(call.id);
    const facts=live ? incidentFacts(call,duration,uptime) : callFacts(call);
    const rows=live ? incidentRows(call) : events.filter(e=>e.callId===call.id);
    if (!live) {
        if (!rows.some(e=>e.kind==="call")) rows.push({kind:"call",receivedAt:call.createdAt});
        if (call.acknowledgedAt) rows.push({kind:"ack",receivedAt:call.acknowledgedAt});
    }
    rows.sort((a,b)=>Date.parse(a.receivedAt)-Date.parse(b.receivedAt));
    const escalated=rows.some(e=>e.kind==="escalate");
    const state=sheet.querySelector(".state-tag");
    state.dataset.tone=done ? "ok" : escalated ? "urgent" : "warn";
    state.textContent=incidentStatus({...call,attended:done});
    const hero=sheet.querySelector(".call-hero");
    hero.querySelector("p").textContent=done ? "Call to attendance · Device time" :
        escalated ? "Escalated call" : "Assistance call";
    hero.querySelector("strong").textContent=done ?
        facts.find(([key])=>key==="Call to attendance · device")[1] :
        new Date(rows[0].receivedAt).toLocaleTimeString();
    hero.querySelector("small").textContent=done ? "" : "First server receipt";
    hero.querySelector("button")?.remove();
    if (!done && !call.acknowledgedAt) {
        const button=ackButton(call);
        if (!live) button.addEventListener("click",()=>modal.close());
        hero.append(button);
    }
    sheet.querySelector("ol").replaceChildren(...rows.map(row=>{
        const item=document.createElement("li");
        const [name,glyph,color]=eventStyles[row.kind];
        item.innerHTML='<span style="color:'+color+'">'+icon(glyph)+'</span><b></b><time></time>';
        item.querySelector("b").textContent=name;
        item.querySelector("time").textContent=new Date(row.receivedAt).toLocaleString(undefined,
            {month:"short",day:"numeric",hour:"numeric",minute:"2-digit",second:"2-digit"});
        return item;
    }));
    sheet.querySelector("#incident-details").replaceChildren(details(facts));
}
function showCall(call) {
    const sheet=document.createElement("div");
    sheet.className="call-sheet";
    sheet.innerHTML=`
        <div class="call-hero"><div><b class="state-tag"></b><p></p><strong></strong><small></small></div></div>
        <section class="call-history"><h2>Call timeline</h2><p class="sub">Server receipts and actions</p><ol></ol></section>
        <details><summary>Technical details</summary><div id="incident-details"></div></details>`;
    paintCall(sheet,call);
    if (call.callId) {
        openIncident=call;
        voice=voicePanel(call,request,toast);
        sheet.querySelector(".call-history").before(voice.element);
    }
    const title=call.callId ? label(call.deviceId)+" · Call "+call.callId.split("/").at(-1) :
        label(call.bedId)+" · Simulator call";
    show(title,sheet);
    if (call.callId) voice.refresh(call);
}
function renderQueue() {
    const key = JSON.stringify([simulated,simulated ? [calls,events] : incidents]);
    if (lastQueue===key) return;
    lastQueue = key;
    const list = $("#calls");
    list.replaceChildren();
    if (!simulated) {
        if (!incidents.length) list.innerHTML = '<p class="card">No board calls received yet.</p>';
        for (const call of incidents) {
            const row = document.createElement("div");
            row.className = "card call-row";
            row.innerHTML = '<div><h2></h2><p class="sub"></p></div><button class="icon" aria-label="Call facts">'+icon("right")+'</button>';
            row.querySelector("h2").textContent = incidentLabel(call);
            row.querySelector(".sub").textContent = incidentStatus(call)+" · Call received "+new Date(call.events[0].firstServerReceiptAt).toLocaleString();
            row.querySelector("button").onclick = () => showCall(call);
            if (!call.attended && !call.acknowledgedAt) row.insertBefore(ackButton(call),row.lastChild);
            list.append(row);
        }
        return;
    }
    if (!calls.length) list.innerHTML = '<p class="card">No calls yet.</p>';
    for (const c of [...calls].sort((a,b)=>Number(b===active)-Number(a===active) || Number(pending.includes(b))-Number(pending.includes(a)))) {
        const row = document.createElement("div");
        row.className = "card call-row";
        const status = attended.has(c.id) ? "Attended" : c.acknowledgedAt ? "Acknowledged" : "Awaiting caregiver";
        row.innerHTML = '<div><h2></h2><p class="sub"></p></div><button class="icon" aria-label="Call facts">'+icon("right")+'</button>';
        row.querySelector("h2").textContent = c.bedId+" · "+status;
        row.querySelector(".sub").textContent = "Received "+new Date(c.createdAt).toLocaleString();
        row.querySelector("button").onclick = () => showCall(c);
        if (pending.includes(c)) row.insertBefore(ackButton(c),row.lastChild);
        list.append(row);
    }
}
function sensorFacts(s) {
    return [["Temperature",s?.temperatureC==null?null:s.temperatureC.toFixed(1)+" °C"],
        ["Sound level",s?.soundRms==null?null:s.soundRms+" RMS"],
        ["Threshold",s?.soundThresholdRms==null?null:s.soundThresholdRms+" RMS"]];
}
const intelligence=workspace(request,id=>{
    const device=id.split("/")[0];
    const call=devices.get(device)?.incidents.find(c=>c.callId===id);
    if (!call) return toast("Call unavailable. Refresh the ledger.");
    if (inWard(device,devices.get(device)) && (simulated || bed!==device)) {
        bed=settings.wardBed=device;
        simulated=false;
        settings.source="live";
        refreshModel();
        layout();
        render();
    }
    showCall(call);
},id=>devices.get(id.split("/")[0])?.incidents.find(c=>c.callId===id)?.events[0].firstServerReceiptAt);
function showDevice(s) {
    const device = s.last;
    show(s.source,details([["Status",s.status],["Last reading",device?new Date(device.time).toLocaleString():null],
        ...sensorFacts(device),["Boot ID",device?.bootId],["Uptime",uptime(simulated?bench.uptime():device?.deviceUptimeMs)],
        ["LED mode",simulated ? (active ? has("silence")?"SILENCED":"FAST" : s.state==="warning"?"SLOW":"OFF") : device?.ledMode]]));
}
for (const button of $$("[data-chart]")) button.onclick = () => {
    const type = button.dataset.chart;
    const s = snapshot();
    const body = document.createElement("div");
    body.className = type;
    body.innerHTML = '<div class="plot"></div><p class="sub"></p>';
    body.querySelector("p").textContent = (simulated ? "Simulated readings" : "Current boot · Up to 5 minutes by server receipt time")+
        (type==="sound" ? " · Dashed line shows the sound threshold." : " · Temperature in degrees Celsius.");
    show(button.textContent,body);
    detailChart = new Chart(body.firstChild,type);
    detailChart.draw(s.samples);
};

function preferences() {
    const form = document.createElement("form");
    form.innerHTML = `<button id="manage-beds" type="button" aria-expanded="false" aria-controls="managed-list">Manage beds</button>
        <div class="bed-manager" id="managed-list" hidden></div>
        <label>Open another simulated bed (optional)<input type="text" required pattern="[A-Za-z0-9][A-Za-z0-9\\-]{0,19}" maxlength="20" autocomplete="off" id="bed-id"></label>
        <p class="sub">Use 1–20 letters, digits or hyphens. Start with a letter or digit.</p>
        <h2>Recording</h2>
        <label class="detail">Maximum duration<select id="record-minutes">
            ${[1,2,3,4,5].map(n=>'<option value="'+n+'">'+n+' min</option>').join("")}
        </select></label>
        <p class="sub">Shared by all beds for future recordings. Swipe to attend. With everyone’s consent, tap BTN1 within two minutes to start and again to stop.</p>
        <h2>Call sounds</h2>
        <p class="sub">New calls chime once. Overdue calls play three beeps, then pause for two seconds. Once all overdue calls are acknowledged, a softer reminder plays every ten seconds until attendance.</p>
        <div class="previews"><button class="pill" type="button" data-preview="call">Test call</button><button class="pill" type="button" data-preview="escalation">Test escalation</button><button class="pill" type="button" data-preview="reminder">Test reminder</button></div>
        <label class="detail">Reduce motion<input id="motion" type="checkbox"></label>
        <label class="detail">Show Developer Tools<input id="dev-setting" type="checkbox"></label>
        <label class="detail">Show simulator dock<input id="dock-setting" type="checkbox"></label>
        <p class="sub">The simulator uses synthetic readings. Live bed controls send commands to the selected physical device.</p>
        <button class="pill" type="submit">Done</button>`;
    const manage=form.querySelector("#manage-beds"),list=form.querySelector("#managed-list");
    manage.onclick=()=>{
        list.hidden=!list.hidden;
        manage.setAttribute("aria-expanded",String(!list.hidden));
        if (!list.hidden) manageBeds(list,request,refresh,toast);
    };
    for (const preview of form.querySelectorAll("[data-preview]"))
        preview.onclick=()=>audio.preview(preview.dataset.preview);
    form.querySelector("#bed-id").value = simulated?bed:"";
    form.querySelector("#bed-id").required=false;
    const minutes=form.querySelector("#record-minutes");
    const durationPath="/api/v1/voice/duration";
    let previousMinutes;
    minutes.disabled=true;
    minutes.selectedIndex=-1;
    request(durationPath).then(data=>{
        minutes.value=data.seconds/60;
        previousMinutes=minutes.value;
        minutes.disabled=false;
    }).catch(()=>toast("Recording duration unavailable."));
    form.querySelector("#motion").checked = quiet;
    form.querySelector("#dev-setting").checked=settings.developer!=="hide";
    form.querySelector("#dock-setting").checked = settings.dock!=="hide";
    form.onsubmit = async e => {
        e.preventDefault();
        const custom=$("#bed-id").value.toUpperCase();
        if (!minutes.disabled && minutes.value!==previousMinutes) {
            const done=form.querySelector('[type="submit"]');
            done.disabled=minutes.disabled=true;
            try {
                await request(durationPath,{method:"PUT",headers:{"Content-Type":"application/json"},
                    body:JSON.stringify({seconds:recordingSeconds(minutes.value)})});
            } catch {
                done.disabled=minutes.disabled=false;
                return toast("Could not save recording duration. Try again.");
            }
            if (!form.isConnected || !modal.open) return;
        }
        quiet = $("#motion").checked;
        settings.quiet = quiet ? "yes":"no";
        settings.developer=$("#dev-setting").checked?"show":"hide";
        settings.dock = $("#dock-setting").checked?"show":"hide";
        modal.close();
        if (custom && (custom!==bed || !simulated)) { settings["ward-demo-"+custom]="yes"; selectBed(custom,true,true); }
        else layout();
    };
    show("Settings",form);
}
$("#settings").onclick = $("#profile").onclick = preferences;
$("#add-board").onclick=()=>boardWizard(show,request,devices,async id=>{
    modal.close();
    await refresh();
    selectBed(id,false);
});
function updateSidebar() {
    $("#sidebar").inert = smallScreen.matches ? !document.body.classList.contains("menu")
        : document.body.classList.contains("collapsed");
}
function closeMenu() {document.body.classList.remove("menu");updateSidebar();}
function toggleSide() {
    document.body.classList.toggle(smallScreen.matches?"menu":"collapsed");
    updateSidebar();
}
for (const b of $$("[data-side]")) b.onclick = toggleSide;
$("#shade").onclick = closeMenu;
smallScreen.onchange = () => {document.body.classList.remove("collapsed");closeMenu();};
for (const link of $$("aside a")) link.addEventListener("click",closeMenu);
document.addEventListener("keydown",e=>{if (e.key==="Escape") {closeMenu(); expand(false);}});
$("#restore").onclick = () => {
    settings.dock = settings.dock==="hide"?"show":"hide";
    layout();
};
function layout() {
    $("#developer").hidden=page!=="overview" || settings.developer==="hide";
    document.body.classList.toggle("quiet",quiet);
    $(".dock").hidden = page==="intelligence" || page==="health" || page==="care" || page==="ward" || !simulated || settings.dock==="hide";
    $("#restore").hidden = page==="intelligence" || page==="health" || page==="care" || page==="ward" || !simulated || settings.dock!=="hide";
    $("#range-info").innerHTML = simulated ? "<span>20 RMS</span><span>200 RMS</span>" : "Checking board status…";
}
function navigate() {
    const titles = {health:"System Health",care:"Reminders & Notes",ward:"Ward Overview",overview:label(bed),calls:"Calls",ledger:"Event Ledger",intelligence:"Intelligence"};
    const route = location.hash.slice(1);
    page = Object.hasOwn(titles,route) ? route : "ward";
    $("#ward").hidden=page!=="ward";
    $("#care").hidden=page!=="care";
    health(page==="health");
    $("#recent").hidden=page!=="overview";
    $("#picker").hidden=page==="intelligence" || page==="health" || page==="ward" || page==="care";
    $("#filters").hidden=page!=="ward";
    layout();
    document.title = titles[page]+" · Bedside";
    $("h1").textContent = titles[page];
    for (const a of $$("nav a")) {
        if (a.hash==="#"+page) a.setAttribute("aria-current","page");
        else a.removeAttribute("aria-current");
    }
    $("#overview").hidden = page!=="overview";
    $("#events").hidden = !["overview","ledger"].includes(page);
    $("#events-title").textContent = page==="ledger" ? (simulated?"Simulator events":"Board events and readings") : "Recent Activity";
    $("#events .heading a").hidden = page==="ledger";
    intelligence(page==="intelligence");
    $("#queue").hidden = page!=="calls";
    $("#queue-title").textContent = simulated ? "Simulated calls" : "Board calls";
    $("#new-call").hidden = !simulated;
    lastGraph = null;
    closeMenu();
    expand(false);
    render();
    window.scrollTo(0,0);
    animate($(".content"));
}
function selectBed(id, demo, overview=true) {
    if (saving || submitting) { render(); return toast("Finishing the previous action…"); }
    if (demo) ensureSim(id);
    bed=settings.wardBed=id;
    simulated=demo;
    settings.source=demo?"sim":"live";
    dragging=false;
    lastGraph=lastQueue=lastRows=null;
    refreshModel();
    if (overview && location.hash!=="#overview") location.hash="overview";
    else navigate();
}
$("#bed-select").onchange=e=>selectBed(e.target.value.split(":")[1],e.target.value.startsWith("sim:"),false);
for (const button of $$("#filters button")) button.onclick=()=>{
    filter=button.textContent;
    for (const b of $$("#filters button")) b.setAttribute("aria-pressed",b===button);
    renderWard();
};
$("#new-call").onclick = () => { if (simulated) act("call"); };
for (const b of $$("[data-action]")) b.onclick = () => {
    if (!quiet && !matchMedia("(prefers-reduced-motion:reduce)").matches) {
        b.querySelector("span").animate(
            [{translate:"0 0"}, {translate:"0 -10px",offset:.35}, {translate:"0 1px",offset:.7}, {translate:"0 0"}],
            {duration:450,easing:"ease-out"});
    }
    act(b.dataset.action);
};
window.onhashchange = navigate;
refreshModel();
navigate();
poll();
setInterval(()=> {
    for (const sim of sims.values()) sim.simulate("tick",sim.samples.at(-1).soundThresholdRms);
    refreshModel();
    render();
},10000);
setInterval(()=>{if (page==="ward") { refreshModel(); render(); } else if (!simulated) render();},1000);
