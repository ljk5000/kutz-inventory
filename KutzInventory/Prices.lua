-- KutzInventory / Prices: what crafting materials and products cost, for the exporter's profit maths.
--
-- Account-wide, in KutzInventoryDB.prices:
--   vendor[itemID] = { price = copper per item, vendor = NPC name, limited = true|nil, t = time }   what a vendor sells it for
--   sell[itemID]   = copper per item                                                               what a vendor pays you (the game's sell price)
--                    read again once each session, so a price the game changed is replaced
--   ah[house][itemID] = { p = {3 lowest unit prices}, q = {their quantities}, n = result rows seen, t = time }
--                    p empty = searched and none listed. An item that never answered is not stored at all.
--   ah[house][itemID] also has c, s = the item's class / subclass (C_Item.GetItemInfoInstant), for AH categories,
--                    e = the equip slot token for gear (INVTYPE_HEAD, ...), and name = the item's name from the
--                    whole-AH download (its first field; never the seller) or, if the game had not cached it, from
--   names[itemID]  = item names learned so far (account-wide), filled in after each whole-AH read.
--   ah[house][itemID].supply = { complete, lots = "buyout,count,stacks,variant;..." } after a whole-AH read: every
--                    buyout stack (see LotsText). Older saves have lots = { { buyout, count, stacks, variant }, ... }.
--   At rest (after a logout, and from the first load of an older save) each ah[house][itemID] is one string, see
--                    PackAH below; a scan in this session writes tables. tools/convert.js reads both.
--   scans[house]   = { startedAt, finishedAt, method = "full"|"search"|"legacy", complete, queued, answered,
--                      houseSource = "npc"|"zone"|"player", addonVersion, region,
--                      scope = "all"|"crafting", rows = listings in the whole-AH download }   the last scan of that house
--
-- /kinv ah: the whole-AH download (ReplicateItems), keeping the 3 cheapest of EVERY item. It replaces that house's
-- prices, since an item missing from it is not listed. Only the count, buyout and item ID of each listing are read,
-- never the seller. The game allows it about once every 15 minutes. /kinv ah slow: crafting items, one search each.
--   house = "<realm>|<alliance|horde|neutral>", e.g. "Example Realm|alliance" (realm as GetRealmName gives it)
--
-- Which auction house: the auctioneer's own faction (UnitFactionGroup("npc")), else the neutral towns by subzone
-- (Booty Bay, Gadgetzan, Everlook), else the character's faction. houseSource says which one decided.
-- Until 1.3.0, ah[itemID] had no house. On first load those prices move to "<realm>|<faction>" if every recorded
-- character shares one realm and faction (the scanner must have been one of them); otherwise they are dropped.
--
-- Vendor prices are recorded whenever you open a vendor. AH prices come from /kinv ah while the auction house is
-- open: it reads the whole AH in one go (the game allows that about every 15 minutes; otherwise, or with
-- /kinv ah slow, it searches item by item) for every material and product of every recipe your characters know (and the ones they could
-- learn), one item at a time at the pace the game allows, and keeps the 3 cheapest listings. Items a vendor always
-- has are skipped (the vendor price is used for those); limited-stock ones are scanned too. Nothing here runs unless a vendor or the AH is open.

local ADDON, ns = ...

local function Plain(v)
    if v == nil then return nil end
    if issecretvalue and issecretvalue(v) then return nil end
    return v
end
local function Try(fn, ...)
    if type(fn) ~= "function" then return nil end
    local ok, a, b, c, d, e, f, g, h, i, j, k, l = pcall(fn, ...)
    if ok then return a, b, c, d, e, f, g, h, i, j, k, l end
end
local function Say(msg)
    if ns.Say then ns.Say(msg) else print("|cffd8b84aKutzInventory|r: " .. msg) end
end

-- Before 1.3.0 the AH prices were one account-wide table keyed by item ID. Move them to their house, if we can tell.
local function MigrateLegacyAH(p, chars)
    local legacy, count = {}, 0
    for k, v in pairs(p.ah) do
        if type(k) == "number" and type(v) == "table" then legacy[k] = v; count = count + 1 end
    end
    if count == 0 then return end
    for k in pairs(legacy) do p.ah[k] = nil end
    local realm, faction, same = nil, nil, true
    for _, c in pairs(chars or {}) do
        if type(c) == "table" then
            if realm == nil then realm, faction = c.realm, c.faction
            elseif c.realm ~= realm or c.faction ~= faction then same = false end
        end
    end
    if not (same and type(realm) == "string" and (faction == "Alliance" or faction == "Horde")) then return end
    local key = realm .. "|" .. string.lower(faction)
    local into = p.ah[key] or {}
    p.ah[key] = into
    local first, last = nil, 0
    for id, v in pairs(legacy) do
        if not into[id] or (into[id].t or 0) < (v.t or 0) then into[id] = v end
        local t = tonumber(v.t) or 0
        first = math.min(first or t, t); last = math.max(last, t)
    end
    if not p.scans[key] then
        p.scans[key] = { startedAt = first, finishedAt = last, method = "legacy", complete = false,
                         queued = count, answered = count, houseSource = "player" }
    end
end

local function P()
    local db = KutzInventoryDB
    if not db then return nil end
    db.prices = db.prices or {}
    local p = db.prices
    p.vendor, p.sell, p.ah, p.scans, p.names = p.vendor or {}, p.sell or {}, p.ah or {}, p.scans or {}, p.names or {}
    if not p.ahByHouse then
        MigrateLegacyAH(p, db.chars)
        p.ahByHouse = true
    end
    return p
end
ns.MigrateLegacyAH = MigrateLegacyAH       -- for the offline checks

---------------------------------------------------------------------------
-- AH entries at rest: one string per item instead of 3 to 5 tables. A whole-AH read is thousands of items, and a
-- table per entry (and per price list) was most of the addon's memory and most of the saved file. At logout, and at
-- the first load of an older save, every entry is packed as
--   "t|n|c|s|e|p1,p2,p3|q1,q2,q3|lots[|name]"
-- t, n, c, s, e as in the table ("" = none); lots "" = no supply, else "=" (complete) or "!" (not complete) and the
-- LotsText string; name left out = prices.names[itemID], an empty last field = no name. An entry that does not fit
-- exactly (an unknown key, a number that would not read back the same) stays a table. tools/convert.js turns both
-- shapes into the same documents. Prices of a house whose last scan is more than 30 days old are dropped.
---------------------------------------------------------------------------
local AH_KEYS = { p = true, q = true, n = true, t = true, c = true, s = true, e = true, name = true, supply = true }
local STALE_HOUSE = 30 * 24 * 3600
local PACKED_HEAD = "^([^|]*|[^|]*|[^|]*|[^|]*|[^|]*|[^|]*|[^|]*|[^|]*)(.*)$"
local function Num(x)                                   -- a number as text that reads back as the same number
    if type(x) ~= "number" or x ~= x or x == math.huge or x == -math.huge then return nil end
    if x == math.floor(x) and math.abs(x) < 2 ^ 53 then return string.format("%.0f", x) end
    return string.format("%.17g", x)
end
local function Opt(x) if x == nil then return "" end return Num(x) end
local function Count(t) local n = 0 for _ in pairs(t) do n = n + 1 end return n end
local function NumList(t)                               -- a plain list of numbers as "a,b,c"
    if type(t) ~= "table" then return nil end
    local n = Count(t)
    if n ~= #t then return nil end
    local parts = {}
    for i = 1, n do parts[i] = Num(t[i]); if not parts[i] then return nil end end
    return table.concat(parts, ",")
end
local function SupplyText(supply)
    if supply == nil then return "" end
    if type(supply) ~= "table" then return nil end
    for k in pairs(supply) do if k ~= "lots" and k ~= "complete" then return nil end end
    local lots = supply.lots
    if type(lots) == "table" then                       -- the shape before LotsText: a table per stack
        local n = Count(lots)
        if n ~= #lots then return nil end
        local parts = {}
        for i = 1, n do
            local lot = lots[i]
            if type(lot) ~= "table" then return nil end
            local b, c, k, v = lot[1], lot[2], lot[3], lot[4]
            if type(b) ~= "number" or type(c) ~= "number" or type(k) ~= "number" or type(v) ~= "string" then return nil end
            local text = b .. "," .. c .. "," .. k .. "," .. v
            -- whole numbers written out in digits (as LotsText writes them), a variant without separators
            if not text:find("^%-?%d+,%-?%d+,%-?%d+,[^,;|]*$") or Count(lot) ~= 4 then return nil end
            parts[i] = text
        end
        lots = table.concat(parts, ";")
    elseif type(lots) ~= "string" or lots:find("|", 1, true) then return nil end
    return (supply.complete == true and "=" or "!") .. lots
end
-- known = prices.names[id]. Returns the packed string, or nil when the entry must stay a table.
local function PackAH(v, known)
    if type(v) ~= "table" then return nil end
    for k in pairs(v) do if not AH_KEYS[k] then return nil end end
    local e, name = v.e, v.name
    if e ~= nil and not (type(e) == "string" and e:match("^[%w_]+$")) then return nil end
    if name ~= nil and (type(name) ~= "string" or name == "") then return nil end
    local t, n, c, s = Opt(v.t), Opt(v.n), Opt(v.c), Opt(v.s)
    local p, q, lots = NumList(v.p), NumList(v.q), SupplyText(v.supply)
    if not (t and n and c and s and p and q and lots) then return nil end
    local packed = t .. "|" .. n .. "|" .. c .. "|" .. s .. "|" .. (e or "") .. "|" .. p .. "|" .. q .. "|" .. lots
    if name == known then return packed end
    return packed .. "|" .. (name or "")
end
local function Numbers(text)
    local out = {}
    for x in text:gmatch("[^,]+") do out[#out + 1] = tonumber(x) end
    return out
end
-- the table a packed entry stands for (offline checks; the addon itself never needs to read one back)
local function UnpackAH(packed, known)
    if type(packed) ~= "string" then return packed end
    local t, n, c, s, e, p, q, lots, rest = packed:match("^([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)(.*)$")
    if not t then return nil end
    local name = known
    if rest ~= "" then name = rest:sub(2); if name == "" then name = nil end end
    local v = { t = tonumber(t), n = tonumber(n), c = tonumber(c), s = tonumber(s), e = e ~= "" and e or nil,
                p = Numbers(p), q = Numbers(q), name = name }
    if lots ~= "" then v.supply = { complete = lots:sub(1, 1) == "=", lots = lots:sub(2) } end
    return v
end
-- Packed entries without their own name use names[id]. Before names[id] changes, they keep the old one.
local function PinName(p, id, old)
    if old == nil then return end
    for _, house in pairs(p.ah) do
        local v = type(house) == "table" and house[id]
        if type(v) == "string" then
            local _, rest = v:match(PACKED_HEAD)
            if rest == "" then house[id] = v .. "|" .. old end
        end
    end
end
local function CompactAH(p, now)
    local names = p.names
    for key, house in pairs(p.ah) do
        if type(key) == "string" and type(house) == "table" then
            local s = p.scans[key]
            if now and type(s) == "table" and type(s.finishedAt) == "number" and now - s.finishedAt > STALE_HOUSE then
                p.ah[key] = nil                                -- the scan record stays: it says when the house was read
            else
                for id, v in pairs(house) do
                    if type(v) == "table" then
                        local packed = PackAH(v, names[id])
                        if packed then house[id] = packed end
                    end
                end
            end
        end
    end
end
ns.PackAH, ns.UnpackAH, ns.CompactAH = PackAH, UnpackAH, CompactAH   -- for the offline checks

---------------------------------------------------------------------------
-- which auction house this is
---------------------------------------------------------------------------
local NEUTRAL_TOWNS = { ["Booty Bay"] = true, ["Gadgetzan"] = true, ["Everlook"] = true }
local function DetectHouse()
    local npc = Plain(Try(UnitFactionGroup, "npc"))
    if npc == "Alliance" or npc == "Horde" then return string.lower(npc), "npc" end
    if npc == "Neutral" then return "neutral", "npc" end
    if NEUTRAL_TOWNS[Plain(Try(GetSubZoneText)) or ""] or NEUTRAL_TOWNS[Plain(Try(GetZoneText)) or ""] then
        return "neutral", "zone"
    end
    local me = Plain(Try(UnitFactionGroup, "player"))
    if me == "Alliance" or me == "Horde" then return string.lower(me), "player" end
    return nil, nil
end
ns.DetectHouse = DetectHouse

---------------------------------------------------------------------------
-- vendor sell prices (from the game's item info; it may need a moment to load an item)
-- Each item is asked once a session, not once ever: the game can change what a vendor pays, and a price kept from an
-- older session would stay wrong. A stored price stays until the game gives a new answer.
---------------------------------------------------------------------------
local wantSell, askedSell = {}, {}
local function RecordSell(id)
    local p = P()
    if not (p and id) or askedSell[id] then return end
    local sellPrice = Plain((select(11, Try(C_Item and C_Item.GetItemInfo or GetItemInfo, id))))
    if type(sellPrice) == "number" then p.sell[id] = sellPrice; wantSell[id] = nil; askedSell[id] = true
    else
        wantSell[id] = true
        if C_Item and C_Item.RequestLoadItemDataByID then Try(C_Item.RequestLoadItemDataByID, id) end
    end
end

ns.RecordSell = function(id) if id then pcall(RecordSell, tonumber(id)) end end

---------------------------------------------------------------------------
-- every item a recipe uses or makes, over all characters
---------------------------------------------------------------------------
local function CraftItems()
    local ids, seen = {}, {}
    local function add(id) id = tonumber(id); if id and id > 0 and not seen[id] then seen[id] = true; ids[#ids + 1] = id end end
    local function reagents(list) for _, r in pairs(list or {}) do if type(r) == "table" then add(r.itemID) end end end
    for _, c in pairs((KutzInventoryDB or {}).chars or {}) do
        for _, book in pairs(c.recipes or {}) do
            -- learned recipes of characters not logged in are saved as rows since 1.25.0 (Saved.lua): their schematics
            local learned = ns.Saved and ns.Saved.Schematics(KutzInventoryDB, book) or book.recipes or {}
            for _, r in pairs(learned) do if type(r) == "table" then add(r.outputItemID); reagents(r.reagents) end end
            -- unlearned recipes are saved once per account file since 1.21.0 (Saved.lua); an old book has its own list
            local unlearned = ns.Saved and ns.Saved.Unlearned(KutzInventoryDB, book) or book.unlearned or {}
            for _, r in pairs(unlearned) do if type(r) == "table" then add(r.outputItemID); reagents(r.reagents) end end
        end
    end
    table.sort(ids)
    return ids
end

---------------------------------------------------------------------------
-- vendor buy prices: everything the open vendor sells for gold
-- prices.vendor[itemId] = { price, vendor (name), npc (creature id), limited (true: limited stock), t (when seen),
--   also = { [another vendor's name] = { price, npc, limited, t } } }: the entry is the cheapest vendor seen; since
-- 1.21.0 every other vendor of the item stays listed under also (at most 8, the longest unseen goes).
---------------------------------------------------------------------------
local ALSO_MAX = 8
local function Also(entry, v)                   -- v: another vendor's reading of the same item
    if type(v.vendor) ~= "string" or v.vendor == "" then return end
    if type(entry.also) ~= "table" then entry.also = {} end
    entry.also[v.vendor] = { price = v.price, npc = v.npc, limited = v.limited, t = v.t }
    local n, oldest = 0, nil
    for name, x in pairs(entry.also) do
        n = n + 1
        if not oldest or (x.t or 0) < (entry.also[oldest].t or 0) then oldest = name end
    end
    if n > ALSO_MAX then entry.also[oldest] = nil end
end
-- The entry's own vendor was seen again at a higher price: a listed vendor may now be the cheaper one, and then it
-- becomes the entry (the entry is always the cheapest vendor known).
local function Cheapest(entry)
    if type(entry.also) ~= "table" then return entry end
    local best
    for name, x in pairs(entry.also) do
        if type(x) == "table" and type(x.price) == "number" and x.price < entry.price
           and (not best or x.price < entry.also[best].price) then best = name end
    end
    if not best then return entry end
    local x, also = entry.also[best], entry.also
    also[best], entry.also = nil, nil
    local top = { price = x.price, vendor = best, npc = x.npc, limited = x.limited, t = x.t, also = also }
    Also(top, entry)
    return top
end

local function ScanVendor()
    local p = P()
    if not (p and GetMerchantNumItems) then return end
    local npc = Plain(UnitName("npc"))
    local npcId = type(UnitGUID) == "function" and Plain(Try(UnitGUID, "npc")) or nil   -- the vendor's creature id, never its GUID
    npcId = type(npcId) == "string" and tonumber(npcId:match("^Creature%-%d+%-%d+%-%d+%-%d+%-(%d+)%-%x+$")) or nil
    for i = 1, (Try(GetMerchantNumItems) or 0) do
        local id = Plain(Try(GetMerchantItemID, i))
        local price, stack, available, extended
        local info = C_MerchantFrame and C_MerchantFrame.GetItemInfo and Try(C_MerchantFrame.GetItemInfo, i)
        if type(info) == "table" then
            price, stack, available, extended = info.price, info.stackCount, info.numAvailable, info.hasExtendedCost
        else
            local _, _, pr, st, av, _, _, ex = Try(GetMerchantItemInfo, i)
            price, stack, available, extended = pr, st, av, ex
        end
        price, stack = Plain(price), Plain(stack)
        if id and type(price) == "number" and price > 0 and not extended then
            local per = price / math.max(1, stack or 1)
            local old = p.vendor[id]
            local seen = { price = per, vendor = npc, npc = npcId, limited = (Plain(available) or -1) >= 0 or nil, t = time() }
            if not old or per <= old.price or old.vendor == npc then          -- the cheapest vendor is the entry itself
                seen.also = old and old.also
                if old and old.vendor ~= npc then Also(seen, old) end        -- the one it undercuts stays listed
                if type(npc) == "string" and type(seen.also) == "table" then seen.also[npc] = nil end
                seen = Cheapest(seen)
                if seen.also and next(seen.also) == nil then seen.also = nil end
                p.vendor[id] = seen
            else
                Also(old, seen)                                               -- a dearer vendor: listed beside it
            end
            RecordSell(id)
        end
    end
end

---------------------------------------------------------------------------
-- the AH scan
---------------------------------------------------------------------------
local AH = C_AuctionHouse
local scan = { queue = nil, pos = 0, waitingFor = nil, waited = 0, found = 0, none = 0, timedOut = 0, open = false,
               full = nil,                               -- full = the whole-AH download in progress (see below)
               house = nil, houseSource = nil, houseKey = nil, method = nil, startedAt = nil }
local FULL_COOLDOWN = 15 * 60                            -- the game allows one whole-AH download about every 15 minutes
local FULL_BUDGET_MS = 6                                 -- reading the download a slice at a time, so the game doesn't stutter
local FULL_ROWS_PER_FRAME = 4000                         -- the slice without debugprofilestop
local Clock = type(debugprofilestop) == "function" and debugprofilestop or nil
local runner = CreateFrame("Frame")
runner:Hide()

---------------------------------------------------------------------------
-- AH scan progress strip (lazily built onto AuctionHouseFrame on first scan)
---------------------------------------------------------------------------
local strip, stripLast, stripHideGen = nil, 0, 0
local STRIP_H, STRIP_BAR_W = 28, 170
local Finish

local function StripFont(fs, size)
    local f = STANDARD_TEXT_FONT or "Fonts\\FRIZQT__.TTF"
    fs:SetFont(f, size, "")
    if fs.GetFont and not fs:GetFont() then fs:SetFont("Fonts\\FRIZQT__.TTF", size, "") end
    if fs.SetShadowColor then fs:SetShadowColor(0, 0, 0, 0.85) end
    if fs.SetShadowOffset then fs:SetShadowOffset(1, -1) end
end

local function SetStripBar(frac, pulse, r, g, b)
    if not strip then return end
    strip.fill:SetColorTexture(r, g, b, 1)
    strip.fill:ClearAllPoints()
    if pulse then
        local pos = ((GetTime() * 0.9) % 1.4) - 0.4
        local left = math.max(0, math.min(1, pos)) * STRIP_BAR_W
        local right = math.max(0, math.min(1, pos + 0.4)) * STRIP_BAR_W
        strip.fill:SetPoint("TOPLEFT", strip.track, "TOPLEFT", left, 0)
        strip.fill:SetPoint("BOTTOMLEFT", strip.track, "BOTTOMLEFT", left, 0)
        strip.fill:SetWidth(math.max(1, right - left))
    else
        local p = math.max(0, math.min(1, frac or 0))
        strip.fill:SetPoint("TOPLEFT", strip.track, "TOPLEFT", 0, 0)
        strip.fill:SetPoint("BOTTOMLEFT", strip.track, "BOTTOMLEFT", 0, 0)
        strip.fill:SetWidth(math.max(1, math.floor(STRIP_BAR_W * p + 0.5)))
    end
end

local function EnsureStrip()
    if strip then return strip end
    local ah = AuctionHouseFrame
    if type(ah) ~= "table" or type(ah.IsShown) ~= "function" then return nil end
    local ok, f = pcall(CreateFrame, "Frame", nil, ah)
    if not ok or type(f) ~= "table" then return nil end
    strip = f
    f:SetHeight(STRIP_H)
    f:SetPoint("BOTTOMLEFT", ah, "TOPLEFT", 0, 2)
    f:SetPoint("BOTTOMRIGHT", ah, "TOPRIGHT", 0, 2)
    if f.SetFrameStrata then f:SetFrameStrata("HIGH") end

    local bg = f:CreateTexture(nil, "BACKGROUND")
    bg:SetAllPoints(f)
    bg:SetColorTexture(0.045, 0.05, 0.07, 0.96)

    local bTop = f:CreateTexture(nil, "BORDER")
    bTop:SetPoint("TOPLEFT"); bTop:SetPoint("TOPRIGHT"); bTop:SetHeight(1)
    bTop:SetColorTexture(1.00, 0.82, 0.00, 0.85)
    local bBot = f:CreateTexture(nil, "BORDER")
    bBot:SetPoint("BOTTOMLEFT"); bBot:SetPoint("BOTTOMRIGHT"); bBot:SetHeight(1)
    bBot:SetColorTexture(0.15, 0.16, 0.22, 1)
    local bLeft = f:CreateTexture(nil, "BORDER")
    bLeft:SetPoint("TOPLEFT"); bLeft:SetPoint("BOTTOMLEFT"); bLeft:SetWidth(1)
    bLeft:SetColorTexture(0.15, 0.16, 0.22, 1)
    local bRight = f:CreateTexture(nil, "BORDER")
    bRight:SetPoint("TOPRIGHT"); bRight:SetPoint("BOTTOMRIGHT"); bRight:SetWidth(1)
    bRight:SetColorTexture(0.15, 0.16, 0.22, 1)

    local stop = CreateFrame("Button", nil, f)
    stop:SetWidth(54); stop:SetHeight(20)
    stop:SetPoint("RIGHT", f, "RIGHT", -8, 0)
    local sBg = stop:CreateTexture(nil, "BACKGROUND")
    sBg:SetAllPoints(stop)
    sBg:SetColorTexture(0.14, 0.11, 0.13, 1)
    local sLabel = stop:CreateFontString(nil, "OVERLAY")
    StripFont(sLabel, 11)
    sLabel:SetPoint("CENTER")
    sLabel:SetText("Stop")
    sLabel:SetTextColor(0.95, 0.45, 0.45, 1)
    stop.bg, stop.label = sBg, sLabel
    stop:SetScript("OnEnter", function(self)
        if not (scan.full and scan.full.saving) then self.bg:SetColorTexture(0.28, 0.12, 0.14, 1) end
    end)
    stop:SetScript("OnLeave", function(self) self.bg:SetColorTexture(0.14, 0.11, 0.13, 1) end)
    stop:SetScript("OnClick", function()
        if scan.queue and not (scan.full and scan.full.saving) then
            scan.full = nil
            Finish("stopped", true)
        end
    end)
    f.stop = stop

    local track = CreateFrame("Frame", nil, f)
    track:SetWidth(STRIP_BAR_W); track:SetHeight(10)
    track:SetPoint("RIGHT", stop, "LEFT", -10, 0)
    local tBg = track:CreateTexture(nil, "BACKGROUND")
    tBg:SetAllPoints(track)
    tBg:SetColorTexture(0.075, 0.08, 0.11, 1)
    local fill = track:CreateTexture(nil, "ARTWORK")
    fill:SetColorTexture(1.00, 0.82, 0.00, 1)
    f.track, f.fill = track, fill

    local text = f:CreateFontString(nil, "OVERLAY")
    StripFont(text, 12)
    if text.SetJustifyH then text:SetJustifyH("LEFT") end
    if text.SetWordWrap then text:SetWordWrap(false) end
    text:SetTextColor(0.94, 0.95, 0.98, 1)
    text:SetPoint("LEFT", f, "LEFT", 10, 0)
    text:SetPoint("RIGHT", track, "LEFT", -10, 0)
    f.text = text

    f:Hide()
    return f
end

local function UpdateStrip(force)
    local s = EnsureStrip()
    if not s then return end
    local now = GetTime()
    if not force and now - stripLast < 0.1 then return end
    stripLast = now
    stripHideGen = stripHideGen + 1
    s:Show()
    local f = scan.full
    if f and f.saving then
        local total = math.max(1, #(scan.queue or {}))
        local done = math.min(total, math.max(0, (f.saveAt or 1) - 1))
        s.text:SetText(string.format("|cffd8b84aKutzInventory|r  Saving prices: %d / %d", done, total))
        SetStripBar(done / total, false, 1.00, 0.82, 0.00)
        if s.stop.Disable then s.stop:Disable() end
        if s.stop.SetAlpha then s.stop:SetAlpha(0.35) end
        s.stop:Show()
    elseif f and f.total then
        local total = math.max(1, f.total)
        local done = math.min(total, f.i or 0)
        s.text:SetText(string.format("|cffd8b84aKutzInventory|r  Reading AH: %d / %d", done, total))
        SetStripBar(done / total, false, 1.00, 0.82, 0.00)
        if s.stop.Enable then s.stop:Enable() end
        if s.stop.SetAlpha then s.stop:SetAlpha(1) end
        s.stop:Show()
    elseif f then
        s.text:SetText("|cffd8b84aKutzInventory|r  Waiting for AH download...")
        SetStripBar(nil, true, 1.00, 0.82, 0.00)
        if s.stop.Enable then s.stop:Enable() end
        if s.stop.SetAlpha then s.stop:SetAlpha(1) end
        s.stop:Show()
    elseif scan.queue then
        local total = math.max(1, #scan.queue)
        local done = math.min(total, scan.pos or 0)
        s.text:SetText(string.format("|cffd8b84aKutzInventory|r  Scanning crafting: %d / %d", done, total))
        SetStripBar(done / total, false, 1.00, 0.82, 0.00)
        if s.stop.Enable then s.stop:Enable() end
        if s.stop.SetAlpha then s.stop:SetAlpha(1) end
        s.stop:Show()
    end
end

local function FinishStrip(label, ok)
    if not strip then return end
    stripHideGen = stripHideGen + 1
    local gen = stripHideGen
    strip:Show()
    strip.stop:Hide()
    if ok then
        strip.text:SetText("|cff38d98cKutzInventory|r  " .. label)
        SetStripBar(1, false, 0.22, 0.85, 0.55)
    else
        strip.text:SetText("|cffffad2eKutzInventory|r  " .. label)
        SetStripBar(1, false, 1.00, 0.68, 0.18)
    end
    if C_Timer and type(C_Timer.After) == "function" then
        C_Timer.After(2.5, function()
            if strip and stripHideGen == gen and not scan.queue and not scan.full then
                strip:Hide()
            end
        end)
    end
end

local PRICE_SORT = { { sortOrder = (Enum and Enum.AuctionHouseSortOrder and Enum.AuctionHouseSortOrder.Price) or 0, reverseSort = false } }

-- The game's own item class / subclass (what the AH categories are built from) and, for gear, its equip slot
-- token (INVTYPE_HEAD, ...: how the AH splits Armor by slot). Instant: no server query.
local function ItemClass(id)
    local _, _, _, equipLoc, _, c, s = Try(C_Item and C_Item.GetItemInfoInstant, id)
    equipLoc = Plain(equipLoc)
    if type(equipLoc) ~= "string" or not equipLoc:match("^INVTYPE_[%u%d_]+$") or equipLoc == "INVTYPE_NON_EQUIP_IGNORE" then equipLoc = nil end
    return Plain(c), Plain(s), equipLoc
end

local function Save(id, prices, qtys, n, name, supply)
    local p = P()
    if not (p and scan.houseKey) then return end
    if name then                                                       -- remembered across scans (see below)
        if p.names[id] ~= name then PinName(p, id, p.names[id]); p.names[id] = name end
    else name = p.names[id] end
    local into = p.ah[scan.houseKey] or {}
    p.ah[scan.houseKey] = into
    local c, s, e = ItemClass(id)
    into[id] = { p = prices, q = qtys, n = n, t = time(), c = c, s = s, e = e, name = name, supply = supply }
    if #prices > 0 then scan.found = scan.found + 1 else scan.none = scan.none + 1 end
end

---------------------------------------------------------------------------
-- item names. The whole-AH download only names items the game already has cached, so after a whole-AH read the
-- missing ones are requested (about 100 a second, only while some are missing) and remembered in prices.names.
-- The next scan uses them; the server keeps a name it already has when a later scan omits it.
---------------------------------------------------------------------------
local wantName, nameQueue, nameQueued, namer = {}, {}, {}, nil
local function RecordName(id)
    local p = P()
    if not p then return true end
    local name = Plain(Try(C_Item and C_Item.GetItemNameByID, id))
    if type(name) ~= "string" or name == "" then return false end
    if p.names[id] ~= name then PinName(p, id, p.names[id]) end
    p.names[id], wantName[id] = name, nil
    for _, house in pairs(p.ah) do
        local v = type(house) == "table" and house[id]
        if type(v) == "table" and not v.name then v.name = name
        elseif type(v) == "string" then                               -- packed without a name: now it has names[id]
            local head, rest = v:match(PACKED_HEAD)
            if rest == "|" then house[id] = head end
        end
    end
    return true
end
local function QueueMissingNames(ids)
    local p = P()
    if not p then return end
    for _, id in ipairs(ids) do
        if not p.names[id] and not nameQueued[id] then nameQueue[#nameQueue + 1], nameQueued[id] = id, true end
    end
    if #nameQueue == 0 then return end
    if not namer then
        namer = CreateFrame("Frame")
        namer:SetScript("OnUpdate", function(self, elapsed)
            self.wait = (self.wait or 0) + elapsed
            if self.wait < 0.1 then return end
            self.wait = 0
            for _ = 1, 10 do
                local id = table.remove(nameQueue)
                if not id then self:Hide(); return end
                nameQueued[id] = nil
                if not RecordName(id) then
                    wantName[id] = true
                    Try(C_Item and C_Item.RequestLoadItemDataByID, id)
                end
            end
        end)
    end
    namer:Show()
end

local function AddonVersion()
    local get = C_AddOns and C_AddOns.GetAddOnMetadata
    return Plain(Try(get, ADDON, "Version"))
end

local function ReadCommodity(id)
    local prices, qtys = {}, {}
    local n = Plain(Try(AH.GetNumCommoditySearchResults, id)) or 0
    for i = 1, math.min(n, 3) do
        local r = Try(AH.GetCommoditySearchResultInfo, id, i)
        if r and Plain(r.unitPrice) then prices[#prices + 1] = r.unitPrice; qtys[#qtys + 1] = Plain(r.quantity) or 1 end
    end
    Save(id, prices, qtys, n)
end

local function ByUnit(a, b) return a[1] < b[1] end
local function ReadItem(itemKey)
    local id = itemKey.itemID
    local rows = {}
    local n = Plain(Try(AH.GetNumItemSearchResults, itemKey)) or 0
    for i = 1, math.min(n, 50) do
        local r = Try(AH.GetItemSearchResultInfo, itemKey, i)
        local buyout, q = r and Plain(r.buyoutAmount), r and (Plain(r.quantity) or 1)
        if buyout and buyout > 0 and q and q > 0 then rows[#rows + 1] = { buyout / q, q } end
    end
    table.sort(rows, ByUnit)
    local prices, qtys = {}, {}
    for i = 1, math.min(#rows, 3) do prices[i] = math.floor(rows[i][1] + 0.5); qtys[i] = rows[i][2] end
    Save(id, prices, qtys, n)
end

-- stopped = the scan ended early (AH closed, or /kinv ah again). complete = every queued item answered.
Finish = function(why, stopped)
    runner:Hide()
    if scan.queue then
        local answered = scan.found + scan.none
        local p = P()
        if p and scan.houseKey then
            p.scans[scan.houseKey] = {
                startedAt = scan.startedAt, finishedAt = time(), method = scan.method,
                complete = (not stopped) and answered == #scan.queue, queued = #scan.queue, answered = answered,
                houseSource = scan.houseSource, addonVersion = AddonVersion(), region = Plain(Try(GetCurrentRegion)),
                scope = scan.all and "all" or "crafting", rows = scan.rows,
            }
            -- a finished scan: an item it did not read again is from an older scan (never part of this one's prices)
            local house = not stopped and scan.startedAt and p.ah[scan.houseKey]
            if type(house) == "table" then
                for id, v in pairs(house) do
                    local t = type(v) == "table" and v.t or type(v) == "string" and tonumber(v:match("^[^|]*"))
                    if type(t) == "number" and t < scan.startedAt then house[id] = nil end
                end
            end
        end
        if scan.all and not stopped then
            Say(string.format("whole AH read: %d listings, %d different items.", scan.rows or 0, scan.found))
        end
        Say(string.format("AH scan %s: %d of %d items checked, %d listed, %d not on the AH%s. Saved on /reload or logout.",
            why or "done", answered, #scan.queue, scan.found, scan.none,
            scan.timedOut > 0 and string.format(", %d gave no answer (not recorded)", scan.timedOut) or ""))
        local label = stopped and ("AH scan " .. (why or "stopped"))
            or string.format("AH scan done: %d items (%d listed)", answered, scan.found)
        FinishStrip(label, not stopped)
    end
    scan.queue, scan.waitingFor, scan.startedAt = nil, nil, nil
end

---------------------------------------------------------------------------
-- Fast way: download every listing on the AH at once (C_AuctionHouse.ReplicateItems, Blizzard's documented call
-- to "query the entire auction house"), then keep the 3 cheapest of each item we want. Seconds instead of minutes.
---------------------------------------------------------------------------
local function ReplicateRow(i)
    local name, _, count, _, _, _, _, _, _, buyout, _, _, _, _, _, _, itemID = AH.GetReplicateItemInfo(i)
    return count, buyout, itemID, name
end

-- The stacks of one item as one string, "buyout,count,stacks,variant;..." in the order first seen (a variant is "",
-- "unknown" or "item:<digits : ->", so it never holds "," or ";"). A table per stack made the saved file about
-- 6 MB and 140,000 tables bigger, read at every login and written at every logout. tools/convert.js reads both shapes.
local function LotsText(lots)
    local parts = {}
    for k, lot in ipairs(lots) do parts[k] = string.format("%.0f,%.0f,%.0f,%s", lot[1], lot[2], lot[3], lot[4]) end
    return table.concat(parts, ";")
end

-- Past the deadline? Checked every 64 rows. Without debugprofilestop, a fixed number of rows per frame.
local function OutOfTime(deadline, done)
    if done % 64 ~= 0 then return false end
    if deadline then return Clock() > deadline end
    return done >= FULL_ROWS_PER_FRAME
end

-- After the last row: the items are saved a frame's budget at a time too (a whole-AH read is about 12,000 items).
local function SaveStep(f, deadline)
    local p = P()
    if not f.saving then
        f.saving, f.saveAt = true, 1
        scan.badRows = f.bad or 0
        if f.all then
            -- the whole AH, every item: this replaces the house's prices (an item not in it is not listed now).
            -- With unreadable listings an absent item might just be unreadable, so keep the old prices instead.
            if p and scan.houseKey and scan.badRows == 0 then p.ah[scan.houseKey] = {} end
            local ids = {}
            for id in pairs(f.rows) do ids[#ids + 1] = id end
            table.sort(ids)
            scan.queue = ids
        end
    end
    local queue, k = scan.queue, f.saveAt
    while k <= #queue do
        local id = queue[k]
        local supply = f.supply and f.supply[id]
        if supply then
            if scan.badRows > 0 then supply.complete = false end
            if type(supply.lots) == "table" then supply.lots = LotsText(supply.lots) end
        end
        local prices, qtys = {}, {}
        for j, r in ipairs(f.rows[id] or {}) do prices[j] = math.ceil(r[1]); qtys[j] = r[2] end
        Save(id, prices, qtys, f.listings[id] or 0, f.names[id], supply)
        k = k + 1
        if k <= #queue and OutOfTime(deadline, k - f.saveAt) then break end
    end
    if k <= #queue then f.saveAt = k; return end
    f.saveAt = k
    if f.all then QueueMissingNames(queue) end
    return scan.badRows > 0 and "partial" or "done"
end

local function FullStep()
    local f = scan.full
    local deadline = Clock and Clock() + FULL_BUDGET_MS
    if f.saving then return SaveStep(f, deadline) end
    if not f.total then
        if not f.readyAt then                                 -- still waiting for the download
            if GetTime() - f.started > 60 then return "timeout" end
            return
        end
        if GetTime() - f.readyAt < 1 then return end         -- let it settle
        f.total, f.i = Plain(Try(AH.GetNumReplicateItems)) or 0, 0
        if f.total == 0 then return "timeout" end
        scan.rows = f.total
        f.supply, f.lotKeys, f.class = f.supply or {}, f.lotKeys or {}, f.class or {}
    end
    local i, total, first = f.i, f.total, f.i
    local wanted, all, rows, listings, names = f.wanted, f.all, f.rows, f.listings, f.names
    local supplies, lotKeys, classes = f.supply, f.lotKeys, f.class
    while i < total do                                        -- the download is numbered from 0
        local ok, count, buyout, id, name = pcall(ReplicateRow, i)  -- count, buyout, item ID and item name: never the seller
        local readable = ok and type(id) == "number" and id >= 1 and id % 1 == 0
            and type(count) == "number" and count >= 1 and count % 1 == 0
            and (buyout == nil or (type(buyout) == "number" and buyout % 1 == 0))
        -- An unreadable listing is skipped and counted, never fatal: the rest of the download is still good.
        -- It does make the snapshot incomplete (see the end of the download below).
        if not readable then f.bad = (f.bad or 0) + 1 end
        if readable and (all or wanted[id]) and buyout and buyout > 0 then
            local unit = buyout / count
            -- Preserve every purchasable stack. Never reconstruct a stack's buyout from its rounded unit price.
            local supply = supplies[id]
            if not supply then supply = { lots = {}, complete = true }; supplies[id], lotKeys[id] = supply, {} end
            -- class asked once per item, not once per listing (an item can have thousands); false = no answer
            local c = classes[id]
            if c == nil then c = ItemClass(id) or false; classes[id] = c end
            if c == false then c = nil end
            local variant = ""
            if c == 2 or c == 4 then
                local link = Plain(Try(AH.GetReplicateItemLink, i))
                variant = type(link) == "string" and link:match("(item:[%d:%-]+)") or "unknown"
            elseif c == nil then variant = "unknown" end
            local key = buyout .. "/" .. count .. "/" .. variant
            local lot = lotKeys[id][key]
            if lot then lot[3] = lot[3] + 1 else
                lot = { buyout, count, 1, variant }
                supply.lots[#supply.lots + 1], lotKeys[id][key] = lot, lot
            end
            local top = rows[id]
            if not top then top = {}; rows[id] = top end
            listings[id] = (listings[id] or 0) + 1
            if not names[id] then name = Plain(name); if type(name) == "string" and name ~= "" then names[id] = name end end
            local n = #top
            if n < 3 or unit < top[n][1] then                 -- keep the 3 cheapest, cheapest first
                local row = n == 3 and top[3] or {}           -- full: the dearest one goes
                row[1], row[2] = unit, count
                local at = n < 3 and n + 1 or 3
                while at > 1 and unit < top[at - 1][1] do top[at] = top[at - 1]; at = at - 1 end
                top[at] = row
            end
        end
        i = i + 1
        if OutOfTime(deadline, i - first) then break end
    end
    f.i = i
    if f.i < f.total then return end
    return SaveStep(f, deadline)
end

local StartSlow                                               -- the item-by-item search, below

runner:SetScript("OnUpdate", function(_, elapsed)
    -- once the download is read, its items are saved even if the AH closes meanwhile (a part-saved house is worse)
    if not scan.open and not (scan.full and scan.full.saving) then scan.full = nil; Finish("stopped (AH closed)", true); return end
    if scan.full then
        local ok, result = pcall(FullStep)
        if (not ok or result == "timeout") and scan.all then
            scan.full = nil
            Finish("stopped: the whole-AH download did not come (the game allows it about once every 15 minutes)", true)
        elseif not ok or result == "timeout" then
            scan.full = nil
            Say("the whole-AH download did not come (the game allows it about once every 15 minutes) - searching item by item instead.")
            StartSlow(scan.queue)
        elseif result == "done" then
            scan.full = nil
            Finish("done (whole AH read)")
        elseif result == "partial" then                       -- saved, but not marked complete
            scan.full = nil
            Finish(string.format("done, but %d listings could not be read (prices saved, scan marked incomplete)", scan.badRows), true)
        end
        if scan.queue then UpdateStrip() end
        return
    end
    if scan.waitingFor then
        scan.waited = scan.waited + elapsed
        if scan.waited < 4 then UpdateStrip(); return end
        scan.timedOut = scan.timedOut + 1                   -- no answer: unknown, so nothing is recorded for it
        scan.waitingFor = nil
    end
    if AH.IsThrottledMessageSystemReady and not Try(AH.IsThrottledMessageSystemReady) then UpdateStrip(); return end
    scan.pos = scan.pos + 1
    local id = scan.queue[scan.pos]
    if not id then Finish(); return end
    local key = Try(AH.MakeItemKey, id)
    if not key then UpdateStrip(); return end
    scan.waitingFor, scan.waited = id, 0
    Try(AH.SendSearchQuery, key, PRICE_SORT, false)
    if scan.pos % 25 == 0 and not (strip and strip:IsShown()) then Say(string.format("AH scan: %d / %d ...", scan.pos, #scan.queue)) end
    UpdateStrip()
end)

StartSlow = function(queue)
    scan.queue, scan.pos, scan.found, scan.none, scan.timedOut, scan.waitingFor = queue, 0, 0, 0, 0, nil
    scan.method, scan.startedAt = "search", scan.startedAt or time()
    Say(string.format("AH scan of %d crafting items, one search each (about %d s). /kinv ah again stops it.", #queue, math.ceil(#queue * 0.6)))
    runner:Show()
    UpdateStrip(true)
end

local function LastFull() local p = P(); return p and p.lastFull or 0 end
-- slow = item by item; all = the whole-AH download keeping every item (/kinv ah all), never item by item
local function StartAH(slow, all)
    if not (AH and AH.SendSearchQuery and AH.MakeItemKey) then Say("this client has no auction house functions for addons."); return end
    if not scan.open then Say("open the auction house first, then type /kinv ah."); return end
    if scan.full and scan.full.saving then Say("saving the AH read, a moment..."); return end
    if scan.queue then scan.full = nil; Finish("stopped", true); return end   -- /kinv ah again stops it
    if not scan.houseKey then Say("could not tell which auction house this is (realm or faction unknown)."); return end
    scan.all, scan.rows = all and true or false, nil
    if all then
        if not (AH.ReplicateItems and AH.GetNumReplicateItems and AH.GetReplicateItemInfo) then
            Say("this client cannot download the whole auction house."); return
        end
        local wait = FULL_COOLDOWN - (time() - LastFull())
        if wait > 0 then
            Say(string.format("the whole-AH download is available again in %d min (the game allows one about every 15 minutes). /kinv ah slow searches your crafting items one by one now.", math.ceil(wait / 60)))
            return
        end
        scan.startedAt, scan.method = time(), "full"
        scan.queue, scan.pos, scan.found, scan.none, scan.timedOut, scan.waitingFor = {}, 0, 0, 0, 0, nil
        scan.full = { all = true, wanted = {}, rows = {}, listings = {}, names = {}, started = GetTime() }
        Try(AH.ReplicateItems)
        Say("reading the whole auction house, every item (a few seconds)...")
        runner:Show()
        UpdateStrip(true)
        return
    end
    scan.startedAt = time()
    local p = P()
    local queue = {}
    for _, id in ipairs(CraftItems()) do
        RecordSell(id)
        local v = p.vendor[id]
        if not v or v.limited then queue[#queue + 1] = id end  -- a vendor always has it: that price is used instead
    end
    if #queue == 0 then Say("no recipes recorded yet: open each profession window once (with \"show unlearned\" on), then try again."); return end
    local wait = FULL_COOLDOWN - (time() - LastFull())
    if slow or not (AH.ReplicateItems and AH.GetNumReplicateItems and AH.GetReplicateItemInfo) or wait > 0 then
        if not slow and wait > 0 and AH.ReplicateItems then
            Say(string.format("the fast whole-AH read is available again in %d min; searching item by item now.", math.ceil(wait / 60)))
        end
        StartSlow(queue)
        return
    end
    local wanted = {}
    for _, id in ipairs(queue) do wanted[id] = true end
    scan.queue, scan.pos, scan.found, scan.none, scan.timedOut, scan.waitingFor = queue, 0, 0, 0, 0, nil
    scan.method = "full"
    scan.full = { wanted = wanted, rows = {}, listings = {}, names = {}, started = GetTime() }
    Try(AH.ReplicateItems)
    Say(string.format("reading the whole auction house for %d crafting items (a few seconds)...", #queue))
    runner:Show()
    UpdateStrip(true)
end
ns.StartAH = StartAH

---------------------------------------------------------------------------
-- events
---------------------------------------------------------------------------
local ev = CreateFrame("Frame")
for _, e in ipairs({ "MERCHANT_SHOW", "MERCHANT_UPDATE", "AUCTION_HOUSE_SHOW", "AUCTION_HOUSE_CLOSED",
                     "COMMODITY_SEARCH_RESULTS_UPDATED", "ITEM_SEARCH_RESULTS_UPDATED", "GET_ITEM_INFO_RECEIVED",
                     "REPLICATE_ITEM_LIST_UPDATE", "MERCHANT_CLOSED", "ADDON_LOADED", "PLAYER_LOGOUT" }) do
    pcall(ev.RegisterEvent, ev, e)
end
local vendorPending, merchantOpen = false, false
local function VendorRetry() vendorPending = false; if merchantOpen then pcall(ScanVendor) end end
ev:SetScript("OnEvent", function(_, event, a)
    if event == "MERCHANT_SHOW" or event == "MERCHANT_UPDATE" then
        merchantOpen = true
        pcall(ScanVendor)                      -- capture ready rows now, even if the vendor closes before the retry
        if not vendorPending then
            vendorPending = true
            C_Timer.After(0.5, VendorRetry)
        end
    elseif event == "MERCHANT_CLOSED" then merchantOpen = false
    elseif event == "ADDON_LOADED" or event == "PLAYER_LOGOUT" then
        -- pack the AH entries (an older save's at its first load, this session's scans at logout)
        if event == "PLAYER_LOGOUT" or a == ADDON then
            local p = KutzInventoryDB and P()
            if p then pcall(CompactAH, p, time()) end
        end
    elseif event == "AUCTION_HOUSE_SHOW" then
        scan.open = true
        local house, source = DetectHouse()
        local realm = ns.RealmName and ns.RealmName() or Plain(Try(GetRealmName)) -- the saved name when the game gives none
        scan.house, scan.houseSource = house, source
        scan.houseKey = (house and type(realm) == "string" and realm ~= "") and (realm .. "|" .. house) or nil
    elseif event == "AUCTION_HOUSE_CLOSED" then
        scan.open = false
        if strip and not (scan.full and scan.full.saving) then stripHideGen = stripHideGen + 1; strip:Hide() end
    elseif event == "COMMODITY_SEARCH_RESULTS_UPDATED" then
        if scan.waitingFor and a == scan.waitingFor then scan.waitingFor = nil; pcall(ReadCommodity, a) end
    elseif event == "ITEM_SEARCH_RESULTS_UPDATED" then
        if scan.waitingFor and type(a) == "table" and a.itemID == scan.waitingFor then scan.waitingFor = nil; pcall(ReadItem, a) end
    elseif event == "REPLICATE_ITEM_LIST_UPDATE" then
        if scan.full then
            if not scan.full.readyAt then                    -- the game's wait starts now; remembered across /reload
                local p = P()
                if p then p.lastFull = time() end
            end
            scan.full.readyAt = GetTime()                    -- settled 1 s after the last update
        end
    elseif event == "GET_ITEM_INFO_RECEIVED" then
        if a and wantSell[a] then RecordSell(a) end
        if a and wantName[a] then RecordName(a) end
    end
end)
