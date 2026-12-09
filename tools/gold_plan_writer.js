"use strict";
// Fetches the member's trade plan from cr0m's GET /api/wow/gold-plan and writes it into the KutzGold addon's own
// folder, <game>/Interface/AddOns/KutzGold_Core/Plan.lua, which the game reads at login and on /reload. This is the
// only file the Companion ever writes under the game folder.
//
// The game executes Plan.lua as Lua, so the server's text never reaches the file: the JSON answer is parsed, every
// field is checked against a fixed table of names, types and bounds, and the Lua text is built here from the checked
// values only. Unknown fields are dropped; a row that fails is dropped; a plan whose top level fails is refused whole
// and the old file stays. Strings are written double-quoted with only \\ and \" escaped, after control characters are
// replaced by spaces; numbers are safe integers written with String(n); long brackets are never used.
//
// Where: only when <game>/Interface/AddOns/KutzGold_Core/KutzGold_Core.toc is a regular file (KutzGold installed).
// The folder is never created. The folder and an existing Plan.lua must not be symbolic links or junctions and must
// resolve to exactly <real game folder>/Interface/AddOns/KutzGold_Core(/Plan.lua). The text goes to Plan.lua.tmp in that
// folder, then is renamed over Plan.lua; a leftover Plan.lua.tmp is removed first. On any error the old file stays.
// The file is written only when its content (without the header comment) would change. No state file is kept.
//
// Answers:
//   - 2xx { ok: true, plan: null }: no plan now. The empty form (KutzGoldPlan = nil) is written only over a plan.
//   - 2xx { ok: true, plan: {...} }: checked, then written if it differs from the file.
//   - any other 2xx, or a plan that fails the check: nothing written, the old file stays; the next tick asks again.
//   - 404 / 405: this site or this member has no trade plan. Quiet; asked again only after 6 hours.
//   - 401 / 403 / 426 (or a resumable account refusal): not asked again for this session. Never thrown.
//   - 429: waits Retry-After (at most 60 s), up to 3 attempts. 5xx, no connection: the next tick tries again.
const fs = require("fs");
const path = require("path");

const PLAN_INTERVAL_MS = 15 * 60 * 1000;   // how often a running session asks for the plan
const COOLDOWN_MS = 6 * 60 * 60 * 1000;    // after a 404/405
const MAX_ROWS = 50;                       // KutzGold reads at most 50 buy and 50 post rows
const MAX_TEXT = 200;                      // code points kept of name and why
const ADDON = "KutzGold_Core";
const PLAN_FILE = "Plan.lua";
const TEMP_FILE = "Plan.lua.tmp";
const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------------------------------------------------
// Checking the plan
// ---------------------------------------------------------------------------------------------------------------------
const WORD = /^[a-z0-9_-]{1,20}$/;
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
// A safe integer within [lo, hi], or undefined. -0 becomes 0.
function int(v, lo, hi) {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= lo && v <= hi ? v + 0 : undefined;
}
const word = (v) => (typeof v === "string" && WORD.test(v) ? v : undefined);
// name and why: the first 200 code points, control characters (and U+2028, U+2029) as spaces, a lone surrogate as
// U+FFFD (what it would become in UTF-8 anyway). Never reads further into a long string than it keeps.
function text(v) {
  if (typeof v !== "string") return undefined;
  let out = "", n = 0;
  for (const ch of v) {
    if (n++ >= MAX_TEXT) break;
    const c = ch.codePointAt(0);
    if (c <= 0x1f || c === 0x7f || c === 0x2028 || c === 0x2029) out += " ";
    else if (c >= 0xd800 && c <= 0xdfff) out += "�";
    else out += ch;
  }
  return out;
}
const ID = [1, 2 ** 31 - 1], PRICE = [1, 1e11], QTY = [1, 100000], DAYS = [0, 365], LABEL = [1, 3], TIME = [1, 4e9];

// Each row field: [name, check, required]. The order here is the order written.
const BUY_FIELDS = [
  ["id", (v) => int(v, ...ID), true],
  ["name", text, false],
  ["kind", (v) => (v === "flip" || v === "vendor" ? v : undefined), true],
  ["max", (v) => int(v, ...PRICE), true],
  ["qty", (v) => int(v, ...QTY), true],
  ["sell", (v) => int(v, ...PRICE), false],
  ["label", (v) => int(v, ...LABEL), false],
  ["days", (v) => int(v, ...DAYS), false],
  ["why", text, false],
];
const POST_FIELDS = [
  ["id", (v) => int(v, ...ID), true],
  ["name", text, false],
  ["price", (v) => int(v, ...PRICE), true],
  ["hours", (v) => (v === 2 || v === 8 || v === 24 ? v : undefined), false],
  ["why", text, false],
];
function row(raw, fields) {
  if (!isObject(raw)) return null;
  const out = {};
  for (const [name, check, required] of fields) {
    const v = Object.hasOwn(raw, name) ? check(raw[name]) : undefined;
    if (v === undefined) { if (required) return null; continue; }
    out[name] = v;
  }
  return out;
}
function rows(list, fields) {
  const out = [];
  for (let i = 0; i < list.length && out.length < MAX_ROWS; i++) {
    const r = row(list[i], fields);
    if (r) out.push(r);
  }
  return out;
}

// -> { ok: true, plan } with only checked fields, or { ok: false, reason }.
function validatePlan(raw) {
  if (!isObject(raw)) return { ok: false, reason: "the plan is not an object" };
  if (raw.v !== 1) return { ok: false, reason: "the plan is not version 1" };
  const at = int(raw.at, ...TIME);
  if (at === undefined) return { ok: false, reason: "the plan has no valid time" };
  const plan = { v: 1, at };
  const pricesAt = int(raw.pricesAt, ...TIME);
  if (pricesAt !== undefined) plan.pricesAt = pricesAt;
  for (const name of ["region", "ruleset", "house"]) {
    const v = word(raw[name]);
    if (v === undefined) return { ok: false, reason: "the plan has no valid " + name };
    plan[name] = v;
  }
  const risk = word(raw.risk);
  if (risk !== undefined) plan.risk = risk;
  for (const [name, fields] of [["buy", BUY_FIELDS], ["post", POST_FIELDS]]) {
    const list = Object.hasOwn(raw, name) ? raw[name] : [];
    if (!Array.isArray(list)) return { ok: false, reason: "the plan's " + name + " is not a list" };
    plan[name] = rows(list, fields);
  }
  return { ok: true, plan };
}

// The site's answer -> { ok: true, plan: null | plan } or { ok: false, reason }.
function validateAnswer(answer) {
  if (!isObject(answer) || answer.ok !== true || !Object.hasOwn(answer, "plan")) return { ok: false, reason: "the answer is not { ok: true, plan }" };
  if (answer.plan === null) return { ok: true, plan: null };
  return validatePlan(answer.plan);
}

// ---------------------------------------------------------------------------------------------------------------------
// Writing Lua
// ---------------------------------------------------------------------------------------------------------------------
// Only called with values that passed the check above; throws on anything else so a bug can never write raw input.
function luaValue(v) {
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) throw new Error("not a safe integer");
    return String(v);
  }
  if (typeof v === "string") {
    if (/[\u0000-\u001f\u007f\u2028\u2029\ud800-\udfff]/u.test(v)) throw new Error("unchecked text");   // u: a lone surrogate only
    return '"' + v.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  }
  throw new Error("unexpected value");
}
const fieldsLua = (obj, names) => names.filter((n) => obj[n] !== undefined).map((n) => `${n} = ${luaValue(obj[n])}`).join(", ");
const rowsLua = (list, fields) => list.map((r) => `    { ${fieldsLua(r, fields.map((f) => f[0]))} },\n`).join("");

// The file without its header comment line.
function planBody(plan) {
  if (plan === null) return "KutzGoldPlan = nil\n";
  const head = fieldsLua(plan, ["v", "at", "pricesAt", "region", "ruleset", "house", "risk"]);
  return `KutzGoldPlan = { ${head},\n`
    + `  buy = {\n${rowsLua(plan.buy, BUY_FIELDS)}  },\n`
    + `  post = {\n${rowsLua(plan.post, POST_FIELDS)}  },\n`
    + `}\n`;
}
function planHeader(version, nowMs) {
  const v = /^\d+\.\d+\.\d+$/.test(String(version)) ? String(version) : "0.0.0";
  return `-- Written by KutzUploader ${v} at ${new Date(nowMs).toISOString()}. Do not edit: it is replaced.\n`;
}
const planLua = (plan, { version, now }) => planHeader(version, now) + planBody(plan);

// What a file says, without leading comment lines: compared so that an unchanged plan is not rewritten.
function bodyOf(textIn) {
  const lines = String(textIn).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  while (lines.length && /^\s*(--.*)?$/.test(lines[0])) lines.shift();
  return lines.join("\n").trim();
}

// ---------------------------------------------------------------------------------------------------------------------
// Where it writes
// ---------------------------------------------------------------------------------------------------------------------
const samepath = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
const lstat = (p) => { try { return fs.lstatSync(p); } catch (error) { if (error && error.code === "ENOENT") return null; throw error; } };

// -> { folder, file, temp } when KutzGold is installed and its folder is safe to write in, else { absent } or { refused }.
function planTarget(game) {
  if (typeof game !== "string" || !game) return { absent: true };
  const folder = path.join(path.resolve(game), "Interface", "AddOns", ADDON);
  let st;
  try { st = lstat(folder); } catch { return { absent: true }; }
  if (!st) return { absent: true };
  if (st.isSymbolicLink()) return { refused: "the KutzGold_Core folder is a link" };
  if (!st.isDirectory()) return { absent: true };
  let toc;
  try { toc = lstat(path.join(folder, ADDON + ".toc")); } catch { return { absent: true }; }
  if (!toc || toc.isSymbolicLink() || !toc.isFile()) return { absent: true };
  let expected, real;
  try {
    expected = path.join(fs.realpathSync(path.resolve(game)), "Interface", "AddOns", ADDON);
    real = fs.realpathSync(folder);
  } catch { return { refused: "the KutzGold_Core folder could not be resolved" }; }
  if (!samepath(real, expected)) return { refused: "the KutzGold_Core folder is outside the game folder" };
  return { folder: real, file: path.join(real, PLAN_FILE), temp: path.join(real, TEMP_FILE) };
}

// -> { written } | { unchanged } | { absent } | { refused: reason } | { failed: reason }. Never throws.
function writePlan(game, plan, { version, now = Date.now } = {}) {
  const target = planTarget(game);
  if (target.absent || target.refused) return target;
  const { file, temp } = target;
  let current = null;
  try {
    const st = lstat(file);
    if (st) {
      if (st.isSymbolicLink() || !st.isFile()) return { refused: "Plan.lua is not a plain file" };
      if (!samepath(fs.realpathSync(file), file)) return { refused: "Plan.lua resolves outside the KutzGold_Core folder" };
      current = fs.readFileSync(file, "utf8");
    }
  } catch (error) { return { failed: "Plan.lua could not be read (" + ((error && error.code) || "error") + ")" }; }
  const body = planBody(plan);
  // Nothing to clear: no file, or a file without a plan. An unchanged plan is not written again.
  if (plan === null && (current === null || bodyOf(current) === bodyOf(body))) return { unchanged: true };
  if (current !== null && bodyOf(current) === bodyOf(body)) return { unchanged: true };
  const textOut = planHeader(version, now()) + body;
  try {
    // A leftover from an interrupted write; unlinking a link removes the link, not what it points at.
    if (lstat(temp)) fs.unlinkSync(temp);
    // "wx": never opens an existing file or follows a link planted in between.
    fs.writeFileSync(temp, Buffer.from(textOut, "utf8"), { flag: "wx" });
    fs.renameSync(temp, file);
  } catch (error) {
    try { if (lstat(temp)) fs.unlinkSync(temp); } catch { /* left for the next attempt */ }
    return { failed: "Plan.lua could not be written (" + ((error && error.code) || "error") + ")" };
  }
  return { written: true };
}

// ---------------------------------------------------------------------------------------------------------------------
// Asking the site
// ---------------------------------------------------------------------------------------------------------------------
const refusal = (error) => error && (error.status === 401 || error.status === 403 || error.status === 426 || error.resumable === true);

// fetchPlan(): resolves to the site's JSON answer or throws a transport error ({ status, retryAfter }).
// warn(message): called at most once per writer (session) when the file could not be written.
function createGoldPlanWriter(fetchPlan, {
  version, intervalMs = PLAN_INTERVAL_MS, cooldownMs = COOLDOWN_MS, now = Date.now, sleep = realSleep,
  setTimer = setInterval, clearTimer = clearInterval, log = () => {}, warn = () => {},
} = {}) {
  let cooldownUntil = 0, refused = false, warned = false, stopped = false, timer = null, active = null;
  async function fetchPaced() {
    for (let attempt = 1; ; attempt++) {
      try { return await fetchPlan(); }
      catch (error) {
        if (error && error.status === 429 && attempt < 3 && !stopped) {
          await sleep(Math.min(60, Math.max(1, Number(error.retryAfter) || 10)) * 1000);
          continue;
        }
        throw error;
      }
    }
  }
  const fail = (reason) => {
    log(`Trade plan not written: ${reason}.`);
    if (!warned) { warned = true; warn("The trade plan could not be written into KutzGold; the old plan was kept."); }
  };
  // One check: is KutzGold installed, ask the site, check the answer, write if changed.
  // -> { absent, unavailable, refused, failed, invalid, written, unchanged }
  async function once(game) {
    const out = { absent: false, unavailable: false, refused: refused, failed: null, invalid: null, written: false, unchanged: false };
    if (refused || stopped) return out;
    if (cooldownUntil && now() < cooldownUntil) { out.unavailable = true; return out; }
    cooldownUntil = 0;
    const before = planTarget(game);       // no request at all without KutzGold installed
    if (before.absent) { out.absent = true; return out; }
    if (before.refused) { out.failed = before.refused; fail(before.refused); return out; }
    let answer;
    try { answer = await fetchPaced(); }
    catch (error) {
      const status = error && error.status;
      if (status === 404 || status === 405) { cooldownUntil = now() + cooldownMs; out.unavailable = true; return out; }
      out.failed = (error && error.message) || "request failed";
      if (refusal(error)) { refused = out.refused = true; log(`Trade plan refused (${out.failed}); not asked again this session.`); return out; }
      log(`Trade plan not fetched (${out.failed}); the next check tries again.`);
      return out;
    }
    if (stopped) return out;
    const checked = validateAnswer(answer);
    if (!checked.ok) { out.invalid = checked.reason; log(`Trade plan ignored: ${checked.reason}; the old file was kept.`); return out; }
    const result = writePlan(game, checked.plan, { version, now });
    if (result.absent) { out.absent = true; return out; }
    if (result.refused || result.failed) { out.failed = result.refused || result.failed; fail(out.failed); return out; }
    out.written = !!result.written; out.unchanged = !!result.unchanged;
    return out;
  }
  function kick(game) {
    if (stopped || refused || active) return;
    active = once(game).catch(() => {}).then((r) => {
      active = null;
      if (r && r.refused && timer) { clearTimer(timer); timer = null; }
    });
  }
  return {
    once,
    // Checks now (not waited for) and then every intervalMs; a check still going when the timer fires starts none.
    start(game) {
      if (stopped || timer || refused) return;
      kick(game);
      if (!refused) timer = setTimer(() => kick(game), intervalMs);
    },
    get started() { return timer !== null; },
    get active() { return active; },
    async stop() {
      stopped = true;
      if (timer) { clearTimer(timer); timer = null; }
      if (active) await active;
    },
  };
}

module.exports = {
  createGoldPlanWriter, validatePlan, validateAnswer, planBody, planHeader, planLua, planTarget, writePlan, bodyOf, luaValue,
  PLAN_INTERVAL_MS, COOLDOWN_MS, MAX_ROWS, MAX_TEXT,
};
