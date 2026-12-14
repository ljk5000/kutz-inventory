"use strict";
// Fetches the member's trade plan from cr0m's GET /api/wow/gold-plan and writes it into the KutzGold addon's own
// folders: the plan into <game>/Interface/AddOns/KutzGold_Core/Plan.lua (read at login and on /reload), and, from
// 0.15.0, the optional price list and trade alerts of the same answer into
// <game>/Interface/AddOns/KutzGold_Prices/Prices.lua (a load-on-demand addon that KutzGold reads for item tooltips).
// These two files are the only files the Companion ever writes under the game folder.
//
// The game executes both files as Lua, so the server's text never reaches a file: the JSON answer is parsed, every
// field is checked against a fixed table of names, types and bounds, and the Lua text is built here from the checked
// values only. Unknown fields are dropped; a row or alert that fails is dropped; a plan or price list whose top level
// fails is refused whole and its old file stays. Strings are written double-quoted with only \\ and \" escaped, after
// control characters (and U+2028, U+2029) are replaced by spaces; numbers are safe integers written with String(n);
// a price row is the four checked integers joined by single spaces here; long brackets are never used.
//
// Where: each file only when its addon's .toc (KutzGold_Core/KutzGold_Core.toc, KutzGold_Prices/KutzGold_Prices.toc)
// is a regular file. A folder is never created. The folder and an existing file must not be symbolic links or
// junctions and must resolve to exactly <real game folder>/Interface/AddOns/<addon>(/<file>). The text goes to
// <file>.tmp in that folder, then is renamed over the file; a leftover temp file is removed first. On any error the
// old file stays, and a failure of one file never stops the other. No state file is kept.
//
// When a file is written:
//   - Plan.lua: only when its content (without the header comment) would change.
//   - Prices.lua: `at` (when the site answered) changes on every answer, so it does not count on its own: the file is
//     rewritten when anything else changed (a price, pricesAt, the house, an alert), or when the file's `at` is more
//     than 6 hours older than the new one, so the addon's "prices from ..." age line stays honest. Otherwise unchanged.
//
// Answers:
//   - 2xx { ok: true, plan: null }: no plan now. The empty form (KutzGoldPlan = nil) is written only over a plan.
//   - 2xx { ok: true, plan: {...} }: checked, then written if it differs from the file.
//   - 2xx without `prices` (or prices: null): the empty form (KutzGoldPrices = nil) is written only over a price list.
//   - 2xx with `prices`: checked, then written with the checked `alerts` (alerts go into the file only with prices).
//   - a plan that fails the check: Plan.lua stays, Prices.lua is still handled; invalid prices: Prices.lua stays,
//     Plan.lua is still handled. Any other 2xx (not { ok: true, plan }): nothing written; the next tick asks again.
//   - 404 / 405: this site or this member has no trade plan. Quiet; asked again only after 6 hours.
//   - 401 / 403 / 426 (or a resumable account refusal): not asked again for this session. Never thrown.
//   - 429: waits Retry-After (at most 60 s), up to 3 attempts. 5xx, no connection: the next tick tries again.
//
// Trade alerts: after each 2xx with a valid envelope, the checked alerts go to onAlerts(alerts). The session announces
// those not announced in the last 12 hours (createAlertMemory, kept in memory only, once per worker process) as one
// Windows notification (alertNotice).
const fs = require("fs");
const path = require("path");

const PLAN_INTERVAL_MS = 15 * 60 * 1000;   // how often a running session asks for the plan
const COOLDOWN_MS = 6 * 60 * 60 * 1000;    // after a 404/405
const MAX_ROWS = 50;                       // KutzGold reads at most 50 buy and 50 post rows
const MAX_TEXT = 200;                      // code points kept of name and why
const MAX_PRICE_ROWS = 1500;               // rows of the price list written
const MAX_ALERTS = 10;                     // trade alerts written and announced per answer
const STALE_AT_S = 6 * 60 * 60;            // Prices.lua is rewritten for a new `at` alone once it is this much older
const ALERT_REPEAT_MS = 12 * 60 * 60 * 1000; // an alert is announced again only after this long
const NOTICE_TEXT = 200;                   // characters of a several-alert notification text
// The two files, each in its own addon folder. Nothing else under the game folder is ever written.
const PLAN = { addon: "KutzGold_Core", file: "Plan.lua", temp: "Plan.lua.tmp" };
const PRICES = { addon: "KutzGold_Prices", file: "Prices.lua", temp: "Prices.lua.tmp" };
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
const ID = [1, 2 ** 31 - 1], PRICE = [1, 1e11], QTY = [1, 100000], DAYS = [0, 365], LABEL = [1, 3], TIME = [1, 4e9], CAST_MS = [1, 600000];
const MAX_MATS = 20;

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
const CRAFT_MAT_FIELDS = [
  ["id", (v) => int(v, ...ID), true],
  ["name", text, false],
  ["qty", (v) => int(v, ...QTY), true],
  ["per", (v) => int(v, ...QTY), false],
  ["max", (v) => int(v, ...PRICE), false],
  ["vendor", (v) => (v === true ? true : undefined), false],
  ["vendorPrice", (v) => int(v, ...PRICE), false],
];
const CRAFT_FIELDS = [
  ["id", (v) => int(v, ...ID), true],
  ["recipe", (v) => int(v, ...ID), true],
  ["name", text, false],
  ["kind", (v) => (v === "craft" || v === "vendor-craft" ? v : undefined), true],
  ["qty", (v) => int(v, ...QTY), true],
  ["makes", (v) => int(v, ...QTY), false],
  ["castMs", (v) => int(v, ...CAST_MS), false],
  ["sell", (v) => int(v, ...PRICE), true],
  ["label", (v) => int(v, ...LABEL), false],
  ["days", (v) => int(v, ...DAYS), false],
  ["why", text, false],
];
function craftRow(raw) {
  const base = row(raw, CRAFT_FIELDS);
  if (!base || !Array.isArray(raw.mats)) return null;
  const mats = [];
  for (let i = 0; i < raw.mats.length && mats.length < MAX_MATS; i++) {
    const m = row(raw.mats[i], CRAFT_MAT_FIELDS);
    if (m) mats.push(m);
  }
  if (mats.length === 0) return null;
  base.mats = mats;
  return base;
}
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
  if (Object.hasOwn(raw, "craft") && raw.craft !== undefined) {
    if (!Array.isArray(raw.craft)) return { ok: false, reason: "the plan's craft is not a list" };
    const crafts = [];
    for (let i = 0; i < raw.craft.length && crafts.length < MAX_ROWS; i++) {
      const c = craftRow(raw.craft[i]);
      if (c) crafts.push(c);
    }
    if (crafts.length > 0) plan.craft = crafts;
  }
  return { ok: true, plan };
}

// The site's answer -> { ok: true, plan: null | plan } or { ok: false, reason }.
const envelopeOk = (answer) => isObject(answer) && answer.ok === true && Object.hasOwn(answer, "plan");
function validateAnswer(answer) {
  if (!envelopeOk(answer)) return { ok: false, reason: "the answer is not { ok: true, plan }" };
  if (answer.plan === null) return { ok: true, plan: null };
  return validatePlan(answer.plan);
}

// ---------------------------------------------------------------------------------------------------------------------
// Checking the price list and the trade alerts (0.15.0)
// ---------------------------------------------------------------------------------------------------------------------
// A price row is a list of exactly five safe integers, in this order: [id, normal, under, day10, target].
// under 0 and target 0 mean none; day10 -1 means not measured.
const ROW_BOUNDS = [ID, PRICE, [0, 1e11], [-1, 10000000], [0, 1e11]];
function priceRow(raw) {
  if (!Array.isArray(raw) || raw.length !== ROW_BOUNDS.length) return null;
  const out = [];
  for (let i = 0; i < ROW_BOUNDS.length; i++) {
    const v = int(raw[i], ...ROW_BOUNDS[i]);
    if (v === undefined) return null;
    out.push(v);
  }
  return out;
}

// -> { ok: true, prices } with only checked fields (rows ascending by id, each id once), or { ok: false, reason }.
function validatePrices(raw) {
  if (!isObject(raw)) return { ok: false, reason: "the prices are not an object" };
  if (raw.v !== 1) return { ok: false, reason: "the prices are not version 1" };
  const at = int(raw.at, ...TIME);
  if (at === undefined) return { ok: false, reason: "the prices have no valid time" };
  const prices = { v: 1, at };
  const pricesAt = int(raw.pricesAt, ...TIME);
  if (pricesAt !== undefined) prices.pricesAt = pricesAt;
  for (const name of ["region", "ruleset", "house"]) {
    const v = word(raw[name]);
    if (v === undefined) return { ok: false, reason: "the prices have no valid " + name };
    prices[name] = v;
  }
  const list = Object.hasOwn(raw, "rows") ? raw.rows : undefined;
  if (!Array.isArray(list)) return { ok: false, reason: "the prices' rows are not a list" };
  // A bad row is dropped; of a repeated id the first is kept; the first 1500 valid rows are kept.
  const seen = new Set(), rowsOut = [];
  for (let i = 0; i < list.length && rowsOut.length < MAX_PRICE_ROWS; i++) {
    const r = priceRow(list[i]);
    if (!r || seen.has(r[0])) continue;
    seen.add(r[0]);
    rowsOut.push(r);
  }
  rowsOut.sort((a, b) => a[0] - b[0]);
  prices.rows = rowsOut;
  return { ok: true, prices };
}

// An alert's title and text: one plain line of 1..maxBytes UTF-8 bytes. Control characters (and U+2028, U+2029) become
// spaces, a lone surrogate U+FFFD, the ends are trimmed, and a longer line is cut at a whole character. Empty: undefined.
// Stops reading a long string once maxBytes are kept.
function line(v, maxBytes) {
  if (typeof v !== "string") return undefined;
  let out = "", bytes = 0;
  for (const ch of v) {
    const c = ch.codePointAt(0);
    let piece = ch;
    if (c <= 0x1f || c === 0x7f || c === 0x2028 || c === 0x2029) piece = " ";
    else if (c >= 0xd800 && c <= 0xdfff) piece = "�";
    if (out === "" && /^\s$/u.test(piece)) continue;          // leading blanks are not kept
    const n = Buffer.byteLength(piece, "utf8");
    if (bytes + n > maxBytes) break;
    out += piece; bytes += n;
  }
  out = out.trimEnd();
  return out === "" ? undefined : out;
}
const ALERT_KEY = /^(target|buy|sell):([0-9]{1,10})$/;
const ALERT_TITLE = 60, ALERT_TEXT = 200;          // UTF-8 bytes
function alert(raw) {
  if (!isObject(raw)) return null;
  const k = Object.hasOwn(raw, "k") && typeof raw.k === "string" ? ALERT_KEY.exec(raw.k) : null;
  const id = Object.hasOwn(raw, "id") ? int(raw.id, ...ID) : undefined;
  if (!k || id === undefined || Number(k[2]) !== id) return null;   // k names the same item as id
  const title = Object.hasOwn(raw, "title") ? line(raw.title, ALERT_TITLE) : undefined;
  const textOut = Object.hasOwn(raw, "text") ? line(raw.text, ALERT_TEXT) : undefined;
  if (title === undefined || textOut === undefined) return null;
  return { k: raw.k, id, title, text: textOut };
}
// -> the checked alerts: at most 10, each key once (the first kept). Anything but a list is no alerts.
function validateAlerts(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set(), out = [];
  for (let i = 0; i < raw.length && out.length < MAX_ALERTS; i++) {
    const a = alert(raw[i]);
    if (!a || seen.has(a.k)) continue;
    seen.add(a.k);
    out.push(a);
  }
  return out;
}

// The price list and alerts of the site's answer -> { ok: true, prices: null | prices, alerts } (prices null: none in
// the answer), { ok: true, invalid: reason, alerts } (prices there but failing), or { ok: false, reason } (not a valid
// answer at all: nothing is written and nothing announced).
function validateExtras(answer) {
  if (!envelopeOk(answer)) return { ok: false, reason: "the answer is not { ok: true, plan }" };
  const alerts = Object.hasOwn(answer, "alerts") ? validateAlerts(answer.alerts) : [];
  if (!Object.hasOwn(answer, "prices") || answer.prices === null || answer.prices === undefined) return { ok: true, prices: null, alerts };
  const checked = validatePrices(answer.prices);
  return checked.ok ? { ok: true, prices: checked.prices, alerts } : { ok: true, invalid: checked.reason, alerts };
}

// ---------------------------------------------------------------------------------------------------------------------
// Writing Lua
// ---------------------------------------------------------------------------------------------------------------------
// Only called with values that passed the check above; throws on anything else so a bug can never write raw input.
function luaValue(v) {
  if (typeof v === "boolean") return v ? "true" : "false";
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
const craftMatNames = CRAFT_MAT_FIELDS.map((f) => f[0]);
const craftNames = CRAFT_FIELDS.map((f) => f[0]);
const craftRowsLua = (list) => list.map((r) => {
  const head = fieldsLua(r, craftNames);
  const mats = r.mats.map((m) => `{ ${fieldsLua(m, craftMatNames)} }`).join(", ");
  return `    { ${head}, mats = { ${mats} } },\n`;
}).join("");

// The file without its header comment line.
function planBody(plan) {
  if (plan === null) return "KutzGoldPlan = nil\n";
  const head = fieldsLua(plan, ["v", "at", "pricesAt", "region", "ruleset", "house", "risk"]);
  const craft = plan.craft && plan.craft.length ? `  craft = {\n${craftRowsLua(plan.craft)}  },\n` : "";
  return `KutzGoldPlan = { ${head},\n`
    + `  buy = {\n${rowsLua(plan.buy, BUY_FIELDS)}  },\n`
    + `  post = {\n${rowsLua(plan.post, POST_FIELDS)}  },\n`
    + craft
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

// Prices.lua without its header comment line. prices null: the empty form (what KutzGold_Prices ships).
// alerts is always present, possibly empty; pricesAt only when known; p[id] = "normal under day10 target".
function pricesBody(prices, alerts = []) {
  if (prices === null) return "KutzGoldPrices = nil\n";
  const head = fieldsLua(prices, ["v", "at", "pricesAt", "region", "ruleset", "house"]);
  const p = prices.rows.map((r) => `    [${luaValue(r[0])}] = ${luaValue(r.slice(1).map(luaValue).join(" "))},\n`).join("");
  const a = alerts.map((x) => `    { ${fieldsLua(x, ["k", "id", "title", "text"])} },\n`).join("");
  return `KutzGoldPrices = {\n`
    + `  ${head},\n`
    + (p ? `  p = {\n${p}  },\n` : `  p = { },\n`)
    + (a ? `  alerts = {\n${a}  },\n` : `  alerts = { },\n`)
    + `}\n`;
}
function pricesHeader(version) {
  const v = /^\d+\.\d+\.\d+$/.test(String(version)) ? String(version) : "0.0.0";
  return `-- KutzGold prices, written by KutzUploader ${v}. Replaced every few minutes: do not edit.\n`;
}
const pricesLua = (prices, alerts, { version }) => pricesHeader(version) + pricesBody(prices, alerts);
// The \`at\` of a Prices.lua this writer wrote, or undefined.
function pricesAtOf(body) {
  const m = /^KutzGoldPrices = \{\n {2}v = 1, at = ([1-9][0-9]{0,9}),/.exec(body);
  return m ? Number(m[1]) : undefined;
}
// Whether Prices.lua must be written, given its current text (null: no file). See the header of this file.
function pricesNeedWrite(current, prices, alerts) {
  if (prices === null) return current !== null && bodyOf(current) !== bodyOf(pricesBody(null));
  if (current === null) return true;
  const old = bodyOf(current);
  const oldAt = pricesAtOf(old);
  if (oldAt === undefined) return true;
  if (old !== bodyOf(pricesBody({ ...prices, at: oldAt }, alerts))) return true;   // something besides \`at\` changed
  return prices.at - oldAt > STALE_AT_S;
}

// ---------------------------------------------------------------------------------------------------------------------
// Where it writes
// ---------------------------------------------------------------------------------------------------------------------
const samepath = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
const lstat = (p) => { try { return fs.lstatSync(p); } catch (error) { if (error && error.code === "ENOENT") return null; throw error; } };

// -> { folder, file, temp } when the addon (spec: PLAN or PRICES) is installed and its folder is safe to write in,
// else { absent } or { refused }.
function addonTarget(game, spec) {
  const { addon } = spec;
  if (typeof game !== "string" || !game) return { absent: true };
  const folder = path.join(path.resolve(game), "Interface", "AddOns", addon);
  let st;
  try { st = lstat(folder); } catch { return { absent: true }; }
  if (!st) return { absent: true };
  if (st.isSymbolicLink()) return { refused: `the ${addon} folder is a link` };
  if (!st.isDirectory()) return { absent: true };
  let toc;
  try { toc = lstat(path.join(folder, addon + ".toc")); } catch { return { absent: true }; }
  if (!toc || toc.isSymbolicLink() || !toc.isFile()) return { absent: true };
  let expected, real;
  try {
    expected = path.join(fs.realpathSync(path.resolve(game)), "Interface", "AddOns", addon);
    real = fs.realpathSync(folder);
  } catch { return { refused: `the ${addon} folder could not be resolved` }; }
  if (!samepath(real, expected)) return { refused: `the ${addon} folder is outside the game folder` };
  return { folder: real, file: path.join(real, spec.file), temp: path.join(real, spec.temp) };
}
const planTarget = (game) => addonTarget(game, PLAN);
const pricesTarget = (game) => addonTarget(game, PRICES);

// Writes spec.file in its addon folder when needWrite(current text, or null without a file) says so; makeText() gives
// the whole new text. -> { written } | { unchanged } | { absent } | { refused: reason } | { failed: reason }. Never throws.
function writeAddonFile(game, spec, needWrite, makeText) {
  const target = addonTarget(game, spec);
  if (target.absent || target.refused) return target;
  const { file, temp } = target;
  let current = null;
  try {
    const st = lstat(file);
    if (st) {
      if (st.isSymbolicLink() || !st.isFile()) return { refused: `${spec.file} is not a plain file` };
      if (!samepath(fs.realpathSync(file), file)) return { refused: `${spec.file} resolves outside the ${spec.addon} folder` };
      current = fs.readFileSync(file, "utf8");
    }
  } catch (error) { return { failed: `${spec.file} could not be read (` + ((error && error.code) || "error") + ")" }; }
  if (!needWrite(current)) return { unchanged: true };
  try {
    const textOut = makeText();
    // A leftover from an interrupted write; unlinking a link removes the link, not what it points at.
    if (lstat(temp)) fs.unlinkSync(temp);
    // "wx": never opens an existing file or follows a link planted in between.
    fs.writeFileSync(temp, Buffer.from(textOut, "utf8"), { flag: "wx" });
    fs.renameSync(temp, file);
  } catch (error) {
    try { if (lstat(temp)) fs.unlinkSync(temp); } catch { /* left for the next attempt */ }
    return { failed: `${spec.file} could not be written (` + ((error && error.code) || "error") + ")" };
  }
  return { written: true };
}

// Plan.lua. Nothing to clear: no file, or a file without a plan. An unchanged plan is not written again.
function writePlan(game, plan, { version, now = Date.now } = {}) {
  const body = planBody(plan);
  return writeAddonFile(game, PLAN,
    (current) => (plan === null ? current !== null && bodyOf(current) !== bodyOf(body) : current === null || bodyOf(current) !== bodyOf(body)),
    () => planHeader(version, now()) + body);
}

// Prices.lua: prices null writes the empty form, only over a price list. alerts go in only with prices.
function writePrices(game, prices, alerts = [], { version } = {}) {
  const list = prices === null ? [] : alerts;
  return writeAddonFile(game, PRICES, (current) => pricesNeedWrite(current, prices, list), () => pricesLua(prices, list, { version }));
}

// ---------------------------------------------------------------------------------------------------------------------
// Asking the site
// ---------------------------------------------------------------------------------------------------------------------
const refusal = (error) => error && (error.status === 401 || error.status === 403 || error.status === 426 || error.resumable === true);

// fetchPlan(): resolves to the site's JSON answer or throws a transport error ({ status, retryAfter }).
// warn(message): called at most once per writer (session) and file when that file could not be written.
// onAlerts(alerts): called after each answer with a valid envelope, with its checked trade alerts (possibly none).
function createGoldPlanWriter(fetchPlan, {
  version, intervalMs = PLAN_INTERVAL_MS, cooldownMs = COOLDOWN_MS, now = Date.now, sleep = realSleep,
  setTimer = setInterval, clearTimer = clearInterval, log = () => {}, warn = () => {}, onAlerts = () => {},
} = {}) {
  let cooldownUntil = 0, refused = false, warned = false, warnedPrices = false, stopped = false, timer = null, active = null;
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
  const failPrices = (reason) => {
    log(`Item prices not written: ${reason}.`);
    if (!warnedPrices) { warnedPrices = true; warn("The item prices could not be written into KutzGold; the old prices were kept."); }
  };
  // One check: is KutzGold installed, ask the site, check the answer, write each file if changed, pass on the alerts.
  // -> { absent, unavailable, refused, failed, invalid, written, unchanged,   (Plan.lua and the request)
  //      prices: { absent, failed, invalid, written, unchanged }, alerts }   (Prices.lua; the checked alerts or null)
  async function once(game) {
    const out = {
      absent: false, unavailable: false, refused: refused, failed: null, invalid: null, written: false, unchanged: false,
      prices: { absent: false, failed: null, invalid: null, written: false, unchanged: false }, alerts: null,
    };
    if (refused || stopped) return out;
    if (cooldownUntil && now() < cooldownUntil) { out.unavailable = true; return out; }
    cooldownUntil = 0;
    // No request at all unless one of the two files can be written (KutzGold installed).
    const plan = planTarget(game), prices = pricesTarget(game);
    out.absent = !!plan.absent; out.prices.absent = !!prices.absent;
    if (plan.refused) { out.failed = plan.refused; fail(plan.refused); }
    if (prices.refused) { out.prices.failed = prices.refused; failPrices(prices.refused); }
    const planOk = !plan.absent && !plan.refused, pricesOk = !prices.absent && !prices.refused;
    if (!planOk && !pricesOk) return out;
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
    const extras = validateExtras(answer);
    if (!extras.ok) {
      out.invalid = out.prices.invalid = extras.reason;
      log(`Trade plan ignored: ${extras.reason}; the old files were kept.`);
      return out;
    }
    // Plan.lua and Prices.lua each on their own: a failure of one never stops the other.
    if (planOk) {
      const checked = validateAnswer(answer);
      if (!checked.ok) { out.invalid = checked.reason; log(`Trade plan ignored: ${checked.reason}; the old file was kept.`); }
      else {
        const result = writePlan(game, checked.plan, { version, now });
        if (result.absent) out.absent = true;
        else if (result.refused || result.failed) { out.failed = result.refused || result.failed; fail(out.failed); }
        else { out.written = !!result.written; out.unchanged = !!result.unchanged; }
      }
    }
    if (pricesOk) {
      if (extras.invalid) { out.prices.invalid = extras.invalid; log(`Item prices ignored: ${extras.invalid}; the old file was kept.`); }
      else {
        const result = writePrices(game, extras.prices, extras.alerts, { version });
        if (result.absent) out.prices.absent = true;
        else if (result.refused || result.failed) { out.prices.failed = result.refused || result.failed; failPrices(out.prices.failed); }
        else { out.prices.written = !!result.written; out.prices.unchanged = !!result.unchanged; }
      }
    }
    out.alerts = extras.alerts;
    try { onAlerts(extras.alerts); } catch { /* an announcement never fails the check */ }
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

// ---------------------------------------------------------------------------------------------------------------------
// Announcing trade alerts
// ---------------------------------------------------------------------------------------------------------------------
// Which alert keys were announced when, in memory only (no state file). The worker keeps one for its whole process, so
// a Pause and Start does not announce the same alert again; a restart of the Companion forgets it.
function createAlertMemory({ now = Date.now, repeatMs = ALERT_REPEAT_MS } = {}) {
  const last = new Map();
  return {
    // The alerts not announced in the last repeatMs, now marked as announced.
    fresh(alerts) {
      const t = now();
      for (const [k, at] of last) if (t - at >= repeatMs) last.delete(k);
      const out = [];
      for (const a of alerts) if (!last.has(a.k)) { last.set(a.k, t); out.push(a); }
      return out;
    },
    get size() { return last.size; },
  };
}
// At most max characters, cut after a whole word and ended with "…" when it was longer.
function cutWords(textIn, max) {
  const chars = [...textIn];
  if (chars.length <= max) return textIn;
  const head = chars.slice(0, max - 1).join("");
  const space = head.lastIndexOf(" ");
  return (space > 0 ? head.slice(0, space) : head).replace(/[\s·]+$/u, "") + "…";
}
// One notification for the alerts to announce -> { title, text, count } or null for none. One alert: its own title and
// text; several: "KutzGold: N trade alerts" and their titles joined with " · ", cut to 200 characters.
function alertNotice(alerts) {
  if (!Array.isArray(alerts) || alerts.length === 0) return null;
  if (alerts.length === 1) return { title: alerts[0].title, text: alerts[0].text, count: 1 };
  return {
    title: `KutzGold: ${alerts.length} trade alerts`,
    text: cutWords(alerts.map((a) => a.title).join(" · "), NOTICE_TEXT),
    count: alerts.length,
  };
}

module.exports = {
  createGoldPlanWriter, validatePlan, validateAnswer, planBody, planHeader, planLua, planTarget, writePlan, bodyOf, luaValue,
  validatePrices, validateAlerts, validateExtras, pricesBody, pricesHeader, pricesLua, pricesTarget, writePrices,
  createAlertMemory, alertNotice,
  PLAN_INTERVAL_MS, COOLDOWN_MS, MAX_ROWS, MAX_TEXT, MAX_PRICE_ROWS, MAX_ALERTS, STALE_AT_S, ALERT_REPEAT_MS,
};
