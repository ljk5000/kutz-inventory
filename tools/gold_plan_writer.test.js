"use strict";
// Trade plan writer: every field checked, the Lua text built only from checked values (a strict grammar, run back
// through a real Lua VM, luaparse 5.1 and the converter's parser), only KutzGold_Core/Plan.lua written and never
// through a link, unchanged plans not rewritten, the empty form only over a plan, 404 six-hour wait, 401 stop,
// 429 Retry-After, and the 15-minute timer.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const luaparse = require("luaparse");
const { lua, lauxlib, to_luastring } = require("fengari");
const { parseSavedVariables } = require("./convert");
const {
  createGoldPlanWriter, validatePlan, validateAnswer, planBody, planLua, planTarget, writePlan, bodyOf,
  PLAN_INTERVAL_MS, COOLDOWN_MS, MAX_ROWS,
} = require("./gold_plan_writer");

const VERSION = "0.14.0";
const NOW = 1_796_800_500_000;
const GOOD = () => ({
  v: 1, at: 1796800000, pricesAt: 1796799000, region: "us", ruleset: "pve", house: "alliance", risk: "balanced",
  buy: [{ id: 3820, name: "Stranglekelp", kind: "flip", max: 1250, qty: 40, sell: 1890, label: 1, days: 2, why: "Sells within two days." }],
  post: [{ id: 3820, name: "Stranglekelp", price: 1890, hours: 24, why: "Under the cheapest listing." }],
});
const checked = (raw) => { const r = validatePlan(raw); assert.equal(r.ok, true, r.reason); return r.plan; };

// ---------------------------------------------------------------------------------------------------------------------
// What a written file may contain: the header line, then only the tokens this writer produces.
// ---------------------------------------------------------------------------------------------------------------------
const HEADER = /^-- Written by KutzUploader \d+\.\d+\.\d+ at \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\. Do not edit: it is replaced\.$/;
const NAMES = new Set(["KutzGoldPlan", "nil", "v", "at", "pricesAt", "region", "ruleset", "house", "risk", "buy", "post",
  "id", "name", "kind", "max", "qty", "sell", "label", "days", "why", "price", "hours"]);
const TOKEN = /( +|\n)|([A-Za-z_][A-Za-z0-9_]*)|(=|\{|\}|,)|(0|[1-9][0-9]*)|("(?:[^"\\\u0000-\u001f\u007f\u2028\u2029\ud800-\udfff]|\\[\\"])*")/uy;
function assertGrammar(buf) {
  assert.ok(Buffer.isBuffer(buf));
  assert.notEqual(buf[0], 0xef, "byte order mark");
  const textIn = buf.toString("utf8");
  assert.ok(Buffer.from(textIn, "utf8").equals(buf), "not valid UTF-8");
  assert.ok(!textIn.includes("\r"), "carriage return");
  const nl = textIn.indexOf("\n");
  assert.match(textIn.slice(0, nl), HEADER);
  const rest = textIn.slice(nl + 1);
  assert.ok(rest.endsWith("\n"));
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < rest.length) {
    const at = TOKEN.lastIndex;
    const m = TOKEN.exec(rest);
    assert.ok(m, "unexpected text at " + at + ": " + JSON.stringify(rest.slice(at, at + 30)));
    if (m[2]) assert.ok(NAMES.has(m[2]), "unexpected name " + m[2]);
    if (m[4]) assert.ok(Number.isSafeInteger(Number(m[4])));
  }
  assert.ok(!/\[\[|\]\]/.test(rest.replace(/"(?:[^"\\]|\\.)*"/g, "")), "long bracket outside a string");
}

// Runs the file in a Lua VM with no libraries (fengari, Lua 5.3) and reads KutzGoldPlan back.
function luaToJs(L, idx) {
  const t = lua.lua_type(L, idx);
  if (t === lua.LUA_TNIL) return null;
  if (t === lua.LUA_TNUMBER) return lua.lua_tonumber(L, idx);
  if (t === lua.LUA_TSTRING) return lua.lua_tojsstring(L, idx);
  assert.equal(t, lua.LUA_TTABLE, "unexpected Lua type " + t);
  const entries = [];
  idx = lua.lua_absindex(L, idx);
  lua.lua_pushnil(L);
  while (lua.lua_next(L, idx) !== 0) {
    const k = lua.lua_type(L, -2) === lua.LUA_TNUMBER ? lua.lua_tonumber(L, -2) : lua.lua_tojsstring(L, -2);
    entries.push([k, luaToJs(L, -1)]);
    lua.lua_pop(L, 1);
  }
  return fromEntries(entries);
}
// A table keyed 1..n is a list; an empty table is an empty list (only buy and post can be empty).
function fromEntries(entries) {
  if (entries.every(([k]) => typeof k === "number")) {
    const list = [];
    for (const [k, v] of entries) list[k - 1] = v;
    assert.equal(list.length, entries.length);
    return list;
  }
  return Object.fromEntries(entries.map(([k, v]) => [String(k), v]));
}
function runLua(buf) {
  const L = lauxlib.luaL_newstate();             // no luaL_openlibs: no os, io, load or print
  assert.equal(lauxlib.luaL_loadbufferx(L, buf, buf.length, to_luastring("=Plan.lua"), to_luastring("t")), lua.LUA_OK,
    () => lua.lua_tojsstring(L, -1));
  assert.equal(lua.lua_pcall(L, 0, 0, 0), lua.LUA_OK, () => lua.lua_tojsstring(L, -1));
  lua.lua_pushglobaltable(L);
  const globals = luaToJs(L, -1);
  assert.deepEqual(Object.keys(globals).filter((k) => globals[k] !== null), Object.prototype.hasOwnProperty.call(globals, "KutzGoldPlan") && globals.KutzGoldPlan !== null ? ["KutzGoldPlan"] : []);
  return globals.KutzGoldPlan === undefined ? null : globals.KutzGoldPlan;
}
const fromMap = (v) => (v instanceof Map ? fromEntries([...v].map(([k, x]) => [k, fromMap(x)])) : v);
// Every way of reading the file back gives exactly the checked plan.
function assertRoundTrip(plan) {
  const buf = Buffer.from(planLua(plan, { version: VERSION, now: NOW }), "utf8");
  assertGrammar(buf);
  luaparse.parse(buf.toString("utf8"), { luaVersion: "5.1" });
  assert.deepEqual(runLua(buf), plan, "the Lua VM read a different plan");
  assert.deepEqual(fromMap(parseSavedVariables(buf.toString("utf8")).KutzGoldPlan), plan, "the converter read a different plan");
  assert.deepEqual(validatePlan(plan).plan, plan, "checking twice changed the plan");
}

// ---------------------------------------------------------------------------------------------------------------------
test("a good plan is kept field for field and written in the documented shape", () => {
  const plan = checked({ ...GOOD(), extra: "dropped", buy: [{ ...GOOD().buy[0], link: "|Hitem:1|h", note: { a: 1 } }] });
  assert.deepEqual(plan, GOOD());
  assert.equal(planLua(plan, { version: VERSION, now: NOW }),
    `-- Written by KutzUploader 0.14.0 at ${new Date(NOW).toISOString()}. Do not edit: it is replaced.\n`
    + `KutzGoldPlan = { v = 1, at = 1796800000, pricesAt = 1796799000, region = "us", ruleset = "pve", house = "alliance", risk = "balanced",\n`
    + `  buy = {\n`
    + `    { id = 3820, name = "Stranglekelp", kind = "flip", max = 1250, qty = 40, sell = 1890, label = 1, days = 2, why = "Sells within two days." },\n`
    + `  },\n`
    + `  post = {\n`
    + `    { id = 3820, name = "Stranglekelp", price = 1890, hours = 24, why = "Under the cheapest listing." },\n`
    + `  },\n`
    + `}\n`);
  assertRoundTrip(plan);
  assert.equal(planBody(null), "KutzGoldPlan = nil\n");
  assert.equal(runLua(Buffer.from(planLua(null, { version: VERSION, now: NOW }))), null);
});

test("validation table: the top level is refused whole, a bad row is dropped, a bad optional field is dropped", () => {
  const top = [
    [{ v: 2 }, "version"], [{ v: "1" }, "version"], [{ v: 1, at: 0 }, "time"], [{ v: 1, at: -5 }, "time"], [{ v: 1, at: 1.5 }, "time"],
    [{ v: 1, at: "1796800000" }, "time"], [{ v: 1, at: 4e9 + 1 }, "time"], [{ v: 1, at: NaN }, "time"], [{ v: 1, at: Infinity }, "time"],
    [{ v: 1, at: 1, region: "US" }, "region"], [{ v: 1, at: 1, region: "u s" }, "region"], [{ v: 1, at: 1, region: "x".repeat(21) }, "region"],
    [{ v: 1, at: 1, region: "us", ruleset: "" }, "ruleset"], [{ v: 1, at: 1, region: "us", ruleset: "pve", house: ["alliance"] }, "house"],
    [{ v: 1, at: 1, region: "us", ruleset: "pve", house: 'a"' }, "house"],
    [{ ...GOOD(), buy: {} }, "buy"], [{ ...GOOD(), post: "x" }, "post"],
  ];
  for (const [raw, word] of top) {
    const r = validatePlan(raw);
    assert.equal(r.ok, false, JSON.stringify(raw));
    assert.match(r.reason, new RegExp(word));
  }
  for (const raw of [null, [], "plan", 1, [GOOD()]]) assert.equal(validatePlan(raw).ok, false);
  assert.equal(validatePlan({ ...GOOD(), at: 4e9 }).ok, true);
  // pricesAt and risk are optional: dropped when wrong, the plan stays.
  for (const bad of [0, -1, 1.5, "1", 4e9 + 1, null]) assert.equal("pricesAt" in checked({ ...GOOD(), pricesAt: bad }), false);
  for (const bad of ["Balanced", "", 7, "a b"]) assert.equal("risk" in checked({ ...GOOD(), risk: bad }), false);
  const { buy, post, ...head } = GOOD();
  assert.deepEqual(checked(head), { ...head, buy: [], post: [] }, "missing lists are empty");

  const b = GOOD().buy[0], p = GOOD().post[0];
  const buyRow = (over) => checked({ ...GOOD(), buy: [{ ...b, ...over }] }).buy;
  const postRow = (over) => checked({ ...GOOD(), post: [{ ...p, ...over }] }).post;
  // Required: the row goes.
  for (const over of [{ id: 0 }, { id: 2 ** 31 }, { id: "3820" }, { id: -1 }, { id: 1.5 }, { id: undefined }, { id: null },
    { kind: "sell" }, { kind: "FLIP" }, { kind: undefined }, { max: 0 }, { max: 1e11 + 1 }, { max: 12.5 }, { max: "1250" },
    { qty: 0 }, { qty: 100001 }, { qty: -40 }, { qty: Infinity }, { qty: NaN }, { qty: 2 ** 53 }]) {
    assert.deepEqual(buyRow(over), [], JSON.stringify(over));
  }
  for (const over of [{ id: 0 }, { price: 0 }, { price: 1e11 + 1 }, { price: "1890" }, { price: 1.25 }, { price: undefined }]) {
    assert.deepEqual(postRow(over), [], JSON.stringify(over));
  }
  // Optional: only that field goes.
  const without = (row, name) => { const r = { ...row }; delete r[name]; return r; };
  for (const [name, values] of [["sell", [0, 1e11 + 1, "1890", 1.5]], ["label", [0, 4, 1.5, "1"]], ["days", [-1, 366, 0.5, "2"]],
    ["name", [42, null, ["Stranglekelp"], { a: 1 }]], ["why", [false, 1, []]]]) {
    for (const v of values) assert.deepEqual(buyRow({ [name]: v }), [without(b, name)], name + " " + JSON.stringify(v));
  }
  for (const v of [0, 1, 12, 48, "24", 24.5]) assert.deepEqual(postRow({ hours: v }), [without(p, "hours")], "hours " + v);
  // Bounds that are allowed.
  assert.deepEqual(buyRow({ id: 2 ** 31 - 1, max: 1e11, qty: 100000, days: 0, label: 3, kind: "vendor" })[0],
    { ...b, id: 2 ** 31 - 1, max: 1e11, qty: 100000, days: 0, label: 3, kind: "vendor" });
  assert.equal(Object.is(buyRow({ days: -0 })[0].days, 0), true, "-0 is written as 0");
  for (const h of [2, 8, 24]) assert.equal(postRow({ hours: h })[0].hours, h);
  // Rows that are not objects are dropped; at most 50 kept, in order.
  assert.deepEqual(checked({ ...GOOD(), buy: [null, [], "x", 3, [b], b] }).buy, [b]);
  const many = Array.from({ length: 120 }, (_, i) => ({ ...b, id: i + 1 }));
  assert.deepEqual(checked({ ...GOOD(), buy: many }).buy.map((r) => r.id), many.slice(0, MAX_ROWS).map((r) => r.id));
  assert.equal(checked({ ...GOOD(), post: Array.from({ length: 80 }, () => p) }).post.length, 50);
  // The site's answer.
  assert.deepEqual(validateAnswer({ ok: true, plan: null }), { ok: true, plan: null });
  for (const bad of [null, [], { ok: true }, { ok: false, plan: null }, { ok: "true", plan: null }, { plan: GOOD() }, { ok: true, plan: [] }]) {
    assert.equal(validateAnswer(bad).ok, false, JSON.stringify(bad));
  }
  assert.deepEqual(validateAnswer({ ok: true, plan: GOOD(), extra: 1 }), { ok: true, plan: GOOD() });
});

test("hostile text and numbers never reach the file as anything but checked values", () => {
  const strings = [
    '"]] os.exit() --', "]] os.exit() --[[", "Ends in a backslash\\", "\\", '\\"', '"', "\\\\\"", "line\nbreak\r\nand\rmore",
    "nul\u0000byte", "\u0001\u001f\u007f", "sep\u2028par\u2029", "lone \ud800 high", "lone \udc00 low", "pair 😀 kept", "ends high \ud83d",
    "é ü ß 中文", "--[==[ x ]==]", "'single'", "%s %d", "\u0085 nel", "\\n not a newline", "${x}`",
  ];
  for (const s of strings) {
    const plan = checked({ ...GOOD(), buy: [{ ...GOOD().buy[0], name: s, why: s }], post: [{ id: 1, price: 2, name: s }] });
    assertRoundTrip(plan);
    const name = plan.buy[0].name;
    assert.ok(!/[\u0000-\u001f\u007f\u2028\u2029]/.test(name));
    assert.ok(!/[\ud800-\udfff]/u.test(name), "lone surrogate kept");
  }
  assert.equal(checked({ ...GOOD(), buy: [{ ...GOOD().buy[0], name: "a\nb\u0000c" }] }).buy[0].name, "a b c");
  assert.equal(checked({ ...GOOD(), buy: [{ ...GOOD().buy[0], name: "x\ud800y" }] }).buy[0].name, "x\uFFFDy");
  // 200 code points, never half a surrogate pair.
  const emoji = "😀".repeat(300);
  const cut = checked({ ...GOOD(), buy: [{ ...GOOD().buy[0], name: emoji }] }).buy[0].name;
  assert.equal([...cut].length, 200); assert.equal(cut, "😀".repeat(200));
  // 10 MB strings: cut quickly.
  const huge = "]".repeat(10 * 1024 * 1024);
  const started = Date.now();
  const big = checked({ ...GOOD(), buy: [{ ...GOOD().buy[0], name: huge, why: huge }], post: [{ id: 1, price: 1, why: huge }] });
  assert.ok(Date.now() - started < 1000, "cutting a 10 MB string took too long");
  assert.equal(big.buy[0].name.length, 200);
  assertRoundTrip(big);
  // Numbers out of JSON: 1e999 is Infinity; numbers as strings, NaN, negative and fractional numbers.
  const parsed = JSON.parse('{"v":1,"at":1796800000,"region":"us","ruleset":"pve","house":"alliance","buy":[{"id":1e999,"kind":"flip","max":1,"qty":1},{"id":5,"kind":"flip","max":"1","qty":1},{"id":6,"kind":"flip","max":1,"qty":1,"sell":1e999,"days":-3,"label":2.5}]}');
  assert.deepEqual(checked(parsed).buy, [{ id: 6, kind: "flip", max: 1, qty: 1 }]);
  assert.equal(validatePlan({ ...GOOD(), at: 1e999 }).ok, false);
  // A 100,000-row list: 50 rows, quickly.
  const t0 = Date.now();
  const rowsBig = checked({ ...GOOD(), buy: Array.from({ length: 100000 }, (_, i) => ({ ...GOOD().buy[0], id: (i % 1000) + 1 })),
    post: Array.from({ length: 100000 }, () => "not a row").concat([GOOD().post[0]]) });
  assert.ok(Date.now() - t0 < 2000);
  assert.equal(rowsBig.buy.length, 50); assert.deepEqual(rowsBig.post, [GOOD().post[0]]);
  assertRoundTrip(rowsBig);
  // An object with a getter or a prototype trick is read as plain data only.
  const proto = JSON.parse('{"v":1,"at":1,"region":"us","ruleset":"pve","house":"h","__proto__":{"buy":[{"id":1,"kind":"flip","max":1,"qty":1}]}}');
  assert.deepEqual(checked(proto).buy, []);
});

// A small seeded generator, so a failure can be repeated.
function rng(seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
test("fuzz: whatever the site sends, the file matches the grammar and reads back as the checked plan", () => {
  const r = rng(20261208);
  const pick = (list) => list[Math.floor(r() * list.length)];
  const PIECES = ['"', "\\", "]]", "[[", "\n", "\r", "\u0000", "--", "\u2028", "\u2029", "\ud800", "\udfff", "😀", "é", "os.exit()", "\u007f", "\t", "'", "=", "{", "}", ",", " ", "a", "Z", "9", "\u00a0", "\ufeff"];
  const str = () => Array.from({ length: Math.floor(r() * 40) }, () => pick(PIECES)).join("");
  const NUMS = [0, 1, 2, 3, 8, 24, 40, 365, 366, 1250, 100000, 100001, 2 ** 31 - 1, 2 ** 31, 1e11, 1e11 + 1, 4e9, 4e9 + 1, 2 ** 53, -1, -0, 1.5, NaN, Infinity, -Infinity, "12", null, true, [], {}];
  const val = () => { const k = r(); return k < 0.6 ? pick(NUMS) : k < 0.85 ? str() : k < 0.9 ? undefined : pick(["flip", "vendor", "us", "pve", "alliance", "balanced"]); };
  const rowOf = (names) => { if (r() < 0.05) return pick([null, [], "row", 1]); const o = {}; for (const n of names) if (r() < 0.9) o[n] = r() < 0.5 ? val() : GOOD().buy[0][n] ?? GOOD().post[0][n]; if (r() < 0.2) o[str() || "x"] = str(); return o; };
  let kept = 0;
  for (let i = 0; i < 400; i++) {
    const raw = {
      v: r() < 0.9 ? 1 : val(), at: r() < 0.9 ? 1796800000 : val(), pricesAt: val(),
      region: r() < 0.9 ? pick(["us", "eu", "kr-1", "a_b"]) : val(), ruleset: r() < 0.9 ? "pve" : val(), house: r() < 0.9 ? "horde" : val(), risk: val(),
      buy: r() < 0.95 ? Array.from({ length: Math.floor(r() * 70) }, () => rowOf(["id", "name", "kind", "max", "qty", "sell", "label", "days", "why"])) : val(),
      post: r() < 0.95 ? Array.from({ length: Math.floor(r() * 70) }, () => rowOf(["id", "name", "price", "hours", "why"])) : val(),
    };
    const answer = validateAnswer(JSON.parse(JSON.stringify({ ok: true, plan: raw })));
    if (!answer.ok) continue;
    kept++;
    assert.ok(answer.plan.buy.length <= 50 && answer.plan.post.length <= 50);
    assertRoundTrip(answer.plan);
  }
  assert.ok(kept > 200, "the fuzz checked too few plans: " + kept);
});

// ---------------------------------------------------------------------------------------------------------------------
// The game folder
// ---------------------------------------------------------------------------------------------------------------------
function game(t, { toc = true, plan = "KutzGoldPlan = nil\n" } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kutz-goldplan-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "Game Folder", "_forever_");
  const folder = path.join(dir, "Interface", "AddOns", "KutzGold_Core");
  fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(path.join(dir, "WTF"));
  if (toc) fs.writeFileSync(path.join(folder, "KutzGold_Core.toc"), "## Interface: 11508\nPlan.lua\n");
  if (plan !== null) fs.writeFileSync(path.join(folder, "Plan.lua"), plan);
  return { root, game: dir, folder, file: path.join(folder, "Plan.lua"), temp: path.join(folder, "Plan.lua.tmp") };
}
const listAll = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort();
// Links: a file link needs a privilege on Windows; a junction does not (it is a plain dir link elsewhere).
function tryLink(target, at, type) {
  try { fs.symlinkSync(target, at, type); return true; }
  catch (error) { if (["EPERM", "EACCES", "ENOSYS"].includes(error.code)) return false; throw error; }
}

test("writes Plan.lua only when KutzGold_Core.toc is there, never creates the folder, and leaves no temp file", (t) => {
  const g = game(t);
  const plan = checked(GOOD());
  assert.deepEqual(writePlan(g.game, plan, { version: VERSION, now: () => NOW }), { written: true });
  const buf = fs.readFileSync(g.file);
  assertGrammar(buf);
  assert.deepEqual(runLua(buf), plan);
  assert.ok(!fs.existsSync(g.temp));
  assert.deepEqual(listAll(g.folder), ["KutzGold_Core.toc", "Plan.lua"]);
  // No toc (a folder left by an uninstall): nothing written.
  const n = game(t, { toc: false });
  assert.deepEqual(writePlan(n.game, plan, { version: VERSION }), { absent: true });
  assert.equal(fs.readFileSync(n.file, "utf8"), "KutzGoldPlan = nil\n");
  // A toc that is a folder is not KutzGold either; no AddOns folder at all creates nothing.
  const d = game(t, { toc: false }); fs.mkdirSync(path.join(d.folder, "KutzGold_Core.toc"));
  assert.deepEqual(writePlan(d.game, plan, { version: VERSION }), { absent: true });
  const e = game(t); fs.rmSync(path.join(e.game, "Interface"), { recursive: true });
  assert.deepEqual(writePlan(e.game, plan, { version: VERSION }), { absent: true });
  assert.equal(fs.existsSync(path.join(e.game, "Interface")), false);
  assert.deepEqual(planTarget(""), { absent: true });
  // KutzGold installed without a Plan.lua: written.
  const m = game(t, { plan: null });
  assert.deepEqual(writePlan(m.game, plan, { version: VERSION }), { written: true });
});

test("an unchanged plan is not rewritten; a changed one is; the header time does not count", (t) => {
  const g = game(t);
  const plan = checked(GOOD());
  writePlan(g.game, plan, { version: VERSION, now: () => NOW });
  const first = fs.readFileSync(g.file, "utf8");
  assert.deepEqual(writePlan(g.game, checked(GOOD()), { version: VERSION, now: () => NOW + 3600e3 }), { unchanged: true });
  assert.equal(fs.readFileSync(g.file, "utf8"), first, "rewritten with only a new header");
  // Another uploader version in the header is not a change either.
  assert.deepEqual(writePlan(g.game, plan, { version: "9.9.9", now: () => NOW }), { unchanged: true });
  // CRLF line ends from an editor: same body.
  fs.writeFileSync(g.file, first.replace(/\n/g, "\r\n"));
  assert.deepEqual(writePlan(g.game, plan, { version: VERSION, now: () => NOW }), { unchanged: true });
  const changed = checked({ ...GOOD(), at: 1796800900 });
  assert.deepEqual(writePlan(g.game, changed, { version: VERSION, now: () => NOW + 1 }), { written: true });
  assert.deepEqual(runLua(fs.readFileSync(g.file)), changed);
  assert.equal(bodyOf("-- a\n-- b\n\nKutzGoldPlan = nil\n"), "KutzGoldPlan = nil");
});

test("a null plan writes the empty form only over a plan", (t) => {
  const g = game(t);
  assert.deepEqual(writePlan(g.game, null, { version: VERSION, now: () => NOW }), { unchanged: true }, "the shipped nil file was rewritten");
  assert.equal(fs.readFileSync(g.file, "utf8"), "KutzGoldPlan = nil\n");
  const h = game(t, { plan: "-- shipped with KutzGold\nKutzGoldPlan = nil\n" });
  assert.deepEqual(writePlan(h.game, null, { version: VERSION }), { unchanged: true });
  const m = game(t, { plan: null });
  assert.deepEqual(writePlan(m.game, null, { version: VERSION }), { unchanged: true });
  assert.equal(fs.existsSync(m.file), false, "an empty plan file was created");
  writePlan(g.game, checked(GOOD()), { version: VERSION, now: () => NOW });
  assert.deepEqual(writePlan(g.game, null, { version: VERSION, now: () => NOW }), { written: true });
  const buf = fs.readFileSync(g.file);
  assertGrammar(buf);
  assert.equal(buf.toString("utf8").split("\n")[1], "KutzGoldPlan = nil");
  assert.equal(runLua(buf), null);
  assert.deepEqual(writePlan(g.game, null, { version: VERSION }), { unchanged: true });
});

test("links: a linked KutzGold_Core folder, AddOns folder or Plan.lua is refused; a linked leftover temp file is only removed", (t) => {
  const plan = checked(GOOD());
  // KutzGold_Core is a junction (Windows) / directory link to a folder outside the game folder that has a toc.
  const g = game(t, { toc: false, plan: null });
  const outside = path.join(g.root, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "KutzGold_Core.toc"), "## toc\n");
  fs.writeFileSync(path.join(outside, "Plan.lua"), "untouched");
  fs.rmdirSync(g.folder);
  if (tryLink(outside, g.folder, "junction")) {
    const r = writePlan(g.game, plan, { version: VERSION });
    assert.ok(r.refused, JSON.stringify(r));
    assert.equal(fs.readFileSync(path.join(outside, "Plan.lua"), "utf8"), "untouched");
    assert.deepEqual(fs.readdirSync(outside).sort(), ["KutzGold_Core.toc", "Plan.lua"]);
  } else t.diagnostic("folder link not allowed here: skipped");
  // AddOns is a link: KutzGold_Core resolves outside <game>/Interface/AddOns.
  const a = game(t, { toc: false, plan: null });
  const addons = path.join(a.root, "addons-elsewhere", "KutzGold_Core");
  fs.mkdirSync(addons, { recursive: true });
  fs.writeFileSync(path.join(addons, "KutzGold_Core.toc"), "## toc\n");
  fs.rmSync(path.join(a.game, "Interface", "AddOns"), { recursive: true });
  if (tryLink(path.dirname(addons), path.join(a.game, "Interface", "AddOns"), "junction")) {
    const r = writePlan(a.game, plan, { version: VERSION });
    assert.ok(r.refused, JSON.stringify(r));
    assert.deepEqual(fs.readdirSync(addons), ["KutzGold_Core.toc"]);
  } else t.diagnostic("folder link not allowed here: skipped");
  // Plan.lua is a file link to a file outside (needs a privilege on Windows).
  const p = game(t, { plan: null });
  const target = path.join(p.root, "victim.txt");
  fs.writeFileSync(target, "untouched");
  if (tryLink(target, p.file, "file")) {
    const r = writePlan(p.game, plan, { version: VERSION });
    assert.ok(r.refused, JSON.stringify(r));
    assert.equal(fs.readFileSync(target, "utf8"), "untouched");
    assert.ok(fs.lstatSync(p.file).isSymbolicLink());
    // A leftover Plan.lua.tmp that is a link: removed (the link, not its target), then the plan is written.
    fs.unlinkSync(p.file);
    assert.ok(tryLink(target, p.temp, "file"));
    assert.deepEqual(writePlan(p.game, plan, { version: VERSION }), { written: true });
    assert.equal(fs.readFileSync(target, "utf8"), "untouched");
    assert.equal(fs.existsSync(p.temp), false);
    assert.deepEqual(runLua(fs.readFileSync(p.file)), plan);
  } else t.diagnostic("file links need a privilege here: skipped");
  // Plan.lua as a folder: refused, nothing changed.
  const f = game(t, { plan: null }); fs.mkdirSync(f.file);
  assert.ok(writePlan(f.game, plan, { version: VERSION }).refused);
});

test("a leftover temp file is removed; a write error keeps the old file and leaves no temp file", (t) => {
  const g = game(t);
  fs.writeFileSync(g.temp, "half a plan");
  assert.deepEqual(writePlan(g.game, checked(GOOD()), { version: VERSION }), { written: true });
  assert.equal(fs.existsSync(g.temp), false);
  const before = fs.readFileSync(g.file, "utf8");
  // A temp name that cannot be removed (a folder with a file in it): the old plan stays.
  fs.mkdirSync(g.temp); fs.writeFileSync(path.join(g.temp, "x"), "");
  const r = writePlan(g.game, checked({ ...GOOD(), at: 1796809999 }), { version: VERSION });
  assert.ok(r.failed, JSON.stringify(r));
  assert.equal(fs.readFileSync(g.file, "utf8"), before);
});

// ---------------------------------------------------------------------------------------------------------------------
// Asking the site
// ---------------------------------------------------------------------------------------------------------------------
const httpError = (status, extra = {}) => Object.assign(new Error("HTTP " + status), { status, retryable: status === 429 || status >= 500 }, extra);
function writer(t, answers, opts = {}) {
  const g = opts.g || game(t);
  let clock = NOW, calls = 0;
  const sleeps = [], logs = [], warns = [], timers = [], cleared = [];
  const fetchPlan = async () => {
    calls++;
    const a = answers.length > 1 ? answers.shift() : answers[0];
    if (typeof a === "function") return a();
    if (a instanceof Error) throw a;
    return a;
  };
  const w = createGoldPlanWriter(fetchPlan, {
    version: VERSION, now: () => clock, sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: (id) => cleared.push(id),
    log: (m) => logs.push(m), warn: (m) => warns.push(m), ...opts.extra,
  });
  return { g, w, sleeps, logs, warns, timers, cleared, get calls() { return calls; }, advance(ms) { clock += ms; } };
}

test("the site's plan is written; null clears it; an invalid answer keeps the old file", async (t) => {
  const s = writer(t, [{ ok: true, plan: GOOD() }, { ok: true, plan: GOOD() }, { ok: true, plan: { ...GOOD(), v: 2 } },
    { ok: true, plan: { ...GOOD(), buy: {} } }, { ok: true }, { ok: true, plan: null }]);
  assert.equal((await s.w.once(s.g.game)).written, true);
  const first = fs.readFileSync(s.g.file, "utf8");
  assert.equal((await s.w.once(s.g.game)).unchanged, true);
  for (let i = 0; i < 3; i++) {
    const r = await s.w.once(s.g.game);
    assert.ok(r.invalid, JSON.stringify(r));
    assert.equal(fs.readFileSync(s.g.file, "utf8"), first);
  }
  assert.equal((await s.w.once(s.g.game)).written, true);
  assert.equal(bodyOf(fs.readFileSync(s.g.file, "utf8")), "KutzGoldPlan = nil");
  assert.equal(s.calls, 6);
  assert.deepEqual(s.warns, []);
});

test("no request at all without KutzGold installed", async (t) => {
  const s = writer(t, [{ ok: true, plan: GOOD() }], { g: game(t, { toc: false }) });
  const r = await s.w.once(s.g.game);
  assert.equal(r.absent, true);
  assert.equal(s.calls, 0);
  s.w.start(s.g.game); await s.w.active;
  s.timers[0].fn(); await s.w.active;
  assert.equal(s.calls, 0);
  assert.equal(fs.readFileSync(s.g.file, "utf8"), "KutzGoldPlan = nil\n");
  await s.w.stop();
});

test("404/405 waits six hours; 401/403/426 stops for the session; 429 honours Retry-After up to 60 s; 5xx tries at the next check", async (t) => {
  for (const status of [404, 405]) {
    const s = writer(t, [httpError(status), { ok: true, plan: GOOD() }]);
    assert.equal((await s.w.once(s.g.game)).unavailable, true);
    s.advance(COOLDOWN_MS - 1);
    assert.equal((await s.w.once(s.g.game)).unavailable, true);
    assert.equal(s.calls, 1, "asked again within six hours");
    s.advance(1);
    assert.equal((await s.w.once(s.g.game)).written, true);
    assert.equal(s.calls, 2);
    assert.deepEqual(s.logs, []); assert.deepEqual(s.warns, []);
  }
  for (const error of [httpError(401), httpError(403), httpError(426), Object.assign(httpError(403), { resumable: true })]) {
    const s = writer(t, [error, { ok: true, plan: GOOD() }]);
    s.w.start(s.g.game); await s.w.active;
    assert.equal(s.calls, 1);
    assert.deepEqual(s.cleared, [1], "the timer kept going after a refusal");
    assert.equal((await s.w.once(s.g.game)).refused, true);
    s.w.start(s.g.game);
    assert.equal(s.calls, 1, "asked again after " + error.status);
    assert.equal(fs.readFileSync(s.g.file, "utf8"), "KutzGoldPlan = nil\n");
    assert.deepEqual(s.warns, []);
  }
  const s = writer(t, [httpError(429, { retryAfter: 120 }), httpError(429, { retryAfter: 5 }), { ok: true, plan: GOOD() }]);
  assert.equal((await s.w.once(s.g.game)).written, true);
  assert.deepEqual(s.sleeps, [60000, 5000]);
  const b = writer(t, [httpError(503), Object.assign(new Error("Connection unavailable"), { retryable: true }), { ok: true, plan: GOOD() }]);
  assert.ok((await b.w.once(b.g.game)).failed);
  assert.ok((await b.w.once(b.g.game)).failed);
  assert.equal(fs.readFileSync(b.g.file, "utf8"), "KutzGoldPlan = nil\n");
  assert.equal((await b.w.once(b.g.game)).written, true);
  assert.equal(b.calls, 3);
});

test("timer: checks at start and every 15 minutes, one at a time, and stop() waits for the one going", async (t) => {
  let release;
  const s = writer(t, [() => new Promise((resolve) => { release = () => resolve({ ok: true, plan: GOOD() }); })]);
  assert.equal(PLAN_INTERVAL_MS, 15 * 60 * 1000);
  s.w.start(s.g.game);
  s.w.start(s.g.game);                         // a second start changes nothing
  assert.equal(s.timers.length, 1);
  assert.equal(s.timers[0].ms, PLAN_INTERVAL_MS);
  await new Promise((r) => setImmediate(r));
  assert.equal(s.calls, 1);
  s.timers[0].fn();                            // the timer fires while the first check is still going
  assert.equal(s.calls, 1, "two checks at once");
  release(); await s.w.active;
  assert.equal(fs.existsSync(s.g.file) && bodyOf(fs.readFileSync(s.g.file, "utf8")) !== "KutzGoldPlan = nil", true);
  s.timers[0].fn(); await new Promise((r) => setImmediate(r));
  assert.equal(s.calls, 2);
  let settled = false;
  const stopping = s.w.stop().then(() => { settled = true; });
  await new Promise((r) => setImmediate(r));
  assert.equal(settled, false, "stop() did not wait for the check going");
  release(); await stopping;
  assert.deepEqual(s.cleared, [1]);
  s.timers[0].fn();
  assert.equal(s.calls, 2, "checked after stop()");
});

test("a folder that cannot be written gives one quiet message per session", async (t) => {
  const s = writer(t, [{ ok: true, plan: GOOD() }]);
  fs.mkdirSync(s.g.temp); fs.writeFileSync(path.join(s.g.temp, "x"), "");
  assert.ok((await s.w.once(s.g.game)).failed);
  assert.ok((await s.w.once(s.g.game)).failed);
  assert.equal(s.warns.length, 1);
  assert.ok(!s.warns[0].includes(s.g.root), "a path in the message");
  assert.equal(fs.readFileSync(s.g.file, "utf8"), "KutzGoldPlan = nil\n");
});
