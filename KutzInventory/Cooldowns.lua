-- KutzInventory / Cooldowns (1.24.0): profession cooldowns of an hour or more, and the Salt Shaker.
--
-- chars[key].cooldowns = { at, list = { entry, ... } } sorted by spell id, then item id (at most 60):
--   entry = { spellId = n | itemId = n, name, profession, readyAt, duration, group }
--   readyAt   time() when it is ready again. Absent: the profession window's own cooldown call (with the window open)
--             said this learned recipe has none. Nothing else ever removes it: a spell or item cooldown call that
--             answers 0 may only not know, so it changes nothing.
--   duration  the cooldown's full length in seconds, only from a reading taken as it began (the spell cooldown read
--             after your own cast, the Salt Shaker's after its use, at most 2 minutes in); never rewritten once saved,
--             because a reading after login can give the time left as the length
--   group     the client's shared cooldown category (SpellCategories, build 70938): one transmute puts them all on cooldown
--   at        when a read last changed what is saved (also updated.cooldowns)
-- An entry appears only once the game has been asked about it: a recipe of the list below (or any learned recipe whose
-- cooldown was once an hour or more) in your open profession window, a tracked spell you cast, a Salt Shaker in your
-- bags or bank on cooldown. Never "ready" from the catalog.
--
-- Reads: C_TradeSkillUI.GetRecipeCooldown while your own profession window is open (every learned recipe when it opens
-- or changes profession, the tracked ones after each craft); C_Spell.GetSpellCooldown (or GetSpellCooldown) for tracked
-- spells 8 s after login and after you cast one; C_Container.GetItemCooldown for the Salt Shaker after login and on
-- BAG_UPDATE_COOLDOWN. Spell and item cooldowns start on GetTime(); they become time() here, and a result that cannot be
-- (more left than the whole cooldown, a start at or below 0, or none) is dropped: a cooldown started before the PC was
-- restarted is seen only through the profession window. A new reading within 5 minutes of the saved time keeps it.
-- The profession window answers only for its own recipes (GetAllRecipeIDs): another profession's recipe is never read
-- through it. In one window read, a shared cooldown group with a member on cooldown marks no member ready.

local ADDON, ns = ...

local MIN = 3600                                 -- an hour or more
local MAX_LEFT = 10 * 86400
local JITTER = 300
local MAX_ENTRIES = 60

-- Profession spells whose cooldown is an hour or more in client build 70938 (SpellCooldowns, SkillLineAbility), with
-- their shared category (SpellCategories; false = none). Their lengths are not copied: only the game's answers count.
local SPELLS = {
    [11479] = false, [11480] = false,                             -- Transmute: Iron to Gold, Mithril to Truesilver
    [17187] = 310,                                                -- Transmute: Arcanite
    [17559] = 310, [17560] = 310, [17561] = 310, [17562] = 310,   -- the elemental transmutes
    [17563] = 310, [17564] = 310, [17565] = 310, [17566] = 310,
    [22430] = 310,                                                -- Refined Scale of Onyxia
    [1317279] = 310,                                              -- Transmute: Legionite (Forever)
    [18560] = false,                                              -- Mooncloth
}
local ITEMS = { [15846] = "Leatherworking" }    -- Salt Shaker

local function Plain(v)
    if v == nil then return nil end
    if issecretvalue and issecretvalue(v) then return nil end
    return v
end
local function Try(fn, ...)
    if type(fn) ~= "function" then return nil end
    local ok, a, b, c, d, e, f = pcall(fn, ...)
    if ok then return a, b, c, d, e, f end
end
local function Text(v)
    v = Plain(v)
    if type(v) == "string" and v ~= "" and #v <= 120 then return v end
end
local function Safely(fn)
    return function(...)
        local ok, err = pcall(fn, ...)
        if not ok and type(KutzInventoryDB) == "table" then KutzInventoryDB.lastError = "cooldowns: " .. tostring(err) end
    end
end

local function Me() local me = ns.Me and ns.Me(); return type(me) == "table" and me or nil end
local function Saved(me) return type(me.cooldowns) == "table" and type(me.cooldowns.list) == "table" and me.cooldowns.list or {} end

local function Tracked(me, spellId)
    if SPELLS[spellId] ~= nil then return true end
    for _, e in ipairs(Saved(me)) do if type(e) == "table" and e.spellId == spellId then return true end end
    return false
end

-- start (GetTime() based) and duration -> seconds left, or nil when it is not a cooldown of an hour or more that can be
local function Left(start, duration)
    start, duration = Plain(start), Plain(duration)
    if type(start) ~= "number" or type(duration) ~= "number" or duration < MIN or start <= 0 then return nil end
    local left = start + duration - GetTime()
    if left <= 0 or left > duration + 1 or left > MAX_LEFT then return nil end
    return left, math.floor(duration + 0.5)
end

-- the full length, when this reading was taken as the cooldown began (asked for by a cast or a use); else nil
local FRESH = 120
local function Full(fresh, left, full)
    if fresh and left and full and full - left <= FRESH then return full end
end

-- changes = { { spellId | itemId, name, profession, group, duration, readyAt | ready = true }, ... }: merged into the
-- saved list; saved only when something differs
local function Store(me, changes)
    local now, list, byKey = time(), {}, {}
    for _, e in ipairs(Saved(me)) do
        if type(e) == "table" and (type(e.spellId) == "number" or type(e.itemId) == "number") then
            local copy = {}
            for k, v in pairs(e) do copy[k] = v end
            list[#list + 1] = copy
            byKey[(copy.spellId and "s" .. copy.spellId) or ("i" .. copy.itemId)] = copy
        end
    end
    for _, c in ipairs(changes) do
        local key = c.spellId and ("s" .. c.spellId) or ("i" .. c.itemId)
        local e = byKey[key]
        if not e then
            e = { spellId = c.spellId, itemId = c.itemId }
            list[#list + 1], byKey[key] = e, e
        end
        e.name = c.name or e.name
        e.profession = c.profession or e.profession
        if c.duration and not e.duration then e.duration = c.duration end   -- never rewritten
        if c.group then e.group = c.group end
        if c.ready then e.readyAt = nil
        elseif c.readyAt and not (type(e.readyAt) == "number" and math.abs(e.readyAt - c.readyAt) <= JITTER) then
            e.readyAt = c.readyAt
        end
    end
    table.sort(list, function(a, b)
        if (a.spellId ~= nil) ~= (b.spellId ~= nil) then return a.spellId ~= nil end
        return (a.spellId or a.itemId) < (b.spellId or b.itemId)
    end)
    while #list > MAX_ENTRIES do table.remove(list) end
    if type(me.cooldowns) == "table" and ns.Saved and ns.Saved.Same(me.cooldowns.list, list) then return end
    me.cooldowns = { at = now, list = list }
    me.updated = me.updated or {}
    me.updated.cooldowns = now
end

local function SpellName(id)
    if C_Spell and C_Spell.GetSpellName then return Text(Try(C_Spell.GetSpellName, id)) end
    return Text(Try(GetSpellInfo, id))
end

-- one spell's cooldown from the spell cooldown call: a change, or nil
local function SpellReading(id, now, fresh)
    local start, duration
    if C_Spell and C_Spell.GetSpellCooldown then
        local info = Try(C_Spell.GetSpellCooldown, id)
        if type(info) == "table" then start, duration = info.startTime, info.duration end
    else
        start, duration = Try(GetSpellCooldown, id)
    end
    local left, full = Left(start, duration)
    if not left then return nil end
    return { spellId = id, name = SpellName(id), group = SPELLS[id] or nil, duration = Full(fresh, left, full),
             readyAt = now + math.floor(left + 0.5) }
end

-- tracked spells this character has (saved entries) plus the ones named; cast: the spell just cast (its length counts)
local function ReadSpells(extra, cast)
    local me = Me()
    if not me then return end
    local now, changes, seen = time(), {}, {}
    local ids = {}
    for _, e in ipairs(Saved(me)) do if type(e) == "table" and type(e.spellId) == "number" then ids[#ids + 1] = e.spellId end end
    for _, id in ipairs(extra or {}) do ids[#ids + 1] = id end
    for _, id in ipairs(ids) do
        if not seen[id] then
            seen[id] = true
            local c = SpellReading(id, now, id == cast)
            if c then changes[#changes + 1] = c end
        end
    end
    if #changes > 0 then Store(me, changes) end
end

local loginAt = nil
local function ReadItems(fresh)
    local me = Me()
    if not me then return end
    local now, changes = time(), {}
    for id, profession in pairs(ITEMS) do
        local have = Plain(Try(GetItemCount, id, true))
        if type(have) == "number" and have > 0 then
            local start, duration
            if C_Container and C_Container.GetItemCooldown then start, duration = Try(C_Container.GetItemCooldown, id)
            else start, duration = Try(GetItemCooldown, id) end
            local left, full = Left(start, duration)
            if left then
                local name = C_Item and C_Item.GetItemNameByID and Text(Try(C_Item.GetItemNameByID, id)) or Text(Try(GetItemInfo, id))
                fresh = fresh and loginAt and GetTime() - loginAt > 60   -- not the burst after login
                changes[#changes + 1] = { itemId = id, name = name, profession = profession, duration = Full(fresh, left, full),
                                          readyAt = now + math.floor(left + 0.5) }
            end
        end
    end
    if #changes > 0 then Store(me, changes) end
end

-- The open profession window: all = every learned recipe (on opening), else only the tracked ones (after a craft)
local windowOpen = false
local function ReadWindow(all)
    local T, me = C_TradeSkillUI, Me()
    if not (me and windowOpen and T and T.GetRecipeCooldown and T.GetRecipeInfo) then return end
    if Try(T.IsTradeSkillLinked) or Try(T.IsTradeSkillGuild) or Try(T.IsNPCCrafting) then return end   -- not yours
    if T.IsTradeSkillReady and not Try(T.IsTradeSkillReady) then return end
    local prof = Try(T.GetBaseProfessionInfo)
    local profession = type(prof) == "table" and Text(prof.professionName) or nil
    -- this window's own recipes: the only ids it is asked about (it may answer for others too, wrongly)
    local own = Try(T.GetAllRecipeIDs)
    if type(own) ~= "table" then return end
    local inWindow, ids = {}, {}
    for _, id in ipairs(own) do
        id = Plain(id)
        if type(id) == "number" then inWindow[id] = true; if all then ids[#ids + 1] = id end end
    end
    if not all then
        for id in pairs(SPELLS) do ids[#ids + 1] = id end
        for _, e in ipairs(Saved(me)) do if type(e) == "table" and type(e.spellId) == "number" then ids[#ids + 1] = e.spellId end end
    end
    local now, changes, seen = time(), {}, {}
    for _, id in ipairs(ids) do
        if inWindow[id] and not seen[id] then
            seen[id] = true
            local info = Try(T.GetRecipeInfo, id)
            if type(info) == "table" and Plain(info.learned) == true then
                local ok, left, isDay, charges, maxCharges = pcall(T.GetRecipeCooldown, id)
                left, isDay, maxCharges = Plain(left), Plain(isDay), Plain(maxCharges)
                local name = Text(info.name)
                if ok and type(left) == "number" and left > 0 and left <= MAX_LEFT and (left >= MIN or isDay == true or Tracked(me, id)) then
                    changes[#changes + 1] = { spellId = id, name = name, profession = profession, group = SPELLS[id] or nil,
                                              readyAt = now + math.floor(left + 0.5) }
                elseif ok and Tracked(me, id) and (left == 0 or (left == nil and type(maxCharges) == "number")) then
                    -- the window's own answer for this learned recipe: no cooldown
                    changes[#changes + 1] = { spellId = id, name = name, profession = profession, group = SPELLS[id] or nil, ready = true }
                end
            end
        end
    end
    -- a shared group with a member on cooldown in this read: no member of it is ready (the others are left as saved)
    local busy = {}
    for _, c in ipairs(changes) do if c.group and c.readyAt then busy[c.group] = true end end
    local kept = {}
    for _, c in ipairs(changes) do if not (c.ready and c.group and busy[c.group]) then kept[#kept + 1] = c end end
    if #kept > 0 then Store(me, kept) end
end

local waiting = {}
local function Soon(key, delay, fn)
    if waiting[key] then return end
    waiting[key] = true
    C_Timer.After(delay, Safely(function() waiting[key] = nil; fn() end))
end

local handlers = {}
function handlers.PLAYER_LOGIN()
    loginAt = GetTime()
    Soon("login", 8, function() ReadSpells(); ReadItems() end)
end
function handlers.TRADE_SKILL_SHOW() windowOpen = true; Soon("all", 2, function() ReadWindow(true) end) end
handlers.TRADE_SKILL_DATA_SOURCE_CHANGED = handlers.TRADE_SKILL_SHOW
handlers.NEW_RECIPE_LEARNED = function() if windowOpen then handlers.TRADE_SKILL_SHOW() end end
function handlers.TRADE_SKILL_CLOSE() windowOpen = false end
function handlers.TRADE_SKILL_LIST_UPDATE() if windowOpen then Soon("tracked", 3, function() ReadWindow(false) end) end end
function handlers.UNIT_SPELLCAST_SUCCEEDED(unit, _, spellId)
    spellId = Plain(spellId)
    if unit ~= "player" or type(spellId) ~= "number" then return end
    local me = Me()
    if not me or not Tracked(me, spellId) then return end
    Soon("cast" .. spellId, 2, function()
        ReadSpells({ spellId }, spellId)
        if windowOpen then ReadWindow(false) end
    end)
end
-- BAG_UPDATE_COOLDOWN fires on any item or ability cooldown, many in a fight: nothing without a tracked item in the
-- bags or bank, and in combat one read once it ends
local itemsAfterCombat = false
local function ReadItemsNow() ReadItems(true) end
local function Carried()
    for id in pairs(ITEMS) do
        local have = Plain(Try(GetItemCount, id, true))
        if type(have) == "number" and have > 0 then return true end
    end
    return false
end
function handlers.BAG_UPDATE_COOLDOWN()
    if waiting.items or not Carried() then return end
    if Plain(Try(InCombatLockdown)) == true then itemsAfterCombat = true; return end
    Soon("items", 2, ReadItemsNow)
end
function handlers.PLAYER_REGEN_ENABLED()
    if itemsAfterCombat then itemsAfterCombat = false; Soon("items", 2, ReadItemsNow) end
end
handlers.PLAYER_LEAVING_WORLD = handlers.TRADE_SKILL_CLOSE

local ev = CreateFrame("Frame")
for _, e in ipairs({ "PLAYER_LOGIN", "TRADE_SKILL_SHOW", "TRADE_SKILL_DATA_SOURCE_CHANGED", "NEW_RECIPE_LEARNED", "TRADE_SKILL_CLOSE",
                     "TRADE_SKILL_LIST_UPDATE", "BAG_UPDATE_COOLDOWN", "PLAYER_LEAVING_WORLD", "PLAYER_REGEN_ENABLED" }) do
    pcall(ev.RegisterEvent, ev, e)              -- an event this client lacks is simply skipped
end
-- only the player's casts where the client can filter them (the handler checks the unit either way)
if not (type(ev.RegisterUnitEvent) == "function" and pcall(ev.RegisterUnitEvent, ev, "UNIT_SPELLCAST_SUCCEEDED", "player")) then
    pcall(ev.RegisterEvent, ev, "UNIT_SPELLCAST_SUCCEEDED")
end
ev:SetScript("OnEvent", function(_, event, ...)
    local h = handlers[event]
    if not h then return end
    local ok, err = pcall(h, ...)
    if not ok and type(KutzInventoryDB) == "table" then KutzInventoryDB.lastError = "cooldowns " .. event .. ": " .. tostring(err) end
end)
