import {incidentStatus} from "./incidents.js?ward=3";

const receipt=call=>Date.parse(call.events?.[0]?.firstServerReceiptAt??call.createdAt);
const date=value=>new Date(value).toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});

export function bedBrief({snapshot:s,history,visits,reminders,failed,demo,escalated}) {
    const ordered=[...history].sort((a,b)=>receipt(b)-receipt(a));
    const open=ordered.filter(c=>!(c.attended??visits?.has(c.id)));
    const call=open.find(c=>c.escalated)??open[0]??ordered[0];
    const urgent=call?.escalated || (demo && escalated);
    const due=reminders?.filter(r=>r.dueNow);
    const next=due?.[0]??reminders?.[0];
    const sample=s.last;
    const board=demo?"Simulator":!sample?"No readings":s.unavailable?"Last seen "+date(sample.time):"Board live";
    let title,detail;
    if (open.length) {
        title=urgent?"Escalated call":call.acknowledgedAt?"Awaiting attendance":"Assistance requested";
        detail=(failed?"Last known status · ":"")+incidentStatus(call);
    } else if (failed) {
        title="Call status unavailable";
        detail="Check the local server before relying on saved calls.";
    } else if (due?.length) {
        title=due.length===1?"Reminder due":due.length+" reminders due";
        detail=(next.draft?"Review draft · ":"")+next.body;
    } else if (s.unavailable) {
        title=sample?"Readings are stale":"Waiting for the board";
        detail="Check board power and Wi-Fi. Charts show saved readings.";
    } else if (s.state==="critical") {
        title="Board alert";
        detail="Waiting for a matching call record.";
    } else if (sample?.soundRms!=null && sample.soundRms>sample.soundThresholdRms) {
        title="Sound above threshold";
        detail=sample.soundRms+" RMS · "+(sample.soundRms-sample.soundThresholdRms)+" RMS above the limit.";
    } else if (next) {
        title="Next reminder · "+date(next.due);
        detail=(next.draft?"Review draft · ":"")+next.body;
    } else {
        title="No open calls";
        const valid=s.samples.filter(r=>r.soundRms!=null);
        const over=valid.filter(r=>r.soundRms>r.soundThresholdRms).length;
        detail=valid.length ? over+" of "+valid.length+" recent sound readings exceeded their threshold." : "Sound readings unavailable.";
    }
    const duration=call?.callToAttendanceMs;
    return {title,detail,board,call,
        callLabel:failed?"Calls":open.length?open.length+" open":call?"Last call":"Calls",
        callValue:failed?"Check ledger":open.length?"View call":!call?"View history":
            Number.isFinite(duration)?(duration/1000).toFixed(1)+" s to attend":date(receipt(call)),
        reminderValue:!reminders?"Unavailable":due.length?due.length+" due now":reminders.length+" pending"};
}
