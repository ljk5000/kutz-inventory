-- KutzInventory / Mail (1.24.0): what waits in this character's mailbox, read while the mailbox is open.
--
-- chars[key].mail = { at, total, list = { mail, ... } }, the mails in the inbox's order (the first 50; this client can list more):
--   mail = { expiresAt, returns = true|nil, kind = "sold"|"won"|"own"|nil, cod = true|nil, money = copper|nil,
--            items = { { id, link, name, count, quality, icon }, ... } }   (at most 16 items)
--   expiresAt  time() + days left, rounded to the hour; the same mail read again keeps its saved time when the new one
--              is within two hours of it, so a visit with nothing changed rewrites nothing
--   returns    the game would send it back to its sender instead of deleting it (InboxItemCanDelete is false)
--   kind       sold / won: an auction house invoice; own: sent by one of this account file's characters. Decided in
--              memory: no sender name, no subject and no cash-on-delivery amount is ever saved
--   total      the server's count of mails (it can hold more than the client lists)
--   at         when a read last changed what is saved (also updated.mail)
-- Never calls GetInboxText (it marks the mail read), TakeInboxItem, TakeInboxMoney, ReturnInboxItem or DeleteInboxItem:
-- reading changes nothing in the mailbox. A read the client has not answered in full saves nothing; a mail already past
-- its expiry (days left below 0) is left out. link is the short form "|cffRRGGBB|Hitem:<id>|h[Name]|h|r" (no suffix or
-- level). The same mail read again with its items' names not loaded yet (a cold item cache after a restart) keeps the
-- saved name, link, icon and quality of each item that is the same item in the same place.

local ADDON, ns = ...

local MAX_MAILS, MAX_ITEMS = 50, 16
local DAY, HOUR = 86400, 3600
local JITTER = 2 * HOUR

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

local mailOpen, readAt, retried = false, nil, false

local function Safely(fn)                      -- a timer's work: an error is noted, never raised
    return function()
        local ok, err = pcall(fn)
        if not ok and type(KutzInventoryDB) == "table" then KutzInventoryDB.lastError = "mail: " .. tostring(err) end
    end
end

-- a name without spaces, hyphens or apostrophes, lower case: "Example Realm" and "ExampleRealm" are the same realm
local function Norm(s) return type(s) == "string" and (s:lower():gsub("[%s%-']", "")) or nil end

-- this account file's characters (set-aside ones too) as a set of "name|realm", normalised; built once per inbox read
local function OwnSet()
    local set, db = {}, KutzInventoryDB
    for _, chars in ipairs({ type(db) == "table" and db.chars, type(db) == "table" and db.forgotten }) do
        for _, c in pairs(type(chars) == "table" and chars or {}) do
            local name, realm = type(c) == "table" and Norm(c.name), type(c) == "table" and Norm(c.realm)
            if name and realm then set[name .. "|" .. realm] = true end
        end
    end
    return set
end

-- true when sender is one of this account file's characters (set-aside ones too), on this realm or the named one
local function Own(sender, realm, set)
    sender = Plain(sender)
    if type(sender) ~= "string" or sender == "" then return false end
    local name, other = sender:match("^([^%-]+)%-(.+)$")
    name = Norm(name or sender)
    local where = Norm(other or realm)
    return name ~= nil and where ~= nil and (set or OwnSet())[name .. "|" .. where] == true
end

-- An item link's colour as rrggbb. WoW Forever writes the item's quality instead of a colour, "|cnIQ2:|Hitem:..." (2 =
-- uncommon); older links write the colour itself, "|cff1eff00|Hitem:...". The short link keeps the colour form for both.
local QUALITY_COLOUR = { [0] = "9d9d9d", "ffffff", "1eff00", "0070dd", "a335ee", "ff8000", "e6cc80", "00ccff" }
local function LinkColour(link)
    local colour = link:match("|c[fF][fF](%x%x%x%x%x%x)")
    if colour then return colour:lower() end
    local quality = link:match("|cnIQ(%d):")
    return quality and QUALITY_COLOUR[tonumber(quality)] or nil
end
local function Short(link)                     -- "|cffRRGGBB|Hitem:<id>|h[Name]|h|r", or nil
    if type(link) ~= "string" then return nil end
    local colour, id = LinkColour(link), link:match("|Hitem:(%d+)")
    local name = link:match("|h%[([^%]|]+)%]|h")
    if not (colour and id and name) or #name > 120 then return nil end
    return "|cff" .. colour .. "|Hitem:" .. id .. "|h[" .. name .. "]|h|r"
end

local function Kind(i, sender, realm, own)     -- own: a table that gets OwnSet() the first time it is needed
    local invoice = Plain(Try(GetInboxInvoiceInfo, i))
    if invoice == "seller" or invoice == "seller_temp_invoice" then return "sold" end
    if invoice == "buyer" then return "won" end
    if not own.set then own.set = OwnSet() end
    if Own(sender, realm, own.set) then return "own" end
end

-- one mail's attachments, or nil when the client has not given them all yet
local function Items(i, expected)
    local items = {}
    for j = 1, MAX_ITEMS do
        local name, itemID, icon, count, quality = Try(GetInboxItem, i, j)
        local link = Plain(Try(GetInboxItemLink, i, j))
        if type(link) ~= "string" or link == "" then link = nil end
        local id = Int(itemID, 1) or (link and tonumber(link:match("item:(%d+)")))
        if id then
            count = Int(count, 1)
            if not count then return nil end         -- an item without its count: not loaded yet
            name = Plain(name)
            local q = Int(quality, 0)
            icon = Plain(icon)
            items[#items + 1] = { id = id, link = Short(link), name = type(name) == "string" and name ~= "" and name or nil,
                                  count = count, quality = q, icon = (type(icon) == "number" or type(icon) == "string") and icon or nil }
        end
    end
    expected = Plain(expected)
    if type(expected) == "number" and #items < math.min(expected, MAX_ITEMS) then return nil end
    if expected == true and #items == 0 then return nil end
    return items
end

local function Signature(m)                    -- everything but the expiry
    local parts = { tostring(m.kind), tostring(m.cod), tostring(m.returns), tostring(m.money) }
    for _, it in ipairs(m.items) do parts[#parts + 1] = type(it) == "table" and tostring(it.id) .. "x" .. tostring(it.count) or "?" end
    return table.concat(parts, ",")
end

-- the inbox now, or nil when it could not be read in full
local function ReadInbox(now, realm)
    local shown, total = Try(GetInboxNumItems)
    shown, total = Int(shown, 0), Int(total, 0)
    if not shown then return nil end
    local list, own = {}, {}
    for i = 1, math.min(shown, MAX_MAILS) do
        local _, _, sender, _, money, cod, daysLeft, itemCount = Try(GetInboxHeaderInfo, i)
        daysLeft = Plain(daysLeft)
        if type(daysLeft) ~= "number" or daysLeft > 400 then return nil end
        if daysLeft >= 0 then                      -- below 0: expired, about to go; left out
            local items = Items(i, itemCount)
            if not items then return nil end
            local canDelete = Plain(Try(InboxItemCanDelete, i))
            cod = Plain(cod)
            list[#list + 1] = {
                expiresAt = math.floor((now + daysLeft * DAY) / HOUR + 0.5) * HOUR,
                returns = canDelete == false or nil,
                kind = Kind(i, sender, realm, own),
                cod = type(cod) == "number" and cod > 0 or nil,
                money = Int(money, 1),
                items = items,
            }
        end
    end
    return list, total
end

local Read
Read = Safely(function()
    readAt = nil
    local me = ns.Me and ns.Me()
    if not mailOpen or type(me) ~= "table" then return end
    local now = time()
    local list, total = ReadInbox(now, me.realm)
    if not list then
        if not retried then retried = true; C_Timer.After(2, Read) end   -- once; the next inbox update tries again
        return
    end
    retried = false
    local old = type(me.mail) == "table" and type(me.mail.list) == "table" and me.mail.list or {}
    local used, bySig = {}, {}                  -- the saved mails by signature, each signature built once
    for n, o in ipairs(old) do
        if type(o) == "table" and type(o.items) == "table" and type(o.expiresAt) == "number" then
            local sig = Signature(o)
            bySig[sig] = bySig[sig] or {}
            bySig[sig][#bySig[sig] + 1] = n
        end
    end
    for _, m in ipairs(list) do                 -- the same mail read again keeps its saved expiry
        for _, n in ipairs(bySig[Signature(m)] or {}) do
            local o = old[n]
            if not used[n] and math.abs(o.expiresAt - m.expiresAt) <= JITTER then
                used[n] = true
                m.expiresAt = o.expiresAt
                for j, it in ipairs(m.items) do      -- names not loaded yet: the saved ones of the same item stay
                    local was = o.items[j]
                    if type(was) == "table" and was.id == it.id then
                        if it.name == nil then it.name = was.name end
                        if it.link == nil then it.link = was.link end
                        if it.icon == nil then it.icon = was.icon end
                        if it.quality == nil then it.quality = was.quality end
                    end
                end
                break
            end
        end
    end
    local saved = type(me.mail) == "table" and me.mail or {}
    if saved.total == total and ns.Saved and ns.Saved.Same(saved.list, list) then return end
    me.mail = { at = now, total = total, list = list }
    me.updated = me.updated or {}
    me.updated.mail = now
end)

local function Want(delay)
    if readAt then return end
    readAt = true
    C_Timer.After(delay or 1, Read)
end

local MAIL_INTERACTION = 17                    -- Enum.PlayerInteractionType.MailInfo

local handlers = {}
function handlers.MAIL_SHOW() mailOpen = true; retried = false end
function handlers.MAIL_CLOSED()
    if mailOpen and readAt then Read() end      -- a read still waiting: the inbox as it was left (often just emptied)
    mailOpen = false
end
function handlers.MAIL_INBOX_UPDATE() if mailOpen then Want(1) end end
function handlers.PLAYER_INTERACTION_MANAGER_FRAME_SHOW(kind) if kind == MAIL_INTERACTION then handlers.MAIL_SHOW() end end
function handlers.PLAYER_INTERACTION_MANAGER_FRAME_HIDE(kind) if kind == MAIL_INTERACTION then mailOpen = false end end
function handlers.PLAYER_LEAVING_WORLD() mailOpen = false end   -- nothing read while the world unloads

local ev = CreateFrame("Frame")
for _, e in ipairs({ "MAIL_SHOW", "MAIL_CLOSED", "MAIL_INBOX_UPDATE", "PLAYER_INTERACTION_MANAGER_FRAME_SHOW",
                     "PLAYER_INTERACTION_MANAGER_FRAME_HIDE", "PLAYER_LEAVING_WORLD" }) do
    pcall(ev.RegisterEvent, ev, e)              -- an event this client lacks is simply skipped
end
ev:SetScript("OnEvent", function(_, event, ...)
    local h = handlers[event]
    if not h then return end
    local ok, err = pcall(h, ...)
    if not ok and type(KutzInventoryDB) == "table" then KutzInventoryDB.lastError = "mail " .. event .. ": " .. tostring(err) end
end)
