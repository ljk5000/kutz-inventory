// /kinv forget and firstSeen (1.24.0): the real addon (every .toc file) in a fake client.
// forget: lists, explains before doing, needs "confirm", refuses the character you are playing, sets the record aside
// in KutzInventoryDB.forgotten (never deletes), undo brings it back (not over a record that has its key again), and the
// three traps: the key stays taken (a new character of the same name gets another key), the shared recipe records its
// lists name are kept (Saved.Sweep), and logging in on its GUID brings it back, unless a live record already has that
// GUID (that one is the character's; the set-aside one stays aside). "confirm" takes the key typed out, never a number. The exporter leaves set-aside records
// out. firstSeen: set on a new record only, never backfilled or moved; the export keeps the earliest of two files.
"use strict";
const { run, script } = require("./fake_game");
const { convertSavedVariables } = require("./convert");
const { validateExport } = require("./validate_export");

let failed = false;
const fail = (m) => { console.log("FAIL " + m); failed = true; };

const DB = `KutzInventoryDB = { chars = {
  ["Tester-Realm"] = { name = "Tester", realm = "Realm", guid = "Player-1-0000000A", level = 60, class = "Warrior", lastSeen = 1690000000 },
  ["Gone-Realm"] = { name = "Gone", realm = "Realm", guid = "Player-1-0000000D", level = 20, class = "Mage", lastSeen = 1600000000,
                     recipes = { Alchemy = { unlearnedIds = { 111 } } } },
  ["Other-Realm"] = { name = "Other", realm = "Realm", guid = "Player-1-0000000E", level = 40, class = "Priest", lastSeen = 1695000000 },
}, recipeBook = { [111] = { recipeID = 111, name = "Shared Recipe" }, [222] = { recipeID = 222, name = "Unused" } } }`;
const said = `function said(pat) for i = #printed, 1, -1 do if printed[i]:find(pat) then return true end end return false end
function clear() for i = #printed, 1, -1 do printed[i] = nil end end`;

const main = script({ setup: DB + "\n" + said, test: `
login()
local db = KutzInventoryDB
check(db.chars["Tester-Realm"].firstSeen == nil, "an existing record is never backfilled with firstSeen")
clear(); kinv("forget")
check(said("1%. Gone%-Realm") and said("2%. Other%-Realm") and said("3%. Tester%-Realm.*%(you%)"), "the list: " .. table.concat(printed, " / "))
clear(); kinv("forget Tester-Realm confirm")
check(db.chars["Tester-Realm"] and not db.forgotten and said("character you are playing"), "the logged-in character is refused")
clear(); kinv("forget 1")
check(db.chars["Gone-Realm"] and not db.forgotten and said("Gone%-Realm confirm"), "a number explains first, moves nothing")
clear(); kinv("forget 1 confirm")
check(db.chars["Gone-Realm"] and not db.forgotten and said("Gone%-Realm confirm"), "a number with confirm only explains")
clear(); kinv("forget nobody confirm")
check(said("no record nobody"), "an unknown name")
clear(); kinv("forgetful")
check(db.chars["Gone-Realm"] and not said("set aside"), "forgetful is not the forget command")
clear(); kinv("forget gone-realm confirm")
check(db.chars["Gone-Realm"] == nil and db.forgotten["Gone-Realm"].guid == "Player-1-0000000D" and db.forgotten["Gone-Realm"].forgottenAt == time(),
      "set aside, not deleted")
check(db.forgotten["Gone-Realm"].recipes.Alchemy.unlearnedIds[1] == 111, "its record is whole")
clear(); kinv("forget Gone-Realm confirm")
check(said("no record"), "a set-aside record is not in the list to forget again")
clear(); kinv("forget")
check(said("Set aside") and said("Gone%-Realm, set aside"), "the list names it as set aside")
-- trap 2: the shared recipe records it names stay; others no list names go
NS.Saved.Sweep(db)
check(db.recipeBook[111] and db.recipeBook[111].name == "Shared Recipe" and db.recipeBook[222] == nil, "Sweep keeps what a set-aside list names")
keep()
-- undo
clear(); kinv("forget undo gone-realm")
check(db.chars["Gone-Realm"] and db.chars["Gone-Realm"].forgottenAt == nil and db.forgotten == nil and said("is back"), "undo brings it back")
clear(); kinv("forget undo Gone-Realm")
check(said("nothing set aside"), "undo of nothing")
-- undo refused when the key has a record again
kinv("forget Gone-Realm confirm")
db.chars["Gone-Realm"] = { name = "Gone", realm = "Realm" }
clear(); kinv("forget undo Gone-Realm")
check(db.forgotten["Gone-Realm"] and db.chars["Gone-Realm"].guid == nil and said("stays aside"), "undo never overwrites a record")
check(not db.lastError, "no error")
` });

// trap 1: a new character of the same name never gets the set-aside key; firstSeen on the new record
const sameName = script({ setup: DB + `
KutzInventoryDB.forgotten = { ["Gone-Realm"] = KutzInventoryDB.chars["Gone-Realm"], ["Legacy-Realm"] = { name = "Legacy", realm = "Realm" } }
KutzInventoryDB.chars["Gone-Realm"] = nil
PLAYER = { name = "Gone", realm = "Realm", guid = "Player-1-0000000F", level = 1 }`, test: `
login()
local db = KutzInventoryDB
check(db.chars["Gone-Realm"] == nil and db.forgotten["Gone-Realm"].guid == "Player-1-0000000D", "the set-aside key stays taken")
local key = NS.CharacterKey()
check(key ~= "Gone-Realm" and db.chars[key] and db.chars[key].firstSeen == time(), "the new character's own key, with firstSeen: " .. tostring(key))
keep()
` });
// a pre-GUID record set aside keeps its key too
const legacy = script({ setup: DB + `
KutzInventoryDB.forgotten = { ["Legacy-Realm"] = { name = "Legacy", realm = "Realm" } }
PLAYER = { name = "Legacy", realm = "Realm", guid = "Player-1-0000000G", level = 1 }`, test: `
login()
check(NS.CharacterKey() ~= "Legacy-Realm" and KutzInventoryDB.forgotten["Legacy-Realm"] and KutzInventoryDB.chars["Legacy-Realm"] == nil,
      "a forgotten pre-GUID record keeps its key: " .. tostring(NS.CharacterKey()))
` });
// trap 3: logging in on the forgotten GUID brings it back, said in chat, without a firstSeen
const back = script({ setup: DB + said + `
KutzInventoryDB.forgotten = { ["Gone-Realm"] = KutzInventoryDB.chars["Gone-Realm"] }
KutzInventoryDB.forgotten["Gone-Realm"].forgottenAt = 1650000000
KutzInventoryDB.chars["Gone-Realm"] = nil
PLAYER = { name = "Gone", realm = "Realm", guid = "Player-1-0000000D", level = 21 }`, test: `
login()
local db = KutzInventoryDB
check(NS.CharacterKey() == "Gone-Realm" and db.chars["Gone-Realm"].guid == "Player-1-0000000D" and db.forgotten == nil, "its GUID brings it back")
check(db.chars["Gone-Realm"].forgottenAt == nil and db.chars["Gone-Realm"].firstSeen == nil and db.chars["Gone-Realm"].recipes, "whole, not new")
check(said("brought it back"), "said in chat")
` });
// a live record already has the forgotten GUID (the character's own, under another key): that one is used, nothing moves
const live = script({ setup: DB + said + `
KutzInventoryDB.forgotten = { ["Gone-Realm"] = KutzInventoryDB.chars["Gone-Realm"] }
KutzInventoryDB.forgotten["Gone-Realm"].forgottenAt = 1650000000
KutzInventoryDB.chars["Gone-Realm"] = nil
KutzInventoryDB.chars["Gone-0000000D-Realm"] = { name = "Gone", realm = "Realm", guid = "Player-1-0000000D", level = 30, class = "Mage", lastSeen = 1660000000 }
PLAYER = { name = "Gone", realm = "Realm", guid = "Player-1-0000000D", level = 31 }`, test: `
login()
local db = KutzInventoryDB
check(NS.CharacterKey() == "Gone-0000000D-Realm" and db.chars["Gone-0000000D-Realm"].level == 31, "the live record is used: " .. tostring(NS.CharacterKey()))
check(db.chars["Gone-Realm"] == nil and db.forgotten["Gone-Realm"].forgottenAt == 1650000000 and not said("brought it back"), "the set-aside one stays aside")
` });
// firstSeen: a new install's first character; a second login keeps it
const fresh = script({ setup: `KutzInventoryDB = { chars = {} }`, test: `
login()
local c = KutzInventoryDB.chars["Tester-Realm"]
check(c.firstSeen == 1700000000, "firstSeen on a new record: " .. tostring(c.firstSeen))
advance(500); login()
check(KutzInventoryDB.chars["Tester-Realm"].firstSeen == 1700000000, "a later login keeps it")
` });

const r = run([main, sameName, legacy, back, fresh, live]);
if (!r.ok) failed = true;
else console.log("OK   /kinv forget: lists, explains, needs confirm, refuses you, sets aside without deleting, undo (never over a record); key stays taken (GUID and pre-GUID), Sweep keeps its shared recipes, its GUID brings it back (not over a live record with that GUID), confirm takes the key typed out; firstSeen only on new records");

if (r.ok) {
  // the set-aside record is not exported
  const doc = convertSavedVariables([r.out[0]]).inventory;
  const problems = validateExport(doc);
  if (problems.length) fail(`export does not match the 3.x schema:\n  ${problems.slice(0, 8).join("\n  ")}`);
  if (doc.characters.some((c) => c.key === "Gone-Realm") || /Gone|forgotten/.test(JSON.stringify(doc))) fail("a set-aside record is exported");
  const doc2 = convertSavedVariables([r.out[1]]).inventory;
  const neu = doc2.characters.find((c) => c.name === "Gone");
  if (!neu || neu.key === "Gone-Realm" || neu.firstSeen !== "2023-11-14T22:13:20.000Z") fail("the new same-name character: " + JSON.stringify(neu && { key: neu.key, firstSeen: neu.firstSeen }));
  // firstSeen across two files: the record from the newer file, firstSeen the earliest; a bad one is ignored
  const a = `KutzInventoryDB = { chars = { ["X-R"] = { name = "X", realm = "R", level = 5, lastSeen = 1700000900, firstSeen = 1700000500 } } }`;
  const b = `KutzInventoryDB = { chars = { ["X-R"] = { name = "X", realm = "R", level = 4, lastSeen = 1700000800, firstSeen = 1700000100 },
    ["Y-R"] = { name = "Y", realm = "R", firstSeen = -3 } } }`;
  const both = convertSavedVariables([a, b]).inventory;
  const x = both.characters.find((c) => c.key === "X-R"), y = both.characters.find((c) => c.key === "Y-R");
  if (x.level !== 5) fail("the newer file's record: " + JSON.stringify(x));
  if (x.firstSeen !== new Date(1700000100 * 1000).toISOString()) fail("firstSeen is the earliest: " + x.firstSeen);
  if ("firstSeen" in y) fail("a bad firstSeen is left out");
  if (validateExport(both).length) fail("merged export invalid: " + validateExport(both).slice(0, 3).join("; "));
  if (!failed) console.log("OK   forget/firstSeen export: set-aside records left out, firstSeen ISO and the earliest of two files");
}
console.log(failed ? "" : "OK   forget checks passed");
process.exit(failed ? 1 : 0);
