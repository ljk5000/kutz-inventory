// Round trip of the saved file's compact shapes. A file in the older, roomier shapes is loaded by the addon in the
// fake game (tools/bench_memory.js migrateInGame: ADDON_LOADED, then what the logout packs), written back as the
// game would, and both files go through tools/convert.js. Every document must come out byte-identical:
// Format 2, Format 3 (with Observations) and the Auction Scan documents. Used by tools/check_export.js.
//
//   node tools/roundtrip.js        prints what it compared, exits 1 on a difference
//   KUTZ_REAL_SAVES=<SavedVariables dir> node tools/roundtrip.js   your own KutzInventory.lua (same / DIFFERENT and counts only)
"use strict";
const { makeFixture, writeSavedVariables, migrateInGame, NOW } = require("./bench_memory");
const { convertSavedVariables, parseSavedVariables } = require("./convert");

// what the addon does at logout, besides what ADDON_LOADED already did
const LOGOUT = `
local db, obs = KutzInventoryDB, KutzInventoryObsDB
if NS.CompactAH and db and db.prices then NS.CompactAH(db.prices, time()) end
if NS.PackObservations and obs then NS.PackObservations(obs, true) end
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
  // loot lists and sources: odd ones stay tables, the rest pack
  const it = base.items[0] || { id: 2589, n: 1, link: "item:2589" };
  [{ items: [{ ...it, won: true }, { id: 7, n: 2.5 }] }, { items: [] }, { items: [{ ...it, won: false }] }, { items: [{ ...it, link: "a\u001eb" }] },
   { items: [{ ...it, odd: 1 }] }, { items: [{ id: 3 }] }, { items: [{ ...it, link: "" }] },
   { src: { ...base.src, encounter: 1084, threshold: 2, by: "flip", via: "roll" } }, { src: {} }, { src: { ...base.src, odd: true } },
   { src: { kind: "mob", npc: 1e15 + 0.5 } }, { src: { kind: "a\u001fb", npc: 1 } }, { src: { kind: "disenchant", item: 2589 } }]
    .forEach((o, i) => obs.events.push({ ...base, id: "bench1-8" + String(i).padStart(5, "0"), t: base.t + 20 + i, ...o }));
  // vendor items and trainer rows: the addon's full shapes pack; odd ones stay tables (4 vendor lists, 2 trainer lists)
  const vend = obs.events.find((e) => e.type === "vendor"), train = obs.events.find((e) => e.type === "trainer");
  [{ items: [{ id: 19326, n: 1, link: "|cffa335ee|Hitem:19326|h[Made-up Cloak]|h|r", price: 0, limited: -1,
               cost: [{ item: 17010, n: 1 }, { currency: 1792, n: 300 }] }, { id: 4470, n: 5, price: 38, limited: 5 }] },
   { items: [{ id: 1, n: 1, price: 2.5 }] },                                   // a fraction packs as written
   { items: [{ id: 3, n: 1, price: 4, cost: [] }] },                           // an empty cost list is not "no cost"
   { items: [{ id: 3, n: 1, price: 4, cost: [{ item: 1, currency: 2, n: 1 }] }] },
   { items: [{ id: 3, n: 1, price: 4, odd: 1 }] }, { items: [] }]
    .forEach((o, i) => obs.events.push({ ...vend, id: "bench1-7" + String(i).padStart(5, "0"), t: vend.t + 30 + i, ...o }));
  [{ rows: [{ name: "Blizzard", rank: "Rank 2", lv: 28, skill: "Frost", skillReq: 100, cost: 4000, st: "u", needs: ["Blizzard", "Frost Armor"], s: 8427 },
            { name: "Arcane Intellect", cost: 0, st: "a" }] },
   { rows: [{ name: "a\u001db", cost: 1, st: "a" }] },                         // a separator inside
   { rows: [{ name: "Ok", cost: 1, st: "a", needs: [] }] }]
    .forEach((o, i) => obs.events.push({ ...train, id: "bench1-6" + String(i).padStart(5, "0"), t: train.t + 30 + i, ...o }));
  // learned recipes: rows that cannot say exactly what the record says stay whole
  const keys = Object.keys(db.chars).sort(), one = db.chars[keys[0]], two = db.chars[keys[1]];
  const book = Object.values(one.recipes)[0].recipes, alt = Object.values(two.recipes)[0].recipes;
  book[0] = { ...book[0], canSkillUp: false };                                  // false is not "nothing"
  book[1] = { ...book[1], link: "odd\u001flink" };                             // the row's separator inside
  book[2] = { ...book[2], difficulty: 1.5 };                                    // not a whole number
  book[3] = { ...book[3], link: "" };                                           // an empty link is not "no link"
  const { link, difficulty, skillUps, canSkillUp, ...bare } = book[4];          // none of its own fields: a row of empties
  book[4] = bare;
  book.push({ name: "No Id", reagents: [] });                                   // no recipe id
  alt.push({ ...book[5], name: "Renamed Here" });                             // the same id, another schematic: whole
  alt.push({ ...book[6] });                                                   // the same id twice in one book
  alt.push({ ...book[6], skillUps: 2 ** 31 });                                // too big for the row
  // unlearned recipes' reagents (fields in name order, as a file the game wrote back holds them): the fields the addon writes pack; a list that could not say the same stays tables
  const ids = Object.values(two.recipes)[0].unlearnedIds;
  const unl = (id, reagents) => ({ recipeID: id, name: "Odd " + id, outputItemID: id + 1, reagents });
  db.recipeBook[470001] = unl(470001, [{ itemID: 2589, name: "Linen Cloth", quantity: 2, required: true },
    { itemID: 2320, quantity: 1 }, { currencyID: 1792, name: "Honor", quantity: 30 },
    { alternatives: [190320, 190321, 190322], itemID: 190320, name: "Some Ore", quantity: 3, slot: "Ore" }]);
  db.recipeBook[470002] = unl(470002, [{ itemID: 1, name: "", quantity: 1 }]);              // an empty name is not "no name"
  db.recipeBook[470003] = unl(470003, [{ itemID: 1, name: "a\u001eb", quantity: 1 }]);     // a separator inside
  db.recipeBook[470004] = unl(470004, [{ itemID: 1, quantity: 1.5 }]);                     // not a whole number
  db.recipeBook[470005] = unl(470005, [{ itemID: 1, quantity: 1, required: false }]);      // false is not "nothing"
  db.recipeBook[470006] = unl(470006, [{ alternatives: [], itemID: 1, quantity: 1 }]);     // an empty list is not "none"
  db.recipeBook[470007] = unl(470007, [{ itemID: 1, odd: 1, quantity: 1 }]);               // a field the string has no place for
  db.recipeBook[470008] = unl(470008, []);                                                 // no reagents
  ids.push(470001, 470002, 470003, 470004, 470005, 470006, 470007, 470008);
  ids.push(unl(470001, [{ itemID: 2589, name: "Linen Cloth", quantity: 3 }]));            // a record kept whole in a list packs too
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
  let lootPacked = 0, lootTables = 0, listsPacked = 0, listsTables = 0;
  if (obs && obs.get("events") instanceof Map) for (const e of obs.get("events").values()) {
    if (!(e instanceof Map)) continue;
    const list = e.get("type") === "vendor" ? e.get("items") : e.get("type") === "trainer" ? e.get("rows") : undefined;
    if (typeof list === "string") listsPacked++; else if (list instanceof Map) listsTables++;
    if (e.get("type") !== "loot") continue;
    for (const k of ["items", "src"]) { if (typeof e.get(k) === "string") lootPacked++; else if (e.get(k) instanceof Map) lootTables++; }
  }
  let reagentsPacked = 0, reagentsTables = 0;
  const reagents = (u) => { if (!(u instanceof Map)) return; const g = u.get("reagents"); if (typeof g === "string") reagentsPacked++; else if (g instanceof Map) reagentsTables++; };
  if (db.get("recipeBook") instanceof Map) for (const u of db.get("recipeBook").values()) reagents(u);
  let rows = 0, whole = 0, lists = 0;
  for (const c of db.get("chars").values()) {
    if (!(c instanceof Map) || !(c.get("recipes") instanceof Map)) continue;
    for (const b of c.get("recipes").values()) {
      if (!(b instanceof Map)) continue;
      if (b.get("recipes") instanceof Map) lists++;
      if (b.get("unlearnedIds") instanceof Map) for (const u of b.get("unlearnedIds").values()) reagents(u);
      if (b.get("learned") instanceof Map) for (const r of b.get("learned").values()) { if (typeof r === "string") rows++; else whole++; }
    }
  }
  return { packedAH: packed, tableAH: tables, whoPool: obs && obs.get("whoPool") instanceof Map ? obs.get("whoPool").size : 0,
           lootPacked, lootTables, listsPacked, listsTables, reagentsPacked, reagentsTables, learnedRows: rows, learnedWhole: whole, wholeLists: lists, schematics: db.get("learnedBook") instanceof Map ? db.get("learnedBook").size : 0 };
}

module.exports = { fixture, roundTrip, shapes, documents, LOGOUT };

if (require.main === module && process.env.KUTZ_REAL_SAVES) {
  // your own saved file: only sizes, counts and same / DIFFERENT are printed, never its contents
  const fs = require("fs"), path = require("path");
  const text = fs.readFileSync(path.join(process.env.KUTZ_REAL_SAVES, "KutzInventory.lua"), "utf8");
  const r = roundTrip(text, Math.floor(Date.now() / 1000));
  for (const l of r.lines) console.log(l.replace(/ \(first difference[\s\S]*$/, ""));
  // a file the game wrote has its keys in the game's own order; a rebuilt learned record has the addon's order
  const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object"
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
  const a = documents(r.before), b = documents(r.after);
  for (const k of Object.keys(a)) {
    console.log(`${JSON.stringify(sorted(JSON.parse(a[k]))) === JSON.stringify(sorted(JSON.parse(b[k]))) ? "same" : "DIFFERENT"}  ${k} with keys in name order`);
  }
  console.log("before", JSON.stringify(shapes(r.before)), "after", JSON.stringify(shapes(r.after)));
} else if (require.main === module) {
  const r = roundTrip();
  for (const l of r.lines) console.log(l);
  console.log("before", JSON.stringify(shapes(r.before)), "after", JSON.stringify(shapes(r.after)));
  process.exit(r.ok ? 0 : 1);
}
