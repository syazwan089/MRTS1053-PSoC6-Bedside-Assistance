import test from "node:test";
import assert from "node:assert/strict";
import {healthReport} from "../backend/wwwroot/health.js";

const local={database:true,fresh:1,total:1,internet:false,speech:"ready",cloudConfigured:true};
const states=data=>Object.fromEntries(healthReport(data).cards.map(c=>[c.name,c.status]));

test("a failed external probe leaves board and service checks independent",()=>{
    assert.deepEqual(states(local),{
        "Local network":"1 of 1 live","REST API":"Online",PostgreSQL:"Connected",
        "Local AI":"Ready",Internet:"Unverified","Cloud AI":"Configured"
    });
    assert.match(healthReport(local).headline,/Local services connected/);
});
test("unreachable API and failed ledger leave board connectivity unknown",()=>{
    assert.equal(states(null)["REST API"],"Unreachable");
    assert.equal(states(null).PostgreSQL,"Unknown");
    const report=states({...local,database:false,fresh:null,total:null});
    assert.equal(report["REST API"],"Online");
    assert.equal(report.PostgreSQL,"Unavailable");
    assert.equal(report["Local network"],"Unknown");
});
test("stale devices, busy speech service and missing cloud configuration are distinct",()=>{
    const report=states({...local,total:2,speech:"busy",internet:true,cloudConfigured:false});
    assert.equal(report["Local network"],"1 of 2 live");
    assert.equal(report["Local AI"],"Busy");
    assert.equal(report["Cloud AI"],"Not configured");
    assert.equal(report.Internet,"Reachable");
});
