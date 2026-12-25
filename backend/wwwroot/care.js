import {label} from "./ward.js?ward=5";
const $=id=>document.getElementById(id);
function make(tag,text,cls) {
    const el=document.createElement(tag);
    if (cls) el.className=cls;
    el.textContent=text;
    return el;
}
function button(text,click) {
    const b=make("button",text,"care-button");
    b.type="button";
    b.onclick=click;
    return b;
}
const stamp=iso=>new Date(iso).toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
const receipt=c=>c.events?.[0]?.firstServerReceiptAt??c.createdAt;

export function recentPage(calls,index) {
    const sorted=[...calls].sort((a,b)=>Date.parse(receipt(b))-Date.parse(receipt(a)));
    const pages=Math.max(1,Math.ceil(calls.length/5));
    index=Math.max(0,Math.min(index,pages-1));
    return {index,pages,items:sorted.slice(index*5,index*5+5)};
}
export function historyPanel(showCall) {
    let index=0,device,key;
    return function draw(id,source,visited) {
        if(device!==id) {device=id;index=0;}
        const page=recentPage(source,index);
        index=page.index;
        const cache=JSON.stringify([device,page,source.length,page.items.map(c=>visited.has(c.id))]);
        if(key===cache) return;
        key=cache;
        const list=$("recent-list");
        list.replaceChildren();
        if(!page.items.length) list.append(make("p","No calls recorded for this bed.","sub"));
        for(const call of page.items) {
            const row=button("",()=>showCall(call));
            row.className="recent-row";
            const done=call.attended??visited.has(call.id);
            const name=call.callId?"Call "+call.callId.split("/").at(-1):"Simulated call";
            row.append(make("strong",name),make("time",stamp(receipt(call)),"sub"),
                make("span",done?"Attended":call.escalated?"Escalated":"Open",done?"visited":"pending"),make("span","›"));
            list.append(row);
        }
        const prev=button("Previous",()=>{index--;draw(id,source,visited);});
        const next=button("Next",()=>{index++;draw(id,source,visited);});
        prev.disabled=index===0;
        next.disabled=index===page.pages-1;
        $("recent-pages").replaceChildren(prev,make("span",(index+1)+" of "+page.pages,"sub"),next);
        $("recent-pages").hidden=page.pages===1;
    };
}

export function carePanel(request,toast,audio,open) {
    const root="/api/v1/care";
    const form=$("care-form");
    let lastBed,entries=null;
    let seen=new Set(),last="",version=0;
    const post=(suffix,data)=>request(root+suffix,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
    async function update(item,action){
        if(action==="delete" && !confirm("Delete this entry?")) return;
        try {await post("/"+item.id,{action}); await refresh();}
        catch {toast("Update failed. Check the dashboard connection.");}
    }
    form.onsubmit=async e=>{
        e.preventDefault();
        const body=form.elements.body.value.trim();
        if(!body || !$("care-device").value) return;
        const submit=form.querySelector("button");
        submit.disabled=true;
        try {
            const due=$("care-time").value;
            await post("",{body,deviceId:$("care-device").value,minutes:due===""?null:Number(due)});
            form.elements.body.value="";
            await refresh();
        } catch {toast("Could not save this entry.");}
        finally {submit.disabled=false;}
    };
    function draw(items) {
        const due=items.filter(i=>i.dueNow&&!i.done);
        const banner=$("care-banner");
        banner.hidden=!due.length;
        banner.textContent=due.length ? due.length+" due · "+label(due[0].device)+" · "+due[0].body+"  ›":"";
        $("care-count").hidden=!due.length;
        $("care-count").textContent=due.length;
        if(!due.length) audio.followUp(false);
        else if(due.some(i=>!seen.has(i.id))) audio.followUp();
        seen=new Set(due.map(i=>i.id));
        for(const [target,entries] of [
            ["todo",items.filter(i=>i.due&&!i.done)],["memos",items.filter(i=>!i.due)],["completed",items.filter(i=>i.done)]
        ]) {
            const list=$(target);
            list.replaceChildren();
            if(!entries.length) list.append(make("p",target==="todo"?"No pending reminders.":target==="memos"?"No notes yet.":"No completed reminders.","sub"));
            for(const item of entries) {
                const row=make("article","","care-entry");
                const meta=label(item.device)+" · "+(item.done?"Done":item.dueNow?"Due now":item.due?"Due":"Note")+" · "+stamp(item.due??item.created);
                row.append(make("small",meta,item.dueNow&&!item.done?"urgent":"sub"),make("p",item.body));
                const tools=make("div","","care-tools");
                if(item.callId) tools.append(button(item.draft?"Review draft":"View call",()=>open(item)));
                if(item.due&&!item.done) tools.append(button("Done",()=>update(item,"done")));
                if(item.due) tools.append(button(item.done?"Reopen in 5 min":"Snooze 5 min",()=>update(item,"snooze")));
                if(!item.callId) tools.append(button("Delete",()=>update(item,"delete")));
                row.append(tools);
                list.append(row);
            }
        }
    }
    async function refresh(){
        const token=++version;
        try{
            const items=await request(root);
            if(token!==version)return;
            entries=items;
            $("care-error").hidden=true;
            const key=JSON.stringify([items,items.map(i=>label(i.device))]);
            if(last!==key){draw(items);last=key;}
        }catch{if(token===version){entries=null;$("care-error").hidden=false;}}
    }
    return {refresh,pendingFor:id=>entries?.filter(i=>i.device===id && i.due && !i.done),beds(options,current){
        const pick=$("care-device"),key=JSON.stringify(options);
        if(pick.dataset.key===key && lastBed===current) return;
        const old=lastBed===current ? pick.value : current;
        lastBed=current;
        pick.replaceChildren(...options.map(([key,name])=>new Option(name,key.slice(key.indexOf(":")+1))));
        if([...pick.options].some(o=>o.value===old))pick.value=old;
        pick.dataset.key=key;
    }};
}
