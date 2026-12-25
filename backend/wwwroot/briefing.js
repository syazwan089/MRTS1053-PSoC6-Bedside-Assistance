const make=(tag,text,style)=>{
    const el=document.createElement(tag);
    el.textContent=text;
    if (style) el.className=style;
    return el;
};
export function highlights(result) {
    const facts=result.facts;
    const present=id=>facts.find(f=>f.id===id && !f.unknown);
    const direct=result.summaryCategory==="ATTENDED" && !present("F6") &&
        !present("F7") && !present("F8") && result.directAttendance;
    const heading=direct?"Direct bedside attendance":({
        ATTENDED:"Attendance recorded",OPEN:"Awaiting caregiver",ACKNOWLEDGED:"Acknowledged · Awaiting attendance",
        ESCALATED:"Escalated · Awaiting attendance"
    })[result.summaryCategory];
    const delivery=result.focus==="delivery";
    const priority=delivery?["F3","F2","F8","F7","F4"]:["F9","F6","F5","F7","F3"];
    const ordered=result.status.startsWith("AI summary") ? facts.filter(f=>priority.includes(f.id)) : priority.map(present);
    return {heading,items:ordered.filter(f=>f && !f.unknown).slice(0,3)};
}
function render(root,result) {
    const {heading,items}=highlights(result);
    const status=result.status.startsWith("AI summary") ? result.status+" · "+result.model : result.status;
    root.replaceChildren(make("small",status),make("h3",heading));
    const list=make("ul","");
    for (const fact of items) {
        const item=make("li",fact.text);
        item.append(make("small"," "+fact.id));
        list.append(item);
    }
    root.append(list);
    const audit=make("details","");
    audit.append(make("summary","Evidence and clocks"));
    audit.append(make("p","Upload wait and attendance use device uptime. Acknowledgment and confirmation use server time.","sub"));
    for (const fact of result.facts.filter(f=>!f.unknown)) {
        const row=make("p",fact.id+" · "+fact.text);
        row.append(make("small",fact.sources.join(" · ")));
        audit.append(row);
    }
    root.append(audit);
}
export function briefing(id,request) {
    const panel=make("section","","ai-brief");
    const title=make("h2","Call assistant");
    title.prepend(make("span","","stars"));
    const controls=make("div","","voice-actions");
    const focus=make("select","");
    focus.setAttribute("aria-label","Summary focus");
    focus.add(new Option("Shift handover","handover"));
    focus.add(new Option("Timing & delivery","delivery"));
    const generate=make("button","Generate summary","pill");
    controls.append(focus,generate);
    const answer=make("div","","voice-summary");
    answer.setAttribute("role","status");
    panel.append(title,make("p","OpenAI receives call events and timing only when you request a summary. Audio and all transcripts stay local.","sub"));
    panel.append(controls,answer);
    focus.onchange=()=>answer.replaceChildren();
    generate.onclick=async()=>{
        generate.disabled=focus.disabled=true;
        answer.textContent="Checking recorded facts…";
        panel.setAttribute("aria-busy","true");
        const route=id.split("/").map(encodeURIComponent).join("/");
        try {
            const result=await request("/api/v1/incidents/"+route+"/explanation?focus="+focus.value,
                {method:"POST",headers:{"X-Bedside-AI":"generate"},signal:AbortSignal.timeout(16000)});
            render(answer,result);
        } catch { answer.textContent="The local server did not return a summary. Check the call timeline below."; }
        finally {
            generate.disabled=focus.disabled=false;
            panel.removeAttribute("aria-busy");
        }
    };
    return panel;
}
