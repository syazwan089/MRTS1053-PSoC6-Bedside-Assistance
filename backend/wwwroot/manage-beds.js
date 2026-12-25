export function manageBeds(root,request,refresh,toast) {
    const node=(tag,text,cls)=>{
        const el=document.createElement(tag);
        el.textContent=text;
        if(cls)el.className=cls;
        return el;
    };
    function button(text,action,cls) {
        const b=node("button",text,cls);
        b.type="button";
        b.onclick=action;
        return b;
    }
    async function list() {
        root.replaceChildren(node("p","Checking bed assignments…","sub"));
        let setup;
        try { setup=await request("/api/v1/setup"); }
        catch {
            root.replaceChildren(node("p","Could not load assignments."),button("Try again",list,"pill"));
            return;
        }
        if(!root.isConnected)return;
        const entries=Object.entries(setup.beds);
        root.replaceChildren();
        if(!entries.length)root.append(node("p","No assigned beds. Use Set up device to add a board."));
        for(const [device,number] of entries) {
            const row=node("div","","manage-row");
            const name=node("div","");
            name.append(node("strong","Bed "+String(number).padStart(2,"0")),node("small",device));
            row.append(name,button("Remove from ward…",()=>confirmRemoval(device,number,setup.versions[device]),"remove-link"));
            root.append(row);
        }
    }
    function confirmRemoval(deviceId,bed,version) {
        const title="Bed "+String(bed).padStart(2,"0");
        const error=node("p","","remove-error");
        error.setAttribute("role","alert");
        const cancel=button("Cancel",list,"cancel-bed");
        const remove=button("Remove from ward",async()=>{
            remove.disabled=cancel.disabled=true;
            remove.textContent="Removing…";
            try {
                await request("/api/v1/setup/disconnect",{method:"POST",
                    headers:{"Content-Type":"application/json","X-Bedside-Setup":"disconnect"},
                    body:JSON.stringify({deviceId,bed,version})});
            } catch(e) {
                error.textContent=e.message==="409"?
                    "Check for an open call, recording, upload or experiment. If the assignment changed, reopen Manage beds.":
                    "Could not confirm removal. Check the connection and reopen Manage beds.";
                cancel.disabled=false;
                remove.textContent="Remove from ward";
                return;
            }
            if(root.isConnected)await list();
            await refresh();
            toast(title+" removed from the ward.");
        },"pill remove-bed");
        const actions=node("div","","manage-actions");
        actions.append(cancel,remove);
        root.replaceChildren(node("h3","Remove "+title+" from the ward?"),node("small",deviceId),
            node("p","This frees the bed number and removes the board from the live ward on every dashboard."),
            node("p","History, reminders and saved Wi-Fi settings stay intact. The board can still send readings and new calls will appear under its device ID. Use Set up device to reconnect.","sub"),
            error,actions);
        cancel.focus();
    }
    list();
}
