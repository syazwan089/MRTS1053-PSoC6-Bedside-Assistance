const api="/api/v1/setup";
export const validSuffix=value=>/^(?:[0-9A-F]{6}|[0-9A-F]{16})$/.test(value);
export const physicalId=id=>/^P6-[0-9A-F]{16}$/.test(id);

async function helper(path) {
    try {
        const response=await fetch("http://127.0.0.1:5082/"+path,{
            method:"POST",cache:"no-store",credentials:"omit",redirect:"error",
            headers:{"X-Bedside-Setup":"1"},signal:AbortSignal.timeout(30000)
        });
        return await response.json();
    } catch { return {status:"offline"}; }
}
export function helperMessage(status) {
    return ({
        permission:"Allow Bedside WiFi in System Settings → Privacy & Security → Location Services, then scan again.",
        wifiOff:"Turn on Wi-Fi on this Mac and scan again.",
        offline:"Open Bedside WiFi in your Mac’s Applications folder and allow local network access, then scan again.",
        unenrolled:"Enroll this board over USB on this Mac first.",
        unavailable:"The device is no longer available or has a duplicate name. Scan again."
    })[status] || "Wi-Fi connection failed. Move closer to the board and scan again.";
}

// Browser no-cors requests require redirect mode "follow". The firmware
// returns 200 directly. The dashboard CSP limits connection destinations.
export function portalRequest(fields) {
    return {method:"POST",body:new URLSearchParams(fields),mode:"no-cors",
        credentials:"omit",redirect:"follow",referrerPolicy:"no-referrer",
        signal:AbortSignal.timeout(7000)};
}

export function boardWizard(show,request,devices,openBed) {
    const body=document.createElement("div");
    body.className="board-wizard";
    show("Set up device",body);
    let host, beds={}, number=1, suffix="", automatic=false;
    function leave() {
        if (!automatic) return;
        automatic=false;
        helper("return");
    }
    body.closest("dialog").addEventListener("close",leave,{once:true});
    function page(step,title,html) {
        body.innerHTML='<progress max="4" value="'+step+'"></progress><div class="step">STEP '+step+
            ' OF 4</div><h2>'+title+'</h2>'+html+'<p class="wizard-error" role="status"></p><div class="wizard-nav"></div>';
        body.closest("dialog").scrollTop=0;
    }
    const find=selector=>body.querySelector(selector);
    const message=text=>find(".wizard-error").textContent=text;
    function action(text,run,back=false) {
        const button=document.createElement("button");
        button.className=back?"back":"pill";
        button.textContent=text;
        button.onclick=run;
        find(".wizard-nav").append(button);
        return button;
    }
    async function choose() {
        page(1,"Choose a bed",'<p>Checking the dashboard network…</p>');
        try {
            ({host,beds}=await request(api));
        } catch {
            message("The setup service is offline.");
            action("Try again",choose);
            return;
        }
        if (!body.isConnected) return;
        page(1,"Choose a bed",`
            <p>Use one flashed PSoC 6 per bed. Power it from a wall charger or USB. Keep this wizard open on your Mac.</p>
            <label>Live bed number<input type="number" min="1" max="999" step="1" required></label>
            <p class="sub" id="bed-list"></p>
            <div class="network-card">Dashboard address<strong></strong></div>
            <p class="sub">The wizard will scan nearby devices and connect when you select one. Other beds’ updates pause until you rejoin the ward network. Start when there are no pending calls.</p>`);
        const occupied=Object.values(beds);
        while (occupied.includes(number) && number<999) number++;
        find("input").value=number;
        find("#bed-list").textContent=occupied.length?"Already assigned · "+occupied.join(", "):"No hardware assignments yet.";
        find("strong").textContent=host || "Local access only";
        if (!host) message("Start the lab Compose configuration with the computer’s LAN address to connect a board.");
        function next(skip) {
            if (!find("input").reportValidity()) return;
            number=find("input").valueAsNumber;
            if (skip) { suffix=""; verify(); }
            else connect();
        }
        action("Already online",()=>next(true),true);
        const local=["localhost","127.0.0.1","[::1]"].includes(location.hostname);
        if (!local) message("Open http://localhost:5080 on the dashboard Mac to set up Wi-Fi.");
        action("Continue",()=>next(false)).disabled=!host || !local;
    }
    function connect() {
        page(2,"Nearby devices",`
            <p>Power on your enrolled board. For a board with saved Wi-Fi, hold SW2 while restarting it to enter setup.</p>
            <div class="nearby" role="status" aria-live="polite"></div>
            <p class="sub">Connect temporarily switches this Mac to the device network. Other beds’ updates pause until the Mac returns to ward Wi-Fi.</p>`);
        const list=find(".nearby");
        const back=action("Back",choose,true);
        const again=action("Scan again",scan);
        function lock(value) {
            back.disabled=again.disabled=value;
            for (const button of list.querySelectorAll("button")) button.disabled=value;
        }
        async function scan() {
            if (!list.isConnected) return;
            lock(true);
            message("");
            list.textContent="Scanning for Bedside devices…";
            const data=await helper("scan");
            if (!list.isConnected) return;
            lock(false);
            if (data.status!=="ok") {
                list.textContent=helperMessage(data.status);
                return;
            }
            list.replaceChildren();
            if (!data.boards.length) list.textContent="No devices found. Check power and setup mode, then scan again.";
            for (const {deviceId,enrolled} of data.boards) {
                if (!physicalId(deviceId)) continue;
                const row=document.createElement("div");
                const name=document.createElement("div");
                const detail=document.createElement("small");
                name.textContent="Bedside · "+deviceId.slice(-6);
                detail.textContent=deviceId+(beds[deviceId]?" · Bed "+beds[deviceId]:"");
                name.append(detail);
                row.append(name);
                if (enrolled) {
                    const button=document.createElement("button");
                    button.className="pill";
                    button.textContent="Connect";
                    button.onclick=async()=>{
                        if ([...devices.values()].some(d=>d.incidents?.some(c=>!c.attended)))
                            return message("Finish active calls before switching this Mac’s Wi-Fi.");
                        lock(true);
                        button.textContent="Joining…";
                        message("");
                        const result=await helper("connect/"+deviceId);
                        if (result.status==="connected" && result.deviceId===deviceId) {
                            automatic=true;
                            suffix=deviceId.slice(3);
                            button.textContent="Checking…";
                            for (let attempt=0;attempt<5;attempt++) {
                                if (!list.isConnected) { leave(); return; }
                                if (await detect()) {
                                    if (list.isConnected) configure(result);
                                    else leave();
                                    return;
                                }
                                await new Promise(resolve=>setTimeout(resolve,900));
                            }
                            leave();
                            message("Joined the board but its setup page did not respond. Try again near the board.");
                        } else if (list.isConnected) message(helperMessage(result.status));
                        button.textContent="Connect";
                        lock(false);
                    };
                    row.append(button);
                } else {
                    detail.textContent+=" · Enroll once over USB on this Mac";
                }
                list.append(row);
            }
        }
        scan();
    }
    async function detect() {
        try {
            if (automatic && (await helper("status")).deviceId!=="P6-"+suffix) return false;
            return (await request(api+"/hotspot",{method:"POST",headers:{"X-Bedside-Setup":"check"}})).detected;
        } catch { return false; }
    }
    function configure(initial) {
        page(3,"Connect to ward Wi-Fi",`
            <div class="network-card">Device setup page detected · Dashboard <b></b></div>

            <form autocomplete="off" method="post" action="http://192.168.4.1/join">
              <label for="ward-network">Ward Wi-Fi · 2.4 GHz WPA2</label>
              <div class="wifi-picker">
                <select id="ward-network" required></select>
                <button type="button">Scan again</button>
              </div>
              <div class="wifi-status sub" role="status"></div>
              <label class="manual-ssid" hidden>Network name<input name="ssid" maxlength="32" required autocomplete="off" autocapitalize="none" spellcheck="false"></label>
              <label>Ward Wi-Fi password<input type="password" name="pass" required minlength="8" maxlength="63" autocomplete="new-password"></label>
              <input type="hidden" name="host">
              <label class="remember"><input type="checkbox" name="remember" value="yes"> Remember on this device</label>
            </form>
            <p class="sub">This Mac sends settings directly to the board. Remember saves them in unencrypted board storage. Leaving it off clears saved settings and connects until reset. Lab use only.</p>`);
        const form=find("form");
        find("b").textContent=host;
        form.elements.host.value=host;
        action("Back",()=>{leave();connect();},true);
        const send=action("Connect device",()=>form.requestSubmit());
        const picker=find("#ward-network"), refresh=find(".wifi-picker button");
        const ssid=form.elements.ssid, password=form.elements.pass;
        function selectNetwork() {
            const manual=picker.value==="manual";
            find(".manual-ssid").hidden=!manual;
            ssid.value=manual ? "" : picker.selectedOptions[0]?.dataset.ssid ?? "";
            password.value="";
        }
        function render(data) {
            const names=data.networks ?? [];
            picker.replaceChildren(new Option("Choose a network…",""));
            for (const name of names) {
                const option=new Option(name,String(picker.length));
                option.dataset.ssid=name;
                picker.add(option);
                if (name===data.preferred) option.selected=true;
            }
            picker.add(new Option("Other network…","manual"));
            if (!names.length) picker.value="manual";
            find(".wifi-status").textContent=names.length ? "" :
                data.status==="ok" ? "No compatible networks found. Enter the name or scan again." :
                helperMessage(data.status);
            selectNetwork();
        }
        async function rescan() {
            picker.disabled=refresh.disabled=send.disabled=true;
            find(".wifi-status").textContent="Scanning for nearby networks…";
            password.value="";
            const data=await helper("networks");
            if (!form.isConnected) return;
            render(data);
            picker.disabled=refresh.disabled=send.disabled=false;
        }
        refresh.onclick=rescan;
        picker.onchange=selectNetwork;
        if (initial.networks?.length) render(initial);
        else rescan();
        form.onsubmit=async event=>{
            event.preventDefault();
            if (send.disabled) return;
            const bytes=new TextEncoder();
            if (bytes.encode(form.elements.ssid.value).length>32 || bytes.encode(form.elements.pass.value).length>63)
                return message("Use at most 32 bytes for the network name and 63 bytes for the password.");
            picker.disabled=refresh.disabled=send.disabled=true;
            send.textContent="Connecting…";
            const detected=await detect();
            if (!form.isConnected) return;
            if (!detected) {
                picker.disabled=refresh.disabled=send.disabled=false;
                send.textContent="Try again";
                return message("The board’s setup page is no longer reachable. Rejoin the hotspot and retry.");
            }
            try {
                // Simple, direct POST to the board. Never send the form to the dashboard API.
                await fetch(form.action,portalRequest(new FormData(form)));
                if (form.isConnected) verify();
            } catch {
                // The hotspot can vanish before the response arrives. Never
                // resend credentials automatically or infer setup success.
                if (!form.isConnected) return;
                if (!await detect()) {
                    if (form.isConnected) verify();
                    return;
                }
                if (!form.isConnected) return;
                message("The board is still in setup mode. Allow local network access, then enter the password and try again.");
                send.textContent="Try again";
                picker.disabled=refresh.disabled=send.disabled=false;
            } finally {
                form.elements.pass.value="";
            }
        };
    }
    function verify() {
        const paired=automatic;
        leave();
        page(4,"Verify the device",`
            <p>Reconnect this Mac to ward Wi-Fi. Keep this window open while we check for fresh readings from your device.</p>
            <label>Last six or all 16 characters after Bedside-…<input maxlength="16" autocomplete="off" autocapitalize="characters" placeholder="A1B2C3"></label>
            <div class="network-card" role="status"></div>`);
        const input=find("input"), card=find(".network-card");
        input.value=suffix;
        if (paired) {
            input.closest("label").hidden=true;
            find("p").textContent="Waiting for your Mac and the board to rejoin ward Wi-Fi. We’ll match the device automatically. If your Mac stays offline, reconnect to the ward network.";
        }
        action("Back",choose,true);
        const started=performance.now();
        let match, assigning=false;
        const assign=action("Assign bed "+number,async()=>{
            if (!match || assigning) return;
            assigning=true;
            const {deviceId,bootId}=match;
            assign.disabled=true;
            try {
                await request(api,{method:"POST",headers:{"Content-Type":"application/json"},
                    body:JSON.stringify({deviceId,bootId,bed:number})});
                if (!card.isConnected) return;
                page(4,"Bed "+number+" is connected",'<p></p><p class="sub">Check that the readings change and test BTN0 before placing the board at the bedside.</p>');
                find("p").textContent=deviceId+" · Live telemetry verified";
                action("Add another",()=>{number++; suffix=""; choose();},true);
                action("Open bed",()=>openBed(deviceId));
            } catch {
                assigning=false;
                message("Check for an active call, a stale board or a bed already assigned. Return to choose another number.");
            }
        });
        function update() {
            suffix=input.value.toUpperCase();
            const candidates=[...devices].filter(([id,d])=>physicalId(id) && id.endsWith(suffix) &&
                !d.failed && d.staleAt>performance.now() && d.samples.at(-1)?.wifiConnected);
            match=candidates.length===1 && validSuffix(suffix) ? candidates[0][1].samples.at(-1) : null;
            card.textContent=match ? match.deviceId+" · Live"+(beds[match.deviceId]?" · Currently bed "+beds[match.deviceId]:"") :
                !validSuffix(suffix)?"Enter six or 16 characters.":candidates.length>1?"Multiple matches. Enter all 16 characters.":"Waiting for matching telemetry…";
            if (paired && !match && performance.now()-started>45000)
                card.textContent="No fresh readings yet. Check the Mac’s Wi-Fi. To retry, hold SW2 as you restart the board, then choose Back and Continue.";
            assign.disabled=assigning || !match;
        }
        input.oninput=update;
        (function poll(){ if (card.isConnected) { update(); setTimeout(poll,1500); } })();
    }
    choose();
}
