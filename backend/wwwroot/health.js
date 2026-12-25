export function healthReport(data) {
    const {database, total, fresh, speech, internet, cloudConfigured} = data ?? {};
    const connected = database && fresh > 0;
    const headline = !data ? "Dashboard API unreachable" : !database ? "Ledger unavailable" :
        !connected ? "Waiting for board readings" : fresh < total ? "Some boards are quiet" :
        internet ? "Local services connected" : "Local services connected · Internet unverified";
    const cards = [];
    const add = (glyph,name,status,tone,note) => cards.push({glyph,name,status,tone,note});
    add("wifi","Local network",!database ? "Unknown" : !total ? "Waiting" : fresh+" of "+total+" live",
        !database ? "" : connected && fresh===total ? "ok" : "warn",
        !database ? "Board readings require the ledger." : !total ? "Set up a board to check the local link." :
        connected ? "Boards reporting over Wi-Fi in the last 15 seconds." : "No recent readings. Check board power and Wi-Fi.");
    add("chip","REST API",data ? "Online" : "Unreachable",data ? "ok" : "warn",
        data ? "This dashboard can reach the local server." : "Check the dashboard server and your network.");
    add("ledger","PostgreSQL",!data ? "Unknown" : database ? "Connected" : "Unavailable",
        !data ? "" : database ? "ok" : "warn","Reads the local ledger and board telemetry.");
    add("sound","Local AI",({ready:"Ready",busy:"Busy",disabled:"Off",unreachable:"No response"})[speech] ?? "Unknown",
        speech==="ready" ? "ok" : speech==="unreachable" ? "warn" : "",
        speech==="busy" ? "A recording is being transcribed." : "Speech transcription runs on this computer.");
    add("grid","Internet",!data ? "Unknown" : internet ? "Reachable" : "Unverified",
        !data ? "" : internet ? "ok" : "warn",internet ? "The server reached the external test site." :
        "Local calls can continue if the internet is down or the test site is blocked.");
    add("stars","Cloud AI",!data ? "Unknown" : cloudConfigured ? "Configured" : "Not configured","",
        cloudConfigured ? (data.cloudModel || "Cloud AI")+" · Access is checked when you generate a summary." :
        "Add OPENAI_API_KEY to .env to enable cloud summaries.");
    return {headline,cards};
}

export function healthPanel(root,request,icon) {
    const refresh=root.querySelector("button");
    let generation=0, timer;
    async function check() {
        const id=++generation;
        clearTimeout(timer);
        refresh.disabled=true;
        const data=await request("/api/v1/health").catch(()=>null);
        if (id!==generation) return;
        const {headline,cards}=healthReport(data);
        root.querySelector("h2").textContent=headline;
        root.querySelector("p").textContent="Last checked "+new Date().toLocaleTimeString();
        root.querySelector(".health-grid").replaceChildren(...cards.map(({glyph,name,status,tone,note})=>{
            const card=document.createElement("article");
            card.className="card";
            card.innerHTML='<div class="heading"><span class="health-icon">'+icon(glyph)+'</span><h2></h2><b class="state-tag"></b></div><p class="sub"></p>';
            card.querySelector("h2").textContent=name;
            card.querySelector("b").textContent=status;
            card.querySelector("b").dataset.tone=tone;
            card.querySelector("p").textContent=note;
            return card;
        }));
        refresh.disabled=false;
        timer=setTimeout(check,30000);
    }
    refresh.onclick=check;
    return visible=>{
        root.hidden=!visible;
        clearTimeout(timer);
        generation++;
        if (visible) check();
    };
}
