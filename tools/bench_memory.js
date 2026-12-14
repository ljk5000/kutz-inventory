// How big KutzInventory's saved data is on disk and in the game's memory, and how long it takes to load.
//
//   node tools/bench_memory.js                      a made-up heavy account (8 alts with learned and unlearned recipes
//                                                   and full bags, 10,000 AH items with the pre-0.16.0 table lots,
//                                                   5,000 drop-tracking events, 3,000 NPCs, 730 item facts)
//   KUTZ_REAL_SAVES=<SavedVariables dir> node tools/bench_memory.js
//                                                   also every KutzInventory.lua in that folder. Only counts, sizes and
//                                                   times are printed: never a key, name, item or any other value.
//   --json <file>                                   also writes the numbers as JSON (to compare a before and an after)
//   --write-fixture <file>                          writes the made-up account's SavedVariables file
//
// For each file: its size on disk, how long tools/convert.js takes to parse it, how many tables and strings it holds and
// an estimate of what the game's Lua 5.1 (64-bit) spends on them:
//   per table 64 bytes + pow2(array slots) * 16 + pow2(hash slots) * 40, per distinct string 24 + its length + 1.
// Then the addon (every file KutzInventory.toc lists) is loaded with that file in the fake game (tools/fake_game.js,
// fengari: a Lua in JavaScript, many times slower than the game, so its milliseconds compare runs, not the game) and
// ADDON_LOADED, PLAYER_LOGIN and PLAYER_ENTERING_WORLD are sent and 30 s of timers run. What the addon then holds in
// memory is measured the same way ("after load"), and written back as the game would write it ("disk after").
"use strict";
const fs = require("fs");
const path = require("path");
const { lua, lauxlib, lualib, to_luastring, to_jsstring } = require("fengari");
const { parseSavedVariables } = require("./convert");
const { prelude, addonChunk } = require("./fake_game");

// ---------------------------------------------------------------------------
// the made-up heavy account (deterministic: the same seed makes the same file)
// ---------------------------------------------------------------------------
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NOW = 1796000000;                           // the made-up account's "now" (Unix seconds)

function makeFixture(opts = {}) {
  const o = { alts: 8, ahItems: 10000, events: 5000, npcs: 3000, itemFacts: 730, seed: 17, ...opts };
  const r = rng(o.seed);
  const int = (a, b) => a + Math.floor(r() * (b - a + 1));
  const pick = (list) => list[Math.floor(r() * list.length)];
  const word = () => pick(["Iron", "Silver", "Dark", "Ancient", "Mystic", "Hardened", "Runed", "Bright", "Heavy", "Fine"]) + " "
    + pick(["Bar", "Cloth", "Leaf", "Potion", "Elixir", "Blade", "Helm", "Ring", "Scale", "Hide", "Dust", "Essence"]);
  const itemName = (id) => word() + " " + (id % 97);
  const link = (id, name, q = 1) => `|cff${["9d9d9d", "ffffff", "1eff00", "0070dd", "a335ee"][q]}|Hitem:${id}::::::::60:::::|h[${name}]|h|r`;
  const db = { version: 9, chars: {}, warband: { money: 123456, updated: NOW - 3600, bank: {} }, guilds: {}, recipeBook: {} };

  // professions: a catalogue of 200 recipes each; each alt with the profession knows ~120 of them
  const PROFS = ["Alchemy", "Blacksmithing", "Tailoring", "Enchanting"];
  const catalogue = {};
  PROFS.forEach((prof, pi) => {
    catalogue[prof] = [];
    for (let k = 0; k < 200; k++) {
      const recipeID = 460000 + pi * 1000 + k, out = 20000 + pi * 1000 + k, name = itemName(out);
      const reagents = [];
      for (let g = 0, n = int(1, 4); g < n; g++) {
        const id = int(2000, 9000);
        reagents.push({ itemID: id, name: itemName(id), quantity: int(1, 8), ...(r() < 0.1 ? { alternatives: [{ itemID: id + 1, quantity: 1 }] } : {}) });
      }
      catalogue[prof].push({ recipeID, outputItemID: out, outputName: name, name, categoryID: 600 + pi * 10 + (k % 7),
        makesMin: 1, makesMax: r() < 0.2 ? 3 : 1, icon: 130000 + k, reagents, source: r() < 0.5 ? "Trainer" : undefined });
    }
  });
  for (let a = 1; a <= o.alts; a++) {
    const name = "Benchalt" + String.fromCharCode(96 + a), key = name + "-Bench Realm";
    const c = { name, realm: "Bench Realm", level: 60, class: "Mage", classFile: "MAGE", race: "Human", faction: "Alliance", sex: 2,
      guild: "Bench Guild", guid: "Player-1-0000000" + a, money: int(1e5, 1e8), xp: 0, xpMax: 0, lastSeen: NOW - a * 3600,
      firstSeen: NOW - 400 * 86400, hearth: "Stormwind City", location: { zone: "Elwynn Forest", subzone: "Goldshire", mapID: 1429, x: 41.2, y: 65.4 },
      updated: { bags: NOW - a, gear: NOW - a, recipes: NOW - a }, bags: {}, bank: {}, equipped: {}, recipes: {},
      professions: [], skills: [], spells: [], reputation: [], currencies: [], statistics: [] };
    for (let bag = 0; bag <= 4; bag++) {
      const size = bag === 0 ? 16 : 20, items = {};
      for (let s = 1; s <= size; s++) if (r() < 0.85) {
        const id = int(2000, 30000), nm = itemName(id), q = int(0, 4);
        items[s] = { id, count: int(1, 20), name: nm, link: link(id, nm, q), quality: q, ilvl: int(1, 70), type: "Trade Goods", subType: "Parts",
                     equipLoc: r() < 0.2 ? "INVTYPE_HEAD" : "" };
      }
      c.bags[bag] = { name: bag ? "Netherweave Bag" : "Backpack", size, used: Object.keys(items).length, items };
    }
    for (const bag of [-1, 6, 7, 8, 9, 10, 11]) {
      const items = {};
      for (let s = 1; s <= 24; s++) if (r() < 0.7) { const id = int(2000, 30000), nm = itemName(id); items[s] = { id, count: int(1, 20), name: nm, link: link(id, nm) }; }
      c.bank[bag] = { name: "Bank Bag", size: 24, used: Object.keys(items).length, items };
    }
    for (let s = 1; s <= 18; s++) { const id = int(10000, 30000), nm = itemName(id); c.equipped[s] = { id, name: nm, link: link(id, nm, 3), ilvl: 60 }; }
    for (let k = 0; k < 30; k++) c.skills.push({ name: "Skill " + k, rank: int(1, 300), max: 300 });
    for (let k = 0; k < 150; k++) c.spells.push({ id: 100 + k * 7, name: "Spell " + k });
    for (let k = 0; k < 60; k++) c.reputation.push({ id: 60 + k, name: "Faction " + k, standing: int(1, 8), value: int(0, 42000) });
    for (let k = 0; k < 10; k++) c.currencies.push({ id: 1000 + k, name: "Currency " + k, count: int(0, 500) });
    for (let k = 0; k < 300; k++) c.statistics.push({ id: 300 + k, value: int(0, 5000) });
    for (const prof of [PROFS[a % 4], PROFS[(a + 1) % 4]]) {
      const learned = [], unlearnedIds = [];
      catalogue[prof].forEach((rec) => {
        if (r() < 0.6) {
          // the fields in the order the addon writes them (ScanRecipes); canSkillUp is true or not there
          const { source, ...known } = rec;
          learned.push({ recipeID: rec.recipeID, name: rec.name, icon: rec.icon, link: `|cffffd000|Henchant:${rec.recipeID}|h[${rec.name}]|h|r`,
            categoryID: rec.categoryID, difficulty: int(0, 3), skillUps: int(0, 2), ...(r() < 0.5 ? { canSkillUp: true } : {}), ...known });
        } else {
          db.recipeBook[rec.recipeID] = rec;
          unlearnedIds.push(rec.recipeID);
        }
      });
      c.recipes[prof] = { professionID: 100 + PROFS.indexOf(prof), skill: int(200, 300), max: 300, updated: NOW - a * 60, recipes: learned, unlearnedIds };
      c.professions.push({ name: prof, rank: c.recipes[prof].skill, max: 300 });
    }
    db.chars[key] = c;
  }

  // prices: vendors, sell prices, names and one house's whole-AH read in the pre-0.16.0 shape (a table per stack)
  const house = "Bench Realm|alliance", scanAt = NOW - 7200;
  const p = { vendor: {}, sell: {}, names: {}, ah: { [house]: {} }, ahByHouse: true, lastFull: scanAt,
              scans: { [house]: { startedAt: scanAt, finishedAt: scanAt + 25, method: "full", complete: true, queued: o.ahItems,
                                  answered: o.ahItems, houseSource: "npc", addonVersion: "1.24.0", region: 1, scope: "all", rows: o.ahItems * 12 } } };
  for (let k = 0; k < 400; k++) {
    const id = 2000 + k * 3;
    p.vendor[id] = { price: int(5, 5000), vendor: "Vendor " + (k % 40), npc: 1000 + (k % 40), t: NOW - int(0, 30 * 86400),
                     ...(r() < 0.3 ? { also: { ["Vendor " + ((k + 1) % 40)]: { price: int(5, 5000), npc: 1001, t: NOW - 86400 } } } : {}) };
  }
  for (let k = 0; k < 3000; k++) p.sell[2000 + k] = int(1, 20000);
  for (let k = 0; k < o.ahItems; k++) {
    const id = 2000 + k * 2, name = itemName(id);
    p.names[id] = name;
    const lots = [];
    for (let g = 0, n = int(1, 23); g < n; g++) {
      const count = pick([1, 1, 5, 10, 20]);
      lots.push([int(10, 1e6) * count, count, int(1, 4), r() < 0.1 ? `item:${id}::::::1234:::` : ""]);
    }
    const units = lots.map((l) => [Math.ceil(l[0] / l[1]), l[1]]).sort((x, y) => x[0] - y[0]).slice(0, 3);
    p.ah[house][id] = { p: units.map((u) => u[0]), q: units.map((u) => u[1]), n: lots.length, t: scanAt + int(0, 25),
                        c: int(0, 15), s: int(0, 10), ...(r() < 0.6 ? { e: "INVTYPE_CHEST" } : {}), ...(r() < 0.93 ? { name } : {}),
                        supply: { complete: true, lots } };
  }
  db.prices = p;

  // drop tracking
  const obs = { v: 1, on: true, agreed: true, prefix: "bench1", n: o.events, addon: "1.24.0", noted: true,
                notedGameText: true, notedPets: true, notedRewards: true, events: [], npcs: {}, items: {} };
  const whos = [];
  for (let a = 1; a <= o.alts; a++) for (let lv = 54; lv <= 60; lv++) whos.push({ level: lv, class: 8, faction: "Alliance", name: "Benchalt" + String.fromCharCode(96 + a), surname: "Benchwood" });
  const where = () => (r() < 0.2 ? { map: 409, uiMap: 232, itype: "raid", difficulty: 9 }
    : { map: 0, uiMap: 1429 + int(0, 30), x: Math.round(r() * 1e4) / 1e4, y: Math.round(r() * 1e4) / 1e4 });
  for (let k = 1; k <= o.events; k++) {
    const roll = r(), t = NOW - int(0, 25 * 86400);
    const e = { id: "bench1-" + String(k).padStart(6, "0"), t, b: "1.60.1.70888", where: where(), who: pick(whos) };
    if (roll < 0.65) {
      e.type = "loot";
      e.items = [];
      for (let g = 0, n = int(1, 4); g < n; g++) { const id = int(2000, 30000); e.items.push({ id, n: int(1, 5), ...(r() < 0.3 ? { link: link(id, itemName(id), 2) } : {}) }); }
      // the shapes the addon writes: a corpse by GUID and how it was found, a chest, a fishing catch
      const kind = pick(["mob", "mob", "mob", "chest", "fishing"]), id = int(100, 20000), level = int(50, 62);
      const spawn = ((k * 2654435761) % 4294967296).toString(16).toUpperCase().padStart(10, "0");
      e.src = kind === "mob" ? { kind, npc: id, level, guid: `Creature-0-5250-0-1-${id}-${spawn}`, via: "target" }
        : kind === "chest" ? { kind, object: id, guid: `GameObject-0-5250-0-1-${id}-${spawn}`, via: "slot" } : { kind };
    } else if (roll < 0.85) {
      e.type = "quest"; e.act = pick(["accept", "turnin"]); e.quest = int(100, 9000); e.npc = int(100, 20000);
      if (r() < 0.4) e.text = { title: "Quest " + e.quest, details: "Bring me ".repeat(int(5, 40)) + "$N." };
    } else if (roll < 0.92) {
      e.type = "vendor"; e.npc = int(100, 20000); e.rx = 4; e.items = [];
      for (let g = 0; g < 20; g++) e.items.push({ id: int(2000, 30000), price: int(5, 50000), n: 1 });
    } else if (roll < 0.95) {
      e.type = "trainer"; e.npc = int(100, 20000); e.rows = [];
      for (let g = 0; g < 30; g++) e.rows.push({ name: "Spell " + g, cost: int(100, 50000), s: int(100, 30000), st: pick(["a", "u", "k"]), rank: "Rank " + int(1, 9) });
    } else if (roll < 0.98) {
      e.type = "gossip"; e.npc = int(100, 20000);
    } else {
      e.type = "taxi"; e.npc = int(100, 20000); e.to = [];
      for (let g = 0; g < 15; g++) e.to.push({ node: int(1, 400), cost: int(100, 5000), hops: int(1, 4) });
    }
    obs.events.push(e);
  }
  obs.events.sort((x, y) => x.t - y.t);
  for (let k = 0; k < o.npcs; k++) {
    const cells = {};
    for (let g = 0, n = int(1, 6); g < n; g++) cells[`1429:${int(10, 90)}:${int(10, 90)}`] = int(1, 30);
    obs.npcs[1000 + k * 3] = { name: "Npc " + k, day: Math.floor(NOW / 86400) - int(0, 100), lv: [int(1, 60), int(1, 60)], ct: int(1, 10), cls: "normal",
                               rxA: int(1, 8), cells };
  }
  for (let k = 0; k < o.itemFacts; k++) {
    obs.items[5000 + k * 7] = { s: "Binds when equipped", b: 70888, m: int(0, 2), d: int(0, 1000), t: "Durability 50 / 50 Requires Level " + int(1, 60), f: "Armor " + int(10, 900) };
  }
  return { KutzInventoryDB: db, KutzInventoryObsDB: obs };
}

// ---------------------------------------------------------------------------
// the game's SavedVariables writer as WoW Forever writes it: one entry per line, no indent, a list's items positional
// ---------------------------------------------------------------------------
function luaString(s) {
  return '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r") + '"';
}
function luaNumber(v) {
  if (Number.isInteger(v)) return String(v);
  if (!Number.isFinite(v)) return v > 0 ? "inf" : v < 0 ? "-inf" : "nan";
  return String(Number(v.toPrecision(14)));
}
function entriesOf(v) {
  if (v instanceof Map) return [...v.entries()];
  if (Array.isArray(v)) return v.map((x, i) => [i + 1, x]);
  return Object.entries(v).map(([k, x]) => [/^-?\d+$/.test(k) && String(Number(k)) === k ? Number(k) : k, x]);
}
function writeValue(v, indent, out) {
  if (v === undefined || v === null) return false;
  if (typeof v === "string") { out.push(luaString(v)); return true; }
  if (typeof v === "number") { out.push(luaNumber(v)); return true; }
  if (typeof v === "boolean") { out.push(String(v)); return true; }
  const entries = entriesOf(v).filter(([, x]) => x !== undefined && x !== null);
  const keys = new Map(entries);
  let n = 0;
  while (keys.has(n + 1)) n++;
  out.push("{\n");
  const pad = "";
  for (let i = 1; i <= n; i++) {
    out.push(pad);
    writeValue(keys.get(i), indent + 1, out);
    out.push(",\n");
  }
  for (const [k, x] of entries) {
    if (typeof k === "number" && Number.isInteger(k) && k >= 1 && k <= n) continue;
    out.push(pad + "[" + (typeof k === "number" ? luaNumber(k) : luaString(String(k))) + "] = ");
    writeValue(x, indent + 1, out);
    out.push(",\n");
  }
  out.push("}");
  return true;
}
function writeSavedVariables(globals) {
  const out = [];
  for (const [name, v] of Object.entries(globals)) {
    if (v === undefined || v === null) continue;
    out.push(name + " = ");
    writeValue(v, 0, out);
    out.push("\n");
  }
  return out.join("");
}

// ---------------------------------------------------------------------------
// what Lua 5.1 (64-bit) would hold: tables (array and hash part), distinct strings
// ---------------------------------------------------------------------------
const pow2 = (n) => (n <= 0 ? 0 : 2 ** Math.ceil(Math.log2(n)));
function category(top, k1, k2) {
  if (top === "KutzInventoryObsDB") return ["events", "npcs", "items"].includes(k1) ? "obs." + k1 : "obs (other)";
  if (k1 === "prices") return k2 === "ah" ? "prices.ah" : "prices (other)";
  if (k1 === "chars" || k1 === "forgotten") return "chars";
  if (k1 === "recipeBook" || k1 === "learnedBook") return "recipeBook";
  return "db (other)";
}
const CATEGORIES = ["prices.ah", "prices (other)", "chars", "recipeBook", "obs.events", "obs.npcs", "obs.items", "obs (other)", "db (other)"];
function estimate(parsed) {
  const strings = new Set();
  const cats = Object.fromEntries(CATEGORIES.map((c) => [c, { tables: 0, bytes: 0 }]));
  let tables = 0, tableBytes = 0;
  const walk = (v, cat) => {
    if (typeof v === "string") { strings.add(v); return; }
    if (!(v instanceof Map)) return;
    let arr = 0;
    while (v.has(arr + 1)) arr++;
    const bytes = 64 + pow2(arr) * 16 + pow2(v.size - arr) * 40;
    tables++; tableBytes += bytes; cats[cat].tables++; cats[cat].bytes += bytes;
    for (const [k, x] of v) { if (typeof k === "string") strings.add(k); walk(x, cat); }
  };
  for (const [top, v] of Object.entries(parsed)) {
    if (!(v instanceof Map)) continue;
    // the top table itself and its direct children are classified by their own keys
    tables++; tableBytes += 64 + pow2(v.size) * 40;
    for (const [k1, x] of v) {
      if (typeof k1 === "string") strings.add(k1);
      if (k1 === "prices" && x instanceof Map) {
        tables++; tableBytes += 64 + pow2(x.size) * 40;
        for (const [k2, y] of x) { if (typeof k2 === "string") strings.add(k2); walk(y, category(top, k1, k2)); }
      } else walk(x, category(top, k1));
    }
  }
  let stringBytes = 0;
  for (const s of strings) stringBytes += 24 + Buffer.byteLength(s, "utf8") + 1;
  return { tables, tableBytes, strings: strings.size, stringBytes, bytes: tableBytes + stringBytes, cats };
}

// ---------------------------------------------------------------------------
// the addon in the fake game with a saved file
// ---------------------------------------------------------------------------
const DUMP = `
local function lit(v, out)
  local t = type(v)
  if t == "string" then out[#out + 1] = string.format("%q", v)
  elseif t == "number" then
    if v == math.floor(v) and math.abs(v) < 2^53 then out[#out + 1] = string.format("%.0f", v) else out[#out + 1] = string.format("%.17g", v) end
  elseif t == "boolean" then out[#out + 1] = tostring(v)
  elseif t == "table" then
    out[#out + 1] = "{"
    for k, x in pairs(v) do
      if type(x) ~= "function" and type(x) ~= "userdata" then
        out[#out + 1] = "["; lit(k, out); out[#out + 1] = "]="; lit(x, out); out[#out + 1] = ","
      end
    end
    out[#out + 1] = "}"
  else out[#out + 1] = "nil" end
end
function BENCH_DUMP()
  local out = {}
  for _, name in ipairs({ "KutzInventoryDB", "KutzInventoryObsDB" }) do
    if type(_G[name]) == "table" then out[#out + 1] = name .. " = "; lit(_G[name], out); out[#out + 1] = "\\n" end
  end
  return table.concat(out)
end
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
const ms = (t0) => Number(process.hrtime.bigint() - t0) / 1e6;

// -> { addonMs, savedMs, addonLoadedMs, loginMs, timersMs, dump (the saved tables as Lua text after it all), lastError }
function loadInGame(savedText, now) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  luaRun(L, prelude() + DUMP + `\nlocal base = ${Math.floor(now)} - 1700000000\ntime = function() return 1700000000 + base + math.floor(now) end\nNS = {}\n`, "=prelude");
  let t = process.hrtime.bigint();
  luaRun(L, addonChunk(), "=addon");
  const addonMs = ms(t);
  t = process.hrtime.bigint();
  luaRun(L, savedText, "=SavedVariables");
  const savedMs = ms(t);
  luaRun(L, `BENCH_ERRORS = { KutzInventoryDB and KutzInventoryDB.lastError, KutzInventoryObsDB and KutzInventoryObsDB.lastError }`, "=errors");
  t = process.hrtime.bigint();
  luaRun(L, `emit("ADDON_LOADED", "KutzInventory")`, "=ADDON_LOADED");
  const addonLoadedMs = ms(t);
  t = process.hrtime.bigint();
  luaRun(L, `emit("PLAYER_LOGIN"); emit("PLAYER_ENTERING_WORLD")`, "=login");
  const loginMs = ms(t);
  t = process.hrtime.bigint();
  luaRun(L, `advance(30)`, "=timers");
  const timersMs = ms(t);
  // an error the addon recorded during this run (the file may hold an older one)
  const lastError = luaRun(L, `local a, b = KutzInventoryDB and KutzInventoryDB.lastError, KutzInventoryObsDB and KutzInventoryObsDB.lastError
    if a ~= BENCH_ERRORS[1] then return a end
    if b ~= BENCH_ERRORS[2] then return b end`, "=err");
  const dump = luaRun(L, `return BENCH_DUMP()`, "=dump");
  // what the game writes: the logout, then the saved tables
  t = process.hrtime.bigint();
  luaRun(L, `emit("PLAYER_LOGOUT")`, "=logout");
  const logoutMs = ms(t);
  const saved = luaRun(L, `return BENCH_DUMP()`, "=saved");
  return { addonMs, savedMs, addonLoadedMs, loginMs, timersMs, logoutMs, dump, saved, lastError };
}

// Only the load-time migrations: the addon loaded with the file, ADDON_LOADED, then \`after\` (Lua, e.g. what the
// logout does), no login and no timers. -> the saved tables as Lua text. For tools/roundtrip.js.
function migrateInGame(savedText, now, after = "") {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  luaRun(L, prelude() + DUMP + `\nlocal base = ${Math.floor(now)} - 1700000000\ntime = function() return 1700000000 + base + math.floor(now) end\nNS = {}\n`, "=prelude");
  luaRun(L, addonChunk(), "=addon");
  luaRun(L, savedText, "=SavedVariables");
  luaRun(L, `emit("ADDON_LOADED", "KutzInventory")`, "=ADDON_LOADED");
  if (after) luaRun(L, after, "=after");
  return luaRun(L, `return BENCH_DUMP()`, "=dump");
}

// a file's newest time: the bench's clock is set just after it, so nothing in it looks old or from the future
function newestTime(parsed) {
  let best = 0;
  const db = parsed.KutzInventoryDB;
  const scans = db instanceof Map && db.get("prices") instanceof Map && db.get("prices").get("scans");
  if (scans instanceof Map) for (const s of scans.values()) if (s instanceof Map) best = Math.max(best, Number(s.get("finishedAt")) || 0);
  const chars = db instanceof Map && db.get("chars");
  if (chars instanceof Map) for (const c of chars.values()) if (c instanceof Map) best = Math.max(best, Number(c.get("lastSeen")) || 0);
  const obs = parsed.KutzInventoryObsDB, events = obs instanceof Map && obs.get("events");
  if (events instanceof Map) for (const e of events.values()) if (e instanceof Map) best = Math.max(best, Number(e.get("t")) || 0);
  return best || NOW;
}

function counts(parsed) {
  const db = parsed.KutzInventoryDB instanceof Map ? parsed.KutzInventoryDB : new Map();
  const obs = parsed.KutzInventoryObsDB instanceof Map ? parsed.KutzInventoryObsDB : new Map();
  const size = (m) => (m instanceof Map ? m.size : 0);
  const prices = db.get("prices") instanceof Map ? db.get("prices") : new Map();
  let ah = 0;
  if (prices.get("ah") instanceof Map) for (const h of prices.get("ah").values()) ah += size(h);
  let learned = 0, unlearned = 0;
  if (db.get("chars") instanceof Map) for (const c of db.get("chars").values()) {
    if (!(c instanceof Map) || !(c.get("recipes") instanceof Map)) continue;
    for (const b of c.get("recipes").values()) if (b instanceof Map) { learned += size(b.get("recipes")) + size(b.get("learned")); unlearned += size(b.get("unlearnedIds")) + size(b.get("unlearned")); }
  }
  return { chars: size(db.get("chars")), ahItems: ah, learnedRows: learned, unlearnedRows: unlearned, recipeBook: size(db.get("recipeBook")), learnedBook: size(db.get("learnedBook")),
           events: size(obs.get("events")), npcs: size(obs.get("npcs")), itemFacts: size(obs.get("items")), whoPool: size(obs.get("whoPool")) };
}

function measure(label, text, { real = false, inGame = true } = {}) {
  const res = { label, diskBytes: Buffer.byteLength(text, "utf8") };
  let parsed;
  try {
    const t = process.hrtime.bigint();
    parsed = parseSavedVariables(text);
    res.parseMs = ms(t);
  } catch (e) {
    res.error = real ? "the file could not be parsed" : e.message;
    return res;
  }
  res.counts = counts(parsed);
  res.before = estimate(parsed);
  if (!inGame) return res;
  try {
    const g = loadInGame(text, newestTime(parsed) + 3600);
    Object.assign(res, { addonMs: g.addonMs, savedMs: g.savedMs, addonLoadedMs: g.addonLoadedMs, loginMs: g.loginMs, timersMs: g.timersMs, logoutMs: g.logoutMs });
    res.lastError = g.lastError ? (real ? "yes (not shown)" : g.lastError) : null;
    const after = parseSavedVariables(g.dump);
    res.countsAfter = counts(after);
    res.after = estimate(after);
    res.diskBytesAfter = Buffer.byteLength(writeSavedVariables(after), "utf8");
    // the next session: the file this one wrote at logout, loaded again (every session after the first)
    const savedParsed = parseSavedVariables(g.saved);
    res.diskBytesSaved = Buffer.byteLength(writeSavedVariables(savedParsed), "utf8");
    const g2 = loadInGame(g.saved, newestTime(savedParsed) + 3600);
    res.next = estimate(parseSavedVariables(g2.dump));
    Object.assign(res, { nextAddonLoadedMs: g2.addonLoadedMs, nextTimersMs: g2.timersMs });
  } catch (e) {
    res.error = real ? "the addon failed to load it in the fake game" : e.message;
  }
  return res;
}

const MB = (b) => (b / 1e6).toFixed(2) + " MB";
function report(r) {
  console.log(`\n== ${r.label}`);
  if (r.error && !r.before) { console.log("   " + r.error); return; }
  const c = r.counts;
  console.log(`   counts      chars ${c.chars}, AH items ${c.ahItems}, learned recipe rows ${c.learnedRows}, unlearned ${c.unlearnedRows}, recipeBook ${c.recipeBook}, learnedBook ${c.learnedBook}, events ${c.events}, NPCs ${c.npcs}, item facts ${c.itemFacts}`);
  console.log(`   disk        ${MB(r.diskBytes)}${r.diskBytesAfter ? `   -> after load and save ${MB(r.diskBytesAfter)}` : ""}${r.diskBytesSaved ? `, written at logout ${MB(r.diskBytesSaved)}` : ""}`);
  console.log(`   parse       ${r.parseMs.toFixed(0)} ms (tools/convert.js)`);
  const row = (name, e) => `   ${name.padEnd(11)} ${String(e.tables).padStart(7)} tables ${MB(e.tableBytes).padStart(9)}, ${String(e.strings).padStart(6)} strings ${MB(e.stringBytes).padStart(8)}, Lua 5.1 RAM ~ ${MB(e.bytes)}`;
  console.log(row("file", r.before));
  if (r.after) console.log(row("after load", r.after));
  if (r.next) console.log(row("next load", r.next) + "   (the file written at logout, loaded again)");
  console.log("   by part     " + "tables before -> after, MB before -> after");
  for (const cat of CATEGORIES) {
    const b = r.before.cats[cat], a = r.after ? r.after.cats[cat] : null;
    if (!b.tables && !(a && a.tables)) continue;
    console.log(`     ${cat.padEnd(15)} ${String(b.tables).padStart(7)}${a ? " -> " + String(a.tables).padStart(7) : ""}   ${MB(b.bytes).padStart(9)}${a ? " -> " + MB(a.bytes).padStart(9) : ""}`);
  }
  if (r.addonMs !== undefined) {
    console.log(`   fake game   addon files ${r.addonMs.toFixed(0)} ms, saved file ${r.savedMs.toFixed(0)} ms, ADDON_LOADED ${r.addonLoadedMs.toFixed(1)} ms, `
      + `PLAYER_LOGIN + PLAYER_ENTERING_WORLD ${r.loginMs.toFixed(1)} ms, 30 s of timers ${r.timersMs.toFixed(1)} ms`
      + (r.logoutMs !== undefined ? `, PLAYER_LOGOUT ${r.logoutMs.toFixed(1)} ms` : ""));
    if (r.nextAddonLoadedMs !== undefined) console.log(`   next load   ADDON_LOADED ${r.nextAddonLoadedMs.toFixed(1)} ms, 30 s of timers ${r.nextTimersMs.toFixed(1)} ms`);
  }
  if (r.countsAfter) console.log(`   after load  AH items ${r.countsAfter.ahItems}, events ${r.countsAfter.events}, NPCs ${r.countsAfter.npcs}, who pool ${r.countsAfter.whoPool}`);
  if (r.lastError) console.log("   lastError   " + r.lastError);
  if (r.error) console.log("   " + r.error);
}

function main() {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  const text = writeSavedVariables(makeFixture());
  if (opt("--write-fixture")) fs.writeFileSync(opt("--write-fixture"), text);
  const results = [measure("made-up heavy account (8 alts, 10,000 AH items with table lots, 5,000 events, 3,000 NPCs, 730 item facts)", text)];
  report(results[0]);
  const dir = process.env.KUTZ_REAL_SAVES;
  if (dir) {
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f === "KutzInventory.lua"); } catch { console.log("\nKUTZ_REAL_SAVES: the folder could not be read"); }
    files.forEach((f, i) => {
      const r = measure(`real saved file ${i + 1}`, fs.readFileSync(path.join(dir, f), "utf8"), { real: true });
      results.push(r);
      report(r);
    });
  }
  if (opt("--json")) {
    const strip = (r) => ({ ...r, before: r.before, after: r.after });
    fs.writeFileSync(opt("--json"), JSON.stringify(results.map(strip), null, 2));
  }
}

module.exports = { makeFixture, writeSavedVariables, estimate, loadInGame, migrateInGame, measure, NOW };
if (require.main === module) main();
