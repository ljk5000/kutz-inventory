"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createOutbox, setAsidePath } = require("./upload_outbox");
test("an unacknowledged snapshot survives restart and clears only after success", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inventory-outbox-"));
  const file = path.join(dir, "pending.json");
  try {
    const snapshot = { exportedAt: "original", characters: [{ name: "Hero" }] };
    const first = createOutbox(file, async () => { throw new Error("offline"); });
    await assert.rejects(first.send(snapshot), /offline/);
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), snapshot);
    const received = [];
    const restarted = createOutbox(file, async data => { received.push(data); return { ok: true, ack: { epoch: 1 } }; });
    const flushed = await restarted.flush();
    assert.deepEqual(flushed, { ok: true, ack: { epoch: 1 } });
    assert.deepEqual(received, [snapshot]); assert.equal(fs.existsSync(file), false);
    assert.equal(await restarted.flush(), undefined); assert.equal(received.length, 1);
    const sent = await restarted.send(snapshot);
    assert.deepEqual(sent, { ok: true, ack: { epoch: 1 } });
    assert.equal(fs.existsSync(file), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test("a snapshot the site refuses as invalid is set aside; other failures keep it pending", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inventory-outbox-"));
  const file = path.join(dir, "inventory.json.pending.json"), rejected = path.join(dir, "inventory.json.rejected.json");
  try {
    assert.equal(setAsidePath(file), rejected);
    const refuse = status => async () => { throw Object.assign(new Error("HTTP " + status), { status, retryable: false }); };
    // Network trouble, a busy server, an outdated Companion: the same snapshot may still be taken later.
    for (const status of [undefined, 403, 426, 429, 503]) {
      const error = await createOutbox(file, refuse(status)).send({ characters: [{ name: "Kept" }] }).catch(e => e);
      assert.equal(error.setAside, undefined, `HTTP ${status}`);
      assert.equal(fs.existsSync(file), true); assert.equal(fs.existsSync(rejected), false);
    }
    // Invalid, too large, unprocessable: never sent again. The newest refused snapshot replaces an older one.
    for (const status of [400, 413, 422]) {
      fs.writeFileSync(file, JSON.stringify({ characters: [{ name: "Refused" + status }] }));
      const error = await createOutbox(file, refuse(status)).flush().catch(e => e);
      assert.equal(error.status, status); assert.equal(error.setAside, true);
      assert.equal(fs.existsSync(file), false);
      assert.deepEqual(JSON.parse(fs.readFileSync(rejected, "utf8")), { characters: [{ name: "Refused" + status }] });
    }
    // A pending file that is not JSON is set aside too, without an upload.
    fs.writeFileSync(file, "{ cut short");
    let calls = 0;
    const error = await createOutbox(file, async () => { calls++; }).flush().catch(e => e);
    assert.equal(error.setAside, true); assert.equal(calls, 0);
    assert.equal(fs.existsSync(file), false); assert.equal(fs.readFileSync(rejected, "utf8"), "{ cut short");
    // A fresh snapshot sent after it goes through as usual.
    assert.deepEqual(await createOutbox(file, async () => ({ ok: true })).send({ characters: [] }), { ok: true });
    assert.equal(fs.existsSync(file), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
