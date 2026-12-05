// Saved instances (1.24.0): the real addon (every .toc file) in a fake client. RequestRaidInfo is asked 5 s after
// login and after a boss kill (once per wait); the list is read only on UPDATE_INSTANCE_INFO after this session asked,
// debounced; entries the game no longer locks, and locked ones whose reset has passed, are left out; a reset time read
// again within 5 minutes stays as saved; a read the client did not answer in full (no name, a reset over the limit, a
// secret value) saves nothing; bosses all or none, and an answer without them keeps the saved ones of the same lockout;
// an idle relog rewrites nothing; "saved to nothing" is an empty list; a client without the functions records nothing. Then the saved file through the exporter and the schema.
"use strict";
const { run, script } = require("./fake_game");
const { convertSavedVariables } = require("./convert");
const { validateExport } = require("./validate_export");

let failed = false;
const fail = (m) => { console.log("FAIL " + m); failed = true; };

const API = `
-- SAVED: { name, id, reset, difficulty, locked, extended, mostsig, isRaid, maxPlayers, diffName, numEncounters, progress, extendDisabled, map, bosses = { { name, killed } } }
SAVED, ASKED, READS = {}, 0, 0
RequestRaidInfo = function() ASKED = ASKED + 1 end
GetNumSavedInstances = function() READS = READS + 1; return #SAVED end
GetSavedInstanceInfo = function(i)
  local s = SAVED[i]
  if not s then return nil end
  return s.name, 12345, s.reset, s.difficulty, s.locked, false, 0, s.isRaid, 40, "Normal", s.numEncounters, s.progress, false, s.map
end
GetSavedInstanceEncounterInfo = function(i, j)
  local b = SAVED[i] and SAVED[i].bosses and SAVED[i].bosses[j]
  if b then return b.name, nil, b.killed, 0 end
end
function bosses(n, killed) local t = {}; for j = 1, n do t[j] = { name = "Boss " .. j, killed = j <= killed } end; return t end
`;

const main = script({ setup: API + `KutzInventoryDB = { chars = {} }`, test: `
login()
local c = KutzInventoryDB.chars["Tester-Realm"]
check(ASKED == 0, "not asked at once")
emit("UPDATE_INSTANCE_INFO")                    -- another addon's request, or the game's own, before ours: not read
advance(5)
check(ASKED == 1, "asked 5 s after login: " .. ASKED)
check(c.lockouts == nil and READS == 0, "nothing read before this session asked: " .. READS)

-- the answer: a raid with bosses, a dungeon, an expired entry
SAVED = {
  { name = "Molten Core", reset = 3 * 86400 + 100, difficulty = 9, locked = true, isRaid = true, numEncounters = 10, progress = 3, map = 409, bosses = bosses(10, 3) },
  { name = "Scholomance", reset = 20000, difficulty = 1, locked = true, isRaid = false, numEncounters = 6, progress = 6, map = 289 },
  { name = "Old Raid", reset = 0, difficulty = 9, locked = false, isRaid = true, numEncounters = 8, progress = 8, map = 249 },
}
emit("UPDATE_INSTANCE_INFO"); emit("UPDATE_INSTANCE_INFO"); emit("UPDATE_INSTANCE_INFO")
check(c.lockouts == nil, "debounced: not yet")
advance(1)
check(READS == 1, "one read for three events: " .. READS)
local l = c.lockouts
check(l and l.at == 1700000006 and #l.list == 2, "two locked entries: " .. dump(l))
local mc = l.list[1]
check(mc.name == "Molten Core" and mc.map == 409 and mc.difficulty == 9 and mc.raid == true and mc.killed == 3 and mc.total == 10, "raid: " .. dump(mc))
check(mc.resetAt == 1700000006 + 3 * 86400 + 100, "resetAt is read time + seconds left: " .. tostring(mc.resetAt))
check(#mc.bosses == 10 and mc.bosses[3].killed == true and mc.bosses[4].killed == false and mc.bosses[1].name == "Boss 1", "bosses")
check(l.list[2].raid == false and l.list[2].bosses == nil, "dungeon without boss answers: no bosses")
check(c.updated.lockouts == 1700000006, "updated.lockouts")

-- read again 2 minutes later: the reset time drifted by 30 s; nothing is rewritten
advance(120)
SAVED[1].reset = SAVED[1].reset - 120 + 30
SAVED[2].reset = SAVED[2].reset - 120 - 40
local saved = c.lockouts
emit("UPDATE_INSTANCE_INFO"); advance(1)
check(c.lockouts == saved and c.lockouts.list[1].resetAt == mc.resetAt, "jitter within 5 minutes keeps the saved record")

-- a boss kill: asked again; one more boss down changes the record, the reset time stays
emit("ENCOUNTER_END", 663, "Lucifron", 9, 40, 0)
advance(10)
check(ASKED == 1, "a wipe does not ask")
emit("ENCOUNTER_END", 663, "Lucifron", 9, 40, 1); emit("ENCOUNTER_END", 664, "Magmadar", 9, 40, 1)
advance(5)
check(ASKED == 2, "asked once after kills: " .. ASKED)
SAVED[1].progress = 4; SAVED[1].bosses = bosses(10, 4)
emit("UPDATE_INSTANCE_INFO"); advance(1)
check(c.lockouts ~= saved and c.lockouts.list[1].killed == 4 and c.lockouts.list[1].resetAt == mc.resetAt, "a kill changes the record: " .. dump(c.lockouts.list[1]))

-- a new week: the reset moved by days, so it is a new reset time
SAVED[1].reset = 7 * 86400; SAVED[1].progress = 0; SAVED[1].bosses = bosses(10, 0)
emit("UPDATE_INSTANCE_INFO"); advance(1)
check(c.lockouts.list[1].resetAt == time() + 7 * 86400, "a new lockout gets its own reset time")

-- incomplete answers save nothing
saved = c.lockouts
local good = SAVED[2]
SAVED[2] = { name = nil, reset = 100, difficulty = 1, locked = true, isRaid = false }
emit("UPDATE_INSTANCE_INFO"); advance(1)
check(c.lockouts == saved, "an entry without a name saves nothing")
SAVED[2] = { name = "Stratholme", reset = 999999999, difficulty = 1, locked = true, isRaid = false }
emit("UPDATE_INSTANCE_INFO"); advance(1)
check(c.lockouts == saved, "a locked entry with a reset over the limit saves nothing")
-- a locked entry whose reset has passed (0 or below): left out, the rest read
SAVED[2] = { name = "Stratholme", reset = -5, difficulty = 1, locked = true, isRaid = false }
SAVED[3] = { name = "Scholomance", reset = 0, difficulty = 1, locked = true, isRaid = false }
emit("UPDATE_INSTANCE_INFO"); advance(1)
check(c.lockouts ~= saved and #c.lockouts.list == 1 and c.lockouts.list[1].name == "Molten Core", "expired entries left out: " .. dump(c.lockouts))
SAVED[3] = nil
saved = c.lockouts
SAVED[2] = { name = "Stratholme", reset = SECRET, difficulty = 1, locked = true, isRaid = false }
emit("UPDATE_INSTANCE_INFO"); advance(1)
check(c.lockouts == saved, "a secret reset saves nothing")
SAVED[2] = { name = "Stratholme", reset = 100, difficulty = 1, locked = true, isRaid = SECRET }
emit("UPDATE_INSTANCE_INFO"); advance(1)
check(c.lockouts == saved and not KutzInventoryDB.lastError, "a secret raid flag saves nothing, no error")
SAVED[2] = good
emit("UPDATE_INSTANCE_INFO"); advance(1)
-- the boss list not answered this time (the first answer after a restart): the saved one of the same lockout stays
saved = c.lockouts
local named = SAVED[1].bosses
SAVED[1].bosses = nil
emit("UPDATE_INSTANCE_INFO"); advance(1)
check(c.lockouts == saved and #c.lockouts.list[1].bosses == 10, "a missing boss list keeps the saved one: " .. dump(c.lockouts.list[1]))
-- one boss without an answer, with another boss down: the entry is kept, without bosses
SAVED[1].bosses = named; SAVED[1].progress = 1; SAVED[1].bosses = bosses(10, 1)
SAVED[1].bosses[5] = { name = SECRET, killed = false }
emit("UPDATE_INSTANCE_INFO"); advance(1)
check(c.lockouts.list[1].bosses == nil and c.lockouts.list[1].total == 10 and c.lockouts.list[1].killed == 1, "bosses all or none: " .. dump(c.lockouts.list[1]))

-- saved to nothing: an empty list, read
SAVED = {}
emit("UPDATE_INSTANCE_INFO"); advance(1)
check(c.lockouts and #c.lockouts.list == 0, "saved to nothing: an empty list")
keep()

-- 35 lockouts: 30 kept
for i = 1, 35 do SAVED[i] = { name = "Dungeon " .. i, reset = 3600 * i, difficulty = 1, locked = true, isRaid = false, numEncounters = 2, progress = 1 } end
emit("UPDATE_INSTANCE_INFO"); advance(1)
check(#c.lockouts.list == 30, "at most 30")
check(not KutzInventoryDB.lastError, "no error")
keep()
` });

// an idle relog: the same lockout answered again, its reset drifted, the bosses not named yet: nothing rewritten
const relog = script({ setup: API + `
local named = {}
for j = 1, 10 do named[j] = { name = "Boss " .. j, killed = j <= 3 } end
KutzInventoryDB = { chars = { ["Tester-Realm"] = { name = "Tester", realm = "Realm", guid = "Player-1-0000000A", level = 60, lastSeen = 1699990000,
  updated = { lockouts = 1699990000 },
  lockouts = { at = 1699990000, list = { { name = "Molten Core", map = 409, difficulty = 9, raid = true, killed = 3, total = 10,
    resetAt = 1700000000 + 3 * 86400, bosses = named } } } } } }`, test: `
login()
local c = KutzInventoryDB.chars["Tester-Realm"]
local before = c.lockouts
SAVED = { { name = "Molten Core", reset = 3 * 86400 - 5 + 40, difficulty = 9, locked = true, isRaid = true, numEncounters = 10, progress = 3, map = 409 } }
advance(5); emit("UPDATE_INSTANCE_INFO"); advance(1)
check(READS == 1 and c.lockouts == before and c.updated.lockouts == 1699990000, "an idle relog rewrites nothing: " .. dump(c.lockouts))
` });

const bare = script({ setup: `KutzInventoryDB = { chars = {} }`, test: `
login(); advance(10)
emit("UPDATE_INSTANCE_INFO"); emit("ENCOUNTER_END", 1, "x", 1, 5, 1); advance(10)
local c = KutzInventoryDB.chars["Tester-Realm"]
check(c.lockouts == nil and c.updated.lockouts == nil and not KutzInventoryDB.lastError, "no functions: nothing")
` });

const r = run([main, bare, relog]);
if (!r.ok) failed = true;
else console.log("OK   lockouts: asked after login and kills, read on the game's answer only, debounced, unlocked entries left out, stable reset time, incomplete answers save nothing, expired entries left out, bosses all or none (kept from the saved lockout when not answered), an idle relog rewrites nothing, empty and over-30 lists; a client without the functions records nothing");

if (r.ok) {
  for (const [n, text] of r.out.entries()) {
    const doc = convertSavedVariables([text]).inventory;
    const problems = validateExport(doc);
    if (problems.length) { fail(`export ${n + 1} does not match the 3.x schema:\n  ${problems.slice(0, 8).join("\n  ")}`); continue; }
    const me = doc.characters.find((c) => c.key === "Tester-Realm");
    if (!me || !me.lockouts) { fail(`export ${n + 1}: no lockouts`); continue; }
    if (n === 0 && me.lockouts.list.length !== 0) fail("export 1: saved to nothing is an empty list");
    if (n === 1) {
      if (me.lockouts.list.length !== 30) fail("export 2: 30 lockouts");
      const e = me.lockouts.list[0];
      if (!Number.isInteger(e.resetAt) || e.raid !== false || e.killed !== 1 || e.total !== 2) fail("export 2: " + JSON.stringify(e));
    }
    const v2 = convertSavedVariables([text], { format: 2 }).inventory;
    if (v2.characters.some((c) => "lockouts" in c || "mail" in c || "cooldowns" in c || "firstSeen" in c)) fail("format 2 carries a 3.17.0 field");
  }
  if (!failed) console.log("OK   lockouts export: valid 3.x, empty list kept, Unix times; format 2 carries none of the 3.17.0 fields");
}
console.log(failed ? "" : "OK   lockout checks passed");
process.exit(failed ? 1 : 0);
