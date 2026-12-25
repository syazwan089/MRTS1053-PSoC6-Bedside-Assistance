import {briefing} from "./briefing.js?v=2";
export function recordingSeconds(minutes) {
    const value=Number(minutes);
    return Number.isInteger(value) && value>=1 && value<=5 ? value*60 : 180;
}
const root="/api/v1/voice";
const post = data => ({method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
const labels = {
    ready:"Receiving audio…",
    partial:"Incomplete recording · Only the received audio was saved. This clip will not be transcribed automatically.",
    queued:"Audio saved · Waiting for local transcription",
    transcribing:"Transcribing on this computer…",
    review:"Check every word and remove identifying details before approval. Audio stays available for 24 hours.",
    approved:"Approved caregiver note · Local only",
    failed:"Local transcription failed. The audio is available for retry.",
    rejected:"The board declined the note. Attendance stays available."
};
function node(tag,text,kind) {
    const item=document.createElement(tag);
    item.textContent=text;
    if (kind) item.className=kind;
    return item;
}
export function voicePanel(initial,request,toast) {
    const element=node("section","","voice-panel");
    const id=initial.callId;
    let previous, busy=false, reading=false;
    function button(label,action,kind="pill") {
        const control=node("button",label,kind);
        control.onclick=async()=>{
            if (busy) return;
            busy=control.disabled=true;
            try { await action(); }
            catch { toast("Action unavailable. Check board status and try again."); }
            finally { busy=control.disabled=false; }
            refresh(initial);
        };
        return control;
    }
    function display({state,clip,text,original,findings=[],seconds=180,chunks=0,hasAudio=false,language="auto"},call) {
        const path=root+"/"+clip;
        const recording=state==="uploading";
        element.classList.toggle("recording",recording);
        const heading=node("h2",recording?"Recording":"Voice note");
        const left=Math.max(0,seconds-Math.floor(chunks/5));
        const timer=Math.floor(left/60)+":"+String(left%60).padStart(2,"0");
        const status=node("p",recording ? timer+" remaining (approx.) · Tap BTN1 to stop" : labels[state] || (call.attended?"No audio received. After a swipe, tap BTN1 within two minutes to record with consent.":"Swipe left to right to attend. With everyone’s consent, tap BTN1 to record and tap again to stop."),"sub");
        status.setAttribute("role","status");
        const actions=node("div","","voice-actions");
        const description=node("div","");
        element.replaceChildren(heading,status,description,actions);
        const transcript=node("details","","comparison");
        transcript.append(node("summary",original && original!==text?"Compare transcripts":"Show transcript"));
        const controls=node("div","","voice-actions");
        if (text && ["review","approved","failed"].includes(state)) {
            heading.textContent=state==="approved"?"Note summary":"Draft summary";
            description.append(node("p",findings.map(f=>f.summary).join(" ") || "No supported request detected. Review the transcript."));
            if(findings.length){
                description.append(node("strong","Follow-up"));
                const list=node("ul","");
                for(const f of findings) list.append(node("li",f.task));
                const link=node("a","Open reminders ›");
                link.href="#care";
                link.onclick=()=>element.closest("dialog")?.close();
                description.append(list,link);
            }
            if(original && original!==text)
                transcript.append(node("strong","Original"),node("p",original,"voice-note"),node("strong","Current"));
            if(state!=="review") transcript.append(node("p",text,"voice-note"));
        }
        if (recording) {
            const bar=node("progress","");
            bar.max=seconds*5;
            bar.value=chunks;
            bar.setAttribute("aria-label","Audio received");
            description.append(bar);
        }
        if (hasAudio && !recording && state!=="ready") {
            if (["localhost","127.0.0.1","[::1]"].includes(location.hostname)) {
                const audio=node("audio","");
                audio.controls=true;
                audio.preload="none";
                audio.src=path+"/audio.wav";
                const save=node("a",state==="partial"?"Download partial WAV":"Download WAV","voice-download");
                save.href=audio.src;
                save.download="";
                description.append(audio,save);
            } else description.append(node("p","Open the dashboard on localhost to play or download audio.","sub"));
        }
        if (state==="review") {
            const input=node("textarea","");
            input.value=text;
            input.maxLength=4000;
            input.placeholder="No speech detected. Enter a corrected note or delete.";
            input.setAttribute("aria-label","Caregiver transcript");
            transcript.append(input);
            controls.append(button("Approve locally",async()=>{
                if (!input.value.trim()) return toast("Enter a note first.");
                await request(path+"/approve",post({text:input.value.trim()}));
            }));
        }

        if (hasAudio && ["review","failed"].includes(state)) {
            const options=node("select","");
            options.setAttribute("aria-label","Speech language");
            for (const [value,title] of [["auto","Malay + English"],["ms","Bahasa Melayu"],["en","English (Malaysia)"]])
                options.add(new Option(title,value));
            options.value=language;
            controls.append(options,button("Transcribe again",async()=>{
                if (state==="review" && !confirm("Replace this draft and any unsaved edits? The first transcript is preserved.")) return;
                await request(path+"/retry?language="+options.value,post({}));
            },"voice-generate"));
        }
        if (["review","approved","failed"].includes(state)){
            transcript.append(controls);
            description.append(transcript);
        }
        if (clip) actions.append(button("Delete note",async()=>{
            if (confirm("Discard this note and audio? Stop recording with BTN1 before deleting.")) {
                await request(path,{method:"DELETE"});
            }
        },"voice-delete"));
        if (!recording && !["ready","queued","transcribing"].includes(state))
            element.append(briefing(id,request));
        if (clip) element.append(node("p","Test speech only. Saved notes expire after 24 hours.","sub"));
    }
    async function refresh(call) {
        initial=call;
        if (busy || reading || !element.isConnected) return;
        reading=true;
        try {
            const data=await request(root+"?callId="+encodeURIComponent(id));
            const key=JSON.stringify([data,call.attended,call.escalated,call.result,call.acknowledgedAt]);
            if (!busy && key!==previous && element.isConnected) {
                display(data,call);
                previous=key;
            }
        } catch {
            if (previous===undefined) element.textContent="Voice status unavailable";
            if (element.classList.contains("recording")) {
                element.querySelector("h2").textContent="Recording status unknown";
                element.querySelector("[role=status]").textContent="Check the light and tap BTN1 to stop.";
                previous=null;
            }
        } finally { reading=false; }
    }
    return {element,refresh};
}
