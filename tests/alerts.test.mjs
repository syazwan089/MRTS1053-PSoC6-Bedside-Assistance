import assert from "node:assert/strict";
import test from "node:test";
import {alarmPlayer,alertTracker,toneBuffer} from "../backend/wwwroot/alerts.js";

function audio() {
    const voices=[];
    return {voices,sampleRate:48000,currentTime:0,
        createBuffer(_,size) {
            const samples=new Float32Array(size);
            return {getChannelData:()=>samples};
        },
        createBufferSource() {
            const voice={connect(){},start(at){this.at=at;},stop(){this.stopped=true;}};
            voices.push(voice);
            return voice;
        }
    };
}

test("only new open calls chime, regardless of repeated polls or order",()=>{
    const track=alertTracker();
    const a={id:"P6-01/boot/1"}, b={id:"simulator"};
    assert.equal(track([a]).chime,true);
    assert.equal(track([a]).chime,false);
    assert.equal(track([b,a]).chime,true);
    assert.equal(track([a,b]).chime,false);
    assert.equal(track([{id:"old",acknowledged:true}]).chime,false);
});

test("three separate beeps followed by two seconds of silence and a softer ten-second reminder",()=>{
    const ctx=audio();
    const data=toneBuffer(ctx,"escalation").getChannelData(0);
    const reminder=toneBuffer(ctx,"reminder").getChannelData(0);
    assert.equal(data.length,129600);
    assert.equal(reminder.length,10*ctx.sampleRate);
    for (const start of [0,12000,24000]) {
        assert(data.slice(start,start+9600).some(x=>x>.1));
        assert(data.slice(start+9600,start+12000).every(x=>x===0));
    }
    assert(data.slice(33600).every(x=>x===0));
    assert(reminder.some(x=>x>.02) && reminder.every(x=>Math.abs(x)<.06));
});

test("multiple beds share one loop, which softens after all acknowledge and stops on attendance",()=>{
    const ctx=audio(), player=alarmPlayer(ctx), track=alertTracker();
    const a={id:"a",escalated:true}, b={id:"b",escalated:true};
    const state=track([a,b]);
    assert.deepEqual(state,{chime:false,mode:"escalation",count:2});
    player.sync(state);
    a.acknowledged=true;
    player.sync(track([b,a]));
    assert.equal(ctx.voices.length,1);
    assert(ctx.voices[0].loop);
    b.acknowledged=true;
    player.sync(track([a,b]));
    assert(ctx.voices[0].stopped);
    assert.equal(ctx.voices[1].at,10);
    player.sync(track([b]));
    assert.equal(ctx.voices.length,2);
    player.sync(track([]));
    assert(ctx.voices[1].stopped);
});

test("new urgency interrupts reminders, mute cancels pending sounds, previews play once",()=>{
    const ctx=audio(), player=alarmPlayer(ctx), track=alertTracker();
    const a={id:"a",escalated:true,acknowledged:true};
    player.sync(track([a]));
    assert.equal(ctx.voices[0].buffer.getChannelData(0).length,480000);
    player.sync(track([a,{id:"b",escalated:true}]));
    assert(ctx.voices[0].stopped);
    assert.equal(ctx.voices[1].at,0);
    assert.equal(player.preview("call"),false);
    player.stop();
    assert(ctx.voices.every(v=>v.stopped));
    assert(player.preview("escalation"));
    assert.equal(ctx.voices.at(-1).loop,false);
});
