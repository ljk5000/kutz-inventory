// What KutzInventory's event handlers cost: wall time and allocations for the bursts a busy session sends.
//
//   node tools/bench_events.js [--json <file>] [--only <name>]
//
// Each scenario runs in its own fake game (tools/fake_game.js: every file KutzInventory.toc lists, one ns, frames that
// get the events they registered, RegisterUnitEvent's unit filter honoured). fengari is a Lua in JavaScript, many times
// slower than the game: compare runs of this script with each other, not with the game's frame budget.
//
// Counted per scenario:
//   tables    every table Lua made (fengari's luaH_new), the addon's and the fake client's
//   closures  every Lua function value made (fengari's LClosure)
//   strings   strings returned by string.format/sub/match/gsub/lower/upper/rep/char, table.concat and tostring
//             (a .. b concatenation is not counted)
//   Try       calls of the files' own Try(fn, ...) wrapper (pcall per call)
//   spellName calls of C_Spell.GetSpellName / GetSpellInfo
//
// Scenarios:
//   login        ADDON_LOADED + PLAYER_LOGIN + PLAYER_ENTERING_WORLD in one frame, with a saved file of 5,000 events,
//                3,000 NPCs and 10,000 AH items (bench_memory.js's made-up account); then the next 30 s of timers
//   health       10,000 UNIT_HEALTH ticks of living creatures (nameplates, target, targettarget, focustarget)
//   casts        5,000 UNIT_SPELLCAST_START / _SUCCEEDED from 40 raid members, one in ten the player's own (no hunter)
//   loot         2,000 CHAT_MSG_LOOT lines in a 40-man raid that is tracked with /kinv raid
//   npcs         500 UPDATE_MOUSEOVER_UNIT on different creatures and 100 CHAT_MSG_MONSTER_YELL lines in a 40-man raid
//   ah           a whole-AH read (/kinv ah all) of 50,000 listings: the worst single frame and how many frames it took
//   mail         a 50-mail inbox read, then read again (MAIL_INBOX_UPDATE) with nothing changed
"use strict";
const fs = require("fs");
const { lua, lauxlib, lualib, to_luastring, to_jsstring } = require("fengari");
const ltable = require("fengari/src/ltable.js");
const lobject = require("fengari/src/lobject.js");
const { prelude, addonChunk } = require("./fake_game");
const { makeFixture, writeSavedVariables, NOW } = require("./bench_memory");

// allocation counters inside fengari: every Lua table and every Lua closure goes through these
const C = { tables: 0, closures: 0 };
const newTable = ltable.luaH_new;
ltable.luaH_new = function (L) { C.tables++; return newTable(L); };
const LClosure = lobject.LClosure;
lobject.LClosure = class extends LClosure { constructor(L, n) { super(L, n); C.closures++; } };

// counts each file's Try calls (the line after its header)
const countTry = (file, src) => src.replace(/(local function Try\(fn, \.\.\.\)[^\n]*\n)/, "$1    BENCH.try = BENCH.try + 1\n");

const SETUP = `
BENCH = { strings = 0, try = 0, spell = 0 }
do
  local function S(...)
    for i = 1, select("#", ...) do if type((select(i, ...))) == "string" then BENCH.strings = BENCH.strings + 1 end end
    return ...
  end
  for _, name in ipairs({ "format", "sub", "match", "gsub", "lower", "upper", "rep", "char" }) do
    local f = string[name]
    string[name] = function(...) return S(f(...)) end
  end
  local concat = table.concat
  table.concat = function(...) return S(concat(...)) end
  local ts = tostring
  tostring = function(v) if type(v) ~= "string" then BENCH.strings = BENCH.strings + 1 end return ts(v) end
end
local base = ${NOW} - 1700000000
time = function() return 1700000000 + base + math.floor(now) end
debugprofilestop = function() return os.clock() * 1000 end
SPELLS = { [2366] = "Herb Gathering", [2575] = "Mining", [8613] = "Skinning", [13262] = "Disenchant", [1515] = "Tame Beast",
           [883] = "Call Pet", [982] = "Revive Pet" }
C_Spell = { GetSpellName = function(id) BENCH.spell = BENCH.spell + 1; return SPELLS[id] or ("Spell " .. id) end }
GetSpellInfo = function(id) BENCH.spell = BENCH.spell + 1; return SPELLS[id] or ("Spell " .. id) end
-- frames with OnUpdate, Show and Hide (the fake client's frames ignore both): FRAME(elapsed) runs one game frame
SHOWN = {}
do
  local create = CreateFrame
  CreateFrame = function(...)
    local f = create(...)
    f.Show = function(self) SHOWN[self] = true end
    f.Hide = function(self) SHOWN[self] = nil end
    f.IsShown = function(self) return SHOWN[self] == true end
    SHOWN[f] = true
    return f
  end
end
function FRAME(elapsed)
  advance(elapsed)
  for f in pairs(SHOWN) do if f.scripts.OnUpdate then f.scripts.OnUpdate(f, elapsed) end end
end
NS = {}
`;

// a 40-man raid in an instance, creatures with GUIDs, the player in it
const RAID = `
IsInRaid = function() return true end
IsInGroup = function() return true end
IsInInstance = function() return true, "raid" end
GetNumGroupMembers = function() return 40 end
GetInstanceInfo = function() return "Molten Core", "raid", 9, "40 Player", 40, 0, false, 409 end
local unitName, unitGuid = UnitName, UnitGUID
UnitName = function(u)
  local n = type(u) == "string" and u:match("^raid(%d+)$")
  if n then return "Raider" .. n, nil end
  local c = CREATURES and CREATURES[u]
  if c then return c.name end
  return unitName(u)
end
UnitGUID = function(u)
  local n = type(u) == "string" and u:match("^raid(%d+)$")
  if n then return "Player-1-000100" .. string.format("%02d", tonumber(n)) end
  local c = CREATURES and CREATURES[u]
  if c then return c.guid end
  return unitGuid(u)
end
CREATURES = {}
UnitIsDead = function(u) local c = CREATURES[u]; return c and c.dead or false end
UnitIsPlayer = function(u) return type(u) == "string" and (u == "player" or u:match("^raid%d+$") ~= nil) end
UnitPlayerControlled = function(u) return UnitIsPlayer(u) end
UnitIsTapDenied = function() return false end
UnitLevel = function(u) if u == "player" then return PLAYER.level end local c = CREATURES[u]; return c and c.level or 60 end
UnitClassification = function() return "normal" end
UnitCreatureType = function() return "Beast", 1 end
UnitCreatureFamily = function() return "Wolf", 1 end
UnitReaction = function() return 2 end
UnitHealthMax = function() return 5000 end
UnitPowerMax = function() return 0 end
UnitPowerType = function() return 0, "MANA" end
UnitAffectingCombat = function() return true end
C_Map = { GetBestMapForUnit = function() return 232 end, GetPlayerMapPosition = function() return nil end }
GetBuildInfo = function() return "1.60.1", "70888", "Nov 1 2026", 16001 end
function creature(unit, id, k, dead) CREATURES[unit] = { guid = string.format("Creature-0-4170-409-1234-%d-%010X", id, k), name = "Creature " .. id, level = 60, dead = dead } end
`;

function luaRun(L, code, name) {
  if (lauxlib.luaL_loadbuffer(L, to_luastring(code), null, to_luastring(name)) !== 0 || lua.lua_pcall(L, 0, 1, 0) !== 0) {
    const msg = to_jsstring(lua.lua_tostring(L, -1));
    lua.lua_pop(L, 1);
    throw new Error(name + ": " + msg);
  }
  const v = lua.lua_isstring(L, -1) ? to_jsstring(lua.lua_tostring(L, -1)) : null;
  lua.lua_pop(L, 1);
  return v;
}

let lightSave = null, heavySave = null;
const light = () => lightSave || (lightSave = writeSavedVariables(makeFixture({ alts: 3, ahItems: 300, events: 300, npcs: 300, itemFacts: 50 })));
const heavy = () => heavySave || (heavySave = writeSavedVariables(makeFixture()));

// a fake game with the addon and a saved file; setup runs before the addon loads
function game({ save, setup = "", login = true }) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  luaRun(L, prelude() + SETUP + setup, "=setup");
  luaRun(L, addonChunk(countTry), "=addon");
  if (save) luaRun(L, save, "=SavedVariables");
  if (login) luaRun(L, `login(); advance(30)`, "=login");
  return L;
}

// runs code once and measures it: wall ms and what it allocated
function timed(L, code, name) {
  luaRun(L, `BENCH.strings, BENCH.try, BENCH.spell = 0, 0, 0`, "=reset");
  const t0 = C.tables, c0 = C.closures;
  const start = process.hrtime.bigint();
  luaRun(L, code, name);
  const wall = Number(process.hrtime.bigint() - start) / 1e6;
  const tables = C.tables - t0, closures = C.closures - c0;
  const [strings, tries, spell] = luaRun(L, `return BENCH.strings .. "," .. BENCH.try .. "," .. BENCH.spell`, "=read").split(",").map(Number);
  const err = luaRun(L, `local d, o = KutzInventoryDB, KutzInventoryObsDB
    return (type(d) == "table" and d.lastError) or (type(o) == "table" and o.lastError) or nil`, "=err");
  return { wall, tables, closures, strings, try: tries, spellName: spell, lastError: err };
}

const SCENARIOS = {
  login() {
    const L = game({ save: heavy(), login: false });
    const burst = timed(L, `emit("ADDON_LOADED", "KutzInventory"); emit("PLAYER_LOGIN"); emit("PLAYER_ENTERING_WORLD")`, "=login");
    const later = timed(L, `advance(30)`, "=timers");
    return [["login burst (ADDON_LOADED + PLAYER_LOGIN + PLAYER_ENTERING_WORLD, 5,000 events, 3,000 NPCs, 10,000 AH items)", burst],
            ["  the next 30 s of timers after it", later]];
  },
  health() {
    const L = game({ save: light(), setup: RAID });
    luaRun(L, `for i = 1, 20 do creature("nameplate" .. i, 3000 + i, i, false) end
               creature("target", 3001, 1, false); creature("targettarget", 3002, 2, false); creature("focustarget", 3003, 3, false)
               UNITS = { "target", "targettarget", "focustarget" }
               for i = 1, 20 do UNITS[#UNITS + 1] = "nameplate" .. i end`, "=setup");
    return [["10,000 UNIT_HEALTH of living creatures", timed(L, `for i = 1, 10000 do emit("UNIT_HEALTH", UNITS[i % #UNITS + 1]) end`, "=health")]];
  },
  casts() {
    const L = game({ save: light(), setup: RAID });
    return [["5,000 raid UNIT_SPELLCAST_START / _SUCCEEDED, 1 in 10 the player's (no hunter)", timed(L, `for i = 1, 5000 do
      local unit = (i % 10 < 2) and "player" or "raid" .. (i % 40 + 1)
      emit(i % 2 == 0 and "UNIT_SPELLCAST_SUCCEEDED" or "UNIT_SPELLCAST_START", unit, "Cast-3-1-1-1-" .. i, 10000 + i % 300)
    end`, "=casts")]];
  },
  loot() {
    const L = game({ save: light(), setup: RAID });
    luaRun(L, `KutzInventoryDB.raids = { ABC234 = { string = "KR1.ABC234.409.0.ABCDEFGHJKMN", instanceId = 409, start = time(), events = {} } }
               emit("GROUP_ROSTER_UPDATE")`, "=raid");
    return [["2,000 CHAT_MSG_LOOT in a tracked 40-man raid", timed(L, `for i = 1, 2000 do
      local id = 16800 + i % 50
      local link = "|cffa335ee|Hitem:" .. id .. "::::::::60:::::|h[Epic " .. id .. "]|h|r"
      local text
      if i % 4 == 0 then text = "You receive loot: " .. link .. "."
      elseif i % 4 == 1 then text = "You create: " .. link .. "x2."
      else text = "Raider" .. (i % 39 + 2) .. " receives loot: " .. link .. "." end
      emit("CHAT_MSG_LOOT", text, "Raider" .. (i % 39 + 2))
    end`, "=loot")]];
  },
  npcs() {
    const L = game({ save: light(), setup: RAID });
    const mouse = timed(L, `for i = 1, 500 do creature("mouseover", 5000 + i, 100 + i, false); emit("UPDATE_MOUSEOVER_UNIT"); advance(0.05) end`, "=mouseover");
    const yell = timed(L, `creature("target", 11502, 7, false)
      for i = 1, 100 do
        emit("CHAT_MSG_MONSTER_YELL", "Too soon! You have awakened me too soon, Executus! What is the meaning of this intrusion? " .. i,
             "Ragnaros", "", "", "", "", 0, 0, "", 0, 0, CREATURES.target.guid)
      end`, "=yell");
    return [["500 UPDATE_MOUSEOVER_UNIT, different creatures, in a 40-man raid", mouse],
            ["100 CHAT_MSG_MONSTER_YELL in a 40-man raid", yell]];
  },
  ah() {
    const L = game({ save: light(), setup: `
      local N = 50000
      UnitFactionGroup = function(u) return "Alliance" end
      C_AuctionHouse = {
        SendSearchQuery = function() end, MakeItemKey = function(id) return { itemID = id } end,
        ReplicateItems = function() end, GetNumReplicateItems = function() return N end,
        GetReplicateItemInfo = function(i)
          local id = 2000 + (i * 7919) % 12000
          local count = (i % 5 == 0) and 20 or 1
          return "Item " .. id, nil, count, 1, true, 1, nil, 0, 0, (1000 + (i * 31) % 90000) * count, 0, false, nil, 0, nil, false, id
        end,
        GetReplicateItemLink = function(i) local id = 2000 + (i * 7919) % 12000; return "|cff0070dd|Hitem:" .. id .. "::::::" .. (i % 3) .. ":::|h[Item]|h|r" end,
      }
      C_Item = { GetItemInfoInstant = function(id) return id, "Type", "Sub", (id % 3 == 0) and "INVTYPE_CHEST" or "", 0, id % 5 == 0 and 2 or 7, 1 end,
                 GetItemNameByID = function(id) return "Item " .. id end, RequestLoadItemDataByID = function() end, GetItemInfo = function() end }
    ` });
    luaRun(L, `emit("AUCTION_HOUSE_SHOW"); kinv("ah all"); emit("REPLICATE_ITEM_LIST_UPDATE"); FRAME(1.5)`, "=start");
    // frames until the read is done: the runner hides itself when it finishes
    luaRun(L, `BENCH.strings, BENCH.try, BENCH.spell = 0, 0, 0`, "=reset");
    const t0 = C.tables, c0 = C.closures;
    let worst = 0, total = 0, frames = 0;
    for (; frames < 20000; frames++) {
      const start = process.hrtime.bigint();
      luaRun(L, `FRAME(0.016)`, "=frame");
      const t = Number(process.hrtime.bigint() - start) / 1e6;
      worst = Math.max(worst, t); total += t;
      if (luaRun(L, `for _, line in ipairs(printed) do if line:find("AH scan", 1, true) then return "done" end end`, "=done") === "done") { frames++; break; }
    }
    const [strings, tries, spell] = luaRun(L, `return BENCH.strings .. "," .. BENCH.try .. "," .. BENCH.spell`, "=read").split(",").map(Number);
    const saved = Number(luaRun(L, `local n = 0 for _, h in pairs(KutzInventoryDB.prices.ah) do for _ in pairs(h) do n = n + 1 end end return tostring(n)`, "=n"));
    return [[`whole-AH read of 50,000 listings: ${frames} frames, worst frame ${worst.toFixed(1)} ms, ${saved} items saved`,
      { wall: total, worstFrame: worst, frames, tables: C.tables - t0, closures: C.closures - c0, strings, try: tries, spellName: spell }]];
  },
  mail() {
    const L = game({ save: light(), setup: `
      GetInboxNumItems = function() return 50, 50 end
      GetInboxHeaderInfo = function(i) return nil, nil, (i % 3 == 0) and "Benchaltb" or "Stranger", "Subject", i * 100, 0, 29 - i * 0.3, (i % 4) end
      GetInboxItem = function(i, j) if j <= i % 4 then return "Item", 2000 + i * 10 + j, 134000, j, 2 end end
      GetInboxItemLink = function(i, j) if j <= i % 4 then return "|cff1eff00|Hitem:" .. (2000 + i * 10 + j) .. "::::|h[Item]|h|r" end end
      GetInboxInvoiceInfo = function(i) if i % 5 == 0 then return "seller" end end
      InboxItemCanDelete = function() return true end
    ` });
    const first = timed(L, `emit("MAIL_SHOW"); emit("MAIL_INBOX_UPDATE"); advance(1.5)`, "=mail");
    const again = timed(L, `emit("MAIL_INBOX_UPDATE"); advance(1.5)`, "=mail2");
    return [["50-mail inbox read", first], ["  read again, nothing changed", again]];
  },
};

function main() {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  const only = opt("--only");
  const rows = [];
  for (const [name, fn] of Object.entries(SCENARIOS)) {
    if (only && only !== name) continue;
    try {
      for (const [label, r] of fn()) rows.push({ scenario: name, label, ...r });
    } catch (e) {
      rows.push({ scenario: name, label: name + " failed", error: e.message });
    }
  }
  console.log("wall ms (fengari)  tables  closures  strings     Try  spellName   scenario");
  for (const r of rows) {
    if (r.error) { console.log("FAILED " + r.label + ": " + r.error); continue; }
    console.log(`${r.wall.toFixed(1).padStart(17)} ${String(r.tables).padStart(7)} ${String(r.closures).padStart(9)} ${String(r.strings).padStart(8)} `
      + `${String(r.try).padStart(7)} ${String(r.spellName).padStart(10)}   ${r.label}${r.lastError ? "   (lastError: " + r.lastError + ")" : ""}`);
  }
  if (opt("--json")) fs.writeFileSync(opt("--json"), JSON.stringify(rows, null, 2));
}

if (require.main === module) main();
module.exports = { SCENARIOS };
