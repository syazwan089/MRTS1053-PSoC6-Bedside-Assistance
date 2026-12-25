import {csv,eventLog,networkLog,experimentRows} from "./evidence.js";

const columns=[
    {receivedAt:"Receipt · UTC",deviceUptimeMs:"Uptime ms",temperatureC:"°C",soundRms:"RMS",soundThresholdRms:"Limit",state:"State",ledMode:"LED",wifiConnected:"Wi-Fi"},
    {receivedAt:"Receipt · UTC",type:"Event",eventUptimeMs:"Uptime ms",waitMs:"Wait ms",attempt:"Attempt",result:"Result",callId:"Call ID"},
    {receivedAt:"Receipt · UTC",type:"Source",wifiConnected:"Wi-Fi",wifiAtTrigger:"At trigger",intervalMs:"Interval ms",waitMs:"Wait ms",attempt:"Attempt",queuePressure:"Pressure"},
    {receivedAt:"Receipt · UTC",type:"Record",state:"State",temperatureC:"°C",soundRms:"RMS",waitMs:"Wait ms",attempt:"Attempt"}
];
const el=(tag,text)=>{
    const node=document.createElement(tag);
    node.textContent=text;
    return node;
};
const stamp=r=>Date.parse(r.receivedAt??r.simulatedAt);
const pageSize=20;
function logs(data,tab) {
    if (data.simulated) {
        if (tab===0) return data.samples.map(({time,...s})=>({...s,simulatedAt:new Date(time).toISOString()}));
        if (tab!==1) return [];
        const entries=data.events.map(e=>({...e,type:e.kind,eventUptimeMs:e.uptimeMs}));
        for (const c of data.calls) {
            if (!entries.some(e=>e.callId===c.id && e.kind==="call"))
                entries.push({type:"call",callId:c.id,receivedAt:c.createdAt});
            if (c.acknowledgedAt) entries.push({type:"ack",callId:c.id,receivedAt:c.acknowledgedAt});
        }
        return entries;
    }
    const samples=data.samples.map(({time,...sample})=>sample);
    if (!tab) return samples;
    const events=eventLog(data.incidents);
    return tab===1 ? events : networkLog(samples,events);
}

export function developerTools(request,source) {
    const modal=document.querySelector("#inspector"), launcher=document.querySelector("#developer");
    const $=s=>modal.querySelector(s);
    const tabs=[...modal.querySelectorAll(".ins-tabs button")];
    const find=$("#ins-find"),pause=$("#ins-pause"),note=$("#ins-note"),picker=$("#ins-runs select");
    const form=$("#ins-runs form"),stop=$("#ins-stop"),prev=$(".ins-foot button"),next=$(".ins-foot button:last-child");
    let data,tab=0,page=0,paused=false,records=[],matches=[],version="",run,serial=0,timer,problem="",busy=false;
    const path=()=>"/api/v1/devices/"+encodeURIComponent(data.bed)+"/experiments";
    function paint() {
        const query=find.value.trim().toLowerCase();
        matches=query ? records.filter(r=>JSON.stringify(r).toLowerCase().includes(query)) : records;
        const pages=Math.max(1,Math.ceil(matches.length/pageSize));
        page=Math.min(pages-1,Math.max(0,page));
        prev.disabled=page===0;
        next.disabled=page===pages-1;
        $(".ins-foot span").textContent=matches.length+" records";
        $(".ins-foot b").textContent=(page+1)+" / "+pages;
        const fields={...columns[tab]};
        if (data.simulated && !tab) fields.receivedAt="Simulated · UTC";
        const head=el("tr","");
        for (const title of Object.values(fields)) head.append(el("th",title));
        $("thead").replaceChildren(head);
        const body=$("tbody");
        body.replaceChildren();
        for (const r of matches.slice(page*pageSize,(page+1)*pageSize)) {
            const tr=el("tr","");
            for (const key of Object.keys(fields)) {
                let value=r[key];
                if (key==="receivedAt") value=new Date(stamp(r)).toISOString().slice(5,23).replace("T"," ");
                if (key==="temperatureC" && value!=null) value=value.toFixed(2);
                if (typeof value==="boolean") value=value?"Yes":"No";
                const cell=el("td",value??"—");
                if (key==="receivedAt") {
                    const toggle=el("button","› "+value);
                    toggle.setAttribute("aria-expanded","false");
                    cell.replaceChildren(toggle);
                }
                tr.append(cell);
            }
            tr.dataset.state=r.state??r.type;
            tr.onclick=()=>{
                const toggle=tr.querySelector("button");
                const open=toggle.getAttribute("aria-expanded")==="true";
                toggle.setAttribute("aria-expanded",String(!open));
                if (open) return tr.nextElementSibling.remove();
                if (!paused) freeze(true);
                const detail=el("tr",""),cell=el("td",""),copy=el("button","Copy JSON");
                const text=JSON.stringify(r,null,2);
                cell.colSpan=Object.keys(fields).length;
                copy.onclick=async()=>{
                    try { await navigator.clipboard.writeText(text); copy.textContent="Copied"; }
                    catch { copy.textContent="Select the text below to copy"; }
                };
                cell.append(copy,el("pre",text));
                detail.append(cell);
                tr.after(detail);
            };
            body.append(tr);
        }
        if (!body.childElementCount) {
            const row=el("tr",""),cell=el("td",query?"No matches":"No records to show");
            cell.colSpan=Object.keys(fields).length;
            row.append(cell);
            body.append(row);
        }
        const last=records[0]??{};
        const count=type=>records.filter(r=>r.type===type).length;
        const metrics=[
            [["Samples",records.length],["Temperature",last.temperatureC==null?"—":last.temperatureC.toFixed(2)+" °C"],["Sound",last.soundRms],["Limit · RMS",last.soundThresholdRms]],
            [["Events",records.length],["Calls",count("CALL_CREATED")+count("call")],["Escalated",count("CALL_ESCALATED")+count("escalate")],["Attended",count("ATTENDANCE_RECORDED")+count("attend")]],
            [["Intervals ≥15 s",count("RECEIPT_GAP")],["Boot changes",records.filter(r=>r.bootChanged).length],["Attempt >1",records.filter(r=>r.attempt>1).length],["Max wait · ms",records.reduce((m,r)=>r.waitMs==null?m:Math.max(m??0,r.waitMs),null)]],
            [["Samples",count("TELEMETRY")+count("RECEIPT_GAP")],["Calls",count("CALL_CREATED")],["Attended",count("ATTENDANCE_RECORDED")],["Intervals ≥15 s",count("RECEIPT_GAP")]]
        ][tab];
        $("#ins-stats").hidden=data.simulated && tab>1;
        $("#ins-stats").replaceChildren(...metrics.map(([k,v])=>{
            const block=el("div","");
            block.append(el("small",k),el("strong",v??"—"));
            return block;
        }));
        note.textContent=problem || (data.simulated && tab>1 ? "Select a physical board to inspect Wi-Fi or capture an experiment." :
            [data.simulated?"Simulated values only.":"Latest 120 samples per board. Select a row to pause and inspect JSON.",
             "Wait uses device uptime. Attempt is the first delivery committed by the server.",
             "A gap between receipts does not establish the cause. Attempts after the first receipt are unknown.",
             run ? (run.stoppedAt?"Saved":"Collecting")+" · "+new Date(run.startedAt).toLocaleString()+" – "+
             (run.stoppedAt?new Date(run.stoppedAt).toLocaleString():"now")+" · Server receipt window" :
             "Use a test name without patient details. Collection continues until stopped."][tab]);
        for (const b of [$("#ins-csv"),$("#ins-json")]) b.disabled=!!problem || (!matches.length && !(tab===3 && run && !query));
    }
    function showRows(rows) {
        records=rows.sort((a,b)=>stamp(b)-stamp(a));
        paint();
    }
    function update() {
        const current=source();
        launcher.dataset.live=current.simulated?"demo":current.fresh?"yes":"no";
        if (!modal.open) return;
        if (current.bed!==data.bed || current.simulated!==data.simulated || launcher.hidden) return modal.close();
        const live=$("#ins-live");
        live.textContent=paused?"Paused":current.simulated?"Simulator":current.fresh?"Live":"Stale";
        live.dataset.tone=paused||current.simulated?"":current.fresh?"ok":"warn";
        if (paused || tab===3) return;
        data=current;
        const rows=logs(data,tab);
        const key=JSON.stringify([data.failed,rows]);
        if (version===key) return;
        version=key;
        problem=tab && data.failed?"Event refresh failed. Displaying the last available records.":"";
        showRows(rows);
    }
    async function loadRuns(preferred=picker.value) {
        clearTimeout(timer);
        const token=++serial;
        if (!modal.open || tab!==3 || data.simulated || paused) return;
        try {
            const list=await request(path());
            if (token!==serial) return;
            const active=list.find(x=>!x.stoppedAt);
            const selected=list.find(x=>x.id===preferred)??list[0];
            const [samples,ledger]=selected?await Promise.all([request(path()+"/"+selected.id),request(path().replace(/experiments$/,"incidents"))]):[[],[]];
            if (token!==serial) return;
            problem="";
            picker.replaceChildren(...list.map(x=>new Option((x.stoppedAt?"":"● ")+x.name+" · "+new Date(x.startedAt).toLocaleString(),x.id)));
            picker.hidden=!selected;
            form.hidden=!!active;
            stop.hidden=!active || active!==selected;
            run=selected;
            if (run) picker.value=run.id;
            showRows(run?experimentRows(run,samples,eventLog(ledger)):[]);
        } catch {
            if (token!==serial) return;
            problem="Could not refresh experiments. Check the server connection.";
            paint();
        }
        if (token===serial) timer=setTimeout(()=>loadRuns(),5000);
    }
    async function change(start) {
        if (busy || paused) return;
        busy=true;
        stop.disabled=form.querySelector("button").disabled=true;
        const token=++serial;
        clearTimeout(timer);
        try {
            const result=await request(path()+(start?"":"/"+run.id+"/stop"),{method:"POST",
                headers:{"Content-Type":"application/json"},body:start?JSON.stringify({name:form.querySelector("input").value.trim()}):undefined});
            if (token!==serial) return;
            form.reset();
            await loadRuns(result.id);
        } catch {
            if (token===serial) {
                await loadRuns();
                note.textContent="Change unconfirmed. Check the selected experiment and board connection.";
            }
        } finally {
            busy=false;
            stop.disabled=form.querySelector("button").disabled=false;
        }
    }
    form.onsubmit=e=>{e.preventDefault();change(true);};
    stop.onclick=()=>change(false);
    picker.onchange=()=>{page=0;find.value="";run=null;showRows([]);loadRuns();};
    function freeze(value) {
        paused=value;
        pause.textContent=paused?"Resume":"Pause";
        if (tab===3) {
            serial++;
            clearTimeout(timer);
            picker.disabled=paused;
            for (const control of [stop,form.querySelector("button")]) control.disabled=paused || busy;
            if (!paused) loadRuns();
        }
        update();
    }
    function choose(i) {
        serial++;
        clearTimeout(timer);
        tab=i; page=0; version=problem=find.value=""; run=null;
        data=source();
        tabs.forEach((b,j)=>b.setAttribute("aria-pressed",String(i===j)));
        $("#ins-runs").hidden=i!==3 || data.simulated;
        picker.hidden=stop.hidden=form.hidden=true;
        $("#ins-scroll").scrollTop=0;
        if (i===3) showRows([]);
        freeze(false);
    }
    tabs.forEach((button,i)=>button.onclick=()=>choose(i));
    pause.onclick=()=>freeze(!paused);
    find.oninput=()=>{page=0;paint();};
    function turn(delta) {
        if (!paused) freeze(true);
        page+=delta;
        paint();
        $("#ins-scroll").scrollTop=0;
    }
    prev.onclick=()=>turn(-1);
    next.onclick=()=>turn(1);
    function save(format) {
        const metadata={source:data.simulated?"simulator":"board",deviceId:data.bed,view:tabs[tab].textContent,
            search:find.value,exportedAt:new Date().toISOString(),...(run?{experimentId:run.id,experiment:run.name,
                startedAt:run.startedAt,stoppedAt:run.stoppedAt}:{})};
        const json=format==="json";
        const file=new Blob([json?JSON.stringify({...metadata,records:matches},null,2):csv(metadata,matches)],
            {type:json?"application/json":"text/csv;charset=utf-8"});
        const link=document.createElement("a");
        link.href=URL.createObjectURL(file);
        link.download=[data.bed,metadata.source,metadata.view,Date.now()].join("-")+"."+format;
        link.click();
        setTimeout(()=>URL.revokeObjectURL(link.href),30000);
        const button=$("#ins-"+format);
        button.textContent="✓ "+format.toUpperCase();
        setTimeout(()=>button.textContent="↓ "+format.toUpperCase(),1300);
    }
    $("#ins-csv").onclick=()=>save("csv");
    $("#ins-json").onclick=()=>save("json");
    $("#ins-size").onclick=e=>{
        const big=modal.classList.toggle("max");
        e.currentTarget.setAttribute("aria-label",big?"Restore inspector":"Expand inspector");
    };
    $("#ins-close").onclick=()=>modal.close();
    modal.onclose=()=>{serial++;clearTimeout(timer);};
    launcher.onclick=()=>{
        data=source();
        $("#ins-device").textContent=data.name+" · "+data.bed;
        picker.replaceChildren();
        form.reset();
        modal.showModal();
        choose(0);
    };
    return {update};
}
