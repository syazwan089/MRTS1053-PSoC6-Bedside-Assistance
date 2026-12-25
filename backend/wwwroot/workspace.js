const make=(tag,text,cls)=>{
    const node=document.createElement(tag);
    if(cls) node.className=cls;
    node.textContent=text;
    return node;
};
const date=value=>new Date(value).toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
const views={
    ask:["What would you like to know?","Explore recent activity across your ward.","Ward briefing",
        ["Which beds need attention?","Compare attendance times","Why was the last call delayed?"]],
    handover:["Prepare a shift handover","Start with open calls, pending follow-ups and recent attendance.","Handover checklist",
        ["Summarise this shift","Highlight pending reminders","Review escalated calls"]],
    patterns:["Explore patterns","Compare equal time windows and inspect gaps in saved readings.","Observations",
        ["Find unusual patterns","Which beds had repeated calls?","Check connectivity gaps"]]
};
export function workspace(request,openCall,receipt) {
    const root=document.querySelector("#facts"),$=s=>root.querySelector(s);
    const scope=$("#ai-bed"),hours=$("#ai-hours"),form=$("#ai-ask"),query=$(".ai-input input");
    const cloud=$("#ai-cloud"),chat=$("#ai-chat"),message=$("#ai-message"),items=$("#ai-items");
    const submit=$(".ai-input button"),context=$("#ai-context"),clear=$("#ai-clear");
    let mode="ask",data,epoch=0,previous="",attachments=[],busy=false,initialized=false;
    const path=()=>"/api/v1/intelligence?hours="+hours.value+(scope.value?"&device="+encodeURIComponent(scope.value):"");
    const name=id=>data.beds.find(b=>b.device===id)?.label??"Board";
    const action=(label,click)=>{
        const button=make("button",label);
        button.type="button";
        button.onclick=click;
        return button;
    };
    function link(id) {
        const time=receipt(id);
        return action(name(id.split("/")[0])+" · Call "+id.split("/").at(-1)+(time?" · "+date(time):"")+" ›",()=>openCall(id));
    }
    function evidence(f) {
        const item=make("article","","ai-fact");
        item.append(make("small",f.kind),make("div",f.text));
        if(f.calls.length) {
            const details=make("details","");
            details.append(make("summary",f.calls.length===1?"View call":"View "+f.calls.length+" calls"));
            for(const id of f.calls) {
                const b=link(id);
                b.title=id;
                details.append(b);
            }
            item.append(details);
        } else if (f.kind==="Attention" || f.kind==="Pending reminder") {
            const a=make("a","Review reminders ›"); a.href="#care"; item.append(a);
        }
        return item;
    }
    function draw() {
        $("#ai-window").textContent=date(data.start)+" – "+date(data.now)+" · Local snapshot";
        $("#ai-metrics").replaceChildren(...[
            ["Calls received",data.total,"call"],["Open now",data.open,"clock"],
            ["Escalated",data.escalations,"escalate"],["Median to attend",data.median==null?"—":Number(data.median.toFixed(1))+" s","attend"]
        ].map(([label,value,glyph])=>{
            const tile=make("div","","card");
            tile.innerHTML='<svg><use href="/icons.svg#'+glyph+'"/></svg>';
            tile.append(make("span",label),make("strong",value));
            return tile;
        }));
        const kinds=mode==="patterns"?["Repeated calls","Comparison","Volume","Sound","Connectivity","Delivery"]:
            mode==="handover"?["Attention","Shift","Calls","Delivery","Connectivity"]:["Attention","Comparison","Repeated calls","Calls"];
        const facts=kinds.flatMap(kind=>data.facts.filter(f=>f.kind===kind));
        $("#ai-evidence").replaceChildren(...facts.map(evidence));
        if (!data.total && hours.value!=="168")
            $("#ai-evidence").prepend(action("No calls in this period · Explore 7 days ›",()=>{hours.value="168";load();}));
        const max=Math.max(1,...data.buckets.map(b=>b.count));
        const range=$("#ai-range");
        range.textContent=data.total+" calls · Select a bar for its time window";
        $("#ai-chart").replaceChildren(...data.buckets.map((b,i)=>{
            const label=date(b.at)+" – "+date(data.buckets[i+1]?.at??data.now)+" · "+b.count+" calls";
            const bar=action("",()=>{
                for(const child of $("#ai-chart").children)child.setAttribute("aria-pressed",String(child===bar));
                range.textContent=label;
            });
            bar.title=label;
            bar.setAttribute("aria-label",label);
            bar.style.setProperty("--level",Math.max(4,100*b.count/max)+"%");
            if(!b.count)bar.className="empty";
            return bar;
        }));
        $("#ai-coverage").replaceChildren(...data.beds.filter(b=>!scope.value||b.device===scope.value).map(b=>{
            const line=make("div","");
            const live=b.lastSeen && Date.parse(data.now)-Date.parse(b.lastSeen)<15000;
            line.append(make("b",b.label),make("span",live?"Live":b.lastSeen?"Last seen "+date(b.lastSeen):"No readings",live?"fresh":""));
            line.title=b.device;
            return line;
        }));
        const ids=new Set(data.facts.filter(f=>["Attention","Shift"].includes(f.kind)).flatMap(f=>f.calls));
        $("#ai-records").replaceChildren(...[...ids].map(link));
        $(".ai-records").hidden=!ids.size;
    }
    function privacy() {
        const n=items.querySelectorAll(":checked").length;
        context.textContent=items.hidden?"＋ Add context":"Close context"+(n?" · "+n:"");
        $("#ai-privacy").textContent=cloud.checked?
            "Sends your question, operational facts"+(previous?" and the previous question":"")+(n?" plus "+n+" selected items":"")+" to OpenAI. Use de-identified lab data only.":
            "Local matching only. No cloud request. Try a suggested question.";
    }
    function resetItems() {
        items.hidden=true;
        items.replaceChildren();
        attachments=[];
        privacy();
    }
    function resetChat() {
        previous="";
        chat.replaceChildren();
        clear.hidden=true;
        query.value="";
        resetItems();
    }
    function view(next) {
        mode=next;
        const [title,hint,label,questions]=views[mode];
        submit.querySelector("span").textContent=mode==="ask"?"":mode==="handover"?"Generate":"Analyse";
        for(const b of root.querySelectorAll("[data-view]"))b.setAttribute("aria-pressed",String(b.dataset.view===mode));
        $(".ai-intro h2").textContent=title;
        $("#ai-hint").textContent=hint;
        $("#ai-title").textContent=label;
        $(".ai-prompts").replaceChildren(...questions.map(q=>action(q,()=>{query.value=q;query.focus();})));
        query.placeholder=mode==="ask"?"Ask about calls, delays or follow-ups…":questions[0];
        submit.setAttribute("aria-label",mode==="ask"?"Send question":questions[0]);
        resetChat();
        if(data)draw();
    }
    function lock(value) {
        busy=value;
        for(const control of root.querySelectorAll(".ai-nav button,.ai-nav select,#ai-ask button,#ai-ask input"))control.disabled=value;
        cloud.disabled=value || !data?.configured;
        context.disabled=value || !cloud.checked;
        $(".ai-hero").setAttribute("aria-busy",String(value));
    }
    async function load() {
        const token=++epoch;
        resetChat();
        data=null;
        $("#ai-report").hidden=true;
        message.textContent="Reading local records…";
        lock(true);
        try {
            const snapshot=await request(path());
            if(token!==epoch)return;
            data=snapshot;
            const selected=scope.value;
            scope.replaceChildren(new Option("All boards",""),...data.beds.map(b=>new Option(b.label,b.device)));
            scope.value=selected;
            if(!initialized || !data.configured)cloud.checked=data.configured;
            initialized=true;
            $("#ai-source").textContent=data.configured?"OpenAI available · Read only":"Local mode · Read only";
            privacy();
            draw();
            $("#ai-report").hidden=false;
            message.textContent="";
        } catch {
            if(token===epoch)message.textContent="Local records unavailable. Refresh to try again.";
        } finally {
            if(token===epoch) {
                lock(false);
                if(!data){submit.disabled=context.disabled=true;scope.value="";}
            }
        }
    }
    context.onclick=async()=>{
        if(!items.hidden)return resetItems();
        const token=epoch;
        context.disabled=true;
        try {
            const list=await request(path()+"&preview=true");
            if(token!==epoch || busy || !cloud.checked)return;
            attachments=list;
            items.hidden=false;
            items.replaceChildren(make("small",list.length?"Select up to three items for this request. Close to remove all.":"No eligible notes, pending reminders or approved transcripts for this selection."));
            list.forEach((item,i)=>{
                const row=make("label","");
                const box=make("input","");
                box.type="checkbox";box.value=i;
                box.onchange=()=>{
                    if(items.querySelectorAll(":checked").length>3)box.checked=false;
                    privacy();
                };
                const text=make("span",name(item.device)+" · "+item.kind+" · "+date(item.created));
                text.append(make("div",item.text));
                row.append(box,text);items.append(row);
            });
            privacy();
        } catch {if(token===epoch)message.textContent="Context unavailable. Refresh local records.";}
        finally {if(token===epoch)context.disabled=busy || !cloud.checked;}
    };
    cloud.onchange=()=>{resetChat();lock(false);};
    form.onsubmit=async e=>{
        e.preventDefault();
        if(busy||!data)return;
        const question=query.value.trim() || (mode==="ask"?"":views[mode][3][0]);
        if(!question)return query.focus();
        const include=[...items.querySelectorAll(":checked")].map(box=>attachments[Number(box.value)]);
        const token=epoch;
        lock(true);
        message.textContent="Reviewing the ledger…";
        try {
            const answer=await request(path(),{method:"POST",headers:{"Content-Type":"application/json",
                ...(cloud.checked?{"X-Bedside-AI":"generate"}:{})},signal:AbortSignal.timeout(17000),
                body:JSON.stringify({question,mode,include,previous})});
            if(token!==epoch)return;
            const turn=make("article","","card ai-turn");
            turn.append(make("small",answer.status+" · "+date(answer.at)),make("h2",question));
            if(answer.items.length) {
                if(mode==="handover"){
                    const heading=scope.selectedOptions[0].textContent+" · "+hours.selectedOptions[0].textContent+" · "+date(answer.at);
                    const summary=[heading,...answer.items.map(f=>f.kind+" · "+f.text)].join("\n");
                    const copy=action("Copy handover",async()=>{
                        try { await navigator.clipboard.writeText(summary); copy.textContent="Copied ✓"; }
                        catch {
                            const selection=make("textarea","");
                            selection.readOnly=true;
                            selection.value=summary;
                            selection.setAttribute("aria-label","Handover text to copy");
                            copy.replaceWith(selection);
                            selection.select();
                        }
                    });
                    turn.append(copy);
                }
                turn.append(...answer.items.map(evidence));
            }
            else turn.append(make("div","No supported answer in these records. Try another period or ask about call activity."));
            chat.prepend(turn);
            previous=question;
            query.value="";
            clear.hidden=false;
            message.textContent="";
            turn.scrollIntoView({block:"nearest"});
        } catch(error) {
            if(token===epoch)message.textContent=error.message==="409"?"Context changed. Review and select it again.":"Could not retrieve an answer. Local evidence remains below.";
        } finally {
            if(token===epoch){resetItems();lock(false);}
        }
    };
    clear.onclick=resetChat;
    scope.onchange=hours.onchange=$("#ai-refresh").onclick=load;
    for(const b of root.querySelectorAll("[data-view]"))b.onclick=()=>view(b.dataset.view);
    view("ask");
    return visible=>{
        if(visible===!root.hidden)return;
        root.hidden=!visible;
        if(visible)load();
        else {epoch++;resetChat();}
    };
}
