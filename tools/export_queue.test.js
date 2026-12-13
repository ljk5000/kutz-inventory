"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createExportQueue } = require("./export_queue");
function clock() {
  let pending;
  return {
    setTimeout(fn, delay) { pending = { fn, delay }; return 1; },
    clearTimeout() { pending = null; },
    get delay() { return pending?.delay; },
    fire() { const p = pending; pending = null; return p.fn(); },
  };
}
test("a change during an upload triggers a second run", async () => {
  const timer = clock(); let finish, runs = 0;
  const queue = createExportQueue(async () => { runs++; if (runs === 1) await new Promise(resolve => { finish = resolve; }); }, assert.fail, timer);
  queue.kick(); const running = timer.fire();
  queue.kick(); queue.kick(); finish(); await running;
  assert.equal(timer.delay, 400); await timer.fire(); assert.equal(runs, 2);
  assert.equal(timer.delay, undefined);
});
test("temporary failures back off and success clears retries", async () => {
  const timer = clock(); let runs = 0;
  const queue = createExportQueue(async () => { if (++runs < 3) throw new Error("offline"); }, () => {}, timer);
  queue.kick(); await timer.fire(); assert.equal(timer.delay, 1000);
  await timer.fire(); assert.equal(timer.delay, 2000);
  await timer.fire(); assert.equal(timer.delay, undefined);
});
test("permanent failure waits for another change", async () => {
  const timer = clock();
  const queue = createExportQueue(async () => { throw Object.assign(new Error("forbidden"), { retryable: false }); }, () => {}, timer);
  queue.kick(); await timer.fire(); assert.equal(timer.delay, undefined);
  queue.kick(); assert.equal(timer.delay, 400); queue.stop(); assert.equal(timer.delay, undefined);
});
test("a Retry-After is waited out (at most a minute), also when a change arrived during the failed upload", async () => {
  const timer = clock(); let runs = 0, finish;
  const busy = seconds => Object.assign(new Error("busy"), { status: 503, retryable: true, retryAfter: seconds });
  const queue = createExportQueue(async () => {
    runs++;
    if (runs === 1) throw busy(10);
    if (runs === 2) throw busy(0.5);                     // shorter than the backoff: the backoff wins
    if (runs === 3) throw busy(600);                     // capped at a minute
    if (runs === 4) { await new Promise(resolve => { finish = resolve; }); throw busy(7); }
  }, () => {}, timer);
  queue.kick(); await timer.fire(); assert.equal(timer.delay, 10000);
  await timer.fire(); assert.equal(timer.delay, 2000);
  await timer.fire(); assert.equal(timer.delay, 60000);
  const running = timer.fire(); queue.kick(); finish(); await running;
  assert.equal(timer.delay, 7000, "a change during the failed upload still waits for the Retry-After");
  await timer.fire(); assert.equal(runs, 5); assert.equal(timer.delay, undefined);
});
test("a change during the Retry-After wait does not cut the wait short", async () => {
  const timer = clock(); let runs = 0;
  const queue = createExportQueue(async () => {
    if (++runs === 1) throw Object.assign(new Error("busy"), { status: 429, retryable: true, retryAfter: 10 });
  }, () => {}, timer);
  queue.kick(); await timer.fire(); assert.equal(timer.delay, 10000);
  queue.kick(); assert.ok(timer.delay > 400 && timer.delay <= 10000, `kick during the wait kept it (delay ${timer.delay})`);
  await timer.fire(); assert.equal(runs, 2); assert.equal(timer.delay, undefined);
  queue.kick(); assert.equal(timer.delay, 400, "after a success a change goes out at the usual 400 ms");
});
test("a Retry-After on a permanent failure does not schedule a retry", async () => {
  const timer = clock();
  const queue = createExportQueue(async () => { throw Object.assign(new Error("gone"), { retryable: false, retryAfter: 30 }); }, () => {}, timer);
  queue.kick(); await timer.fire(); assert.equal(timer.delay, undefined);
});
