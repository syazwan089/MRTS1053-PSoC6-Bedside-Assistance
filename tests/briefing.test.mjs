import test from "node:test";
import assert from "node:assert/strict";
import {highlights} from "../backend/wwwroot/briefing.js";
const facts=Array.from({length:9},(_,i)=>({id:"F"+(i+1),text:"Fact "+(i+1),unknown:[5,6,7].includes(i)}));
const data={summaryCategory:"ATTENDED",directAttendance:true,status:"Local summary",facts};
test("local handover highlights direct attendance and keeps missing clocks out",()=>{
    const result=highlights(data);
    assert.equal(result.heading,"Direct bedside attendance");
    assert.equal(result.items[0].id,"F9");
    assert.equal(result.items.some(f=>f.unknown),false);
});
test("delivery audit and AI ranking prioritize different verified facts",()=>{
    assert.equal(highlights({...data,focus:"delivery"}).items[0].id,"F3");
    assert.equal(highlights({...data,status:"AI summary · Verified facts",focus:"delivery"}).items[0].id,"F2");
});
