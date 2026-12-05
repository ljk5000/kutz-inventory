// Profession cooldowns (1.24.0): the real addon (every .toc file) in a fake client. The open profession window records
// learned recipes with a cooldown of an hour or more (and the tracked list's), only its own (GetAllRecipeIDs: it may
// answer for another profession's too), and is the only answer that may mark one ready, never a member of a shared
// group another member of which is on cooldown in the same read; someone else's (linked) window records nothing; a cast of a tracked spell reads its spell cooldown; the Salt
// Shaker's item cooldown after login and on BAG_UPDATE_COOLDOWN while carried; a spell or item answer of 0 changes
// nothing; impossible answers (more left than the whole cooldown) and secret values are dropped; a time read again
// within 5 minutes stays as saved; the full length only from a reading taken as the cooldown began (a cast, a use more
// than a minute after login), never rewritten; the cast event registered for the player alone where the client can,
// else the plain event; a client without the functions records nothing. Then the exporter and the schema.
"use strict";
const { run, script } = require("./fake_game");
const { convertSavedVariables } = require("./convert");
const { validateExport } = require("./validate_export");

let failed = false;
const fail = (m) => { console.log("FAIL " + m); failed = true; };

const API = `
RECIPES, LINKED = {}, false     -- the open window's recipes: id -> { learned, name, left, isDay, maxCharges }
FOREIGN = {}                    -- another profession's: answered by the calls below, not in GetAllRecipeIDs
local function R(id) return RECIPES[id] or FOREIGN[id] end
C_TradeSkillUI = {
  GetRecipeCooldown = function(id) local r = R(id); if r then return r.left, r.isDay, 0, r.maxCharges end end,
  GetRecipeInfo = function(id) local r = R(id); if r then return { recipeID = id, name = r.name, learned = r.learned } end end,
  GetAllRecipeIDs = function() local t = {}; for id in pairs(RECIPES) do t[#t + 1] = id end; table.sort(t); return t end,
  IsTradeSkillLinked = function() return LINKED end,
  IsTradeSkillGuild = function() return false end,
  IsNPCCrafting = function() return false end,
  IsTradeSkillReady = function() return true end,
  GetBaseProfessionInfo = function() return { professionName = "Alchemy" } end,
}
SPELLCD = {}                    -- id -> { start, duration } (GetTime() based)
C_Spell = {
  GetSpellCooldown = function(id) local s = SPELLCD[id] or { 0, 0 }; return { startTime = s[1], duration = s[2], isEnabled = true, modRate = 1 } end,
  GetSpellName = function(id) return "Spell " .. id end,
}
SHAKERS, SHAKERCD = 0, { 0, 0 }
GetItemCount = function(id, bank) if id == 15846 and bank then return SHAKERS end return 0 end
C_Container.GetItemCooldown = function(id) if id == 15846 then return SHAKERCD[1], SHAKERCD[2], 1 end end
C_Item = { GetItemNameByID = function(id) if id == 15846 then return "Salt Shaker" end end }
function find(list, key, id) for _, e in ipairs(list or {}) do if e[key] == id then return e end end end
`;

const main = script({ setup: API + `KutzInventoryDB = { chars = {} }`, test: `
-- login with a Salt Shaker in the bank, used an hour ago (72 h cooldown)
SHAKERS, SHAKERCD = 1, { GetTime() - 3600, 259200 }
login()
local c = KutzInventoryDB.chars["Tester-Realm"]
advance(7)
check(c.cooldowns == nil, "nothing before 8 s")
advance(1)
local shaker = c.cooldowns and find(c.cooldowns.list, "itemId", 15846)
check(shaker and shaker.readyAt == time() + 259200 - 3608 and shaker.profession == "Leatherworking"
      and shaker.name == "Salt Shaker", "the Salt Shaker: " .. dump(c.cooldowns))
check(shaker.duration == nil, "a reading after login gives no length (it may be the time left): " .. dump(shaker))
check(dump(unitsFor("UNIT_SPELLCAST_SUCCEEDED")) == dump({ "player" }), "casts registered for the player alone: " .. dump(unitsFor("UNIT_SPELLCAST_SUCCEEDED")))

-- someone else's window: nothing
RECIPES = {
  [17187] = { learned = true, name = "Transmute: Arcanite", left = 40 * 3600 },
  [17560] = { learned = true, name = "Transmute: Fire to Earth", left = 0 },
  [2000]  = { learned = true, name = "Minor Healing Potion", left = 0 },
  [3000]  = { learned = true, name = "Some Daily Craft", left = 7200 },
  [4000]  = { learned = true, name = "Short Craft", left = 600 },
  [5000]  = { learned = false, name = "Unlearned", left = 9999 },
  [18560] = { learned = false, name = "Mooncloth", left = 0 },
}
LINKED = true
emit("TRADE_SKILL_SHOW"); advance(3)
check(#c.cooldowns.list == 1, "a linked window records nothing")
emit("TRADE_SKILL_CLOSE")

-- your own window
LINKED = false
emit("TRADE_SKILL_SHOW"); advance(2)
local L = c.cooldowns.list
check(#L == 3, "arcanite, the daily craft, the shaker: " .. dump(L))
local arc = find(L, "spellId", 17187)
check(arc and arc.readyAt == time() + 40 * 3600 and arc.group == 310 and arc.profession == "Alchemy" and arc.name == "Transmute: Arcanite", "arcanite: " .. dump(arc))
local fte = find(L, "spellId", 17560)
check(fte == nil, "a group member said ready while arcanite (same group) is on cooldown in the same read: left as it was: " .. dump(fte))
check(find(L, "spellId", 3000) and find(L, "spellId", 3000).group == nil, "any learned recipe of an hour or more")
check(not find(L, "spellId", 2000) and not find(L, "spellId", 4000) and not find(L, "spellId", 5000) and not find(L, "spellId", 18560),
      "no untracked recipe without a long cooldown, nothing unlearned")
check(L[1].spellId == 3000 and L[3].itemId == 15846, "spells by id, then items")

-- the window again, 2 minutes later, readings drifting by under 5 minutes: nothing rewritten
advance(120)
RECIPES[17187].left = 40 * 3600 - 120 + 90
RECIPES[3000].left = 7200 - 120 - 200
local saved = c.cooldowns
emit("TRADE_SKILL_LIST_UPDATE"); advance(3)
emit("TRADE_SKILL_DATA_SOURCE_CHANGED"); advance(2)
check(c.cooldowns == saved, "jitter keeps the saved record")

-- craft fire to earth: the cast reads the spell cooldown (23 h) and the window again
RECIPES[17560].left = 23 * 3600
SPELLCD[17560] = { GetTime(), 23 * 3600 }
emit("UNIT_SPELLCAST_SUCCEEDED", "player", "Cast-1", 17560)
emit("UNIT_SPELLCAST_SUCCEEDED", "player", "Cast-2", 133)
emit("UNIT_SPELLCAST_SUCCEEDED", "party1", "Cast-3", 17187)
advance(2)
fte = find(c.cooldowns.list, "spellId", 17560)
check(fte.readyAt == time() - 2 + 23 * 3600 and fte.duration == 23 * 3600, "after the cast: " .. dump(fte))
check(not find(c.cooldowns.list, "spellId", 133), "an untracked cast records nothing")
emit("TRADE_SKILL_CLOSE")

-- answers of 0 from the spell and item calls change nothing (they may only not know)
saved = c.cooldowns
SPELLCD = {}; SHAKERCD = { 0, 0 }
emit("PLAYER_LOGIN"); advance(8)
emit("BAG_UPDATE_COOLDOWN"); advance(2)
check(c.cooldowns == saved, "a 0 answer is never ready")
-- an impossible answer (more left than the whole cooldown) and a short one are dropped
SPELLCD[17187] = { GetTime() + 99999, 3600 }
SPELLCD[3000] = { GetTime(), 600 }
SPELLCD[17560] = { -100, 172800 }
emit("PLAYER_LOGIN"); advance(8)
check(c.cooldowns == saved, "impossible, short and wrapped (start below 0) answers dropped")
SPELLCD[17560] = nil
-- a secret answer: nothing, no error
RECIPES[3000].left = SECRET
SPELLCD[17187] = { SECRET, 172800 }
emit("TRADE_SKILL_SHOW"); advance(2)
emit("PLAYER_LOGIN"); advance(8)
check(c.cooldowns == saved and not KutzInventoryDB.lastError, "secret answers save nothing")

-- the window says the daily craft is ready: its time goes
RECIPES[3000].left = 0
emit("TRADE_SKILL_LIST_UPDATE"); advance(3)
check(find(c.cooldowns.list, "spellId", 3000).readyAt == nil and c.cooldowns ~= saved, "the window's 0 for a saved recipe: ready")
-- a new recipe learned while the window is open is read too
RECIPES[17561] = { learned = true, name = "Transmute: Earth to Water", left = 5 * 3600 }
emit("NEW_RECIPE_LEARNED", 17561); advance(2)
check(find(c.cooldowns.list, "spellId", 17561), "a recipe learned with the window open")
emit("TRADE_SKILL_CLOSE")
-- the shaker without one carried: not read, kept as saved
SHAKERS = 0; SHAKERCD = { GetTime(), 259200 }
saved = c.cooldowns
emit("BAG_UPDATE_COOLDOWN"); advance(2)
check(c.cooldowns == saved, "a Salt Shaker not carried is not read")
check(not KutzInventoryDB.lastError, "no error")
keep()

-- a Tailoring cooldown seen from its own cast: its full length
SPELLCD[18560] = { GetTime(), 345600 }
emit("UNIT_SPELLCAST_SUCCEEDED", "player", "Cast-4", 18560); advance(2)
local moon = find(c.cooldowns.list, "spellId", 18560)
check(moon and moon.readyAt == time() - 2 + 345600 and moon.duration == 345600, "mooncloth from its cast: " .. dump(moon))
-- the Alchemy window answers "learned, no cooldown" for Mooncloth too: it is not this window's recipe, nothing changes
RECIPES[18560] = nil                            -- this Alchemy window has no Mooncloth (above: an unlearned one in it)
FOREIGN[18560] = { learned = true, name = "Mooncloth", left = 0 }
saved = c.cooldowns
emit("TRADE_SKILL_SHOW"); advance(2)
emit("TRADE_SKILL_LIST_UPDATE"); advance(3)
check(c.cooldowns == saved, "another profession's recipe is never read through this window: " .. dump(find(c.cooldowns.list, "spellId", 18560)))
emit("TRADE_SKILL_CLOSE")
-- a later reading with another length: the saved length is never rewritten
advance(400)
SPELLCD[18560] = { GetTime(), 300000 }
emit("UNIT_SPELLCAST_SUCCEEDED", "player", "Cast-5", 18560); advance(2)
moon = find(c.cooldowns.list, "spellId", 18560)
check(moon.duration == 345600 and moon.readyAt == time() - 2 + 300000, "length kept, time read: " .. dump(moon))
-- the Salt Shaker used more than a minute after login: its use gives the full length
SHAKERS, SHAKERCD = 1, { GetTime(), 259200 }
emit("BAG_UPDATE_COOLDOWN"); advance(2)
shaker = find(c.cooldowns.list, "itemId", 15846)
check(shaker.duration == 259200 and shaker.readyAt == time() - 2 + 259200, "a use gives the length: " .. dump(shaker))
check(not KutzInventoryDB.lastError, "no error")
` });

// a relog: the game gives a running cooldown as starting at login with the time left as its length; the Salt Shaker
// likewise, also on BAG_UPDATE_COOLDOWN in the first minute: times read, no length
const relog = script({ setup: API + `
KutzInventoryDB = { chars = { ["Tester-Realm"] = { name = "Tester", realm = "Realm", guid = "Player-1-0000000A", level = 60,
  cooldowns = { at = 1699990000, list = { { spellId = 17187, name = "Transmute: Arcanite", group = 310, readyAt = 1699999000 } } } } } }
SPELLCD[17187] = { GetTime(), 30 * 3600 }
SHAKERS, SHAKERCD = 1, { GetTime(), 200000 }`, test: `
login()
emit("BAG_UPDATE_COOLDOWN"); advance(8)
local c = KutzInventoryDB.chars["Tester-Realm"]
local arc, shaker = find(c.cooldowns.list, "spellId", 17187), find(c.cooldowns.list, "itemId", 15846)
check(arc.readyAt == 1700000000 + 30 * 3600 and arc.duration == nil, "a relog reading gives no length: " .. dump(arc))
check(shaker and shaker.readyAt == 1700000000 + 200000 and shaker.duration == nil, "nor the Salt Shaker's in the first minute: " .. dump(shaker))
` });

// a client without RegisterUnitEvent: the plain event, the handler checks the unit
const plain = script({ setup: API + `NO_UNIT_EVENTS = true
KutzInventoryDB = { chars = {} }`, test: `
login(); advance(10)
check(unitsFor("UNIT_SPELLCAST_SUCCEEDED") == nil, "no unit filter in this client")
SPELLCD[17560] = { GetTime(), 23 * 3600 }; SPELLCD[17187] = { GetTime(), 48 * 3600 }
emit("UNIT_SPELLCAST_SUCCEEDED", "player", "Cast-1", 17560)
emit("UNIT_SPELLCAST_SUCCEEDED", "party1", "Cast-2", 17187)
advance(2)
local c = KutzInventoryDB.chars["Tester-Realm"]
check(c.cooldowns and #c.cooldowns.list == 1 and c.cooldowns.list[1].spellId == 17560 and not KutzInventoryDB.lastError,
      "the player's cast read, another unit's not: " .. dump(c.cooldowns))
` });

const bare = script({ setup: `KutzInventoryDB = { chars = {} }`, test: `
login(); advance(10)
emit("TRADE_SKILL_SHOW"); emit("UNIT_SPELLCAST_SUCCEEDED", "player", "Cast-1", 17187); emit("BAG_UPDATE_COOLDOWN"); advance(10)
local c = KutzInventoryDB.chars["Tester-Realm"]
check(c.cooldowns == nil and c.updated.cooldowns == nil and not KutzInventoryDB.lastError, "no functions: nothing")
` });

const r = run([main, bare, plain, relog]);
if (!r.ok) failed = true;
else console.log("OK   cooldowns: own window only, long cooldowns and the tracked list, own recipes only, ready only from the window (never beside a busy group member), casts and the Salt Shaker read, lengths only from a cast or use and never rewritten, player-only cast events (or the plain event), 0 / impossible / short / secret answers change nothing, stable times; a client without the functions records nothing");

if (r.ok) {
  const doc = convertSavedVariables([r.out[0]]).inventory;
  const problems = validateExport(doc);
  if (problems.length) fail(`export does not match the 3.x schema:\n  ${problems.slice(0, 8).join("\n  ")}`);
  else {
    const me = doc.characters.find((c) => c.key === "Tester-Realm");
    const l = me && me.cooldowns && me.cooldowns.list;
    if (!l) fail("export: no cooldowns");
    else {
      const ids = l.map((e) => e.spellId || "i" + e.itemId).join(",");
      if (ids !== "3000,17187,17560,17561,i15846") fail("export order: " + ids);
      if ("readyAt" in l[0]) fail("a ready entry carries no readyAt");
      if (!Number.isInteger(l[1].readyAt) || l[1].group !== 310) fail("export: " + JSON.stringify(l[1]));
    }
    // the converter keeps each id once and drops entries that are neither or both
    const lua = `KutzInventoryDB = { chars = { ["A-R"] = { name = "A", realm = "R", cooldowns = { at = 1700000000, list = {
      { spellId = 5, readyAt = 1700000100 }, { spellId = 5, readyAt = 1700000200 }, { itemId = 9 }, { spellId = 1, itemId = 2 }, { name = "x" },
      { spellId = 2, readyAt = -4, name = "bad|cffff" } } } } } }`;
    const c = convertSavedVariables([lua]).inventory.characters[0].cooldowns;
    if (JSON.stringify(c) !== JSON.stringify({ at: 1700000000, list: [{ spellId: 2 }, { spellId: 5, readyAt: 1700000100 }, { itemId: 9 }] })) fail("converter clean-up: " + JSON.stringify(c));
  }
  if (!failed) console.log("OK   cooldowns export: valid 3.x, spells then items, ready entries without readyAt, each id once");
}
console.log(failed ? "" : "OK   cooldown checks passed");
process.exit(failed ? 1 : 0);
