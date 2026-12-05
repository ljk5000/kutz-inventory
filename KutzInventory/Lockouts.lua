-- KutzInventory / Lockouts (1.24.0): the instances this character is saved to, as the game's Raid Info lists them.
--
-- chars[key].lockouts = { at, list = { lockout, ... } } in the game's order (at most 30):
--   lockout = { name, map, difficulty, raid, resetAt, killed, total, bosses = { { name, killed }, ... } }
--   name, difficulty (id), raid (boolean), map (the instance's map id, return 14 when the client gives it), killed and
--   total (encounters), bosses (GetSavedInstanceEncounterInfo, only when every one answered; boss names are the game's)
--   resetAt    time() + the seconds the game says are left; kept as saved when a new reading is within 5 minutes of it
--   at         when a read last changed what is saved (also updated.lockouts). list = {} means read, saved to nothing.
-- Asks with RequestRaidInfo 5 s after login and 5 s after a boss kill; reads only on UPDATE_INSTANCE_INFO, the game's
-- answer, and only once this session has asked (a count read before it means nothing). Entries the game lists but no
-- longer locks, or locks with no time left, are left out. A lockout read again whose bosses did not answer keeps the
-- saved boss list when it is the same lockout (name, map, difficulty, reset time within 5 minutes, encounters done).

local ADDON, ns = ...

local MAX_LOCKOUTS, MAX_BOSSES = 30, 40
local JITTER = 300
local MAX_RESET = 31 * 86400

local function Plain(v)
    if v == nil then return nil end
    if issecretvalue and issecretvalue(v) then return nil end
    return v
end
local function Try(fn, ...)
    if type(fn) ~= "function" then return nil end
    local ok, a, b, c, d, e, f, g, h, i, j, k, l, m, n = pcall(fn, ...)
    if ok then return a, b, c, d, e, f, g, h, i, j, k, l, m, n end
end
local function Int(v, min)
    v = Plain(v)
    if type(v) == "number" and v == math.floor(v) and v >= (min or 0) and v <= 2147483647 then return v end
end
local function Text(v)
    v = Plain(v)
    if type(v) == "string" and v ~= "" and #v <= 120 then return v end
end
local function Safely(fn)
    return function(...)
        local ok, err = pcall(fn, ...)
        if not ok and type(KutzInventoryDB) == "table" then KutzInventoryDB.lastError = "lockouts: " .. tostring(err) end
    end
end

local function Bosses(i, total)
    if not total or total < 1 then return nil end
    local bosses = {}
    for j = 1, math.min(total, MAX_BOSSES) do
        local name, _, killed = Try(GetSavedInstanceEncounterInfo, i, j)
        name, killed = Text(name), Plain(killed)
        if not name or type(killed) ~= "boolean" then return nil end    -- all or none
        bosses[#bosses + 1] = { name = name, killed = killed }
    end
    return bosses
end

-- the saved instances now, or nil when the game's answer could not be read in full
local function ReadAll(now)
    local n = Int(Try(GetNumSavedInstances), 0)
    if not n then return nil end
    local list = {}
    for i = 1, n do
        local name, _, reset, difficulty, locked, _, _, isRaid, _, _, numEncounters, progress, _, map = Try(GetSavedInstanceInfo, i)
        name, reset, locked, isRaid = Text(name), Plain(reset), Plain(locked), Plain(isRaid)
        if not name then return nil end
        if locked == true then
            if type(reset) ~= "number" or reset > MAX_RESET or type(isRaid) ~= "boolean" then return nil end
        end
        if locked == true and reset > 0 then          -- reset <= 0: expired, still listed; left out
            local total = Int(numEncounters, 0)
            local killed = Int(progress, 0)
            if total and killed and killed > total then killed = nil end
            list[#list + 1] = { name = name, map = Int(map, 1), difficulty = Int(difficulty, 0), raid = isRaid,
                                resetAt = now + math.floor(reset + 0.5), killed = killed, total = total, bosses = Bosses(i, total) }
            if #list == MAX_LOCKOUTS then break end
        end
    end
    return list
end

local function Read()
    local me = ns.Me and ns.Me()
    if type(me) ~= "table" then return end
    local now = time()
    local list = ReadAll(now)
    if not list then return end
    local old = type(me.lockouts) == "table" and type(me.lockouts.list) == "table" and me.lockouts.list or {}
    for _, e in ipairs(list) do                 -- the same lockout read again keeps its saved reset time
        for _, o in ipairs(old) do
            if type(o) == "table" and o.name == e.name and o.map == e.map and o.difficulty == e.difficulty
               and type(o.resetAt) == "number" and math.abs(o.resetAt - e.resetAt) <= JITTER then
                e.resetAt = o.resetAt
                if e.bosses == nil and type(o.bosses) == "table" and o.killed == e.killed and o.total == e.total then
                    e.bosses = o.bosses               -- the game did not name the bosses this time
                end
                break
            end
        end
    end
    if type(me.lockouts) == "table" and ns.Saved and ns.Saved.Same(me.lockouts.list, list) then return end
    me.lockouts = { at = now, list = list }
    me.updated = me.updated or {}
    me.updated.lockouts = now
end

local asked, reading, requested = false, false, false   -- requested: this session has asked the game
local function Ask(delay)
    if asked or type(RequestRaidInfo) ~= "function" then return end
    asked = true
    C_Timer.After(delay, Safely(function() asked = false; requested = true; RequestRaidInfo() end))
end

local handlers = {}
function handlers.PLAYER_LOGIN() Ask(5) end
function handlers.ENCOUNTER_END(_, _, _, _, success)
    success = Plain(success)
    if success == 1 or success == true then Ask(5) end
end
function handlers.UPDATE_INSTANCE_INFO()
    if reading or not requested then return end
    reading = true
    C_Timer.After(1, Safely(function() reading = false; Read() end))
end

local ev = CreateFrame("Frame")
for _, e in ipairs({ "PLAYER_LOGIN", "ENCOUNTER_END", "UPDATE_INSTANCE_INFO" }) do
    pcall(ev.RegisterEvent, ev, e)              -- an event this client lacks is simply skipped
end
ev:SetScript("OnEvent", function(_, event, ...)
    local h = handlers[event]
    if not h then return end
    local ok, err = pcall(h, ...)
    if not ok and type(KutzInventoryDB) == "table" then KutzInventoryDB.lastError = "lockouts " .. event .. ": " .. tostring(err) end
end)
