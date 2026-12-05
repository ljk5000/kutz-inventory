-- KutzInventory / Forget (1.24.0): /kinv forget sets a character's record aside, for a character you deleted.
-- The addon never removes a record by itself, so every upload would carry a deleted character for ever.
--
--   /kinv forget                    lists the records (number, key, level, class, last played) and the ones set aside
--   /kinv forget <number or key>    says what forgetting it does
--   /kinv forget <key> confirm              does it (the key typed out; a list number only explains)
--   /kinv forget undo <key>         brings it back
--
-- Setting aside moves KutzInventoryDB.chars[key] to KutzInventoryDB.forgotten[key] (with forgottenAt). Nothing is
-- deleted. The exporter reads only chars, so the next upload no longer has it. Its key stays taken (KutzInventory.lua
-- CharacterKey): a new character of the same name never gets it. Its unlearned-recipe lists keep their shared records
-- (Saved.lua Books). Logging in on its GUID brings it back by itself (KutzInventory.lua PLAYER_LOGIN).
-- The logged-in character is refused.

local ADDON, ns = ...

local PREFIX = "|cffd8b84aKutzInventory|r: "
local function Say(msg) print(PREFIX .. msg) end

local function DB()
    local db = KutzInventoryDB
    if type(db) ~= "table" or type(db.chars) ~= "table" then return nil end
    return db
end

local function Keys(t)
    local keys = {}
    for key, c in pairs(type(t) == "table" and t or {}) do
        if type(key) == "string" and type(c) == "table" then keys[#keys + 1] = key end
    end
    table.sort(keys)
    return keys
end

local function Ago(t)
    if type(t) ~= "number" then return "never" end
    local s = time() - t
    if s < 7200 then return math.max(0, math.floor(s / 60)) .. " min ago" end
    if s < 172800 then return math.floor(s / 3600) .. " h ago" end
    return math.floor(s / 86400) .. " days ago"
end

local function Describe(key, c)
    return string.format("%s (%s %s), last played %s", key, tostring(c.level or "?"), tostring(c.class or "?"), Ago(c.lastSeen))
end

local function Find(db, what)                    -- a number from the list or a key -> key, record
    local keys = Keys(db.chars)
    local n = tonumber(what)
    if n and keys[n] then return keys[n], db.chars[keys[n]] end
    for _, key in ipairs(keys) do
        if key == what or key:lower() == what:lower() then return key, db.chars[key] end
    end
end

local function List(db)
    local keys, me = Keys(db.chars), ns.CharacterKey and ns.CharacterKey()
    Say("records in this account's file (|cffaaaaaa/kinv forget <number>|r says what forgetting one does):")
    for i, key in ipairs(keys) do
        print(string.format("  %d. %s%s", i, Describe(key, db.chars[key]), key == me and "  |cff888888(you)|r" or ""))
    end
    local gone = Keys(db.forgotten)
    if #gone > 0 then
        print("  Set aside (|cffaaaaaa/kinv forget undo <key>|r brings one back):")
        for _, key in ipairs(gone) do print("    " .. key .. ", set aside " .. Ago(db.forgotten[key].forgottenAt)) end
    end
end

local function Explain(key, c)
    Say("forgetting " .. Describe(key, c) .. ":")
    print("  - The record is set aside, not deleted, and the next upload no longer has it. On cr0m its page goes; progress lines stay.")
    print("  - If another record has the same name, that one shows again. Raid and guild names are not hidden: use Settings > Data > Forget on cr0m for that.")
    print("  - Another account's file that still holds it keeps sending it. Logging in on the character brings it back.")
    print("  Type |cffaaaaaa/kinv forget " .. key .. " confirm|r to do it.")
end

local function Forget(db, key, c)
    if type(db.forgotten) ~= "table" then db.forgotten = {} end
    if db.forgotten[key] ~= nil then Say(key .. " is already set aside."); return end
    c.forgottenAt = time()
    db.forgotten[key], db.chars[key] = c, nil
    Say(key .. " is set aside; your next upload no longer has it. |cffaaaaaa/kinv forget undo " .. key .. "|r brings it back.")
end

local function Undo(db, what)
    local key
    for _, k in ipairs(Keys(db.forgotten)) do
        if k == what or k:lower() == what:lower() then key = k end
    end
    if not key then Say("nothing set aside as " .. what .. ". |cffaaaaaa/kinv forget|r lists them."); return end
    if db.chars[key] ~= nil then Say(key .. " has a record again; the one set aside stays aside."); return end
    local c = db.forgotten[key]
    c.forgottenAt = nil
    db.chars[key], db.forgotten[key] = c, nil
    if next(db.forgotten) == nil then db.forgotten = nil end
    Say(key .. " is back; it goes up with your next upload.")
end

local function ForgetCommand(msg)
    local rest = (msg or ""):match("^%s*[Ff][Oo][Rr][Gg][Ee][Tt](.*)$")
    if not rest or not (rest == "" or rest:match("^%s")) then return false end
    local db = DB()
    if not db then return true end
    rest = rest:gsub("^%s+", ""):gsub("%s+$", "")
    if rest == "" then List(db); return true end
    local undo = rest:match("^[Uu][Nn][Dd][Oo]%s+(.+)$")
    if undo then Undo(db, undo); return true end
    local what, confirm = rest:match("^(.-)%s+([Cc][Oo][Nn][Ff][Ii][Rr][Mm])$")
    what = what or rest
    if confirm and tonumber(what) then confirm = nil end   -- confirm takes the key, never a list number: explain instead
    local key, c = Find(db, what)
    if not key then Say("no record " .. what .. ". |cffaaaaaa/kinv forget|r lists them."); return true end
    if key == (ns.CharacterKey and ns.CharacterKey()) then
        Say(key .. " is the character you are playing; it can't be forgotten while you are logged in on it.")
        return true
    end
    if confirm then Forget(db, key, c) else Explain(key, c) end
    return true
end
ns.ForgetCommand = ForgetCommand
