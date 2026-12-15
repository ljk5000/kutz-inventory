-- KutzInventory: two shapes of the saved file that keep it small. Plain table work, no game API.
--
-- 1. Recipes not learned yet, saved once per account file (1.21.0). The profession window lists the same hundreds of
--    unlearned recipes for every character that has the profession, and each character used to keep its own copy
--    (734 kB of a 6.17 MB file on six characters). Now:
--      KutzInventoryDB.recipeBook[recipeID] = the record, once
--      chars[key].recipes[profession].unlearnedIds = { 461653, 461654, { recipeID = ..., ... }, ... }
--    A number means "the shared record of that recipe id"; a table is a record that differs from the shared one (kept
--    whole, so nothing is ever merged away). The list keeps the window's order. Learned recipes: see 3.
--    Readers call ns.Saved.Unlearned(db, book); tools/convert.js writes the same export from either shape.
--
-- 2. Statistics per day (1.21.0): chars[key].statistics stays the newest full list; chars[key].statDays[day][id] is the
--    value a statistic had when it was seen changed on that day (day = days since 1970, UTC), for the last 30 days.
--
-- 4. Unlearned recipes' reagents at rest (1.25.0): see Saved.PackReagents below.

local ADDON, ns = ...

local Saved = {}
ns.Saved = Saved

Saved.STAT_DAYS = 30                           -- days of changed statistics kept per character
Saved.STAT_DAY_MAX = 400                       -- at most this many values in one day

-- the same value: same type, and for tables the same keys with the same values (records are small and shallow)
local function Same(a, b, depth)
    if a == b then return true end
    if type(a) ~= "table" or type(b) ~= "table" then return false end
    depth = depth or 0
    if depth > 8 then return false end
    for k, v in pairs(a) do if not Same(v, b[k], depth + 1) then return false end end
    for k in pairs(b) do if a[k] == nil then return false end end
    return true
end
Saved.Same = Same

local function RecipeId(u)
    local id = type(u) == "table" and u.recipeID
    if type(id) == "number" and id >= 1 and id == math.floor(id) then return id end
end

-- 4. Unlearned recipes' reagents at rest (1.25.0). The shared records in db.recipeBook, and the records a list keeps
--    whole, hold their reagents as one string in place of the list of tables (thousands of small tables on a file with
--    several crafters): entries joined by \30, each "quantity\31required\31itemID\31currencyID\31name\31alternatives\31slot",
--    alternatives joined by \29. An empty field was not there; required "1" is true. A list with anything else in it
--    (another field, an empty name, a separator inside a name, a number that is not a small whole one) stays a table.
--    Packed at ADDON_LOADED and PLAYER_LOGOUT; Saved.Unlearned hands readers the list of tables, and tools/convert.js
--    unpacks it for the export.
local R_ENTRY, R_LIST, R_SUB = string.char(31), string.char(30), string.char(29)
local REAGENT = { "quantity", "required", "itemID", "currencyID", "name", "alternatives", "slot" }
local REAGENT_AT = {}
for i, k in ipairs(REAGENT) do REAGENT_AT[k] = i end
local REAGENT_ROW = "^" .. string.rep("([^" .. R_ENTRY .. "]*)" .. R_ENTRY, #REAGENT - 1) .. "([^" .. R_ENTRY .. "]*)$"

local function Whole31(x) return type(x) == "number" and x >= 0 and x < 2147483648 and x == math.floor(x) end

local function PackReagent(x)
    if type(x) ~= "table" then return nil end
    for k in pairs(x) do if not REAGENT_AT[k] then return nil end end
    local f = {}
    for i, k in ipairs(REAGENT) do
        local v = x[k]
        if v == nil then f[i] = ""
        elseif k == "required" then
            if v ~= true then return nil end
            f[i] = "1"
        elseif k == "name" or k == "slot" then
            if type(v) ~= "string" or v == "" or v:find("[\29-\31]") then return nil end
            f[i] = v
        elseif k == "alternatives" then
            if type(v) ~= "table" or #v == 0 then return nil end
            local n, ids = 0, {}
            for _ in pairs(v) do n = n + 1 end
            if n ~= #v then return nil end
            for j = 1, n do
                if not Whole31(v[j]) then return nil end
                ids[j] = string.format("%d", v[j])
            end
            f[i] = table.concat(ids, R_SUB)
        else
            if not Whole31(v) then return nil end
            f[i] = string.format("%d", v)
        end
    end
    return table.concat(f, R_ENTRY)
end

-- a reagent list -> its string, or nil when the string could not say exactly what the list says
local function PackReagents(list)
    if type(list) ~= "table" or #list == 0 then return nil end
    local n = 0
    for _ in pairs(list) do n = n + 1 end
    if n ~= #list then return nil end
    local out = {}
    for i = 1, n do
        out[i] = PackReagent(list[i])
        if not out[i] then return nil end
    end
    return table.concat(out, R_LIST)
end

local function UnpackReagents(text)
    local list = {}
    for e in (text .. R_LIST):gmatch("(.-)" .. R_LIST) do
        local f = { e:match(REAGENT_ROW) }
        if #f == #REAGENT then
            local x = {}
            for i, k in ipairs(REAGENT) do
                local v = f[i]
                if v ~= "" then
                    if k == "required" then x[k] = true
                    elseif k == "name" or k == "slot" then x[k] = v
                    elseif k == "alternatives" then
                        local a = {}
                        for id in v:gmatch("[^" .. R_SUB .. "]+") do a[#a + 1] = tonumber(id) end
                        x[k] = a
                    else x[k] = tonumber(v) end
                end
            end
            list[#list + 1] = x
        end
    end
    return list
end

-- a recipe record as readers want it: a packed reagent list made a list of tables again (a copy; the saved one stays)
local function WholeRecipe(u)
    if type(u) ~= "table" or type(u.reagents) ~= "string" then return u end
    local out = {}
    for k, v in pairs(u) do out[k] = v end
    out.reagents = UnpackReagents(u.reagents)
    return out
end
Saved.WholeRecipe = WholeRecipe

-- two recipe records say the same, either of them with its reagents packed
local function SameRecipe(a, b)
    local ra, rb = type(a) == "table" and a.reagents, type(b) == "table" and b.reagents
    if type(ra) ~= "string" and type(rb) ~= "string" then return Same(a, b) end
    if type(ra) ~= "string" then ra = PackReagents(ra) end
    if type(rb) ~= "string" then rb = PackReagents(rb) end
    if ra == nil or ra ~= rb then return false end
    for k, v in pairs(a) do if k ~= "reagents" and not Same(v, b[k]) then return false end end
    for k in pairs(b) do if a[k] == nil then return false end end
    return true
end
Saved.SameRecipe = SameRecipe

-- every character's every profession book, the ones set aside with /kinv forget (db.forgotten, 1.24.0) too: their lists
-- still name shared records, and /kinv forget undo must bring them back whole
local function Books(db, fn)
    for _, chars in ipairs({ db.chars, db.forgotten }) do
        for _, c in pairs(type(chars) == "table" and chars or {}) do
            if type(c) == "table" and type(c.recipes) == "table" then
                for _, book in pairs(c.recipes) do if type(book) == "table" then fn(book) end end
            end
        end
    end
end

-- A list of unlearned records -> its saved form. The first record seen for an id becomes the shared one. A record that
-- differs from the shared one replaces it (the newer reading wins), and every list that meant the old one gets the old
-- record spelled out, so no list changes what it says. The same id twice in one list: the second is spelled out.
function Saved.Share(db, list)
    if type(db.recipeBook) ~= "table" then db.recipeBook = {} end
    local book, out, mine = db.recipeBook, {}, {}
    for i, u in ipairs(list) do
        local id = RecipeId(u)
        if not id or mine[id] then out[i] = u
        else
            local shared = book[id]
            if shared == nil then book[id] = u
            elseif not SameRecipe(shared, u) then
                Books(db, function(b)
                    local ids = b.unlearnedIds
                    if type(ids) == "table" then
                        for j = 1, #ids do if ids[j] == id then ids[j] = shared end end
                    end
                end)
                book[id] = u
            end
            out[i], mine[id] = id, true
        end
    end
    return out
end

-- A profession book's unlearned records, whichever way they are saved (a list that names a missing id skips it)
function Saved.Unlearned(db, book)
    if type(book) ~= "table" then return {} end
    local ids = book.unlearnedIds
    if type(ids) ~= "table" then return type(book.unlearned) == "table" and book.unlearned or {} end
    local shared, out = type(db) == "table" and type(db.recipeBook) == "table" and db.recipeBook or {}, {}
    for i = 1, #ids do
        local u = ids[i]
        if type(u) == "number" then u = shared[u] end
        if type(u) == "table" then out[#out + 1] = WholeRecipe(u) end
    end
    return out
end

-- Every unlearned record's reagents packed where the string says exactly what the list says (4. above). Returns how
-- many lists it packed.
function Saved.PackReagents(db)
    if type(db) ~= "table" then return 0 end
    local n = 0
    local function Pack(u)
        if type(u) == "table" and type(u.reagents) == "table" then
            local text = PackReagents(u.reagents)
            if text then u.reagents, n = text, n + 1 end
        end
    end
    if type(db.recipeBook) == "table" then for _, u in pairs(db.recipeBook) do Pack(u) end end
    Books(db, function(b)
        if type(b.unlearnedIds) == "table" then for _, u in ipairs(b.unlearnedIds) do Pack(u) end end
    end)
    return n
end

-- Shared records no list names any more are dropped
function Saved.Sweep(db)
    if type(db.recipeBook) ~= "table" then return end
    local used = {}
    Books(db, function(b)
        if type(b.unlearnedIds) == "table" then
            for _, u in ipairs(b.unlearnedIds) do if type(u) == "number" then used[u] = true end end
        end
    end)
    for id in pairs(db.recipeBook) do if not used[id] then db.recipeBook[id] = nil end end
    if next(db.recipeBook) == nil then db.recipeBook = nil end
end

-- Saved files from before 1.21.0: every book's own unlearned list becomes ids. Characters and professions in name
-- order, so the same file always migrates the same way. Returns how many lists it moved.
function Saved.MigrateRecipes(db)
    if type(db) ~= "table" or type(db.chars) ~= "table" then return 0 end
    local keys, moved = {}, 0
    for key, c in pairs(db.chars) do
        if type(c) == "table" and type(c.recipes) == "table" then keys[#keys + 1] = key end
    end
    table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
    for _, key in ipairs(keys) do
        local names = {}
        for name, book in pairs(db.chars[key].recipes) do
            if type(book) == "table" and type(book.unlearned) == "table" and book.unlearnedIds == nil then names[#names + 1] = name end
        end
        table.sort(names, function(a, b) return tostring(a) < tostring(b) end)
        for _, name in ipairs(names) do
            local book = db.chars[key].recipes[name]
            local n, dense = 0, true
            for k in pairs(book.unlearned) do n = n + 1 end
            for i = 1, n do if type(book.unlearned[i]) ~= "table" then dense = false end end
            if dense then                       -- holes, or entries that are not records: not a list the addon wrote, left as it is
                book.unlearnedIds = Saved.Share(db, book.unlearned)
                book.unlearned = nil
                moved = moved + 1
            end
        end
    end
    return moved
end

-- 3. Learned recipes at rest (1.25.0). A learned recipe's schematic (name, icon, category, product, reagents) is the
--    same for every character that knows it; only its link, difficulty colour and skill-ups are the character's own.
--    While the game is running the logged-in character's books stay whole; everyone else's, and the saved file, hold
--      KutzInventoryDB.learnedBook[recipeID] = the record without recipeID / link / difficulty / skillUps / canSkillUp
--      chars[key].recipes[profession].learned = { "recipeID\31difficulty\31skillUps\31canSkillUp\31link", ..., { whole record }, ... }
--    in place of the book's recipes list. A string names the shared schematic; an empty field is a value that was not
--    there; canSkillUp "1" is true. A record that differs from the shared schematic, or does not fit that line, stays
--    whole in the list, so nothing is merged away. tools/convert.js writes the same export from either shape.
local SEP = string.char(31)
local ROW = "^(%d+)" .. SEP .. "([^" .. SEP .. "]*)" .. SEP .. "([^" .. SEP .. "]*)" .. SEP .. "([^" .. SEP .. "]*)" .. SEP .. "(.*)$"
local OWN = { recipeID = true, link = true, difficulty = true, skillUps = true, canSkillUp = true }

local function Small(x) return x == nil or (type(x) == "number" and x >= 0 and x < 2147483648 and x == math.floor(x)) end
local function Field(x) if x == nil then return "" end return string.format("%d", x) end

-- r -> its row, or nil when the row could not say exactly what r says
local function Row(r)
    local id = RecipeId(r)
    if not id or id >= 2147483648 or not Small(r.difficulty) or not Small(r.skillUps) then return nil end
    if not (r.canSkillUp == nil or r.canSkillUp == true) then return nil end
    local link = r.link
    if link ~= nil and (type(link) ~= "string" or link == "" or link:find(SEP, 1, true)) then return nil end
    return string.format("%d", id) .. SEP .. Field(r.difficulty) .. SEP .. Field(r.skillUps) .. SEP
           .. (r.canSkillUp and "1" or "") .. SEP .. (link or ""), id
end

-- the shared schematic says the same as r without its own fields
local function SameStatic(shared, r)
    for k, v in pairs(r) do if not OWN[k] and not Same(v, shared[k]) then return false end end
    for k in pairs(shared) do if r[k] == nil then return false end end
    return true
end

-- every book, characters and professions in name order (so the same file always packs the same way)
local function SortedBooks(db, fn)
    for _, chars in ipairs({ db.chars, db.forgotten }) do
        if type(chars) == "table" then
            local keys = {}
            for key, c in pairs(chars) do if type(c) == "table" and type(c.recipes) == "table" then keys[#keys + 1] = key end end
            table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
            for _, key in ipairs(keys) do
                local names = {}
                for name, book in pairs(chars[key].recipes) do if type(book) == "table" then names[#names + 1] = name end end
                table.sort(names, function(a, b) return tostring(a) < tostring(b) end)
                for _, name in ipairs(names) do fn(chars[key].recipes[name], key) end
            end
        end
    end
end

-- a list the addon wrote: 1..n all records, nothing else
local function Dense(list)
    local n = 0
    for k in pairs(list) do n = n + 1 end
    for i = 1, n do if type(list[i]) ~= "table" then return false end end
    return true
end

-- Every book's whole recipes list -> its learned rows (skip: a character key whose books stay whole, the logged-in one).
-- learnedBook is rebuilt: schematics the saved rows still name, then the first record seen for each new id.
function Saved.ShareLearned(db, skip)
    if type(db) ~= "table" then return 0 end
    local old, new, moved = type(db.learnedBook) == "table" and db.learnedBook or {}, {}, 0
    SortedBooks(db, function(book)
        if type(book.learned) ~= "table" then return end
        for _, r in ipairs(book.learned) do
            local id = type(r) == "string" and tonumber(r:match("^(%d+)" .. SEP))
            if id and old[id] then new[id] = old[id] end
        end
    end)
    SortedBooks(db, function(book, key)
        if key == skip or book.learned ~= nil or type(book.recipes) ~= "table" or not Dense(book.recipes) then return end
        local rows = {}
        for i, r in ipairs(book.recipes) do
            local row, id = Row(r)
            local shared = id and new[id]
            if row and shared == nil then
                for k in pairs(OWN) do r[k] = nil end     -- the record itself becomes the shared schematic
                new[id], rows[i] = r, row
            elseif row and SameStatic(shared, r) then rows[i] = row
            else rows[i] = r end
        end
        book.learned, book.recipes = rows, nil
        moved = moved + 1
    end)
    db.learnedBook = next(new) ~= nil and new or nil
    return moved
end

-- one learned row -> the whole record (nil: a row naming a schematic the file no longer has)
local function Whole(shared, r)
    if type(r) == "table" then return r end
    if type(r) ~= "string" then return nil end
    local id, difficulty, skillUps, can, link = r:match(ROW)
    local s = id and shared[tonumber(id)]
    if type(s) ~= "table" then return nil end
    local out = {}
    for k, v in pairs(s) do out[k] = v end
    out.recipeID, out.difficulty, out.skillUps = tonumber(id), tonumber(difficulty), tonumber(skillUps)
    out.canSkillUp = can == "1" or nil
    out.link = link ~= "" and link or nil
    return out
end

-- c's books back to whole recipes lists (the logged-in character's, at login)
function Saved.UnshareLearned(db, c)
    if type(db) ~= "table" or type(c) ~= "table" or type(c.recipes) ~= "table" then return end
    local shared = type(db.learnedBook) == "table" and db.learnedBook or {}
    for _, book in pairs(c.recipes) do
        if type(book) == "table" and type(book.learned) == "table" and book.recipes == nil then
            local list = {}
            for _, r in ipairs(book.learned) do list[#list + 1] = Whole(shared, r) end
            book.recipes, book.learned = list, nil
        end
    end
end

-- A book's learned recipes for readers that need only the schematic (product, reagents): whole records, or for a row
-- the shared schematic itself (no link, difficulty or skill-ups). No copies.
function Saved.Schematics(db, book)
    if type(book) ~= "table" then return {} end
    if type(book.learned) ~= "table" then return type(book.recipes) == "table" and book.recipes or {} end
    local shared, out = type(db) == "table" and type(db.learnedBook) == "table" and db.learnedBook or {}, {}
    for _, r in ipairs(book.learned) do
        if type(r) == "table" then out[#out + 1] = r
        elseif type(r) == "string" then
            local s = shared[tonumber(r:match("^(%d+)") or "")]
            if type(s) == "table" then out[#out + 1] = s end
        end
    end
    return out
end

-- how many learned recipes a book holds, in either shape
function Saved.LearnedCount(book)
    if type(book) ~= "table" then return 0 end
    return #(type(book.learned) == "table" and book.learned or type(book.recipes) == "table" and book.recipes or {})
end

-- c: a character's saved table; list: the statistics just read ({ id, value, ... }); today: days since 1970.
-- Before c.statistics is replaced: the values that differ from the last list go under today. A first reading has
-- nothing to differ from and records no day.
function Saved.StatDays(c, list, today)
    if type(c) ~= "table" or type(list) ~= "table" or type(today) ~= "number" then return end
    local days = type(c.statDays) == "table" and c.statDays or nil
    if type(c.statistics) == "table" and #c.statistics > 0 then
        local old = {}
        for _, s in ipairs(c.statistics) do if type(s) == "table" and s.id ~= nil then old[s.id] = s.value end end
        local n = 0
        if days and type(days[today]) == "table" then for _ in pairs(days[today]) do n = n + 1 end end
        for _, s in ipairs(list) do
            local id, value = type(s) == "table" and s.id, type(s) == "table" and s.value
            if type(id) == "number" and (type(value) == "number" or type(value) == "string") and old[id] ~= value then
                if not days then days = {}; c.statDays = days end
                local day = days[today]
                if type(day) ~= "table" then day = {}; days[today] = day end
                if day[id] ~= nil or n < Saved.STAT_DAY_MAX then
                    if day[id] == nil then n = n + 1 end
                    day[id] = value
                end
            end
        end
    end
    Saved.PruneStatDays(c, today)
end

function Saved.PruneStatDays(c, today)
    if type(c) ~= "table" or type(c.statDays) ~= "table" then return end
    for day in pairs(c.statDays) do
        if type(day) ~= "number" or day <= today - Saved.STAT_DAYS or day > today then c.statDays[day] = nil end
    end
    if next(c.statDays) == nil then c.statDays = nil end
end
