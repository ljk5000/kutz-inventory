// A small fake WoW client for the 1.24.0 checks (check_mail, check_lockouts, check_cooldowns, check_forget): every file
// the .toc lists is loaded into one environment with one shared ns, as the game does. Frames get the events they
// registered, C_Timer runs on a clock the test moves (advance), and a global the test does not define is a harmless
// stub (a table: callable, but not a "function", so the addon's guarded calls treat it as missing).
//
//   const { run, script } = require("./fake_game");
//   run([script({ setup: "<Lua before the addon loads>", test: "<Lua after>" })]) -> { ok, out: [saved files as Lua text] }
//
// In the test: emit(event, ...), advance(seconds), login() (ADDON_LOADED, PLAYER_LOGIN, PLAYER_ENTERING_WORLD), check(ok,
// msg), dump(v) (a stable text of a value), keep() (adds the saved KutzInventoryDB as Lua text to out), printed (chat
// lines), now (seconds since the start), kinv(msg) (the /kinv slash command).
"use strict";
const fs = require("fs");
const path = require("path");
const { lua, lauxlib, lualib, to_luastring, to_jsstring } = require("fengari");

const addonDir = path.join(__dirname, "..", "KutzInventory");
const tocFiles = () => fs.readFileSync(path.join(addonDir, "KutzInventory.toc"), "utf8").split(/\r?\n/)
  .map((l) => l.trim()).filter((l) => l.endsWith(".lua"));
const addonSources = () => tocFiles().map((f) => [f, fs.readFileSync(path.join(addonDir, f), "utf8")]);

const PRELUDE = `
now = 0
printed = {}
local frames, timers = {}, {}
local stub
stub = setmetatable({}, { __index = function() return stub end, __call = function() return nil end })
local KEEP = { KutzInventoryDB = true, KutzInventoryObsDB = true, KutzUIDB = true, issecretvalue = true }
G = setmetatable({}, { __index = function(_, k) local v = rawget(_G, k); if v == nil and not KEEP[k] then return stub end; return v end,
                       __newindex = function(_, k, v) rawset(_G, k, v) end })
time = function() return 1700000000 + math.floor(now) end
GetTime = function() return 5000 + now end
date = function(fmt, t) return os.date("!" .. (fmt or "%c"):gsub("^!", ""), t or time()) end
wipe = function(t) for k in pairs(t) do t[k] = nil end return t end
print = function(m) printed[#printed + 1] = tostring(m) end
CreateFrame = function()
  local f = setmetatable({ events = {}, scripts = {} }, { __index = function() return function() end end })
  f.RegisterEvent = function(self, e) self.events[e] = true return true end
  -- NO_UNIT_EVENTS = true: a client without RegisterUnitEvent's unit filter (the call errors)
  f.RegisterUnitEvent = function(self, e, ...) if NO_UNIT_EVENTS then error("RegisterUnitEvent: not in this client") end self.events[e] = { ... } return true end
  f.UnregisterEvent = function(self, e) self.events[e] = nil end
  f.SetScript = function(self, n, fn) self.scripts[n] = fn end
  frames[#frames + 1] = f
  return f
end
C_Timer = { After = function(delay, fn) timers[#timers + 1] = { at = now + (delay or 0), fn = fn } end }
function advance(amount)
  local stop = now + amount
  while true do
    local nextAt
    for _, t in ipairs(timers) do if t.at <= stop and (not nextAt or t.at < nextAt) then nextAt = t.at end end
    if not nextAt then break end
    now = math.max(now, nextAt)
    local batch = timers; timers = {}
    for _, t in ipairs(batch) do if t.at <= now then t.fn() else timers[#timers + 1] = t end end
  end
  now = stop
end
function emit(e, ...)
  for _, f in ipairs(frames) do
    local reg, unit, pass = f.events[e], ..., true
    if type(reg) == "table" then pass = false; for _, u in ipairs(reg) do if u == unit then pass = true end end end
    if reg and pass and f.scripts.OnEvent then f.scripts.OnEvent(f, e, ...) end
  end
end
-- the units an event is registered for with RegisterUnitEvent (a list), or nil
function unitsFor(e) for _, f in ipairs(frames) do if type(f.events[e]) == "table" then return f.events[e] end end end
hooksecurefunc = function() end
SlashCmdList = {}
function kinv(msg) SlashCmdList.KUTZINVENTORY(msg) end
issecretvalue = function(v) return type(v) == "table" and v.secret == true end
SECRET = { secret = true }
-- the player
PLAYER = { name = "Tester", realm = "Realm", guid = "Player-1-0000000A", level = 60 }
UnitName = function(u) if u == "player" then return PLAYER.name end end
GetRealmName = function() return PLAYER.realm end
UnitGUID = function(u) if u == "player" then return PLAYER.guid end end
UnitClass = function() return "Warrior", "WARRIOR", 1 end
UnitRace = function() return "Human", "Human", 1 end
UnitFactionGroup = function() return "Alliance" end
UnitLevel = function() return PLAYER.level end
UnitSex = function() return 2 end
UnitExists = function() return true end
InCombatLockdown = function() return false end
GetMoney = function() return 100 end
UnitXP = function() return 5 end
UnitXPMax = function() return 10 end
GetInstanceInfo = function() return "Elwynn Forest", "none", 0, "", 5, 0, false, 0 end
C_Container = { GetContainerNumSlots = function(bag) return bag == 0 and 16 or 0 end, GetContainerItemInfo = function() end }

function check(ok, msg) assert(ok, tostring(msg) .. " (lastError " .. tostring(KutzInventoryDB and KutzInventoryDB.lastError) .. ")") end
function dump(v)
  if type(v) ~= "table" then return tostring(v) end
  local keys = {}
  for k in pairs(v) do keys[#keys + 1] = k end
  table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
  local out = {}
  for _, k in ipairs(keys) do out[#out + 1] = (type(k) == "number" and "" or (tostring(k) .. "=")) .. dump(v[k]) end
  return "{" .. table.concat(out, ",") .. "}"
end
-- the saved table written as Lua, the way the exporter reads it
local function lit(v, depth)
  local t = type(v)
  if t == "string" then return string.format("%q", v) end
  if t == "number" then
    if v == math.floor(v) and math.abs(v) < 2^53 then return string.format("%d", v) end
    return string.format("%.17g", v)
  end
  if t == "boolean" then return tostring(v) end
  if t ~= "table" then return "nil" end
  assert((depth or 0) < 40, "too deep")
  local keys = {}
  for k in pairs(v) do keys[#keys + 1] = k end
  table.sort(keys, function(a, b)
    if type(a) == type(b) then return a < b end
    return type(a) == "number"
  end)
  local out = {}
  for _, k in ipairs(keys) do out[#out + 1] = "[" .. lit(k) .. "] = " .. lit(v[k], (depth or 0) + 1) end
  return "{" .. table.concat(out, ", ") .. "}"
end
OUT = {}
function keep() OUT[#OUT + 1] = "KutzInventoryDB = " .. lit(KutzInventoryDB) .. "\\n" end
function login() emit("ADDON_LOADED", "KutzInventory"); emit("PLAYER_LOGIN"); emit("PLAYER_ENTERING_WORLD") end
`;

function script({ setup = "", test = "" }) {
  const load = addonSources().map(([f, src]) =>
    `assert(load(${luaLong(src)}, "@${f}", "t", G))("KutzInventory", NS)`).join("\n");
  return `${PRELUDE}\n${setup}\nNS = {}\n${load}\n${test}\n`;
}
function luaLong(s) {
  let eq = "=";
  while (s.includes("]" + eq + "]")) eq += "=";
  return "[" + eq + "[" + s + "]" + eq + "]";
}

// runs each chunk in its own Lua state; prints FAIL with the error; returns { ok, out } (out: every keep() of every chunk)
function run(chunks) {
  let ok = true;
  const out = [];
  for (const chunk of chunks) {
    const L = lauxlib.luaL_newstate();
    lualib.luaL_openlibs(L);
    if (lauxlib.luaL_dostring(L, to_luastring(chunk)) !== 0) {
      console.log("FAIL " + to_jsstring(lua.lua_tostring(L, -1)));
      ok = false;
      continue;
    }
    lua.lua_getglobal(L, to_luastring("OUT"));
    for (let i = 1; ; i++) {
      lua.lua_rawgeti(L, -1, i);
      if (lua.lua_isnil(L, -1)) { lua.lua_pop(L, 1); break; }
      out.push(to_jsstring(lua.lua_tostring(L, -1)));
      lua.lua_pop(L, 1);
    }
  }
  return { ok, out };
}

// Identifiers and strings in the addon's code (comments are not code): the names a check may forbid
function namesInCode() {
  const luaparse = require("luaparse");
  const found = new Map();                      // name -> [file:line]
  for (const [file, src] of addonSources()) {
    const ast = luaparse.parse(src, { luaVersion: "5.1", locations: true });
    (function walk(n) {
      if (!n || typeof n !== "object") return;
      if (Array.isArray(n)) { n.forEach(walk); return; }
      let name = null;
      if (n.type === "Identifier") name = n.name;
      else if (n.type === "StringLiteral") name = n.value != null ? n.value : String(n.raw).slice(1, -1);
      if (name) {
        if (!found.has(name)) found.set(name, []);
        found.get(name).push(`${file}:${n.loc ? n.loc.start.line : "?"}`);
      }
      for (const k of Object.keys(n)) if (k !== "loc" && k !== "range") walk(n[k]);
    })(ast.body);
  }
  return found;
}

// The fake client and the addon's files as separate chunks, for tools that time each step (bench_memory.js,
// bench_events.js). addonChunk(transform) may rewrite a file's source first (transform(file, src) -> src).
const prelude = () => PRELUDE;
const addonChunk = (transform) => addonSources().map(([f, src]) =>
  `assert(load(${luaLong(transform ? transform(f, src) : src)}, "@${f}", "t", G))("KutzInventory", NS)`).join("\n");

module.exports = { run, script, tocFiles, namesInCode, prelude, addonChunk, luaLong };
