// Round trip of the saved file's compact shapes. A file in the older, roomier shapes is loaded by the addon in the
// fake game (tools/bench_memory.js migrateInGame: ADDON_LOADED, then what the logout packs), written back as the
// game would, and both files go through tools/convert.js. Every document must come out byte-identical:
// Format 2, Format 3 (with Observations) and the Auction Scan documents. Used by tools/check_export.js.
//
//   node tools/roundtrip.js        prints what it compared, exits 1 on a difference
"use strict";
const { makeFixture, writeSavedVariables, migrateInGame, NOW } = require("./bench_memory");
const { convertSavedVariables, parseSavedVariables } = require("./convert");

// what the addon does at logout, besides what ADDON_LOADED already did
const LOGOUT = `
local db, obs = KutzInventoryDB, KutzInventoryObsDB
if NS.CompactAH and db and db.prices then NS.CompactAH(db.prices, time()) end
if NS.PackObservations and obs then NS.PackObservations(obs) end
if NS.Saved and NS.Saved.ShareLearned and db then NS.Saved.ShareLearned(db) end
`;

// The made-up account, small, plus the odd entries a real file can hold.
function fixture() {
  const { KutzInventoryDB: db, KutzInventoryObsDB: obs } = makeFixture({ alts: 3, ahItems: 400, events: 600, npcs: 150, itemFacts: 60, seed: 5 });
  const p = db.prices, house = "Bench Realm|alliance", ah = p.ah[house], t = p.scans[house].startedAt + 3;
  ah[90001] = { p: [11, 12], q: [1, 4], n: 7, t, c: 7, s: 9, name: "Item 90001", supply: { complete: false, lots: "11,1,1,;48,4,1," } };   // the string lots, not complete
  p.names[90001] = "Item 90001";
  ah[90002] = { p: [5], q: [2], n: 1, t, c: 7, s: 9, name: "Its Own Name", supply: { complete: true, lots: [[10, 2, 1, ""]] } };       // a name of its own
  p.names[90002] = "The Names Table";
  ah[90003] = { p: [5], q: [2], n: 1, t, c: 7, s: 9, supply: { complete: true, lots: [[10, 2, 1, ""]] } };                            // no name, though names has one
  p.names[90003] = "Named Elsewhere";
  ah[90004] = { p: [], q: [], n: 0, t };                                                                                          // searched, none listed
  ah[90005] = { p: [7], q: [1], n: 1, t, odd: true };                                                                             // an unknown key: stays a table
  ah[90006] = { p: [7], q: [1], n: 1, t, supply: { complete: true, lots: [[7, 1, 1]] } };                                         // a stack without its variant
  ah[90007] = { p: [7.25, 3e15], q: [1, 2], n: 2, t, c: 2, s: 0, e: "INVTYPE_HEAD", name: "Pipe | Name", supply: { complete: true, lots: [] } };
  ah[90008] = { p: [9], q: [3], n: 1, t, supply: { lots: "27,3,1,item:90008::::::77:::" } };                                       // complete missing
  // a second house, read by an item search (no supply), and an old reading outside its scan
  const other = "Bench Realm|horde";
  p.ah[other] = { 2002: { p: [40, 41, 42], q: [1, 1, 5], n: 9, t: NOW - 600, c: 7, s: 1 }, 2004: { p: [8], q: [1], n: 1, t: NOW - 999999 } };
  p.scans[other] = { startedAt: NOW - 700, finishedAt: NOW - 500, method: "search", complete: false, queued: 3, answered: 2,
                     houseSource: "player", addonVersion: "1.24.0", region: 1, scope: "crafting" };
  // drop tracking: odd who and where tables beside the usual ones
  const base = obs.events.find((e) => e.type === "loot");
  [{ who: { ...base.who, guild: "Not Kept" } },                                  // an unknown who key: stays a table
   { who: {} }, { who: { level: 60, class: 8, faction: "Alliance", name: "Benchalta" } },
   { where: { map: 0, uiMap: 1430, x: 0.1234567891234, y: 1e-5 } }, { where: { map: -1, uiMap: 3e14, x: 1 / 3 } },
   { where: { map: 1, zone: "Elwynn" } }, { where: {} }, { where: { itype: "party", difficulty: 1 } }]
    .forEach((o, i) => obs.events.push({ ...base, id: "bench1-9" + String(i).padStart(5, "0"), t: base.t + 1 + i, ...o }));
  return { KutzInventoryDB: db, KutzInventoryObsDB: obs };
}

const strip = (out) => {
  const x = JSON.parse(JSON.stringify(out));
  if (x.inventory) delete x.inventory.exportedAt;
  return x;
};
function documents(text) {
  return {
    format2: JSON.stringify(strip(convertSavedVariables([text], { format: 2 })).inventory),
    format3: JSON.stringify(strip(convertSavedVariables([text], { format: 3 })).inventory),
    auctions: JSON.stringify(convertSavedVariables([text], { format: 3 }).auctions),
  };
}

// -> { ok, lines: [...], before, after (the two files) }
function roundTrip(text = writeSavedVariables(fixture()), now = NOW + 60) {
  const after = migrateInGame(text, now, LOGOUT);
  const a = documents(text), b = documents(after);
  const lines = [];
  let ok = true;
  for (const k of Object.keys(a)) {
    const same = a[k] === b[k];
    ok = ok && same;
    let where = "";
    if (!same) {
      let i = 0;
      while (i < a[k].length && a[k][i] === b[k][i]) i++;
      where = ` (first difference at ${i}: ${JSON.stringify(a[k].slice(Math.max(0, i - 80), i + 80))} vs ${JSON.stringify(b[k].slice(Math.max(0, i - 80), i + 80))})`;
    }
    lines.push(`${same ? "same" : "DIFFERENT"}  ${k}  ${a[k].length} bytes${where}`);
  }
  return { ok, lines, before: text, after };
}

// how the packed file looks (for the checks: the shapes really changed)
function shapes(text) {
  const parsed = parseSavedVariables(text);
  const db = parsed.KutzInventoryDB, obs = parsed.KutzInventoryObsDB;
  let packed = 0, tables = 0;
  for (const house of db.get("prices").get("ah").values()) {
    if (!(house instanceof Map)) continue;
    for (const v of house.values()) { if (typeof v === "string") packed++; else tables++; }
  }
  return { packedAH: packed, tableAH: tables, whoPool: obs && obs.get("whoPool") instanceof Map ? obs.get("whoPool").size : 0 };
}

module.exports = { fixture, roundTrip, shapes, documents, LOGOUT };

if (require.main === module) {
  const r = roundTrip();
  for (const l of r.lines) console.log(l);
  console.log("before", JSON.stringify(shapes(r.before)), "after", JSON.stringify(shapes(r.after)));
  process.exit(r.ok ? 0 : 1);
}
