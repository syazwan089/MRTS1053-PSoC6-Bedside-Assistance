import assert from "node:assert/strict";
import test from "node:test";
import {bedBrief} from "../backend/wwwroot/bed-brief.js";
const last={time:Date.now(),soundRms:90,soundThresholdRms:80};
const input={snapshot:{last,unavailable:true,samples:[last]},history:[],reminders:[]};
test("stale charts preserve the last call and its device interval",()=>{
    const brief=bedBrief({...input,history:[{attended:true,callToAttendanceMs:5500}]});
    assert.equal(brief.callValue,"5.5 s to attend");
    assert.match(brief.board,/Last seen/);
    assert.match(brief.title,/stale/);
});
test("escalations precede a due reminder while readings are stale",()=>{
    const call={attended:false,escalated:true};
    const reminders=[{draft:true,dueNow:true,body:"Review request"}];
    const brief=bedBrief({...input,history:[call],reminders});
    assert.equal(brief.call,call);
    assert.equal(brief.title,"Escalated call");
    assert.equal(brief.reminderValue,"1 due now");
    assert.match(bedBrief({...input,reminders}).detail,/Review draft/);
});
test("ledger errors and missing reminders do not become reassuring zeroes",()=>{
    const brief=bedBrief({...input,failed:true,reminders:null});
    assert.equal(brief.title,"Call status unavailable");
    assert.equal(brief.reminderValue,"Unavailable");
});
test("fresh readings compare to the actual recorded threshold",()=>{
    const brief=bedBrief({...input,snapshot:{last,samples:[last],unavailable:false}});
    assert.match(brief.detail,/10 RMS above/);
});
