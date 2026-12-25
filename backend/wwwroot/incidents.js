// The board ledger is independent of telemetry and the browser simulator.
export function incidentStatus(call) {
    if (call.attended) return call.acknowledgedAt ? "Attendance recorded" : "Direct bedside attendance";
    if (call.result === "already_attended") return "Board reports attendance · Waiting for event";
    if (call.result === "rejected") return "Board rejected acknowledgment · Review needed";
    if (call.result === "applied") return "Board confirmed · Awaiting attendance";
    if (call.acknowledgedAt) return "Acknowledged · Awaiting board confirmation";
    return "Awaiting caregiver";
}

export function incidentLabel(call) {
    const seq = call.callId.split("/").at(-1);
    const prefix = call.escalated && !call.attended ? "Escalated · " : "";
    return prefix + call.deviceId + " · Call " + seq;
}

export function incidentRows(call) {
    const kinds = {CALL_CREATED:"call",CALL_ESCALATED:"escalate",ATTENDANCE_RECORDED:"attend"};
    const rows = call.events.map(e => ({
        eventId:e.eventId, kind:kinds[e.type], uptimeMs:e.eventUptimeMs, receivedAt:e.firstServerReceiptAt
    }));
    if (call.acknowledgedAt) rows.push({kind:"ack",receivedAt:call.acknowledgedAt});
    if (call.deviceResultObservedAt) rows.push({kind:"result",receivedAt:call.deviceResultObservedAt});
    return rows.map(e=>({...e,callId:call.callId,bootId:call.bootId,state:e.kind==="result"?call.result:call.deviceId}));
}

export function incidentFacts(call, duration, uptime) {
    const stamp = value => value ? new Date(value).toLocaleString() : "Unknown";
    const created = call.events[0];
    const visit = call.events.find(e=>e.type==="ATTENDANCE_RECORDED");
    return [
        ["Status", incidentStatus(call)],
        ["Call ID", call.callId],
        ["Wi-Fi at trigger", created.wifiAtTrigger],
        ["Call uptime · device", uptime(created.eventUptimeMs)],
        ["Wait before upload · device", duration(call.waitBeforeUploadMs)],
        ["First receipt · server", stamp(created.firstServerReceiptAt)],
        ["Escalation recorded", call.escalated ? "Yes" : "No"],
        ...(call.acknowledgedAt ? [
            ["Acknowledgment · server", stamp(call.acknowledgedAt)],
            ["Caregiver response · server", duration(call.caregiverResponseMs)],
            ["Command ID", call.commandId],
            ["Board result", call.result],
            ["Result observed · server", stamp(call.deviceResultObservedAt)],
            ["Command confirmation · server", duration(call.commandConfirmationMs)],
        ] : []),
        ["Attendance uptime · device", uptime(visit?.eventUptimeMs)],
        ["Call to attendance · device", duration(call.callToAttendanceMs)]
    ];
}
