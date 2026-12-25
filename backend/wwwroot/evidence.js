// Uptime belongs to one boot. Receipt intervals use only the server clock.
export function eventLog(incidents) {
    return incidents.flatMap(call=>{
        const {deviceId,bootId,callId,commandId}=call;
        const rows=call.events.map(e=>({
            deviceId,bootId,callId,...e,receivedAt:e.firstServerReceiptAt,
            waitMs:e.sendAttemptUptimeMs-e.eventUptimeMs
        }));
        if (call.acknowledgedAt) rows.push({deviceId,bootId,callId,commandId,
            type:"ACKNOWLEDGED",receivedAt:call.acknowledgedAt,caregiverResponseMs:call.caregiverResponseMs});
        if (call.deviceResultObservedAt) rows.push({deviceId,bootId,callId,commandId,
            type:"BOARD_RESULT",receivedAt:call.deviceResultObservedAt,result:call.result,
            commandConfirmationMs:call.commandConfirmationMs});
        return rows;
    });
}

export function networkLog(samples,events) {
    const rows=samples.map((s,i)=>{
        const previous=samples[i-1];
        const delta=Date.parse(s.receivedAt)-Date.parse(previous?.receivedAt);
        return {receivedAt:s.receivedAt,bootId:s.bootId,deviceId:s.deviceId,
            type:delta>=15000?"RECEIPT_GAP":"TELEMETRY",intervalMs:delta>=0?delta:null,
            wifiConnected:s.wifiConnected,queuePressure:s.queuePressure,
            bootChanged:previous ? previous.bootId!==s.bootId : null};
    });
    return rows.concat(events.filter(e=>e.eventId));
}

export function experimentRows(run,samples,events) {
    // Compare full UTC fractions to preserve sub-millisecond boundaries from PostgreSQL.
    const stamp=value=>Date.parse(value)*1000+Number((value.split(".")[1]?.match(/^\d+/)?.[0]??"").padEnd(6,"0").slice(3,6));
    const start=stamp(run.startedAt),stop=run.stoppedAt?stamp(run.stoppedAt):Infinity;
    const selected=events.filter(e=>stamp(e.receivedAt)>=start && stamp(e.receivedAt)<=stop);
    const links=networkLog(samples,[]);
    return samples.map((s,i)=>({...s,...links[i]})).concat(selected);
}

export function csv(metadata,rows) {
    const records=(rows.length?rows:[{}]).map(row=>({...metadata,...row}));
    const keys=[...new Set(records.flatMap(Object.keys))];
    function cell(value) {
        const safe=typeof value==="string" && /^\s*[=+@-]/.test(value) ? "'"+value : value;
        return '"'+String(safe??"").replaceAll('"','""')+'"';
    }
    return [keys.map(cell).join(","),...records.map(row=>keys.map(k=>cell(row[k])).join(","))].join("\r\n");
}
