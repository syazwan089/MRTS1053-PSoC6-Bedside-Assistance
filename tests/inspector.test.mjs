import test from "node:test";
import assert from "node:assert/strict";
import {csv,eventLog,networkLog,experimentRows} from "../backend/wwwroot/evidence.js";

const entries=eventLog([{deviceId:"P6-01",bootId:"b",callId:"P6-01/b/1",
    events:[{eventId:"P6-01/b/1/created",type:"CALL_CREATED",eventUptimeMs:2000,
    sendAttemptUptimeMs:50000,attempt:3,firstServerReceiptAt:"2026-01-01T00:00:00.000101Z"}],
    acknowledgedAt:"2026-01-01T00:00:12Z",caregiverResponseMs:12000}]);
test("network uses server intervals and same-event uptime independently",()=>{
    const rows=networkLog([{bootId:"a",receivedAt:"2026-01-01T00:01:00Z"},
        {bootId:"b",receivedAt:"2026-01-01T00:01:15Z"}],entries);
    assert.equal(rows[1].type,"RECEIPT_GAP");
    assert.equal(rows[1].bootChanged,true);
    assert.equal(rows[2].waitMs,48000);
    assert.equal(rows[2].attempt,3);
    assert.equal(rows.length,3);
    assert.equal(entries[1].caregiverResponseMs,12000);
});
test("receipt windows preserve microseconds and allow acknowledgment alone",()=>{
    const rows=experimentRows({startedAt:"2026-01-01T00:00:00.000102+00:00",stoppedAt:"2026-01-01T00:00:12Z"},[],entries);
    assert.deepEqual(rows,[entries[1]]);
});
test("CSV quotes labels, preserves zero and false, includes sparse columns and guards formulas",()=>{
    assert.equal(csv({name:'x,"y"'},[{a:0,b:false},{c:"=1+1"}]),
        '"name","a","b","c"\r\n"x,""y""","0","false",""\r\n"x,""y""","","","\'=1+1"');
});
