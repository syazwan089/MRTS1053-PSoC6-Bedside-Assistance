import assert from "node:assert/strict";
import test from "node:test";
import {simulation, tile} from "../backend/wwwroot/ward.js";
import {createBench} from "../backend/wwwroot/simulator.js";

test("simulated sensor controls and call lifecycles are independent",()=>{
    const a=createBench(), b=createBench(5);
    const before=structuredClone(b.samples);
    a.simulate("sound",100);
    assert.deepEqual(b.samples,before);
    assert.notEqual(a.bootId,b.bootId);
    const calls=[{id:"A",bedId:"BED-02"},{id:"B",bedId:"BED-03"}];
    const events=[
        {bedId:"BED-02",kind:"attend",callId:"A"},
        {bedId:"BED-03",kind:"escalate",callId:"B"},
        {bedId:"BED-02",kind:"threshold",threshold:100},
        ...calls.map(c=>({bedId:c.bedId,kind:"call",callId:c.id}))
    ];
    const first=simulation("BED-02",calls,events), second=simulation("BED-03",calls,events);
    assert.equal(first.call,undefined);
    assert.equal(first.threshold,100);
    assert.equal(second.threshold,60);
    assert.equal(tile("BED-03",{...second,samples:b.samples},true).title,"Escalated");
});

test("a stale or normal reading cannot close an assistance call",()=>{
    const device={samples:[{time:100,state:"NORMAL"}],staleAt:0,incidents:[]};
    assert.equal(tile("P6-01",device,false).state,"waiting");
    device.incidents.push({attended:false});
    const open=tile("P6-01",device,false);
    assert.equal(open.stale,true);
    assert.equal(open.state,"critical");
    device.staleAt=Infinity;
    assert.equal(tile("P6-01",device,false).state,"critical");
    device.incidents[0].attended=true;
    assert.equal(tile("P6-01",device,false).state,"normal");
});

test("hardware assignments keep live labels distinct from previous device history",async()=>{
    const {label,updateBeds}=await import("../backend/wwwroot/ward.js");
    const {physicalId}=await import("../backend/wwwroot/setup.js");
    const id="P6-1111222233334444";
    assert.equal(physicalId(id),true);
    assert.equal(physicalId("P6-01"),false);
    assert.equal(physicalId("BED-02"),false);
    updateBeds({[id]:1});
    assert.equal(label(id),"Bed 01");
    assert.equal(label("P6-01"),"Original P6-01");
    updateBeds({});
});

test("Mac setup accepts only a short hardware suffix or the full chip ID",async()=>{
    const {validSuffix}=await import("../backend/wwwroot/setup.js");
    assert.equal(validSuffix("A1B2C3"),true);
    assert.equal(validSuffix("1234567890ABCDEF"),true);
    for (const value of ["","ABC12","ABC1234","P6-01","Bedside-ABC123","11111Z"])
        assert.equal(validSuffix(value),false);
});

test("nearby device setup identifies permission and enrollment problems",async()=>{
    const {helperMessage}=await import("../backend/wwwroot/setup.js");
    assert.match(helperMessage("permission"),/Location Services/);
    assert.match(helperMessage("unenrolled"),/USB/);
    assert.match(helperMessage("offline"),/Bedside WiFi/);
});

test("board submission uses browser-compatible no-cors settings and firmware field order",async()=>{
    const {portalRequest}=await import("../backend/wwwroot/setup.js");
    const data=new FormData();
    data.append("ssid","Lab + Test");
    data.append("pass","test & demo");
    data.append("host","192.168.1.10");
    data.append("remember","yes");
    const request=new Request("http://192.168.4.1/join",portalRequest(data));
    assert.equal(request.method,"POST");
    assert.equal(request.mode,"no-cors");
    assert.equal(request.redirect,"follow");
    assert.equal(request.credentials,"omit");
    assert.equal(request.referrerPolicy,"no-referrer");
    assert.equal(await request.text(),"ssid=Lab+%2B+Test&pass=test+%26+demo&host=192.168.1.10&remember=yes");
});

test("recording defaults to three minutes and accepts whole minutes from one to five",async()=>{
    const {recordingSeconds}=await import("../backend/wwwroot/voice.js");
    for (const v of [null,undefined,"",0,-1,2.5,"6","bad"]) assert.equal(recordingSeconds(v),180);
    for (let i=1;i<=5;i++) assert.equal(recordingSeconds(String(i)),i*60);
});

test("bed history sorts by first receipt across boots and pages five at a time",async()=>{
    const {recentPage}=await import("../backend/wwwroot/care.js");
    const calls=Array.from({length:11},(_,i)=>({events:[{firstServerReceiptAt:new Date(i*1000).toISOString()}],i}));
    assert.deepEqual(recentPage(calls,0).items.map(c=>c.i),[10,9,8,7,6]);
    assert.deepEqual(recentPage(calls,1).items.map(c=>c.i),[5,4,3,2,1]);
    assert.deepEqual(recentPage(calls,5).items.map(c=>c.i),[0]);
    assert.equal(recentPage([],0).pages,1);
});

test("only attended calls without a dashboard acknowledgment show direct attendance",async()=>{
    const {incidentFacts}=await import("../backend/wwwroot/incidents.js");
    const call={attended:true,callToAttendanceMs:5520,events:[{type:"CALL_CREATED"},{type:"ATTENDANCE_RECORDED"}]};
    const facts=changes=>Object.fromEntries(incidentFacts({...call,...changes},String,String));
    const direct=facts({});
    assert.equal(direct.Status,"Direct bedside attendance");
    assert.equal(direct["Call to attendance · device"],"5520");
    const acknowledged=facts({acknowledgedAt:"2026-01-01T00:00:00Z",commandId:"abc"});
    for (const key of ["Acknowledgment · server","Caregiver response · server","Command ID","Board result","Result observed · server","Command confirmation · server"]) {
        assert.ok(!(key in direct));
        assert.ok(key in acknowledged);
    }
    assert.equal(acknowledged.Status,"Attendance recorded");
    assert.equal(facts({attended:false,events:[call.events[0]]}).Status,"Awaiting caregiver");
});

test("a disconnected board stays out of the ward unless it has an open call",async()=>{
    const {updateBeds,inWard,assigned,label}=await import("../backend/wwwroot/ward.js");
    const id="P6-0123456789ABCDEF";
    updateBeds({},[id]);
    assert.equal(assigned(id),false);
    assert.equal(inWard(id,{incidents:[],samples:[{wifiConnected:true}]}),false);
    assert.equal(label("P6-01"),"Original P6-01");
    assert.equal(inWard(id,{incidents:[{attended:false}]}),true);
    assert.equal(inWard(id,{incidents:[{attended:true}]}),false);
    updateBeds({[id]:1});
    assert.ok(assigned(id));
    assert.ok(inWard(id,{incidents:[]}));
});

test("legacy P6-01 only appears for fresh telemetry or an open call",async()=>{
    const {inWard,updateBeds}=await import("../backend/wwwroot/ward.js");
    updateBeds({"P6-0123456789ABCDEF":1});
    const stale={samples:[{}],staleAt:0,incidents:[{attended:true}]};
    assert.equal(inWard("P6-01",stale),false);
    assert.equal(inWard("P6-01",{...stale,incidents:[{attended:false}]}),true);
    assert.equal(inWard("P6-01",{...stale,staleAt:performance.now()+10000}),true);
    assert.equal(inWard("P6-0123456789ABCDEF",stale),true);
});
