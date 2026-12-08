"use strict";
// KutzGold sender: Lua->JSON conversion, excluded fields stripped, state recorded only after 2xx { ok: true },
// quiet 6-hour cooldown on 404/405, rejection/refusal/retry/transient handling.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { parseSavedVariables } = require("./convert");
const {
  createGoldLedgerSender, goldLedgerContext, findGoldLedgerFiles, parseGoldLedger, luaToJson,
  MAX_FILE_BYTES, COOLDOWN_MS,
} = require("./gold_ledger_sender");

const FIXTURE = path.join(__dirname, "fixtures", "KutzGold.example.lua");
const err = (status, extra = {}) => Object.assign(new Error("HTTP " + status), { status, retryable: status === 429 || status >= 500 }, extra);

function setup(t, post, { account = "ACCOUNT_ONE", context = goldLedgerContext({ origin: "https://wow.cr0m.com", username: "someone" }), ...opts } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kutz-goldledger-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const game = path.join(root, "Private Person", "_forever_");
  const savedFile = path.join(game, "WTF", "Account", account, "SavedVariables", "KutzGold.lua");
  fs.mkdirSync(path.dirname(savedFile), { recursive: true });
  fs.copyFileSync(FIXTURE, savedFile);
  const stateFile = path.join(root, "export", "inventory.json.gold-ledger-sent.json");
  const logs = [], sleeps = [];
  let clock = 1_796_200_000_000;
  const make = (ctx = context, p = post, extra = {}) => createGoldLedgerSender(stateFile, p, {
    context: ctx, minGapMs: 10500, now: () => clock, sleep: async (ms) => { sleeps.push(ms); clock += ms; }, log: (m) => logs.push(m), ...opts, ...extra,
  });
  return {
    root, game, savedFile, stateFile, logs, sleeps, make, sender: make(),
    get now() { return clock; },
    advance(ms) { clock += ms; },
    state: () => JSON.parse(fs.readFileSync(stateFile, "utf8")),
    appendEvent(seq) {
      const text = fs.readFileSync(savedFile, "utf8")
        .replace('["seq"] = 8,', `["seq"] = ${seq},`)
        .replace('["refund"] = 88000,', `["refund"] = ${88000 + seq},`);
      fs.writeFileSync(savedFile, text);
    },
  };
}

function recorder(answer = () => ({ ok: true, firstAt: 1792627200, seq: 8 })) {
  const posted = [];
  const post = async (doc) => { posted.push(JSON.parse(JSON.stringify(doc))); return answer(doc, posted.length); };
  return { posted, post };
}

function snapshot(dir) {
  const out = {};
  for (const name of fs.readdirSync(dir, { recursive: true }).map(String).sort()) {
    const p = path.join(dir, name), s = fs.statSync(p);
    out[name] = s.isFile() ? [s.size, s.mtimeMs, crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")] : "dir";
  }
  return out;
}

test("Lua table conversion: 1..n arrays, non-1..n objects, empty tables, and whole numbers as JSON integers", () => {
  const parsed = parseSavedVariables(`T = {
    seq = { 10, 20, 30 },
    explicit = { [1] = "a", [2] = "b" },
    sparse = { [1] = "a", [3] = "c" },
    zeroBased = { [0] = "z", [1] = "a" },
    mixed = { "a", key = "b" },
    stringNum = { ["1"] = "a" },
    empty = {},
    nums = { pos = 1792627200, neg = -4800, zero = 0, big = 9007199254740991 },
  }`);
  const out = luaToJson(parsed.T);
  assert.deepEqual(out.seq, [10, 20, 30]);
  assert.deepEqual(out.explicit, ["a", "b"]);
  assert.deepEqual(out.sparse, { "1": "a", "3": "c" });
  assert.equal(Array.isArray(out.sparse), false);
  assert.deepEqual(out.zeroBased, { "0": "z", "1": "a" });
  assert.deepEqual(out.mixed, { "1": "a", key: "b" });
  assert.deepEqual(out.stringNum, { "1": "a" });
  assert.deepEqual(out.empty, {});
  for (const v of Object.values(out.nums)) assert.equal(Number.isInteger(v), true);
  assert.equal(JSON.stringify(out.nums), '{"pos":1792627200,"neg":-4800,"zero":0,"big":9007199254740991}');
});

test("fixture converts cleanly with all 8 ledger kinds and strips chars, GUIDs, seen, pending, lastError, rest of probe and links", () => {
  const raw = fs.readFileSync(FIXTURE, "utf8");
  const parsed = parseGoldLedger("\uFEFF" + raw);
  assert.equal(parsed.ok, true);
  const doc = parsed.doc;
  assert.deepEqual(Object.keys(doc).sort(), ["balance", "ledger", "meta", "owned", "probe"]);
  assert.equal(doc.meta.format, 1);
  assert.equal(doc.meta.firstAt, 1792627200);
  assert.equal(doc.meta.seq, 8);

  // All 8 ledger kinds present as an array with integer numbers.
  assert.equal(Array.isArray(doc.ledger), true);
  assert.deepEqual(doc.ledger.map((e) => e.kind), ["post", "sale_pending", "notice", "sold", "bought", "expired", "cancelled", "outbid"]);
  assert.equal(doc.ledger[0].balanceDelta, -4800);
  assert.equal(Number.isInteger(doc.ledger[0].balanceDelta), true);
  assert.equal(Number.isInteger(doc.ledger[3].proceeds), true);

  // Owned snapshot and rows array.
  const snap = doc.owned["Examplebank-Example Realm"];
  assert.equal(snap.complete, true);
  assert.equal(Array.isArray(snap.rows), true);
  assert.equal(snap.rows.length, 2);
  assert.equal(snap.rows[1].hasBidder, true);

  // Balance array.
  assert.equal(Array.isArray(doc.balance["Examplebank-Example Realm"]), true);
  assert.equal(doc.balance["Examplebank-Example Realm"][0].day, "2026-11-05");

  // Probe keeps ONLY fullAt, client.build, and deposits.
  assert.deepEqual(Object.keys(doc.probe).sort(), ["client", "deposits", "fullAt"]);
  assert.deepEqual(Object.keys(doc.probe.client), ["build"]);
  assert.equal(doc.probe.client.build.version, "1.60.1");
  assert.equal(doc.probe.client.build.number, "71309");
  assert.equal(doc.probe.fullAt, 1795564800);
  assert.equal(doc.probe.deposits.items.length, 2);
  assert.equal(doc.probe.deposits.items[0].byDuration[0].one, 60);
  assert.equal(doc.probe.deposits.items[1].byDuration[0].oneErr, "nil");

  // Excluded fields MUST NOT appear anywhere in the sent body.
  for (const forbidden of ["chars", "seen", "pending", "lastError"]) assert.equal(Object.hasOwn(doc, forbidden), false, forbidden + " leaked");
  for (const forbidden of ["at", "functions", "fineUnits", "throttleReady", "durations", "errors"]) assert.equal(Object.hasOwn(doc.probe, forbidden), false, "probe." + forbidden + " leaked");
  for (const forbidden of ["locale", "realm", "realmNormalized", "factionPlayer", "factionNpc", "zone", "house", "houseFrom", "charKey"]) {
    assert.equal(Object.hasOwn(doc.probe.client, forbidden), false, "probe.client." + forbidden + " leaked");
  }
  for (const ev of doc.ledger) assert.equal(Object.hasOwn(ev, "link"), false, "ledger link leaked");
  for (const row of snap.rows) assert.equal(Object.hasOwn(row, "link"), false, "owned row link leaked");
  const json = JSON.stringify(doc);
  assert.equal(json.includes("Player-9999"), false, "GUID leaked");
  assert.equal(json.includes("|Hitem:"), false, "item link leaked");
  assert.equal(json.includes("example error"), false, "lastError leaked");
  assert.equal(json.includes("GetOwnedAuctions"), false, "probe.functions leaked");
  assert.equal(json.includes("Ironforge"), false, "probe.client.zone leaked");
});

test("first run sends once, unchanged is skipped, changed re-sends, state holds no key/path/account, game folder untouched", async (t) => {
  const r = recorder();
  const s = setup(t, r.post);
  const before = snapshot(s.game);
  const first = await s.sender.send(s.game);
  assert.equal(first.files, 1); assert.equal(first.sent, 1); assert.equal(first.unchanged, 0);
  assert.equal(first.unavailable, false); assert.equal(first.refused, false); assert.equal(first.failed, null);
  assert.equal(r.posted.length, 1);
  // Excluded fields never in sent body.
  const sentJson = JSON.stringify(r.posted[0]);
  for (const bad of ["Player-9999", "|Hitem:", "lastError", "GetOwnedAuctions", "ACCOUNT_ONE", "Private Person"]) {
    assert.equal(sentJson.includes(bad), false, "sent body holds " + bad);
  }
  // State file shape and privacy.
  const rawState = fs.readFileSync(s.stateFile, "utf8");
  for (const bad of ["Private Person", "ACCOUNT_ONE", "someone"]) assert.equal(rawState.includes(bad), false, "state holds " + bad);
  const st = s.state();
  assert.equal(st.v, 1);
  assert.match(st.context, /^[0-9a-f]{64}$/);
  const entries = Object.values(st.files);
  assert.equal(entries.length, 1);
  assert.match(entries[0].sent, /^[0-9a-f]{64}$/);

  // Unchanged file is not re-sent.
  const second = await s.sender.send(s.game);
  assert.equal(second.sent, 0); assert.equal(second.unchanged, 1);
  assert.equal(r.posted.length, 1);
  assert.deepEqual(snapshot(s.game), before, "sender touched the game folder");

  // Changing only an excluded field (lastError) keeps the sent document identical -> not re-sent.
  fs.writeFileSync(s.savedFile, fs.readFileSync(s.savedFile, "utf8").replace("example error", "another error"));
  const sameDoc = await s.sender.send(s.game);
  assert.equal(sameDoc.sent, 0); assert.equal(sameDoc.unchanged, 1);
  assert.equal(r.posted.length, 1);

  // Changing trading data re-sends.
  s.appendEvent(9);
  const changed = snapshot(s.game);
  const third = await s.sender.send(s.game);
  assert.equal(third.sent, 1); assert.equal(r.posted.length, 2);
  assert.equal(r.posted[1].meta.seq, 9);
  assert.deepEqual(snapshot(s.game), changed, "sender touched the game folder");
});

test("another site, another account, or a missing/unreadable state file sends again", async (t) => {
  const r = recorder();
  const s = setup(t, r.post);
  await s.sender.send(s.game);
  assert.equal(r.posted.length, 1);

  await s.make(goldLedgerContext({ origin: "https://other.example", username: "someone" })).send(s.game);
  assert.equal(r.posted.length, 2, "another site");

  await s.make(goldLedgerContext({ origin: "https://other.example", username: "otheruser" })).send(s.game);
  assert.equal(r.posted.length, 3, "another account");

  await s.make(goldLedgerContext({ origin: "https://other.example/", username: "otheruser" })).send(s.game);
  assert.equal(r.posted.length, 3, "same origin with trailing slash");

  fs.writeFileSync(s.stateFile, "{ broken json");
  await s.sender.send(s.game);
  assert.equal(r.posted.length, 4, "unreadable state");

  fs.rmSync(s.stateFile);
  await s.sender.send(s.game);
  assert.equal(r.posted.length, 5, "missing state");
});

test("404 and 405 are quiet, record nothing, wait 6 hours, and ask again after 6 hours", async (t) => {
  for (const status of [404, 405]) {
    let enabled = false;
    const r = recorder(() => {
      if (!enabled) throw err(status, { retryable: false });
      return { ok: true, firstAt: 1792627200, seq: 8 };
    });
    const s = setup(t, r.post);

    const first = await s.sender.send(s.game);
    assert.equal(first.unavailable, true);
    assert.equal(first.refused, false);
    assert.equal(first.failed, null);
    assert.equal(first.sent, 0);
    assert.equal(r.posted.length, 1);
    assert.equal(s.logs.length, 0, "404/405 should stay quiet");
    assert.equal(fs.existsSync(s.stateFile), false, "nothing recorded on " + status);

    // Just before 6 hours: still quiet, does not ask again.
    s.advance(COOLDOWN_MS - 1);
    const during = await s.sender.send(s.game);
    assert.equal(during.sent, 0);
    assert.equal(during.failed, null);
    assert.equal(r.posted.length, 1, "asked again before 6 hours");

    // At 6 hours: asks again; feature is now enabled and succeeds.
    enabled = true;
    s.advance(1);
    const after = await s.sender.send(s.game);
    assert.equal(after.sent, 1);
    assert.equal(after.unavailable, false);
    assert.equal(r.posted.length, 2, "did not ask again after 6 hours");
    assert.ok(fs.existsSync(s.stateFile));
  }
});

test("400 / 413 / 422 record hash as rejected, do not resend unchanged, and retry when changed", async (t) => {
  let reject = true;
  const r = recorder(() => {
    if (reject) throw err(422, { detail: "ledger[0].kind bad" });
    return { ok: true, firstAt: 1792627200, seq: 9 };
  });
  const s = setup(t, r.post);

  const first = await s.sender.send(s.game);
  assert.equal(first.sent, 0);
  assert.deepEqual(first.rejected, [{ reason: "HTTP 422: ledger[0].kind bad" }]);
  const entry = Object.values(s.state().files)[0];
  assert.equal(entry.sent, null, "rejected upload must not record sent hash");
  assert.equal(Object.keys(entry.rejected).length, 1);

  // Unchanged file is skipped without calling post.
  await s.sender.send(s.game);
  assert.equal(r.posted.length, 1, "unchanged rejected document was resent");

  // Changed file tries again.
  s.appendEvent(9);
  reject = false;
  const second = await s.sender.send(s.game);
  assert.equal(second.sent, 1);
  assert.equal(r.posted.length, 2);

  for (const status of [400, 413]) {
    const r2 = recorder(() => { throw err(status); });
    const s2 = setup(t, r2.post);
    const o = await s2.sender.send(s2.game);
    assert.equal(o.rejected.length, 1);
    assert.equal(o.sent, 0);
    await s2.sender.send(s2.game);
    assert.equal(r2.posted.length, 1, "HTTP " + status + " resent unchanged");
  }
});

test("401 / 403 / 426 and account refusals log once, record nothing, return refused without throwing", async (t) => {
  for (const e of [
    err(401, { retryable: false, authentication: true }),
    err(403, { retryable: false, authentication: true }),
    err(426, { retryable: false, detail: "Update KutzUploader." }),
    err(403, { code: "bnet_link_required", retryable: false, resumable: true }),
  ]) {
    const s = setup(t, async () => { throw e; });
    const out = await s.sender.send(s.game);
    assert.equal(out.refused, true);
    assert.equal(out.failed, e.message);
    assert.equal(out.sent, 0);
    assert.equal(s.logs.length, 1);
    assert.equal(fs.existsSync(s.stateFile), false);
  }
});

test("429 waits Retry-After (capped at 60 s) up to 3 attempts; 5xx, network errors and non-ok 2xx record nothing and retry next run", async (t) => {
  // 429 failing all 3 attempts with Retry-After > 60 capped to 60 s.
  let calls = 0;
  const s = setup(t, async () => { calls++; throw err(429, { retryAfter: 120 }); });
  const out = await s.sender.send(s.game);
  assert.equal(calls, 3);
  assert.deepEqual(s.sleeps, [60000, 60000]);
  assert.match(out.failed, /429/);
  assert.equal(out.refused, false);
  assert.equal(fs.existsSync(s.stateFile), false);

  // 429 succeeding on retry.
  calls = 0;
  const ok = setup(t, async () => {
    calls++;
    if (calls === 1) throw err(429, { retryAfter: 4 });
    return { ok: true, firstAt: 1792627200, seq: 8 };
  });
  const okOut = await ok.sender.send(ok.game);
  assert.equal(okOut.sent, 1);
  assert.deepEqual(ok.sleeps, [4000, 6500]);

  // 2xx without ok: true records nothing.
  for (const body of [{}, { ok: false }, undefined, "<html>login</html>"]) {
    const s2 = setup(t, async () => body);
    const o = await s2.sender.send(s2.game);
    assert.equal(o.sent, 0); assert.ok(o.failed); assert.equal(o.refused, false);
    assert.equal(fs.existsSync(s2.stateFile), false);
  }

  // 5xx and network errors log once, record nothing, and retry next run.
  for (const e of [err(503), Object.assign(new Error("Connection unavailable"), { retryable: true }), Object.assign(new Error("Paused."), { retryable: false })]) {
    let fail = true;
    const s3 = setup(t, async () => { if (fail) throw e; return { ok: true, firstAt: 1792627200, seq: 8 }; });
    const o = await s3.sender.send(s3.game);
    assert.equal(o.failed, e.message); assert.equal(o.sent, 0); assert.equal(o.refused, false);
    assert.equal(s3.logs.length, 1);
    assert.equal(fs.existsSync(s3.stateFile), false);
    fail = false;
    const next = await s3.sender.send(s3.game);
    assert.equal(next.sent, 1);
  }
});

test("missing, oversized (>8 MB), unparseable or non-format-1 files are skipped quietly", async (t) => {
  const r = recorder();
  const s = setup(t, r.post);

  // Missing file: do nothing, say nothing.
  fs.rmSync(s.savedFile);
  let out = await s.sender.send(s.game);
  assert.deepEqual(out, { files: 0, sent: 0, unchanged: 0, skipped: [], rejected: [], unavailable: false, refused: false, failed: null });
  assert.equal(s.logs.length, 0);

  // Unparseable Lua.
  fs.writeFileSync(s.savedFile, "KutzGoldDB = { broken");
  out = await s.sender.send(s.game);
  assert.equal(out.files, 0); assert.equal(out.skipped.length, 1); assert.equal(s.logs.length, 1);

  // No KutzGoldDB table.
  fs.writeFileSync(s.savedFile, "OtherAddonDB = { meta = { format = 1 } }");
  out = await s.sender.send(s.game);
  assert.equal(out.files, 0); assert.equal(out.skipped.length, 1); assert.equal(s.logs.length, 2);

  // Wrong format version.
  fs.writeFileSync(s.savedFile, "KutzGoldDB = { meta = { format = 2, firstAt = 1792627200 } }");
  out = await s.sender.send(s.game);
  assert.equal(out.files, 0); assert.equal(out.skipped.length, 1); assert.equal(s.logs.length, 3);

  // Over 8 MB refused before parsing.
  fs.writeFileSync(s.savedFile, "");
  fs.truncateSync(s.savedFile, MAX_FILE_BYTES + 1);
  out = await s.sender.send(s.game);
  assert.equal(out.files, 0); assert.match(out.skipped[0].reason, /over 8 MB/); assert.equal(s.logs.length, 4);

  assert.equal(r.posted.length, 0);
  assert.equal(fs.existsSync(s.stateFile), false);
  assert.deepEqual(findGoldLedgerFiles(path.join(s.root, "nowhere")), []);
});

test("multiple accounts under WTF/Account are each sent once and spaced", async (t) => {
  const r = recorder();
  const s = setup(t, r.post);
  const secondFile = path.join(s.game, "WTF", "Account", "ACCOUNT_TWO", "SavedVariables", "KutzGold.lua");
  fs.mkdirSync(path.dirname(secondFile), { recursive: true });
  fs.writeFileSync(secondFile, fs.readFileSync(FIXTURE, "utf8").replace("1792627200", "1792629999"));

  const out = await s.sender.send(s.game);
  assert.equal(out.files, 2); assert.equal(out.sent, 2);
  assert.equal(r.posted.length, 2);
  assert.deepEqual(r.posted.map((d) => d.meta.firstAt), [1792627200, 1792629999]);
  assert.deepEqual(s.sleeps, [10500]);
});
