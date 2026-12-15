"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { once } = require("events");
const { spawn } = require("child_process");
const { verify, upload, uploadAuctions, uploadGoldLedger, fetchGoldPlan, GOLD_PLAN_MAX_BYTES, endpoint } = require("./transport");
const { createSession, COMPANION_VERSION } = require("./session");
const { acquireOutputLock } = require("../tools/output_lock");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn) { for (let i=0;i<150;i++) { if (fn()) return; await delay(20); } throw new Error("Timed out waiting for companion behavior"); }
async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kutz-companion-"));
  const game = path.join(root, "_forever_");
  const saved = path.join(game, "WTF", "Account", "account", "SavedVariables");
  fs.mkdirSync(saved, { recursive:true });
  fs.mkdirSync(path.join(game,"Interface"));
  const input = path.join(saved,"KutzInventory.lua"), output=path.join(root,"inventory.json");
  const write = name => fs.writeFileSync(input, `KutzInventoryDB = { chars = { ["A"] = { name = "${name}" } } }`);
  write("Original");
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return { root, game, saved, input, output, write };
}
test("HTTP contract verifies username, authorizes uploads, rejects redirects and invalid acknowledgements without leaking keys", async t => {
  const key="private-test-key"; let mode="ok", posted;
  const server=http.createServer(async (req,res)=>{
    assert.equal(req.headers.authorization, "Bearer "+key);
    assert.equal(req.headers["x-kutz-uploader"], COMPANION_VERSION);
    if (mode==="redirect") { res.writeHead(302,{Location:"/elsewhere"}); res.end(); return; }
    if (mode==="reject") { res.writeHead(403); res.end(key); return; }
    if (mode==="busy") { res.writeHead(503); res.end(key); return; }
    if (mode==="echo-key") { res.writeHead(422); res.end(JSON.stringify({error: "Rejected " + key + " / " + key})); return; }
    if (mode==="outdated") { res.writeHead(426); res.end(JSON.stringify({error: "Update KutzUploader to 9.9.9 or newer to upload.", code: "update_required"})); return; }
    if (mode==="invalid") { res.end('{"ok":true}'); return; }
    if (req.method==="POST") {
      const chunks=[]; for await (const piece of req) chunks.push(piece);
      const raw=Buffer.concat(chunks);
      assert.equal(req.headers["content-encoding"], "gzip");
      assert.equal(raw[0], 0x1f); assert.equal(raw[1], 0x8b);   // what cr0m checks to unpack
      posted=JSON.parse(require("zlib").gunzipSync(raw).toString("utf8")); res.end('{"ok":true,"id":1}');
    } else res.end('{"ok":true,"username":"Player"}');
  });
  server.listen(0,"127.0.0.1"); await once(server,"listening");
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base=`http://127.0.0.1:${server.address().port}`;
  assert.equal((await verify(base,key)).username,"Player");
  await upload(base,key,{characters:[]}); assert.deepEqual(posted,{characters:[]});
  mode="reject";
  await assert.rejects(verify(base,key), error=>error.authentication && error.retryable===false && !error.message.includes(key));
  mode="busy"; await assert.rejects(upload(base,key,{}), error=>error.retryable && !error.message.includes(key));
  mode="echo-key";
  await assert.rejects(uploadAuctions(base,key,{}), error=>error.status===422 &&
    !error.message.includes(key) && !error.detail.includes(key) && error.detail.includes("[redacted]"));
  // cr0m retired this version: its own sentence is the message, and the session does not keep retrying.
  mode="outdated"; await assert.rejects(upload(base,key,{}), error=>error.status===426 && error.retryable===false &&
    error.message==="Update KutzUploader to 9.9.9 or newer to upload.");
  mode="invalid"; await assert.rejects(verify(base,key),/invalid acknowledgement/);
  mode="redirect"; await assert.rejects(verify(base,key),/Connection unavailable/);
  assert.throws(()=>endpoint("http://example.com","/api/wow/import"),/HTTPS/);
  assert.throws(()=>endpoint("https://user:secret@example.com","/api/wow/import"),/origin/);
});
test("watching exports saved variables, coalesces changes during upload, pauses, and preserves private state", async t=>{
  const f=await fixture(t), events=[], uploads=[]; let release;
  const session=await createSession({ ...f, base:"https://cr0m.com", key:"not-on-disk", interval:20, report:e=>events.push(e),
    upload:async (_base,_key,data)=>{ uploads.push(data); if (uploads.length===1) await new Promise(resolve=>release=resolve); }
  });
  t.after(()=>session.stop());
  await until(()=>uploads.length===1);
  assert.ok(fs.existsSync(f.output+".pending.json"));
  f.write("ChangedDuringUpload"); await delay(80); release();
  await until(()=>uploads.length===2);
  assert.equal(uploads[1].characters[0].name,"ChangedDuringUpload");
  await session.stop(); f.write("AfterPause"); await delay(100);
  assert.equal(uploads.length,2); assert.equal(events.at(-1).state,"paused");
  assert.equal(fs.existsSync(f.output+".pending.json"),false);
  assert.equal(fs.readFileSync(f.output,"utf8").includes("not-on-disk"),false);
});
test("rejected credentials block repeated saves; restart replays unacknowledged snapshot before new data", async t=>{
  const f=await fixture(t), events=[]; let tries=0;
  const bad=await createSession({...f,base:"https://cr0m.com",key:"bad",interval:20,report:e=>events.push(e),upload:async()=>{
    tries++; throw Object.assign(new Error("Key rejected"),{retryable:false});
  }});
  t.after(()=>bad.stop());
  await until(()=>events.some(e=>e.state==="attention")); f.write("Newer"); await delay(500);
  assert.equal(tries,1); await bad.stop();
  const sent=[];
  const good=await createSession({...f,base:"https://cr0m.com",key:"good",interval:20,report:()=>{},upload:async(_b,_k,data)=>sent.push(data)});
  t.after(()=>good.stop()); await until(()=>sent.length===2); await good.stop();
  assert.equal(sent[0].characters[0].name,"Original"); assert.equal(sent[1].characters[0].name,"Newer");
});
test("single output lock excludes competing writers and releases on process death", async t=>{
  const f=await fixture(t);
  const release=await acquireOutputLock(f.output); t.after(release);
  await assert.rejects(acquireOutputLock(f.output),/Another exporter/); await release();
  const child=spawn(process.execPath,["-e",`require(${JSON.stringify(require.resolve("../tools/output_lock"))}).acquireOutputLock(process.argv[1]).then(()=>{console.log('locked');setInterval(()=>{},1000)})`,f.output]);
  t.after(()=>child.kill()); await once(child.stdout,"data");
  await assert.rejects(acquireOutputLock(f.output),/Another exporter/);
  child.kill(); await once(child,"exit"); const again=await acquireOutputLock(f.output); await again();
});
test("first-save discovery includes accounts created after Start", async t=>{
  const f=await fixture(t); fs.unlinkSync(f.input); const uploads=[];
  const session=await createSession({...f,base:"https://cr0m.com",key:"key",interval:20,report:()=>{},upload:async(_b,_k,data)=>uploads.push(data)});
  t.after(()=>session.stop()); await delay(500); assert.equal(uploads.length,0);
  f.write("FirstSave"); await until(()=>uploads.length===1); await session.stop();
  assert.equal(uploads[0].characters[0].name,"FirstSave");
});

// A saved file with one scanned auction house, as KutzInventory 1.3.0 writes it.
const auctionDB = (stamp) => `KutzInventoryDB = { chars = { ["A"] = { name = "A", realm = "Realm", faction = "Horde" } },
  prices = { vendor = {}, sell = {}, ahByHouse = true,
    ah = { ["Realm|horde"] = { [2589] = { p = { 30 }, q = { 2 }, n = 1, t = ${stamp} } } },
    scans = { ["Realm|horde"] = { startedAt = ${stamp - 5}, finishedAt = ${stamp + 5}, method = "search", complete = true,
                                  queued = 1, answered = 1, houseSource = "npc", addonVersion = "1.3.0", region = 1 } } } }`;

test("auction scans go to /api/wow/auctions once per scan; a retry does not re-upload the inventory", async t => {
  const f = await fixture(t); fs.writeFileSync(f.input, auctionDB(1700000000));
  const inventory = [], scans = []; let failFirst = true;
  const session = await createSession({ ...f, base: "https://cr0m.com", key: "key", interval: 20, report: () => {}, auctionGapMs: 0,
    upload: async (_b, _k, data) => inventory.push(data),
    uploadAuctions: async (_b, _k, doc) => {
      if (failFirst) { failFirst = false; throw Object.assign(new Error("HTTP 503"), { status: 503, retryable: true }); }
      scans.push(doc); return { ok: true, accepted: 1, stale: 0, house: "Realm|horde" };
    } });
  t.after(() => session.stop());
  await until(() => scans.length === 1);
  await delay(300);
  assert.equal(inventory.length, 1, "the inventory was uploaded again on the auction retry");
  assert.equal(scans[0].realm, "Realm"); assert.equal(scans[0].house, "horde"); assert.equal(scans[0].items["2589"].p[0], 30);
  assert.ok(!JSON.stringify(scans[0]).includes('"A"'), "the scan names a character");
  // The Companion uploads inventory 3.x (cr0m reads the rest from the Battle.net API).
  assert.equal(inventory[0].schemaVersion, "3.17.0"); assert.ok(!("crafting" in inventory[0].characters[0]));
  assert.ok(!("stats" in inventory[0].characters[0]) && !("talents" in inventory[0].characters[0]), "3.x still carries API fields");
  // the game saves again without a new scan: inventory again, the same scan is not resent
  fs.writeFileSync(f.input, auctionDB(1700000000) + "\n");
  await until(() => inventory.length === 2); await delay(300);
  assert.equal(scans.length, 1, "an acknowledged scan was sent again");
  // a newer scan of that house is sent
  fs.writeFileSync(f.input, auctionDB(1700000600));
  await until(() => scans.length === 2);
  await session.stop();
});

test("a retry of the same save reuses its export instead of parsing the saved files again; a new save is exported", async t => {
  const f = await fixture(t);
  const sent = []; let attempts = 0;
  const session = await createSession({ ...f, base: "https://cr0m.com", key: "k", interval: 20, sendAuctions: false, sendQuestCache: false, sendGoldLedger: false, writeGoldPlan: false, report: () => {},
    upload: async (_b, _k, data) => {
      if (++attempts === 1) {
        fs.writeFileSync(f.output, "not exported again");   // exportAll would overwrite this
        throw Object.assign(new Error("HTTP 503"), { status: 503, retryable: true });
      }
      sent.push(data); return { ok: true };
    } });
  t.after(() => session.stop());
  await until(() => sent.length === 1);
  assert.equal(attempts, 2); assert.equal(sent[0].characters[0].name, "Original");
  assert.equal(fs.readFileSync(f.output, "utf8"), "not exported again", "the retry parsed the unchanged saved files again");
  f.write("Changed");
  await until(() => sent.length === 2);
  assert.equal(sent[1].characters[0].name, "Changed");
  assert.match(fs.readFileSync(f.output, "utf8"), /Changed/);
  await session.stop();
});
test("auctions over HTTP: gzip to /api/wow/auctions, Retry-After on 429, and 200 with accepted 0 is an acknowledgement", async t => {
  const key = "kutz_test"; let calls = 0, got;
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    calls++;
    if (calls === 1) { res.writeHead(429, { "Retry-After": "3", "Content-Type": "application/json" }); res.end('{"error":"slow down"}'); return; }
    got = { url: req.url, encoding: req.headers["content-encoding"], body: JSON.parse(require("zlib").gunzipSync(Buffer.concat(chunks)).toString("utf8")) };
    res.end('{"ok":true,"accepted":0,"stale":1,"house":"Realm|horde"}');
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const doc = { schemaVersion: "1.0.0", realm: "Realm", house: "horde", scannedAt: "2026-11-11T10:00:00.000Z", items: {} };
  const first = await uploadAuctions(base, key, doc).catch(e => e);
  assert.equal(first.status, 429); assert.equal(first.retryAfter, 3); assert.equal(first.retryable, true); assert.equal(first.detail, "slow down");
  assert.ok(!String(first.message).includes(key));
  const ack = await uploadAuctions(base, key, doc);
  assert.equal(ack.ok, true); assert.equal(ack.accepted, 0);
  assert.equal(got.url, "/api/wow/auctions"); assert.equal(got.encoding, "gzip"); assert.equal(got.body.house, "horde");
});

test("a price-only setup (the service character) never uploads characters; at least one switch is required", async t => {
  const f = await fixture(t); fs.writeFileSync(f.input, auctionDB(1700000000));
  const inventory = [], scans = [];
  const session = await createSession({ ...f, base: "https://cr0m.com", key: "key", interval: 20, report: () => {}, auctionGapMs: 0,
    sendInventory: false, upload: async (_b, _k, d) => inventory.push(d),
    uploadAuctions: async (_b, _k, d) => { scans.push(d); return { ok: true, accepted: 1, stale: 0 }; } });
  t.after(() => session.stop());
  await until(() => scans.length === 1); await delay(300); await session.stop();
  assert.equal(inventory.length, 0, "a price-only setup uploaded the inventory");
  await assert.rejects(createSession({ ...f, base: "https://cr0m.com", key: "key", report: () => {}, sendInventory: false, sendAuctions: false }), /at least one/);
});

// cr0m's refusals for a person who has not linked Battle.net (HTTP 403 with a code), and a rejected key (403 without one).
const LINK = { ok: false, error: "Link your Battle.net account to upload.", code: "bnet_link_required", link: "/private/settings#wow-battlenet" };
const NO_CHARS = { ok: false, error: "None of these characters are on your Battle.net account. Re-link after making a new one.", code: "no_account_characters", link: "/private/settings#wow-battlenet" };
const LINK_HINT = " Open Settings on wow.cr0m.com, Battle.net.";
const linkRefusal = () => Object.assign(new Error("Link your Battle.net account to upload." + LINK_HINT), { status: 403, code: "bnet_link_required", authentication: false, retryable: false, resumable: true });
async function serve(t, answer) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    let body = null; try { body = JSON.parse(require("zlib").gunzipSync(Buffer.concat(chunks)).toString("utf8")); } catch { body = null; }
    seen.push({ url: req.url, body });
    const [status, text] = answer(req.url, seen.length);
    res.writeHead(status, { "Content-Type": "application/json" }); res.end(typeof text === "string" ? text : JSON.stringify(text));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { seen, base: `http://127.0.0.1:${server.address().port}` };
}

test("a coded 403 is resumable and says what to do; any other 403 is still a rejected key", async t => {
  const key = "private-test-key"; let reply;
  const { base } = await serve(t, () => [403, reply]);
  reply = LINK;
  for (const call of [() => upload(base, key, {}), () => uploadAuctions(base, key, {})]) {
    const e = await call().catch(x => x);
    assert.equal(e.resumable, true); assert.equal(e.authentication, false); assert.equal(e.retryable, false);
    assert.equal(e.status, 403); assert.equal(e.code, "bnet_link_required");
    assert.equal(e.message, "Link your Battle.net account to upload." + LINK_HINT);
    assert.ok(!e.message.includes(key) && !JSON.stringify(e).includes("wow-battlenet"), "the link or key leaked");
  }
  reply = NO_CHARS;
  const none = await upload(base, key, {}).catch(x => x);
  assert.equal(none.resumable, true); assert.equal(none.authentication, false); assert.equal(none.retryable, false); assert.equal(none.code, "no_account_characters");
  assert.equal(none.message, NO_CHARS.error);
  reply = { ok: false, error: "x".repeat(500), code: "bnet_link_required" };
  assert.equal((await upload(base, key, {}).catch(x => x)).message, "x".repeat(200) + LINK_HINT);
  reply = { ok: false, error: `echo ${key}`, code: "no_account_characters" };
  assert.ok(!(await upload(base, key, {}).catch(x => x)).message.includes(key));
  for (const body of [{ ok: false, error: "invalid key or permission" }, { ok: false, error: "x", code: "something_else" },
                      { ok: false, error: "x", code: "BNET_LINK_REQUIRED" }, { ok: false, error: "x", code: ["bnet_link_required"] }, "not json " + key, ""]) {
    reply = body;
    const e = await upload(base, key, {}).catch(x => x);
    assert.equal(e.authentication, true, JSON.stringify(body)); assert.equal(e.retryable, false); assert.equal(e.resumable, undefined);
    assert.equal(e.message, "Key rejected or permission removed. Reconnect in Settings."); assert.ok(!e.message.includes(key));
  }
  // a 401 never gets the exception, whatever the code
  const unauthorized = await serve(t, () => [401, LINK]);
  const e401 = await upload(unauthorized.base, key, {}).catch(x => x);
  assert.equal(e401.authentication, true); assert.equal(e401.resumable, undefined);
});

test("after a link refusal the session keeps watching, retries on a timer and on a file change, and clears the attention state", async t => {
  const f = await fixture(t), events = []; let mode = "link";
  const { seen, base } = await serve(t, () => mode === "ok" ? [200, { ok: true, id: 1 }] : [403, mode === "link" ? LINK : NO_CHARS]);
  const session = await createSession({ ...f, base, key: "kutz_private_key", interval: 20, resumeAfterMs: 150, auctionGapMs: 0, sendAuctions: false, report: e => events.push(e) });
  t.after(() => session.stop());
  await until(() => events.some(e => e.state === "attention"));
  assert.equal(events.find(e => e.state === "attention").message, "Link your Battle.net account to upload." + LINK_HINT);
  // the timer alone (the file never changes) sends the refused snapshot again, and the sentence follows the server
  mode = "nochars";
  await until(() => seen.length >= 2 && events.at(-1).state === "attention" && events.at(-1).message === NO_CHARS.error);
  assert.equal(seen[1].body.characters[0].name, "Original");
  assert.equal(events.some(e => e.state === "paused"), false);
  // a changed game file is sent as usual
  f.write("Newer");
  await until(() => seen.at(-1).body.characters[0].name === "Newer");
  // the person links Battle.net: the next attempt is accepted and the attention state ends
  mode = "ok";
  await until(() => events.at(-1).state === "watching" && events.at(-1).acknowledgedAt);
  const sentAfterOk = seen.length; await delay(500);
  assert.equal(seen.length, sentAfterOk, "kept retrying after a success");
  assert.equal(seen.at(-1).body.characters[0].name, "Newer");
  await session.stop();
});

test("a file change retries at once while the slow timer is long", async t => {
  const f = await fixture(t), events = [], sent = []; let linked = false;
  const session = await createSession({ ...f, base: "https://cr0m.com", key: "k", interval: 20, resumeAfterMs: 600000, sendAuctions: false, report: e => events.push(e),
    upload: async (_b, _k, d) => { sent.push(d); if (!linked) throw linkRefusal(); } });
  t.after(() => session.stop());
  await until(() => events.some(e => e.state === "attention")); assert.equal(sent.length, 1);
  linked = true; f.write("Changed");
  await until(() => sent.length === 2 && events.at(-1).acknowledgedAt);
  assert.equal(sent[1].characters[0].name, "Changed");
  await session.stop();
});

test("the refused snapshot is the one retried, not a fresh export of the same file", async t => {
  const f = await fixture(t), events = [], sent = []; let linked = false;
  const session = await createSession({ ...f, base: "https://cr0m.com", key: "k", interval: 5000, resumeAfterMs: 120, sendAuctions: false, report: e => events.push(e),
    upload: async (_b, _k, data) => { sent.push(data); if (!linked) throw linkRefusal(); } });
  t.after(() => session.stop());
  await until(() => sent.length >= 2); linked = true;
  await until(() => events.at(-1).acknowledgedAt);
  assert.deepEqual(sent.at(-1), sent[0]);   // identical document, including its export time
  assert.equal(fs.existsSync(f.output + ".pending.json"), false);
  await session.stop();
});

test("pause during the wait leaves no retry timer; a rejected key still blocks", async t => {
  const f = await fixture(t), events = [];
  const realSet = global.setTimeout, realClear = global.clearTimeout, live = new Set();
  global.setTimeout = (fn, ms, ...a) => { const h = realSet(fn, ms, ...a); if (ms === 777000) live.add(h); return h; };
  global.clearTimeout = h => { live.delete(h); return realClear(h); };
  t.after(() => { global.setTimeout = realSet; global.clearTimeout = realClear; });
  let calls = 0;
  const session = await createSession({ ...f, base: "https://cr0m.com", key: "k", interval: 20, resumeAfterMs: 777000, sendAuctions: false, report: e => events.push(e),
    upload: async () => { calls++; throw linkRefusal(); } });
  await until(() => events.some(e => e.state === "attention"));
  assert.equal(live.size, 1, "the slow timer is armed during the wait");
  await session.stop();
  assert.equal(live.size, 0, "Pause left a timer running"); assert.equal(events.at(-1).state, "paused");
  const settled = calls; await delay(200); assert.equal(calls, settled);
  // a rejected key is unchanged: attention, no timer, no further attempts
  const bad = await createSession({ ...f, base: "https://cr0m.com", key: "bad", interval: 20, resumeAfterMs: 50, sendAuctions: false, report: e => events.push(e),
    upload: async () => { calls++; throw Object.assign(new Error("Key rejected"), { status: 403, retryable: false, authentication: true }); } });
  t.after(() => bad.stop());
  const before = calls; await until(() => calls === before + 1); await delay(400); f.write("Changed"); await delay(300);
  assert.equal(calls, before + 1, "a rejected key kept trying"); await bad.stop();
});

test("a link refusal on auction prices keeps the inventory delivered and sends the scans after the link is made", async t => {
  const f = await fixture(t); fs.writeFileSync(f.input, auctionDB(1700000000));
  const events = [], inventory = [], scans = []; let linked = false;
  const session = await createSession({ ...f, base: "https://cr0m.com", key: "k", interval: 20, resumeAfterMs: 100, auctionGapMs: 0, report: e => events.push(e),
    upload: async (_b, _k, d) => inventory.push(d),
    uploadAuctions: async (_b, _k, doc) => {
      if (!linked) throw linkRefusal();
      scans.push(doc); return { ok: true, accepted: 1, stale: 0 };
    } });
  t.after(() => session.stop());
  await until(() => events.at(-1).state === "attention"); await delay(300);
  assert.equal(inventory.length, 1, "the inventory was uploaded again on each auction retry"); assert.equal(scans.length, 0);
  linked = true;
  await until(() => scans.length === 1 && events.at(-1).state === "watching" && events.at(-1).acknowledgedAt);
  assert.equal(inventory.length, 1);
  await session.stop();
});

// WoW moved from cr0m.com to wow.cr0m.com: the default site, and the move of a site saved by an earlier Companion.
const source = name => fs.readFileSync(path.join(__dirname, name), "utf8");
test("the default site and the examples are wow.cr0m.com, and both settings windows move a saved site on load", () => {
  const cs = source("Companion.cs"), ps = source("Companion.ps1");
  assert.match(cs, /WowSite = "https:\/\/wow\.cr0m\.com";/); assert.match(cs, /site\.Text = WowSite;/);
  assert.match(cs, /site\.Text = MovedOrigin\(saved\);/);
  assert.match(ps, /\$base\.Text='https:\/\/wow\.cr0m\.com'/); assert.match(ps, /\$base\.Text=Move-SiteOrigin \$savedBase/);
  for (const text of [cs, ps, source("transport.js")]) assert.doesNotMatch(text, /https:\/\/cr0m\.com\./, "an example still names the old site");
  assert.throws(() => endpoint("https://wow.cr0m.com/x", "/api/wow/import"), /such as https:\/\/wow\.cr0m\.com\./);
});
// The same rule in Companion.cs (MovedOrigin) is checked by KutzUICompanion.exe --self-test, which tools/windows/smoke.js runs.
test("Move-SiteOrigin moves only a saved https://cr0m.com", { skip: process.platform !== "win32" && "needs Windows PowerShell" }, () => {
  const fn = source("Companion.ps1").split(/\r?\n/).find(line => line.startsWith("function Move-SiteOrigin"));
  const moved = "https://wow.cr0m.com";
  const cases = [["https://cr0m.com", moved], ["HTTPS://CR0M.COM/", moved], [" https://Cr0m.com/ ", moved], [moved, moved],
    ["https://example.com", "https://example.com"], ["http://cr0m.com", "http://cr0m.com"], ["https://www.cr0m.com", "https://www.cr0m.com"],
    ["https://cr0m.com/x", "https://cr0m.com/x"], ["https://cr0m.com.example.org", "https://cr0m.com.example.org"]];
  const script = fn + "\n" + cases.map(([saved]) => `Move-SiteOrigin '${saved}'`).join("\n");
  const run = require("child_process").spawnSync("powershell.exe",
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { encoding: "utf8", windowsHide: true });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.stdout.trim().split(/\r?\n/), cases.map(([, expected]) => expected));
});

const obsDB = (counters, npcDays = [20404]) => {
  const events = counters.map(n =>
    `{ id = "k1f9c2-${String(n).padStart(6, "0")}", t = ${1762905600 + n}, b = "1.60.1.70888", type = "line", npc = 352, kind = "say", text = "Watch line ${n}.", where = { uiMap = 1453, x = 0.5, y = 0.5 }, who = { level = 20, class = 8, faction = "Alliance" } }`
  ).join(",\n    ");
  const npcs = npcDays.map((day, idx) => `[${500 + idx}] = { name = "Generated Mob ${idx}", day = ${day} }`).join(", ");
  return `KutzInventoryDB = { chars = { ["A"] = { name = "A", realm = "Realm" } } }
KutzInventoryObsDB = { addon = "1.21.0", prefix = "k1f9c2", events = {
    ${events}
  }, npcs = { ${npcs} } }`;
};

test("session ack trimming: second export sends only new events, deleting ack file sends everything, and local export stays complete", async t => {
  const f = await fixture(t), uploads = [];
  const key = "secret-ack-key";
  fs.writeFileSync(f.input, obsDB([1, 2, 3], [20403, 20404]));
  const session = await createSession({
    ...f, base: "https://wow.cr0m.com", key, username: "PlayerOne", interval: 20, sendAuctions: false, report: () => {},
    upload: async (_b, _k, data) => {
      uploads.push(data);
      const maxCounter = (data.observations?.events || []).reduce((m, e) => Math.max(m, Number(e.id.split("-")[1])), 0);
      const maxDay = (data.observations?.npcs || []).reduce((m, n) => Math.max(m, n.day), 0);
      const ack = { epoch: 1, ...(maxCounter ? { events: { k1f9c2: maxCounter } } : {}), ...(maxDay ? { day: maxDay } : {}) };
      return { ok: true, ack };
    },
  });
  t.after(() => session.stop());

  await until(() => uploads.length === 1);
  assert.deepEqual(uploads[0].observations.events.map(e => e.id), ["k1f9c2-000001", "k1f9c2-000002", "k1f9c2-000003"]);
  assert.deepEqual(uploads[0].observations.npcs.map(n => n.day), [20403, 20404]);
  const ackFile = f.output + ".ack.json";
  assert.ok(fs.existsSync(ackFile));
  const rawState = fs.readFileSync(ackFile, "utf8");
  assert.equal(rawState.includes(key), false, "ack state must never store the API key");

  // Add events 4 and 5: second upload sends only 4 and 5, and drops npc day 20403 (< 20404).
  fs.writeFileSync(f.input, obsDB([1, 2, 3, 4, 5], [20403, 20404]));
  await until(() => uploads.length === 2);
  assert.deepEqual(uploads[1].observations.events.map(e => e.id), ["k1f9c2-000004", "k1f9c2-000005"]);
  assert.deepEqual(uploads[1].observations.npcs.map(n => n.day), [20404]);
  // Local inventory.json written on disk stays complete.
  const localExport = JSON.parse(fs.readFileSync(f.output, "utf8"));
  assert.equal(localExport.observations.events.length, 5);

  // Delete the ack state file: next save uploads everything again.
  fs.unlinkSync(ackFile);
  fs.writeFileSync(f.input, obsDB([1, 2, 3, 4, 5, 6], [20403, 20404]));
  await until(() => uploads.length === 3);
  assert.deepEqual(uploads[2].observations.events.map(e => e.id), [
    "k1f9c2-000001", "k1f9c2-000002", "k1f9c2-000003", "k1f9c2-000004", "k1f9c2-000005", "k1f9c2-000006",
  ]);
  assert.deepEqual(uploads[2].observations.npcs.map(n => n.day), [20403, 20404]);
  await session.stop();
});

test("session ack: epoch change after a trimmed upload sends everything on the next save", async t => {
  const f = await fixture(t), uploads = [];
  let epoch = 1;
  fs.writeFileSync(f.input, obsDB([1, 2], [20403, 20404]));
  const session = await createSession({
    ...f, base: "https://wow.cr0m.com", key: "k", username: "PlayerOne", interval: 20, sendAuctions: false, report: () => {},
    upload: async (_b, _k, data) => {
      uploads.push(data);
      const maxCounter = (data.observations?.events || []).reduce((m, e) => Math.max(m, Number(e.id.split("-")[1])), 0);
      return { ok: true, ack: { epoch, events: { k1f9c2: maxCounter }, day: 20404 } };
    },
  });
  t.after(() => session.stop());
  await until(() => uploads.length === 1);
  assert.equal(uploads[0].observations.events.length, 2);

  // Server bumps epoch to 2 while receiving trimmed upload #2.
  epoch = 2;
  fs.writeFileSync(f.input, obsDB([1, 2, 3], [20403, 20404]));
  await until(() => uploads.length === 2);
  assert.deepEqual(uploads[1].observations.events.map(e => e.id), ["k1f9c2-000003"]);

  // Next upload (#3) must be complete because epoch changed after a trimmed upload.
  fs.writeFileSync(f.input, obsDB([1, 2, 3, 4], [20403, 20404]));
  await until(() => uploads.length === 3);
  assert.deepEqual(uploads[2].observations.events.map(e => e.id), ["k1f9c2-000001", "k1f9c2-000002", "k1f9c2-000003", "k1f9c2-000004"]);
  assert.deepEqual(uploads[2].observations.npcs.map(n => n.day), [20403, 20404]);
  await session.stop();
});

test("session ack: a replayed pending snapshot (at startup or after link refusal) does not change marks", async t => {
  const f = await fixture(t), uploads = [];
  fs.writeFileSync(f.input, obsDB([1, 2], [20404]));
  // Leftover pending snapshot from a previous run.
  fs.writeFileSync(f.output + ".pending.json", JSON.stringify({ schemaVersion: "3.15.0", characters: [{ name: "PendingOld" }] }));
  const ackFile = f.output + ".ack.json";

  const session = await createSession({
    ...f, base: "https://wow.cr0m.com", key: "k", username: "PlayerOne", interval: 20, sendAuctions: false, report: () => {},
    upload: async (_b, _k, data) => {
      uploads.push(data);
      // Startup replay returns a high ack that must be ignored; fresh upload returns no ack.
      if (uploads.length === 1) return { ok: true, ack: { epoch: 1, events: { k1f9c2: 999 }, day: 20999 } };
      return { ok: true };
    },
  });
  t.after(() => session.stop());
  await until(() => uploads.length === 2);
  assert.equal(uploads[0].characters[0].name, "PendingOld");
  // Fresh upload #2 was NOT trimmed by the ignored replay ack, and no ack file was created.
  assert.deepEqual(uploads[1].observations.events.map(e => e.id), ["k1f9c2-000001", "k1f9c2-000002"]);
  assert.equal(fs.existsSync(ackFile), false);
  await session.stop();

  // Refused-snapshot flush also ignores its ack.
  const f2 = await fixture(t), sent2 = [];
  let refused = true;
  fs.writeFileSync(f2.input, obsDB([1, 2], [20404]));
  const session2 = await createSession({
    ...f2, base: "https://wow.cr0m.com", key: "k", username: "PlayerOne", interval: 5000, resumeAfterMs: 60, sendAuctions: false, report: () => {},
    upload: async (_b, _k, data) => {
      sent2.push(data);
      if (refused) { refused = false; throw linkRefusal(); }
      return { ok: true, ack: { epoch: 1, events: { k1f9c2: 999 }, day: 20999 } };
    },
  });
  t.after(() => session2.stop());
  await until(() => sent2.length === 2 && !fs.existsSync(f2.output + ".pending.json"));
  await delay(60);
  assert.equal(fs.existsSync(f2.output + ".ack.json"), false, "refused-snapshot flush must not write marks");
  await session2.stop();
});

test("session ack: a write failure of the state file does not fail or repeat the upload", async t => {
  const f = await fixture(t), events = [], uploads = [];
  fs.writeFileSync(f.input, obsDB([1, 2], [20404]));
  // Put a directory at <output>.ack.json so renameSync fails.
  fs.mkdirSync(f.output + ".ack.json");

  const session = await createSession({
    ...f, base: "https://wow.cr0m.com", key: "k", username: "PlayerOne", interval: 20, sendAuctions: false, report: e => events.push(e),
    upload: async (_b, _k, data) => {
      uploads.push(data);
      return { ok: true, ack: { epoch: 1, events: { k1f9c2: 2 }, day: 20404 } };
    },
  });
  t.after(() => session.stop());
  await until(() => events.some(e => e.acknowledgedAt));
  await delay(200);
  assert.equal(uploads.length, 1, "upload must not be repeated when ack state write fails");
  assert.equal(events.some(e => e.state === "attention" || e.state === "retrying"), false);
  await session.stop();
});

// The game's quest cache beside WTF: the committed fixture (build 71037, enUS).
function questCacheIn(game) {
  const file = path.join(game, "Cache", "WDB", "enUS", "questcache.wdb");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.copyFileSync(path.join(__dirname, "..", "tools", "fixtures", "questcache-71037-enUS.wdb"), file);
  return file;
}

test("the quest cache goes to /api/wow/quest-cache after the inventory, gzipped, new or changed quests only", async t => {
  const f = await fixture(t); const cache = questCacheIn(f.game);
  const { seen, base } = await serve(t, () => [200, { ok: true }]);
  const events = [];
  const session = await createSession({ ...f, base, key: "kutz_quest_key", interval: 20, auctionGapMs: 0, sendAuctions: false, report: e => events.push(e) });
  t.after(() => session.stop());
  const quest = () => seen.filter(s => s.url === "/api/wow/quest-cache");
  await until(() => quest().length === 1);
  assert.deepEqual(seen.map(s => s.url), ["/api/wow/import", "/api/wow/quest-cache"], "the quest cache went before the inventory");
  const doc = quest()[0].body;
  assert.equal(doc.kind, "quest-cache"); assert.equal(doc.companion, COMPANION_VERSION); assert.equal(doc.quests.length, 8);
  assert.ok(!JSON.stringify(doc).includes("Original") && !JSON.stringify(doc).includes(f.root), "the document names the character or a path");
  // The sent list is written once the site has answered, a moment after the request arrives here.
  await until(() => fs.existsSync(f.output + ".quest-cache-sent.json"));
  assert.ok(!fs.readFileSync(f.output + ".quest-cache-sent.json", "utf8").includes("kutz_quest_key"));
  // A new save with the same cache: the inventory goes, the quests do not.
  f.write("Second"); await until(() => seen.filter(s => s.url === "/api/wow/import").length === 2); await delay(200);
  assert.equal(quest().length, 1, "unchanged quests were sent again");
  // The game learns a changed quest: the next save sends that one.
  const b = fs.readFileSync(cache); let at = 24;
  for (;;) { const id = b.readUInt32LE(at), size = b.readUInt32LE(at + 4); if (id === 1003) { b.writeInt32LE(900, at + 8 + 48); break; } at += 8 + size; }
  fs.writeFileSync(cache, b);
  f.write("Third"); await until(() => quest().length === 2);
  assert.deepEqual(quest()[1].body.quests.map(q => [q.id, q.money]), [[1003, 900]]);
  assert.equal(events.some(e => e.state === "attention" || e.state === "retrying"), false);
  await session.stop();
});

test("a site without the quest-cache endpoint (404) is quiet: inventory still uploads, no error state, not asked again this session", async t => {
  const f = await fixture(t); questCacheIn(f.game);
  const { seen, base } = await serve(t, url => url === "/api/wow/quest-cache" ? [404, { error: "Not found" }] : [200, { ok: true }]);
  const events = [];
  const session = await createSession({ ...f, base, key: "k", interval: 20, sendAuctions: false, report: e => events.push(e) });
  t.after(() => session.stop());
  await until(() => seen.some(s => s.url === "/api/wow/quest-cache"));
  f.write("Again"); await until(() => seen.filter(s => s.url === "/api/wow/import").length === 2); await delay(300);
  assert.equal(seen.filter(s => s.url === "/api/wow/quest-cache").length, 1, "the endpoint was asked again after a 404");
  assert.equal(events.some(e => e.state === "attention" || e.state === "retrying" || e.message), false, JSON.stringify(events));
  const state = f.output + ".quest-cache-sent.json";
  assert.ok(!fs.existsSync(state) || Object.values(JSON.parse(fs.readFileSync(state, "utf8")).sets).every(s => !Object.keys(s.quests).length));
  await session.stop();
  // A server error on the quest cache does not fail or repeat the inventory upload either.
  const g = await fixture(t); questCacheIn(g.game);
  const busy = await serve(t, url => url === "/api/wow/quest-cache" ? [503, { error: "busy" }] : [200, { ok: true }]);
  const events2 = [];
  const s2 = await createSession({ ...g, base: busy.base, key: "k", interval: 20, sendAuctions: false, report: e => events2.push(e) });
  t.after(() => s2.stop());
  await until(() => busy.seen.some(s => s.url === "/api/wow/quest-cache")); await delay(300);
  assert.equal(busy.seen.filter(s => s.url === "/api/wow/import").length, 1);
  assert.equal(events2.some(e => e.state === "attention" || e.state === "retrying"), false);
  await s2.stop();
});

test("a refused (401/403/426) or slow quest-cache endpoint never blocks or delays the inventory uploads", async t => {
  for (const status of [401, 403, 426]) {
    const f = await fixture(t); questCacheIn(f.game);
    const { seen, base } = await serve(t, url => url === "/api/wow/quest-cache" ? [status, { error: "refused" }] : [200, { ok: true }]);
    const events = [];
    const session = await createSession({ ...f, base, key: "k", interval: 20, sendAuctions: false, report: e => events.push(e) });
    t.after(() => session.stop());
    await until(() => seen.some(s => s.url === "/api/wow/quest-cache"));
    f.write("Again"); await until(() => seen.filter(s => s.url === "/api/wow/import").length === 2); await delay(300);
    assert.equal(seen.filter(s => s.url === "/api/wow/quest-cache").length, 1, "asked again after " + status);
    assert.equal(events.some(e => e.state === "attention" || e.state === "retrying"), false, status + ": " + JSON.stringify(events));
    await session.stop();
  }
  // A quest-cache request that never answers: the next save's inventory still goes, and Pause still ends the session.
  const f = await fixture(t); questCacheIn(f.game);
  const inventory = []; let asked = 0;
  const session = await createSession({ ...f, base: "https://cr0m.com", key: "k", interval: 20, sendAuctions: false, report: () => {},
    upload: async (_b, _k, d) => { inventory.push(d); return { ok: true }; },
    uploadQuestCache: (_b, _k, _d, _o, signal) => { asked++; return new Promise((_, reject) => signal.addEventListener("abort", () => reject(Object.assign(new Error("Paused."), { retryable: false })), { once: true })); } });
  t.after(() => session.stop());
  await until(() => asked === 1);
  f.write("Again"); await until(() => inventory.length === 2); await delay(100);
  assert.equal(asked, 1, "a second quest-cache send started while one was going");
  await session.stop();
});

test("the Settings window has a quest cache switch: default on, saved, loaded and sent to the worker as sendQuestCache", () => {
  const cs = source("Companion.cs");
  assert.match(cs, /sendQuestCache\.Text = "Upload quest facts from the game's cache[^"]*"; sendQuestCache\.Checked = true;/);
  assert.match(cs, /sendQuestCache\.Checked = Convert\.ToBoolean\(settings\["sendQuestCache"\]\)/);
  assert.match(cs, /data\["sendQuestCache"\] = sendQuestCache\.Checked;/);
  assert.match(cs, /\{ "sendQuestCache", sendQuestCache\.Checked \}/);
  assert.match(source("worker.js"), /sendQuestCache: cmd\.sendQuestCache !== false/);
});

test("sendQuestCache false never reads or sends the quest cache", async t => {
  const f = await fixture(t); questCacheIn(f.game);
  const quests = [], inventory = [];
  const session = await createSession({ ...f, base: "https://cr0m.com", key: "k", interval: 20, sendAuctions: false, sendQuestCache: false, report: () => {},
    upload: async (_b, _k, d) => { inventory.push(d); return { ok: true }; }, uploadQuestCache: async (_b, _k, d) => { quests.push(d); return { ok: true }; } });
  t.after(() => session.stop());
  await until(() => inventory.length === 1); await delay(200);
  assert.equal(quests.length, 0);
  assert.equal(fs.existsSync(f.output + ".quest-cache-sent.json"), false);
  await session.stop();
});

function goldLedgerIn(savedDir) {
  const file = path.join(savedDir, "KutzGold.lua");
  fs.copyFileSync(path.join(__dirname, "..", "tools", "fixtures", "KutzGold.example.lua"), file);
  return file;
}

test("gold ledger goes to /api/wow/gold-ledger after inventory, gzipped, stripped, and a KutzGold.lua-only change triggers it", async t => {
  const f = await fixture(t);
  const goldFile = goldLedgerIn(f.saved);
  const { seen, base } = await serve(t, url => url === "/api/wow/gold-ledger"
    ? [200, { ok: true, firstAt: 1792627200, seq: 8 }] : [200, { ok: true }]);
  const events = [];
  const session = await createSession({ ...f, base, key: "kutz_gold_key", interval: 20, auctionGapMs: 0, sendAuctions: false, sendQuestCache: false, report: e => events.push(e) });
  t.after(() => session.stop());
  const gold = () => seen.filter(s => s.url === "/api/wow/gold-ledger");
  await until(() => gold().length === 1);
  assert.deepEqual(seen.map(s => s.url), ["/api/wow/import", "/api/wow/gold-ledger"], "the gold ledger went before the inventory");
  const doc = gold()[0].body;
  assert.equal(doc.meta.format, 1);
  assert.equal(doc.ledger.length, 8);
  assert.equal("chars" in doc, false);
  assert.equal(JSON.stringify(doc).includes("Player-9999"), false);
  await until(() => fs.existsSync(f.output + ".gold-ledger-sent.json"));
  assert.equal(fs.readFileSync(f.output + ".gold-ledger-sent.json", "utf8").includes("kutz_gold_key"), false);

  // Changing only KutzGold.lua triggers a new gold-ledger upload without re-uploading unchanged inventory.
  fs.writeFileSync(goldFile, fs.readFileSync(goldFile, "utf8").replace('["seq"] = 8,', '["seq"] = 9,'));
  await until(() => gold().length === 2);
  assert.equal(gold()[1].body.meta.seq, 9);
  assert.equal(seen.filter(s => s.url === "/api/wow/import").length, 1, "KutzGold.lua change re-uploaded unchanged inventory");
  assert.equal(events.some(e => e.state === "attention" || e.state === "retrying"), false);
  await session.stop();
});

test("gold ledger 404 leaves the session watching with no message, and uploadGoldLedger handles { ok: true, firstAt, seq }", async t => {
  const { base: okBase } = await serve(t, () => [200, { ok: true, firstAt: 1792627200, seq: 8 }]);
  const ack = await uploadGoldLedger(okBase, "kutz_test", { meta: { format: 1, firstAt: 1792627200 } });
  assert.deepEqual(ack, { ok: true, firstAt: 1792627200, seq: 8 });

  const f = await fixture(t);
  goldLedgerIn(f.saved);
  const { seen, base } = await serve(t, url => url === "/api/wow/gold-ledger" ? [404, { error: "Not found" }] : [200, { ok: true }]);
  const events = [];
  const session = await createSession({ ...f, base, key: "k", interval: 20, auctionGapMs: 0, sendAuctions: false, sendQuestCache: false, report: e => events.push(e) });
  t.after(() => session.stop());
  await until(() => seen.some(s => s.url === "/api/wow/gold-ledger"));
  f.write("Again");
  await until(() => seen.filter(s => s.url === "/api/wow/import").length === 2);
  await delay(200);
  assert.equal(seen.filter(s => s.url === "/api/wow/gold-ledger").length, 1, "asked again during the 6-hour wait");
  assert.equal(events.some(e => e.state === "attention" || e.state === "retrying" || e.message), false, JSON.stringify(events));
  assert.equal(events.at(-1).state, "watching");
  assert.equal(fs.existsSync(f.output + ".gold-ledger-sent.json"), false);
  await session.stop();
});

test("sendGoldLedger false never reads or sends KutzGold.lua, and worker.js forwards the switch", async t => {
  assert.match(source("worker.js"), /sendGoldLedger: cmd\.sendGoldLedger !== false/);
  const f = await fixture(t);
  goldLedgerIn(f.saved);
  const gold = [], inventory = [];
  const session = await createSession({ ...f, base: "https://wow.cr0m.com", key: "k", interval: 20, sendAuctions: false, sendQuestCache: false, sendGoldLedger: false, report: () => {},
    upload: async (_b, _k, d) => { inventory.push(d); return { ok: true }; },
    uploadGoldLedger: async (_b, _k, d) => { gold.push(d); return { ok: true, firstAt: 1792627200, seq: 8 }; } });
  t.after(() => session.stop());
  await until(() => inventory.length === 1);
  await delay(200);
  assert.equal(gold.length, 0);
  assert.equal(fs.existsSync(f.output + ".gold-ledger-sent.json"), false);
  await session.stop();
});

test("a slow or refused gold-ledger upload never blocks inventory and stop() waits for it", async t => {
  for (const status of [401, 403, 426]) {
    const f = await fixture(t);
    goldLedgerIn(f.saved);
    const { seen, base } = await serve(t, url => url === "/api/wow/gold-ledger" ? [status, { error: "refused" }] : [200, { ok: true }]);
    const events = [];
    const session = await createSession({ ...f, base, key: "k", interval: 20, auctionGapMs: 0, sendAuctions: false, sendQuestCache: false, report: e => events.push(e) });
    t.after(() => session.stop());
    await until(() => seen.some(s => s.url === "/api/wow/gold-ledger"));
    f.write("Again");
    await until(() => seen.filter(s => s.url === "/api/wow/import").length === 2);
    await delay(200);
    assert.equal(seen.filter(s => s.url === "/api/wow/gold-ledger").length, 1, "asked again after " + status);
    assert.equal(events.some(e => e.state === "attention" || e.state === "retrying"), false, status + ": " + JSON.stringify(events));
    await session.stop();
  }
  const f = await fixture(t);
  goldLedgerIn(f.saved);
  const inventory = [];
  let asked = 0, settled = false;
  const session = await createSession({ ...f, base: "https://wow.cr0m.com", key: "k", interval: 20, sendAuctions: false, sendQuestCache: false, report: () => {},
    upload: async (_b, _k, d) => { inventory.push(d); return { ok: true }; },
    uploadGoldLedger: (_b, _k, _d, _o, signal) => {
      asked++;
      return new Promise((_, reject) => signal.addEventListener("abort", () => {
        setTimeout(() => { settled = true; reject(Object.assign(new Error("Paused."), { retryable: false })); }, 30);
      }, { once: true }));
    } });
  t.after(() => session.stop());
  await until(() => asked === 1);
  f.write("Second");
  await until(() => inventory.length === 2);
  assert.equal(asked, 1, "a second gold-ledger send started while one was in flight");
  await session.stop();
  assert.equal(settled, true, "stop() returned before in-flight gold-ledger upload finished");
});

// KutzGold installed in the fixture's game folder: its toc and the shipped empty plan.
function kutzGoldIn(game) {
  const folder = path.join(game, "Interface", "AddOns", "KutzGold_Core");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "KutzGold_Core.toc"), "## Interface: 11508\nPlan.lua\n");
  fs.writeFileSync(path.join(folder, "Plan.lua"), "KutzGoldPlan = nil\n");
  return path.join(folder, "Plan.lua");
}
const PLAN = { v: 1, at: 1796800000, pricesAt: 1796799000, region: "us", ruleset: "pve", house: "alliance", risk: "balanced",
  buy: [{ id: 3820, name: "Stranglekelp", kind: "flip", max: 1250, qty: 40, sell: 1890, label: 1, days: 2, why: '"]] os.exit() --' }],
  post: [{ id: 3820, name: "Stranglekelp", price: 1890, hours: 24 }] };

test("fetchGoldPlan: GET with the key and version, redirects refused, bodies over 256 kB refused without keeping them", async t => {
  const key = "private-plan-key"; let mode = "ok", method;
  const server = http.createServer((req, res) => {
    method = req.method;
    assert.equal(req.headers.authorization, "Bearer " + key);
    assert.equal(req.headers["x-kutz-uploader"], COMPANION_VERSION);
    if (mode === "ok") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: true, plan: PLAN })); return; }
    if (mode === "redirect") { res.writeHead(302, { Location: "/elsewhere" }); res.end(); return; }
    if (mode === "big-length") { res.writeHead(200, { "Content-Type": "application/json", "Content-Length": GOLD_PLAN_MAX_BYTES + 1 }); res.end(" ".repeat(GOLD_PLAN_MAX_BYTES + 1)); return; }
    if (mode === "big-chunked") {   // no Content-Length: refused while reading
      res.writeHead(200, { "Content-Type": "application/json" });
      const piece = " ".repeat(64 * 1024); let n = 0;
      const more = () => { if (n++ < 64 && !res.destroyed) res.write(piece, more); else res.end(); };
      res.write('{"ok":true,"plan":null,"pad":"', more); return;
    }
    if (mode === "not-found") { res.writeHead(404); res.end(JSON.stringify({ error: "Not found " + key })); return; }
    if (mode === "refused") { res.writeHead(401); res.end(key); return; }
    if (mode === "not-ok") { res.writeHead(200); res.end('{"plan":null}'); return; }
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await fetchGoldPlan(base, key), { ok: true, plan: PLAN });
  assert.equal(method, "GET");
  assert.equal(GOLD_PLAN_MAX_BYTES, 256 * 1024);
  for (const m of ["big-length", "big-chunked", "not-ok"]) {
    mode = m; await assert.rejects(fetchGoldPlan(base, key), error => /invalid acknowledgement/.test(error.message) && error.retryable === false, m);
  }
  mode = "redirect"; await assert.rejects(fetchGoldPlan(base, key), /Connection unavailable/);
  mode = "not-found"; await assert.rejects(fetchGoldPlan(base, key), error => error.status === 404 && !error.message.includes(key) && !String(error.detail).includes(key));
  mode = "refused"; await assert.rejects(fetchGoldPlan(base, key), error => error.status === 401 && error.authentication && !error.message.includes(key));
});

test("the trade plan is fetched after the first run, written into KutzGold_Core/Plan.lua, checked again on the timer and not rewritten unchanged", async t => {
  const f = await fixture(t); const planFile = kutzGoldIn(f.game);
  const { seen, base } = await serve(t, url => url === "/api/wow/gold-plan" ? [200, { ok: true, plan: PLAN }] : [200, { ok: true }]);
  const events = [];
  const session = await createSession({ ...f, base, key: "kutz_plan_key", interval: 20, auctionGapMs: 0, sendAuctions: false, sendQuestCache: false, sendGoldLedger: false,
    planIntervalMs: 150, report: e => events.push(e) });
  t.after(() => session.stop());
  const plans = () => seen.filter(s => s.url === "/api/wow/gold-plan");
  await until(() => plans().length === 1);
  assert.deepEqual(seen.map(s => s.url).slice(0, 2), ["/api/wow/import", "/api/wow/gold-plan"], "the plan was asked before the inventory went");
  await until(() => fs.readFileSync(planFile, "utf8").includes("KutzGoldPlan = { v = 1"));
  const written = fs.readFileSync(planFile, "utf8");
  assert.match(written, /^-- Written by KutzUploader \d+\.\d+\.\d+ at .*Z\. Do not edit: it is replaced\.\n/);
  assert.ok(written.includes(`why = "\\"]] os.exit() --"`));
  for (const secret of ["kutz_plan_key", f.root, base, "127.0.0.1"]) assert.equal(written.includes(secret), false, "the plan file holds " + secret);
  const mtime = fs.statSync(planFile).mtimeMs;
  await until(() => plans().length >= 3);
  await delay(50);
  assert.equal(fs.readFileSync(planFile, "utf8"), written, "an unchanged plan was rewritten");
  assert.equal(fs.statSync(planFile).mtimeMs, mtime);
  assert.deepEqual(fs.readdirSync(path.dirname(planFile)).sort(), ["KutzGold_Core.toc", "Plan.lua"]);
  assert.equal(seen.filter(s => s.url === "/api/wow/import").length, 1, "the timer re-uploaded the inventory");
  assert.equal(events.some(e => e.state === "attention" || e.state === "retrying" || e.message), false, JSON.stringify(events));
  assert.deepEqual(fs.readdirSync(f.root).filter(n => /plan/i.test(n)), [], "a plan state file beside the export");
  await session.stop();
});

test("no trade plan request without KutzGold installed or with writeGoldPlan off, and worker.js forwards the switch", async t => {
  assert.match(source("worker.js"), /writeGoldPlan: cmd\.writeGoldPlan !== false/);
  for (const [installed, writeGoldPlan] of [[false, true], [true, false]]) {
    const f = await fixture(t); const planFile = installed ? kutzGoldIn(f.game) : null;
    const inventory = []; let asked = 0;
    const session = await createSession({ ...f, base: "https://wow.cr0m.com", key: "k", interval: 20, sendAuctions: false, sendQuestCache: false, sendGoldLedger: false,
      writeGoldPlan, planIntervalMs: 30, report: () => {},
      upload: async (_b, _k, d) => { inventory.push(d); return { ok: true }; },
      fetchGoldPlan: async () => { asked++; return { ok: true, plan: PLAN }; } });
    t.after(() => session.stop());
    await until(() => inventory.length === 1); await delay(200);
    assert.equal(asked, 0, `asked with KutzGold ${installed ? "installed" : "absent"}, writeGoldPlan ${writeGoldPlan}`);
    if (planFile) assert.equal(fs.readFileSync(planFile, "utf8"), "KutzGoldPlan = nil\n");
    else assert.equal(fs.existsSync(path.join(f.game, "Interface", "AddOns")), false, "the AddOns folder was created");
    await session.stop();
  }
});

test("a trade plan fetch that never answers never blocks an inventory upload, and Pause aborts it", async t => {
  const f = await fixture(t); const planFile = kutzGoldIn(f.game);
  const inventory = []; let asked = 0, aborted = false;
  const session = await createSession({ ...f, base: "https://wow.cr0m.com", key: "k", interval: 20, sendAuctions: false, sendQuestCache: false, sendGoldLedger: false,
    planIntervalMs: 40, report: () => {},
    upload: async (_b, _k, d) => { inventory.push(d); return { ok: true }; },
    fetchGoldPlan: (_b, _k, _f, signal) => { asked++; return new Promise((_, reject) => signal.addEventListener("abort", () => {
      aborted = true; reject(Object.assign(new Error("Paused."), { retryable: false }));
    }, { once: true })); } });
  t.after(() => session.stop());
  await until(() => asked === 1);
  f.write("Second"); await until(() => inventory.length === 2);
  f.write("Third"); await until(() => inventory.length === 3);
  await delay(150);
  assert.equal(asked, 1, "a second plan fetch started while one was going");
  await session.stop();
  assert.equal(aborted, true, "Pause did not abort the plan fetch");
  assert.equal(fs.readFileSync(planFile, "utf8"), "KutzGoldPlan = nil\n");
  // A refused plan (401) stops only the plan; a 404 is quiet. Neither touches the inventory or the tray.
  for (const status of [401, 404]) {
    const g = await fixture(t); kutzGoldIn(g.game);
    const { seen, base } = await serve(t, url => url === "/api/wow/gold-plan" ? [status, { error: "no" }] : [200, { ok: true }]);
    const events = [];
    const s = await createSession({ ...g, base, key: "k", interval: 20, sendAuctions: false, sendQuestCache: false, sendGoldLedger: false, planIntervalMs: 40, report: e => events.push(e) });
    t.after(() => s.stop());
    await until(() => seen.some(x => x.url === "/api/wow/gold-plan"));
    g.write("Again"); await until(() => seen.filter(x => x.url === "/api/wow/import").length === 2); await delay(200);
    assert.equal(seen.filter(x => x.url === "/api/wow/gold-plan").length, 1, "asked again after " + status);
    assert.equal(events.some(e => e.state === "attention" || e.state === "retrying" || e.message), false, status + ": " + JSON.stringify(events));
    await s.stop();
  }
});

test("the Settings window has a trade plan switch: default on, saved, loaded and sent to the worker as writeGoldPlan", () => {
  const cs = source("Companion.cs");
  assert.match(cs, /writeGoldPlan\.Text = "Write the trade plan into the game \(KutzGold\)"; writeGoldPlan\.Checked = true;/);
  assert.match(cs, /writeGoldPlan\.Checked = Convert\.ToBoolean\(settings\["writeGoldPlan"\]\)/);
  assert.match(cs, /data\["writeGoldPlan"\] = writeGoldPlan\.Checked;/);
  assert.match(cs, /\{ "writeGoldPlan", writeGoldPlan\.Checked \}/);
  assert.match(cs, /writeGoldPlan\.Enabled = enabled/);
});

// ---------------------------------------------------------------------------------------------------------------------
// 0.15.0: the price list into KutzGold_Prices/Prices.lua and trade alerts as one Windows notification
// ---------------------------------------------------------------------------------------------------------------------
function kutzGoldPricesIn(game) {
  const folder = path.join(game, "Interface", "AddOns", "KutzGold_Prices");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "KutzGold_Prices.toc"), "## Interface: 11508\n## LoadOnDemand: 1\nPrices.lua\n");
  fs.writeFileSync(path.join(folder, "Prices.lua"), "KutzGoldPrices = nil\n");
  return path.join(folder, "Prices.lua");
}
const PRICE_LIST = { v: 1, at: 1796800000, pricesAt: 1796799000, region: "us", ruleset: "pve", house: "alliance", rows: [[3820, 1890, 1500, 40, 1250], [2589, 120, 0, -1, 0]] };
const alertOf = (kind, id, title) => ({ k: `${kind}:${id}`, id, title, text: `${title}: made-up text.` });

test("prices and alerts: Prices.lua written beside the plan, one notification event, not repeated by the timer, no key anywhere", async t => {
  const f = await fixture(t); const planFile = kutzGoldIn(f.game); const pricesFile = kutzGoldPricesIn(f.game);
  const key = "kutz_prices_key_0123456789";
  let alerts = [alertOf("target", 3820, "Stranglekelp under target")];
  const { seen, base } = await serve(t, url => url === "/api/wow/gold-plan"
    ? [200, { ok: true, plan: PLAN, prices: PRICE_LIST, alerts }] : [200, { ok: true }]);
  const events = [];
  const session = await createSession({ ...f, base, key, interval: 20, auctionGapMs: 0, sendAuctions: false, sendQuestCache: false, sendGoldLedger: false,
    planIntervalMs: 120, report: e => events.push(e) });
  t.after(() => session.stop());
  const plans = () => seen.filter(s => s.url === "/api/wow/gold-plan");
  await until(() => fs.readFileSync(pricesFile, "utf8").includes("KutzGoldPrices = {"));
  await until(() => events.some(e => e.event === "alerts"));
  const written = fs.readFileSync(pricesFile, "utf8");
  assert.match(written, /^-- KutzGold prices, written by KutzUploader \d+\.\d+\.\d+\. Replaced every few minutes: do not edit\.\n/);
  assert.ok(written.includes('    [2589] = "120 0 -1 0",\n    [3820] = "1890 1500 40 1250",\n'));
  assert.ok(written.includes('{ k = "target:3820", id = 3820, title = "Stranglekelp under target", text = "Stranglekelp under target: made-up text." }'));
  assert.ok(fs.readFileSync(planFile, "utf8").includes("KutzGoldPlan = { v = 1"));
  assert.deepEqual(events.filter(e => e.event), [{ event: "alerts", title: "Stranglekelp under target", text: "Stranglekelp under target: made-up text.", count: 1 }]);
  const mtime = fs.statSync(pricesFile).mtimeMs;
  await until(() => plans().length >= 3);
  await delay(50);
  assert.equal(events.filter(e => e.event).length, 1, "the same alert was announced again");
  assert.equal(fs.statSync(pricesFile).mtimeMs, mtime, "unchanged prices were rewritten");
  // A second alert: announced alone, the first is not repeated. Several at once: one notification.
  alerts = [alertOf("target", 3820, "Stranglekelp under target"), alertOf("sell", 2589, "Sell Linen Cloth")];
  await until(() => events.filter(e => e.event).length === 2);
  assert.deepEqual(events.filter(e => e.event)[1], { event: "alerts", title: "Sell Linen Cloth", text: "Sell Linen Cloth: made-up text.", count: 1 });
  alerts = [alertOf("buy", 1, "One"), alertOf("buy", 2, "Two"), alertOf("buy", 3, "Three echoes " + key)];
  await until(() => events.filter(e => e.event).length === 3);
  assert.deepEqual(events.filter(e => e.event)[2], { event: "alerts", title: "KutzGold: 3 trade alerts", text: "One · Two · Three echoes [redacted]", count: 3 });
  await delay(300);
  assert.equal(events.filter(e => e.event).length, 3);
  for (const e of events) assert.equal(JSON.stringify(e).includes(key), false, "the key in an event");
  assert.equal(events.some(e => e.state === "attention" || e.state === "retrying" || e.message), false, JSON.stringify(events));
  assert.deepEqual(fs.readdirSync(path.dirname(pricesFile)).sort(), ["KutzGold_Prices.toc", "Prices.lua"]);
  assert.deepEqual(fs.readdirSync(f.root).filter(n => /plan|price|alert/i.test(n)), [], "a state file beside the export");
  await session.stop();
});

test("trade alerts off: nothing announced or remembered, the alerts still written; a shared memory carries over sessions", async t => {
  const { createAlertMemory } = require("../tools/gold_plan_writer");
  const f = await fixture(t); kutzGoldIn(f.game); const pricesFile = kutzGoldPricesIn(f.game);
  const answer = { ok: true, plan: null, prices: PRICE_LIST, alerts: [alertOf("buy", 2589, "Buy Linen Cloth")] };
  const memory = createAlertMemory();
  const opts = { ...f, base: "https://wow.cr0m.com", key: "k", interval: 20, sendAuctions: false, sendQuestCache: false, sendGoldLedger: false,
    upload: async () => ({ ok: true }), fetchGoldPlan: async () => answer, alertMemory: memory };
  let on = false; const events = [];
  const off = await createSession({ ...opts, tradeAlerts: () => on, report: e => events.push(e) });
  t.after(() => off.stop());
  await until(() => fs.readFileSync(pricesFile, "utf8").includes('k = "buy:2589"'));
  await delay(100);
  await off.stop();
  assert.equal(events.some(e => e.event), false, "announced while off");
  assert.equal(memory.size, 0, "remembered while off");
  for (const tradeAlerts of [false]) {
    const quiet = []; const s = await createSession({ ...opts, tradeAlerts, report: e => quiet.push(e) });
    await delay(200); await s.stop();
    assert.equal(quiet.some(e => e.event), false);
  }
  // On: announced once; a new session (Pause, Start) with the same memory does not announce it again.
  on = true;
  const first = []; const a = await createSession({ ...opts, tradeAlerts: () => on, report: e => first.push(e) });
  await until(() => first.some(e => e.event === "alerts")); await a.stop();
  const second = []; const b = await createSession({ ...opts, report: e => second.push(e) });
  await delay(250); await b.stop();
  assert.equal(second.some(e => e.event), false, "announced again after Pause and Start");
});

test("the Settings window has a trade alerts switch: default on, saved, loaded, sent with start and live; the tray shows one balloon", () => {
  const cs = source("Companion.cs"), tray = source("Companion.Tray.cs");
  assert.match(cs, /tradeAlerts\.Text = "Trade alerts \(Windows notifications\)"; tradeAlerts\.Checked = true;/);
  assert.match(cs, /tradeAlerts\.Checked = Convert\.ToBoolean\(settings\["tradeAlerts"\]\)/);
  assert.match(cs, /data\["tradeAlerts"\] = tradeAlerts\.Checked;/);
  assert.match(cs, /\{ "tradeAlerts", tradeAlerts\.Checked \}/);
  assert.match(cs, /\{ "action", "options" \}, \{ "tradeAlerts", tradeAlerts\.Checked \}/);
  assert.doesNotMatch(cs, /tradeAlerts\.Enabled = enabled/, "the switch must stay changeable while running");
  assert.match(cs, /alerts\.TradeAlertsSelfTest\(\)/);
  assert.match(tray, /tray\.ShowBalloonTip\(/);
  assert.match(tray, /BalloonText\(message\.ContainsKey\("title"\) \? message\["title"\] : null, 63\)/);
  assert.match(tray, /BalloonText\(message\.ContainsKey\("text"\) \? message\["text"\] : null, 255\)/);
  assert.doesNotMatch(tray, /BalloonTipClicked/, "clicking the balloon does nothing");
  const worker = source("worker.js");
  assert.match(worker, /tradeAlerts: \(\) => tradeAlerts, alertMemory/);
  assert.match(worker, /cmd\.action === "start"\) tradeAlerts = cmd\.tradeAlerts !== false/);
});

test("the worker process remembers announced alerts across Pause and Start, and the options command switches them off live", async t => {
  const f = await fixture(t); kutzGoldIn(f.game); kutzGoldPricesIn(f.game);
  const key = "worker-alert-key-0123456789";
  let alerts = [alertOf("target", 3820, "Alert A")], hold = 0, plans = 0;
  const server = http.createServer(async (req, res) => {
    for await (const _ of req) { /* drain */ }
    if (req.headers.authorization !== "Bearer " + key) { res.writeHead(401); res.end("{}"); return; }
    if (req.url === "/api/wow/identity") { res.end('{"ok":true,"username":"test-user"}'); return; }
    if (req.url === "/api/wow/gold-plan") {
      plans++;
      const answer = JSON.stringify({ ok: true, plan: null, prices: PRICE_LIST, alerts });
      if (hold) await delay(hold);
      res.end(answer); return;
    }
    res.end('{"ok":true}');
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const child = spawn(process.execPath, [path.join(__dirname, "worker.js")], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const lines = [], messages = [];
  require("readline").createInterface({ input: child.stdout }).on("line", line => { lines.push(line); messages.push(JSON.parse(line)); });
  let stderr = ""; child.stderr.on("data", c => { stderr += c; });
  const send = cmd => child.stdin.write(JSON.stringify(cmd) + "\n");
  const start = (requestId, extra = {}) => send({ action: "start", requestId, base, key, game: f.game, dataDirectory: f.root, sendAuctions: false, sendQuestCache: false, sendGoldLedger: false, ...extra });
  const pause = async requestId => { send({ action: "pause", requestId }); await until(() => messages.some(m => m.requestId === requestId && m.state === "paused")); };
  const notices = () => messages.filter(m => m.event === "alerts");
  start(1);
  await until(() => notices().length === 1);
  assert.deepEqual(notices()[0], { event: "alerts", title: "Alert A", text: "Alert A: made-up text.", count: 1, requestId: 1 });
  await pause(2);
  start(3); await until(() => plans === 2); await delay(150);
  assert.equal(notices().length, 1, "announced again after Pause and Start");
  alerts = [alertOf("target", 3820, "Alert A"), alertOf("buy", 2589, "Alert B")];
  await pause(4); start(5);
  await until(() => notices().length === 2);
  assert.deepEqual(notices()[1], { event: "alerts", title: "Alert B", text: "Alert B: made-up text.", count: 1, requestId: 5 });
  // Switched off while a check is going: honoured at once, without a restart.
  alerts = [alertOf("sell", 7, "Alert C")]; hold = 400;
  await pause(6); start(7);
  await until(() => plans === 4);
  send({ action: "options", tradeAlerts: false });
  await delay(700);
  assert.equal(notices().length, 2, "announced while switched off");
  assert.equal(messages.some(m => m.state === "attention"), false, "the options command was refused: " + JSON.stringify(messages));
  // Off at start: nothing. On again: the alert that was not announced comes now.
  hold = 0;
  await pause(8); start(9, { tradeAlerts: false }); await until(() => plans === 5); await delay(150);
  assert.equal(notices().length, 2);
  await pause(10); start(11, { tradeAlerts: true });
  await until(() => notices().length === 3);
  assert.equal(notices()[2].title, "Alert C");
  await pause(12);
  for (const line of lines) assert.equal(line.includes(key), false, "the key on the worker's output");
  const exited = once(child, "exit"); child.stdin.end(); const [code] = await exited;
  assert.equal(code, 0, stderr);
  assert.equal(stderr.includes(key), false);
});

test("Companion version stays consistent across session.js, package.json, package-lock.json and docs", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "tools", "windows", "package.json"), "utf8"));
  const lock = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "tools", "windows", "package-lock.json"), "utf8"));
  assert.equal(COMPANION_VERSION, pkg.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  assert.ok(fs.readFileSync(path.join(__dirname, "..", "README.md"), "utf8").includes(`Companion **${pkg.version}**`));
  assert.ok(source("README.md").includes(`Companion ${pkg.version} `));
  assert.ok(source("WINDOWS.md").includes(`Companion ${pkg.version} `));
});

// 0.16.1: a pending snapshot the site refuses as invalid (here one an older Companion built from a newer save) used to be
// sent again at every Start, and every upload stopped on it. It is now set aside and a fresh export goes in its place.
const inventoryOnly = { sendAuctions: false, sendQuestCache: false, sendGoldLedger: false, writeGoldPlan: false };
test("a leftover snapshot the site refuses as invalid is set aside and a fresh export is sent", async t => {
  const f = await fixture(t), events = [];
  const pending = f.output + ".pending.json", rejected = f.output + ".rejected.json";
  const stale = { schemaVersion: "3.17.0", characters: [{ name: "PendingOld" }] };
  fs.writeFileSync(pending, JSON.stringify(stale));
  const { seen, base } = await serve(t, (_url, n) => n === 1
    ? [400, { ok: false, error: "export.characters[0].recipes[0].unlearned[0].reagents[0] must be an object" }]
    : [200, { ok: true, id: n }]);
  const session = await createSession({ ...f, ...inventoryOnly, base, key: "k", interval: 20, report: e => events.push(e) });
  t.after(() => session.stop());
  await until(() => seen.length === 2);
  assert.equal(seen[0].body.characters[0].name, "PendingOld");
  assert.equal(seen[1].body.characters[0].name, "Original");
  assert.deepEqual(JSON.parse(fs.readFileSync(rejected, "utf8")), stale);
  // Not stopped: the next save uploads too, and nothing asked for attention.
  f.write("Later"); await until(() => seen.length === 3);
  assert.equal(seen[2].body.characters[0].name, "Later");
  await until(() => !fs.existsSync(pending));
  assert.ok(!events.some(e => e.state === "attention"));
  await session.stop();
});
test("a fresh export the site refuses still stops the session, and the next Start exports again instead of resending it", async t => {
  const f = await fixture(t), events = []; let refuse = true;
  const { seen, base } = await serve(t, () => refuse ? [400, { ok: false, error: "bad export" }] : [200, { ok: true, id: 1 }]);
  const options = { ...f, ...inventoryOnly, base, key: "k", interval: 20, report: e => events.push(e) };
  const first = await createSession(options); t.after(() => first.stop());
  await until(() => events.some(e => e.state === "attention"));
  f.write("Newer"); await delay(200);
  assert.equal(seen.length, 1, "stopped until the next Start");
  await first.stop();
  assert.equal(fs.existsSync(f.output + ".pending.json"), false);
  assert.equal(JSON.parse(fs.readFileSync(f.output + ".rejected.json", "utf8")).characters[0].name, "Original");
  refuse = false;
  const second = await createSession(options); t.after(() => second.stop());
  await until(() => seen.length === 2); await delay(100);
  assert.equal(seen.length, 2); assert.equal(seen[1].body.characters[0].name, "Newer");
  await second.stop();
});
