"use strict";
// Sends each account's KutzGold saved file (WTF/Account/<account>/SavedVariables/KutzGold.lua under the game folder)
// to cr0m's POST /api/wow/gold-ledger. Reads each file once per run, never executes it, and never writes under the
// game folder. Only trading data the site keeps is sent (meta, owned, ledger, balance, and of probe only fullAt,
// client.build and deposits); chars (GUIDs), seen, pending, lastError, the rest of probe and item links are left out.
//
// State file (no credentials, no paths or account names), beside the other upload state as <output>.gold-ledger-sent.json:
//   { "v": 1, "context": "<sha256 of site origin and username>",
//     "files": { "<16 hex of file path>": { "sent": "<sha256 of sent JSON>"|null, "rejected": { "<sha256>": "<reason>" } } } }
// An unchanged document is not sent again. Hashes are recorded only after a 2xx with { ok: true }.
//
// Answers:
//   - 2xx with { ok: true }: recorded as sent. Any other 2xx body records nothing and retries on the next run.
//   - 404 / 405: the feature is hidden for this person or the site is older. Not an error: nothing recorded, no message,
//     and do not ask again for 6 hours (so enabling the feature later takes effect without restarting the session).
//   - 400 / 413 / 422: this document will never be accepted. Record its hash as rejected so it is not sent again unchanged;
//     a changed file tries again.
//   - 401 / 403 / 426 (or resumable account refusal): one log line, nothing recorded, and the caller is told (refused)
//     to stop asking for the rest of this session. Never thrown: inventory/auction uploads report those themselves.
//   - 429: wait Retry-After (at most 60 s) and try again, up to 3 attempts (the endpoint allows 6 uploads a minute).
//   - Anything else (5xx, no connection, pause): one log line, nothing recorded; the next run tries again.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { parseSavedVariables } = require("./convert");

const STATE_VERSION = 1;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const COOLDOWN_MS = 6 * 60 * 60 * 1000;
const MAX_REJECTED = 32;
const sha256 = (text) => crypto.createHash("sha256").update(text, "utf8").digest("hex");
const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function normalizeOrigin(origin) {
  try { return new URL(String(origin || "")).origin; } catch { return String(origin || ""); }
}
// Binds remembered hashes to one site and one account. No API key goes into it.
function goldLedgerContext({ origin, username }) {
  return sha256(JSON.stringify([normalizeOrigin(origin), typeof username === "string" ? username : ""]));
}
// Avoids writing the game-folder path or WoW account folder name into the state file.
const fileKey = (file) => sha256(path.resolve(file)).slice(0, 16);

// -> [{ account, file }] for every WTF/Account/<account>/SavedVariables/KutzGold.lua under the game folder, sorted.
function findGoldLedgerFiles(game) {
  const root = path.join(String(game || ""), "WTF", "Account");
  let names;
  try { names = fs.readdirSync(root); } catch { return []; }
  return names.sort()
    .map((account) => ({ account, file: path.join(root, account, "SavedVariables", "KutzGold.lua") }))
    .filter((f) => { try { return fs.statSync(f.file).isFile(); } catch { return false; } });
}

// Reads a saved file once, read-only. Refuses files over 8 MB before parsing, and skips files changing mid-read.
function readOnce(file) {
  try {
    const before = fs.statSync(file);
    if (before.size > MAX_FILE_BYTES) return { reason: "the file is over 8 MB (" + before.size + " bytes)" };
    const bytes = fs.readFileSync(file);
    const after = fs.statSync(file);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || bytes.length !== after.size) return { reason: "the game was writing it" };
    return { text: bytes.toString("utf8") };
  } catch (error) {
    return { reason: "it could not be read (" + ((error && error.code) || "error") + ")" };
  }
}

// Lua table (Map) -> JSON value: keys 1..n (n >= 1) become an array; any other table (including empty) becomes an object.
// Using {} for empty tables satisfies both object checks (probe, meta) and array/map checks on the site.
function luaToJson(v) {
  if (!(v instanceof Map)) return typeof v === "number" && !Number.isFinite(v) ? null : v;
  const n = v.size;
  if (n === 0) return {};
  let isArray = true;
  for (let i = 1; i <= n; i++) {
    if (!v.has(i)) { isArray = false; break; }
  }
  if (isArray) {
    const arr = new Array(n);
    for (let i = 1; i <= n; i++) arr[i - 1] = luaToJson(v.get(i));
    return arr;
  }
  const out = {};
  for (const [k, x] of v) {
    const key = String(k);
    if (key === "__proto__") continue;
    out[key] = luaToJson(x);
  }
  return out;
}

// Parses KutzGold.lua without executing it and keeps only the trading fields the site stores.
function parseGoldLedger(text) {
  const clean = String(text || "").replace(/^\uFEFF/, "");
  let parsed;
  try { parsed = parseSavedVariables(clean); }
  catch { return { ok: false, reason: "it could not be parsed" }; }
  const db = parsed && parsed.KutzGoldDB;
  if (!(db instanceof Map)) return { ok: false, reason: "it has no KutzGoldDB table" };
  const meta = db.get("meta");
  if (!(meta instanceof Map) || meta.get("format") !== 1) return { ok: false, reason: "it has no KutzGoldDB format 1 metadata" };
  const doc = { meta: luaToJson(meta) };
  if (db.get("owned") instanceof Map) {
    const owned = luaToJson(db.get("owned"));
    if (owned && typeof owned === "object" && !Array.isArray(owned)) {
      for (const snap of Object.values(owned)) {
        if (snap && typeof snap === "object" && snap.rows && typeof snap.rows === "object") {
          const rows = Array.isArray(snap.rows) ? snap.rows : Object.values(snap.rows);
          for (const row of rows) if (row && typeof row === "object") delete row.link;
        }
      }
    }
    doc.owned = owned;
  }
  if (db.get("ledger") instanceof Map) {
    const ledger = luaToJson(db.get("ledger"));
    if (ledger && typeof ledger === "object") {
      const events = Array.isArray(ledger) ? ledger : Object.values(ledger);
      for (const ev of events) if (ev && typeof ev === "object") delete ev.link;
    }
    doc.ledger = ledger;
  }
  if (db.get("balance") instanceof Map) doc.balance = luaToJson(db.get("balance"));
  if (db.get("probe") instanceof Map) {
    const rawProbe = db.get("probe");
    const probe = {};
    const fullAt = rawProbe.get("fullAt");
    if (fullAt !== undefined && fullAt !== null) probe.fullAt = luaToJson(fullAt);
    const rawClient = rawProbe.get("client");
    if (rawClient instanceof Map && rawClient.get("build") instanceof Map) probe.client = { build: luaToJson(rawClient.get("build")) };
    const rawDeposits = rawProbe.get("deposits");
    if (rawDeposits instanceof Map) probe.deposits = luaToJson(rawDeposits);
    if (Object.keys(probe).length) doc.probe = probe;
  }
  return { ok: true, doc };
}

const refusal = (error) => error && (error.status === 401 || error.status === 403 || error.status === 426 || error.resumable === true);

function createGoldLedgerSender(stateFile, post, { context, minGapMs = 10500, cooldownMs = COOLDOWN_MS, now = Date.now, sleep = realSleep, log = () => {} } = {}) {
  if (typeof context !== "string" || !context) throw new Error("The gold ledger sender needs a context.");
  let lastSentAt = null;
  let cooldownUntil = 0;
  function read() {
    try {
      const raw = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      if (raw && raw.v === STATE_VERSION && raw.context === context && raw.files && typeof raw.files === "object" && !Array.isArray(raw.files)) return raw;
    } catch { /* missing or unreadable: send again */ }
    return { v: STATE_VERSION, context, files: {} };
  }
  function write(state) {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    const tmp = stateFile + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    try { fs.renameSync(tmp, stateFile); } catch (error) { try { fs.unlinkSync(tmp); } catch {} throw error; }
  }
  async function paced(doc) {
    for (let attempt = 1; ; attempt++) {
      const wait = lastSentAt === null ? 0 : lastSentAt + minGapMs - now();
      if (wait > 0) await sleep(wait);
      lastSentAt = now();
      try { return await post(doc); }
      catch (error) {
        if (error && error.status === 429 && attempt < 3) {
          await sleep(Math.min(60, Math.max(1, Number(error.retryAfter) || 10)) * 1000);
          continue;
        }
        throw error;
      }
    }
  }
  return {
    // game: the game client folder (the one holding WTF and Interface).
    // -> { files, sent, unchanged, skipped: [{ reason }], rejected: [{ reason }], unavailable, refused, failed }
    async send(game) {
      const out = { files: 0, sent: 0, unchanged: 0, skipped: [], rejected: [], unavailable: false, refused: false, failed: null };
      if (cooldownUntil && now() < cooldownUntil) return out;
      cooldownUntil = 0;
      const found = findGoldLedgerFiles(game);
      if (!found.length) return out;
      const state = read();
      let dirty = false;
      const save = () => { if (dirty) { try { write(state); } catch { /* not saved: tried again next run */ } dirty = false; } };
      for (const item of found) {
        const got = readOnce(item.file);
        const parsed = got.text !== undefined ? parseGoldLedger(got.text) : null;
        if (!parsed || !parsed.ok) {
          const reason = got.reason || parsed.reason;
          out.skipped.push({ reason });
          log(`KutzGold.lua not sent: ${reason}.`);
          continue;
        }
        out.files++;
        const key = fileKey(item.file);
        const known = state.files[key] && typeof state.files[key] === "object" && !Array.isArray(state.files[key]) ? state.files[key] : {};
        const entry = {
          sent: typeof known.sent === "string" ? known.sent : null,
          rejected: known.rejected && typeof known.rejected === "object" && !Array.isArray(known.rejected) ? known.rejected : {},
        };
        const docHash = sha256(JSON.stringify(parsed.doc));
        if (entry.sent === docHash) { out.unchanged++; continue; }
        if (Object.hasOwn(entry.rejected, docHash)) continue;
        try {
          const ack = await paced(parsed.doc);
          if (!(ack && ack.ok === true)) throw new Error("The site did not acknowledge the gold ledger.");
        } catch (error) {
          const status = error && error.status;
          if (status === 404 || status === 405) {
            cooldownUntil = now() + cooldownMs;
            out.unavailable = true;
            save(); return out;
          }
          if (status === 400 || status === 413 || status === 422) {
            const reason = `HTTP ${status}${error.detail ? ": " + error.detail : ""}`;
            const kept = Object.entries(entry.rejected).slice(-(MAX_REJECTED - 1));
            entry.rejected = Object.fromEntries([...kept, [docHash, reason]]);
            state.files[key] = entry; dirty = true;
            out.rejected.push({ reason });
            log(`KutzGold.lua was rejected (${reason}); a changed file will be tried again.`);
            save(); continue;
          }
          save();
          out.failed = (error && error.message) || "upload failed";
          if (refusal(error)) {                // never thrown: this endpoint's refusal must not stop the other uploads
            out.refused = true;
            log(`KutzGold.lua was refused (${out.failed}); nothing was recorded.`);
            return out;
          }
          log(`KutzGold.lua was not sent (${out.failed}); the next run tries again.`);
          return out;
        }
        entry.sent = docHash;
        state.files[key] = entry;
        out.sent++; dirty = true;
        save();
      }
      save();
      return out;
    },
  };
}

module.exports = {
  createGoldLedgerSender, goldLedgerContext, findGoldLedgerFiles, parseGoldLedger, luaToJson,
  STATE_VERSION, MAX_FILE_BYTES, COOLDOWN_MS,
};
