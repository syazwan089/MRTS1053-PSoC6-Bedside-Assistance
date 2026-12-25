import assert from "node:assert/strict";
import test from "node:test";
import {liveWindow, thresholdStatus} from "../backend/wwwroot/telemetry.js";

test("a new boot starts a fresh plot without editing the ledger", () => {
    const history = [{bootId:"demo",time:1}, {bootId:"board",time:2}];
    assert.deepEqual(liveWindow(history), [history[1]]);
    assert.equal(history.length, 2);
    assert.deepEqual(liveWindow([]), []);
});

test("window uses the last receipt, preserves gaps and retains the five-minute boundary", () => {
    const samples = [0,1,122000,300001].map(time => ({bootId:"board",time}));
    assert.deepEqual(liveWindow(samples), samples.slice(1));
});

test("the chart never runs backwards across a server clock correction", () => {
    const samples = [100,300,200,250].map(time => ({bootId:"board",time}));
    assert.deepEqual(liveWindow(samples), samples.slice(2));
});

test("a confirmed threshold can be superseded by a reboot or local slider movement", () => {
    const command = {status:"applied",soundThresholdRms:66,observedAt:new Date(1000).toISOString()};
    const current = {soundThresholdRms:40,time:2000};
    assert.equal(thresholdStatus(command, current, false), "Last remote setting · 66 RMS");
    assert.equal(thresholdStatus(command, {...current,time:500}, false), "Waiting for telemetry · 66 RMS");
    assert.equal(thresholdStatus(command, {...current,soundThresholdRms:66}, false), "Board confirmed · 66 RMS");
    assert.equal(thresholdStatus(command, current, true), "Waiting for fresh telemetry");
    assert.equal(thresholdStatus({...command,status:"pending"}, current, false), "Awaiting board · 66 RMS");
});
