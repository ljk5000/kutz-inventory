// Offline check for KutzInventory/Prices.lua: AH prices stored per auction house, the scan record, the
// pre-1.3.0 migration rule, and that an item which never answered is not recorded as "none listed".
"use strict";
const fs = require("fs");
const path = require("path");
const { lua, lauxlib, lualib, to_luastring, to_jsstring } = require("fengari");

const source = fs.readFileSync(path.join(__dirname, "..", "KutzInventory", "Prices.lua"), "utf8");

const code = `
local function fresh(env)
  -- a tiny fake game; env overrides per case
  local frames, clock, now = {}, 0, 1700000000
  local G = {}
  setmetatable(G, { __index = _G })
  G.AuctionHouseFrame = env.ah
  G.CreateFrame = function()
    local f = { scripts = {}, shown = false }
    function f:SetScript(n, fn) self.scripts[n] = fn end
    function f:RegisterEvent() return true end
    function f:Show() self.shown = true end
    function f:Hide() self.shown = false end
    if env.ah then
      local function noop() end
      function f:IsShown() return self.shown end
      function f:SetEnabled(v) self.enabled = v end
      function f:Enable() self.enabled = true end
      function f:Disable() self.enabled = false end
      for _, m in ipairs({ "SetHeight", "SetWidth", "SetPoint", "ClearAllPoints", "SetAllPoints", "SetFrameStrata", "SetAlpha" }) do
        f[m] = noop
      end
      function f:CreateTexture()
        local t = {}
        function t:SetColorTexture(r, g, b, a) self._color = { r, g, b, a } end
        function t:SetWidth(w) self._width = w end
        for _, m in ipairs({ "SetPoint", "ClearAllPoints", "SetAllPoints", "SetHeight" }) do t[m] = noop end
        return t
      end
      function f:CreateFontString()
        local fs = { _text = "" }
        function fs:SetText(s) self._text = tostring(s or "") end
        function fs:SetFont(p) self._font = p end
        function fs:GetFont() return self._font end
        for _, m in ipairs({ "SetPoint", "SetShadowColor", "SetShadowOffset", "SetJustifyH", "SetWordWrap", "SetTextColor" }) do fs[m] = noop end
        return fs
      end
    end
    frames[#frames + 1] = f
    return f
  end
  G.C_Timer = { After = function(_, fn) if env.timers then env.timers[#env.timers + 1] = fn end end }
  G.GetTime = function() return clock end
  G.time = function() return now end
  G.print = function() end
  G.GetRealmName = function() return env.realm end
  G.GetCurrentRegion = function() return 1 end
  G.UnitFactionGroup = function(u) if u == "npc" then return env.npc end return env.player end
  G.GetSubZoneText = function() return env.subzone or "" end
  G.GetZoneText = function() return env.zone or "" end
  G.C_AddOns = { GetAddOnMetadata = function() return "1.3.0" end }
  G.C_Item = { GetItemInfo = function(id) local v = env.sell and env.sell[id]; if v then return "Item " .. id, nil, nil, nil, nil, nil, nil, nil, nil, nil, v end return nil end, RequestLoadItemDataByID = function(id) env.requested = env.requested or {}; env.requested[id] = true end,
                GetItemNameByID = function(id) return env.cache and env.cache[id] end,
                GetItemInfoInstant = function(id) env.instant = env.instant or {}; env.instant[id] = (env.instant[id] or 0) + 1; if id == 9999 then return id, "Armor", "Plate", "INVTYPE_HEAD", 0, 4, 4 end return id, "Trade Goods", "Herb", "", 0, 7, 9 end }
  local queries = {}
  G.C_AuctionHouse = {
    SendSearchQuery = function(key) queries[#queries + 1] = key.itemID end,
    MakeItemKey = function(id) return { itemID = id } end,
    IsThrottledMessageSystemReady = function() return true end,
    GetNumCommoditySearchResults = function(id) return #(env.listings[id] or {}) end,
    GetCommoditySearchResultInfo = function(id, i) local l = env.listings[id][i]; return { unitPrice = l[1], quantity = l[2] } end,
    ReplicateItems = env.replicate and function() end or nil,
    GetNumReplicateItems = env.replicate and function() return #env.replicate end or nil,
    GetReplicateItemLink = function(i) local r = env.replicate and env.replicate[i + 1]; return r and r[4] end,
    GetReplicateItemInfo = env.replicate and function(i)
      local r = env.replicate[i + 1]
      return (r[1] ~= 4321) and ("Item " .. r[1]) or nil, nil, r[2], nil, nil, nil, nil, nil, nil, r[3], nil, "SomeBidder", nil, "SomeSeller", "SomeSeller-Realm", nil, r[1]
    end or nil,
  }
  G.debugprofilestop = env.profile
  G.KutzInventoryDB = env.db
  local chunk = assert(load(${JSON.stringify("")} .. [=====[${source}]=====], "@Prices.lua", "t", G))
  local ns = {}
  chunk("KutzInventory", ns)
  local runner, ev = frames[1], frames[2]
  local h = { ns = ns, G = G, queries = queries }
  function h.event(name, a) ev.scripts.OnEvent(ev, name, a) end
  function h.tick(dt) clock = clock + (dt or 0.1); if runner.shown then runner.scripts.OnUpdate(runner, dt or 0.1) end end
  function h.running() return runner.shown end
  function h.later(s) now = now + s end
  function h.frames() return frames end
  return h
end

local function recipeDB(chars, ah)
  return { chars = chars, prices = { vendor = {}, sell = {}, ah = ah or {} } }
end
local function char(realm, faction, items)
  local reagents = {}
  for i, id in ipairs(items) do reagents[i] = { itemID = id, quantity = 1 } end
  return { realm = realm, faction = faction, recipes = { Tailoring = { recipes = { { recipeID = 1, outputItemID = 9000, reagents = reagents } } } } }
end
local REALM = "Example Realm"

-- 1) migration: one realm + one faction -> moved to that house, with a "legacy" scan record
do
  local db = recipeDB({ a = char(REALM, "Alliance", {}), b = char(REALM, "Alliance", {}) },
                      { [2589] = { p = { 10 }, q = { 5 }, n = 1, t = 100 }, [2996] = { p = {}, q = {}, n = 0, t = 200 } })
  local h = fresh({ db = db, realm = REALM, player = "Alliance", npc = "Alliance", listings = {} })
  h.event("MERCHANT_SHOW")                                     -- any access to the price tables migrates
  local key = REALM .. "|alliance"
  assert(db.prices.ah[2589] == nil and db.prices.ah[2996] == nil, "legacy entries were left in place")
  assert(db.prices.ah[key] and db.prices.ah[key][2589].p[1] == 10, "legacy entries did not move to " .. key)
  local s = db.prices.scans[key]
  assert(s and s.method == "legacy" and s.complete == false and s.houseSource == "player" and s.startedAt == 100 and s.finishedAt == 200, "legacy scan record")
end
-- 1b) mixed factions -> dropped
do
  local db = recipeDB({ a = char(REALM, "Alliance", {}), b = char(REALM, "Horde", {}) }, { [2589] = { p = { 10 }, q = { 5 }, n = 1, t = 100 } })
  local h = fresh({ db = db, realm = REALM, player = "Alliance", npc = "Alliance", listings = {} })
  h.event("MERCHANT_SHOW")
  assert(next(db.prices.ah) == nil, "legacy prices from mixed factions were kept")
  assert(next(db.prices.scans) == nil, "a scan record was made for dropped prices")
end

-- 2) which house
do
  local h = fresh({ db = recipeDB({}), realm = REALM, player = "Alliance", npc = "Horde", listings = {} })
  local house, src = h.ns.DetectHouse(); assert(house == "horde" and src == "npc", "npc faction: " .. tostring(house) .. "/" .. tostring(src))
  h = fresh({ db = recipeDB({}), realm = REALM, player = "Alliance", npc = nil, subzone = "Booty Bay", listings = {} })
  house, src = h.ns.DetectHouse(); assert(house == "neutral" and src == "zone", "neutral town: " .. tostring(house) .. "/" .. tostring(src))
  h = fresh({ db = recipeDB({}), realm = REALM, player = "Horde", npc = nil, listings = {} })
  house, src = h.ns.DetectHouse(); assert(house == "horde" and src == "player", "player fallback: " .. tostring(house) .. "/" .. tostring(src))
end

-- 3) item-by-item: one listed, one none listed, one that never answers
do
  local db = recipeDB({ a = char(REALM, "Horde", { 100, 200, 300 }) })
  local listings = { [100] = { { 50, 3 }, { 60, 1 } }, [200] = {} }
  local h = fresh({ db = db, realm = REALM, player = "Horde", npc = "Horde", listings = listings })
  h.event("AUCTION_HOUSE_SHOW")
  h.ns.StartAH(true)
  local guard = 0
  while h.running() and guard < 500 do
    guard = guard + 1
    local before = #h.queries
    h.tick(0.1)
    if #h.queries > before then
      local id = h.queries[#h.queries]
      if id ~= 300 then h.event("COMMODITY_SEARCH_RESULTS_UPDATED", id) end      -- 300 never answers; 9000 (the product) has none listed
    end
  end
  local key = REALM .. "|horde"
  local ah, s = db.prices.ah[key], db.prices.scans[key]
  assert(ah and ah[100] and ah[100].p[1] == 50 and ah[100].q[1] == 3, "listed item not stored under the house")
  assert(ah[200] and #ah[200].p == 0, "searched-and-none-listed item not stored as p = {}")
  assert(ah[300] == nil, "an item that never answered was recorded")
  assert(ah[9000] and #ah[9000].p == 0, "the product was searched and none listed")
  assert(s and s.method == "search" and s.complete == false and s.queued == 4 and s.answered == 3, "scan record after timeouts: " .. tostring(s and s.answered))
  assert(s.houseSource == "npc" and s.addonVersion == "1.3.0" and s.region == 1 and s.startedAt and s.finishedAt, "scan record fields")
end

-- 4) the whole-AH download: every queued item answers, so the scan is complete
do
  local db = recipeDB({ a = char(REALM, "Alliance", { 100, 200 }) })
  local h = fresh({ db = db, realm = REALM, player = "Alliance", npc = "Alliance", listings = {},
                    replicate = { { 100, 2, 100 }, { 100, 1, 70 }, { 555, 1, 1 } } })      -- {itemID, count, buyout}
  h.event("AUCTION_HOUSE_SHOW")
  h.ns.StartAH(false)
  h.event("REPLICATE_ITEM_LIST_UPDATE")
  for _ = 1, 40 do if h.running() then h.tick(0.1) end end
  local key = REALM .. "|alliance"
  local ah, s = db.prices.ah[key], db.prices.scans[key]
  assert(ah and ah[100] and ah[100].p[1] == 50 and ah[100].p[2] == 70 and ah[100].n == 2, "full scan prices: " .. tostring(ah and ah[100] and ah[100].p[1]))
  assert(ah[200] and #ah[200].p == 0 and ah[555] == nil, "full scan: absent wanted item is none listed; unwanted item ignored")
  assert(s and s.method == "full" and s.complete == true and s.queued == 3 and s.answered == 3, "full scan record")
end

-- 5) a scan stopped by closing the AH is not complete
do
  local db = recipeDB({ a = char(REALM, "Alliance", { 100, 200 }) })
  local h = fresh({ db = db, realm = REALM, player = "Alliance", npc = "Alliance", listings = { [100] = { { 5, 1 } } } })
  h.event("AUCTION_HOUSE_SHOW"); h.ns.StartAH(true)
  h.tick(0.1); h.event("COMMODITY_SEARCH_RESULTS_UPDATED", h.queries[#h.queries])
  h.event("AUCTION_HOUSE_CLOSED"); h.tick(0.1)
  local s = db.prices.scans[REALM .. "|alliance"]
  assert(s and s.complete == false and s.answered == 1, "stopped scan should be incomplete")
end
-- 6) /kinv ah all: every item from the whole-AH download, replacing the house's prices, with class / subclass
do
  local key = REALM .. "|alliance"
  local db = recipeDB({ a = char(REALM, "Alliance", { 100 }) }, { [key] = { [777] = { p = { 1 }, q = { 1 }, n = 1, t = 1 } } })
  db.prices.ahByHouse = true
  local h = fresh({ db = db, realm = REALM, player = "Alliance", npc = "Alliance", listings = {},
                    replicate = { { 100, 2, 100 }, { 555, 1, 30 }, { 555, 4, 80 }, { 9999, 1, 5 } } })
  h.event("AUCTION_HOUSE_SHOW")
  h.ns.StartAH(false, true)
  h.event("REPLICATE_ITEM_LIST_UPDATE")
  for _ = 1, 40 do if h.running() then h.tick(0.1) end end
  local ah, s = db.prices.ah[key], db.prices.scans[key]
  assert(ah[777] == nil, "a whole-AH read must replace the house's older prices")
  assert(ah[555] and ah[555].p[1] == 20 and ah[555].p[2] == 30 and ah[555].n == 2, "every item is kept, not only crafting ones")
  assert(ah[9999] and ah[100] and ah[100].p[1] == 50, "all items stored")
  assert(ah[555].c == 7 and ah[555].s == 9, "item class / subclass stored")
  assert(ah[555].name == "Item 555", "item name from the download")
  assert(ah[9999].e == "INVTYPE_HEAD" and ah[555].e == nil, "equip slot stored for gear only")
  for _, r in pairs(ah) do for k, v in pairs(r) do assert(tostring(v) ~= "SomeSeller" and tostring(v) ~= "SomeSeller-Realm" and tostring(v) ~= "SomeBidder", "a seller or bidder name was stored") end end
  assert(s and s.scope == "all" and s.rows == 4 and s.complete == true and s.queued == 3 and s.answered == 3 and s.method == "full", "whole-AH scan record")
  -- again right away: the game's 15-minute wait, and no item-by-item fallback
  h.ns.StartAH(false, true)
  assert(not h.running(), "/kinv ah all within 15 minutes must not start a scan")
end
-- 7) names the download did not have: requested after a whole-AH read, remembered, used by the next scan
do
  local key = REALM .. "|alliance"
  local env = { realm = REALM, player = "Alliance", npc = "Alliance", listings = {}, cache = {},
                replicate = { { 100, 1, 10 }, { 4321, 1, 99 } } }                 -- 4321 comes without a name
  env.db = recipeDB({ a = char(REALM, "Alliance", { 100 }) })
  local h = fresh(env)
  h.event("AUCTION_HOUSE_SHOW"); h.ns.StartAH(false, true); h.event("REPLICATE_ITEM_LIST_UPDATE")
  for _ = 1, 40 do if h.running() then h.tick(0.1) end end
  local p = env.db.prices
  assert(p.ah[key][100].name == "Item 100" and p.names[100] == "Item 100", "a downloaded name is remembered")
  assert(p.ah[key][4321] and p.ah[key][4321].name == nil, "the unnamed item is stored without a name")
  local namer = h.frames()[3]
  assert(namer and namer.shown, "missing names are requested after a whole-AH read")
  namer.scripts.OnUpdate(namer, 0.2)
  assert(env.requested and env.requested[4321] and not env.requested[100], "only the missing name is requested")
  env.cache[4321] = "Copper Bar"; h.event("GET_ITEM_INFO_RECEIVED", 4321)
  assert(p.names[4321] == "Copper Bar" and p.ah[key][4321].name == "Copper Bar", "the name that arrives is recorded")
  -- 16 minutes later the download still lacks the name: the remembered one is used
  h.later(16 * 60); h.event("AUCTION_HOUSE_SHOW"); h.ns.StartAH(false, true); h.event("REPLICATE_ITEM_LIST_UPDATE")
  for _ = 1, 40 do if h.running() then h.tick(0.1) end end
  assert(p.ah[key][4321].name == "Copper Bar", "the next whole-AH scan uses the remembered name")
end
-- 8) exact stacks, tied minimum supply, rational unit prices, variants, and bid-only listings
do
  local key = REALM .. "|alliance"
  local db = recipeDB({ a = char(REALM, "Alliance", { 100 }) })
  local env = { db = db, realm = REALM, player = "Alliance", npc = "Alliance", listings = {},
    replicate = { { 100, 3, 100 }, { 100, 3, 100 }, { 100, 1, 50 }, { 100, 2, 0 },
      { 9999, 1, 500, "|Hitem:9999:0:0:0:0:0:-10|h[Helm]|h" },
      { 9999, 1, 800, "|Hitem:9999:0:0:0:0:0:-20|h[Helm]|h" } } }
  local h = fresh(env)
  h.event("AUCTION_HOUSE_SHOW"); h.ns.StartAH(false, true); h.event("REPLICATE_ITEM_LIST_UPDATE")
  for _ = 1, 40 do if h.running() then h.tick(0.1) end end
  local ah = db.prices.ah[key]
  assert(env.instant[100] == 2 and env.instant[9999] == 2,
    "item class asked once while reading the download and once when saving, not once per listing: " .. tostring(env.instant[100]))
  assert(ah[100].p[1] == 34, "rational unit prices round up, exact buyout is retained separately")
  -- saved as one string per item, not a table per stack (tools/convert.js turns it back into lists)
  assert(type(ah[100].supply.lots) == "string" and type(ah[9999].supply.lots) == "string", "lots are saved as one string per item")
  assert(ah[100].supply.lots == "100,3,2,;50,1,1,", "material lots text: " .. tostring(ah[100].supply.lots))
  assert(ah[9999].supply.lots == "500,1,1,item:9999:0:0:0:0:0:-10;800,1,1,item:9999:0:0:0:0:0:-20", "gear lots text: " .. tostring(ah[9999].supply.lots))
  local function split(text)
    local lots = {}
    for lot in string.gmatch(text, "[^;]+") do
      local b, c, n, v = string.match(lot, "^(%d+),(%d+),(%d+),(.*)$")
      lots[#lots + 1] = { tonumber(b), tonumber(c), tonumber(n), v }
    end
    return lots
  end
  local lots = split(ah[100].supply.lots)
  assert(ah[100].supply.complete and #lots == 2, "all stack groups must survive")
  assert(lots[1][1] == 100 and lots[1][2] == 3 and lots[1][3] == 2, "identical stacks aggregate without rounding")
  assert(ah[100].n == 3, "bid-only listings aren't purchasable supply")
  local gear = split(ah[9999].supply.lots)
  assert(gear[1][4] ~= gear[2][4], "gear variants must stay distinct")
  -- a buyout past 2^31 copper (214,748 gold) is written whole, not as a wrapped integer or in e-notation
  local big = recipeDB({ a = char(REALM, "Alliance", { 100 }) })
  local h2 = fresh({ db = big, realm = REALM, player = "Alliance", npc = "Alliance", listings = {},
    replicate = { { 100, 1, 98765432101 } } })
  h2.event("AUCTION_HOUSE_SHOW"); h2.ns.StartAH(false, true); h2.event("REPLICATE_ITEM_LIST_UPDATE")
  for _ = 1, 40 do if h2.running() then h2.tick(0.1) end end
  assert(big.prices.ah[key][100].supply.lots == "98765432101,1,1,", "big buyout: " .. tostring(big.prices.ah[key][100].supply.lots))
end
-- 9) malformed raw rows never certify a full download or replace a previously good house
do
  local key = REALM .. "|alliance"
  local db = recipeDB({ a = char(REALM, "Alliance", { 100 }) }, { [key] = { [777] = {p={5},q={1},n=1,t=1} } })
  db.prices.ahByHouse = true
  local h = fresh({db=db,realm=REALM,player="Alliance",npc="Alliance",listings={},replicate={{100,0,100}}})
  h.event("AUCTION_HOUSE_SHOW"); h.ns.StartAH(false,true); h.event("REPLICATE_ITEM_LIST_UPDATE")
  for _ = 1, 40 do if h.running() then h.tick(0.1) end end
  assert(db.prices.ah[key][777] and not db.prices.scans[key].complete, "bad raw rows must preserve the previous house")
end
-- 10) one unreadable listing among good ones: the good ones are kept, nothing is wiped, nothing is certified complete
do
  local key = REALM .. "|alliance"
  local db = recipeDB({ a = char(REALM, "Alliance", { 100 }) }, { [key] = { [777] = {p={5},q={1},n=1,t=1} } })
  db.prices.ahByHouse = true
  local h = fresh({db=db,realm=REALM,player="Alliance",npc="Alliance",listings={},replicate={{100,2,60},{200,0,10}}})
  h.event("AUCTION_HOUSE_SHOW"); h.ns.StartAH(false,true); h.event("REPLICATE_ITEM_LIST_UPDATE")
  for _ = 1, 40 do if h.running() then h.tick(0.1) end end
  local ah, s = db.prices.ah[key], db.prices.scans[key]
  assert(ah[100] and ah[100].p[1] == 30, "a readable listing next to a bad one must be saved")
  assert(ah[100].supply.complete == false, "supply next to a bad listing must not be marked complete")
  assert(ah[777], "an item missing from a partial download must keep its old price")
  assert(s and s.complete == false and s.scope == "all", "a partial download is recorded as incomplete")
end
-- 11) what a vendor pays is read again each session: a stored price is replaced, kept while the game has no answer,
--     and asked only once in a session
do
  local db = recipeDB({})
  db.prices.sell[252563], db.prices.sell[4234], db.prices.sell[7070] = 8622, 150, 400
  local env = { db = db, realm = REALM, player = "Alliance", npc = "Alliance", listings = {}, sell = { [252563] = 4387, [4234] = 150 } }
  local h = fresh(env)
  h.ns.RecordSell(252563); h.ns.RecordSell(4234); h.ns.RecordSell(7070)
  assert(db.prices.sell[252563] == 4387, "a price the game changed must replace the stored one: " .. tostring(db.prices.sell[252563]))
  assert(db.prices.sell[4234] == 150, "an unchanged price stays")
  assert(db.prices.sell[7070] == 400 and env.requested[7070], "no answer yet: the stored price stays and the item is requested")
  env.sell[252563] = 1                                         -- a second answer in the same session is not read
  h.ns.RecordSell(252563)
  assert(db.prices.sell[252563] == 4387, "an item is asked once a session")
  env.sell[7070] = 380
  h.event("GET_ITEM_INFO_RECEIVED", 7070)                      -- the item loaded: now it answers
  assert(db.prices.sell[7070] == 380, "the price of an item that loaded later: " .. tostring(db.prices.sell[7070]))
  local again = fresh(env)                                     -- the next session reads again
  again.ns.RecordSell(252563)
  assert(db.prices.sell[252563] == 1, "the next session must read the price again")
end
-- 12) at rest: each AH entry packed into one string (ADDON_LOADED and logout), read back the same; a house last read
--     over 30 days ago dropped; a packed entry keeps its name when names[id] changes
do
  local key, horde, old = REALM .. "|alliance", REALM .. "|horde", REALM .. "|neutral"
  local db = recipeDB({ a = char(REALM, "Alliance", { 100 }) }, {
    [key] = { [100] = { p = { 34, 50 }, q = { 3, 1 }, n = 3, t = 1700000000, c = 7, s = 9, name = "Old Name",
                        supply = { complete = true, lots = { { 100, 3, 2, "" }, { 50, 1, 1, "" } } } },
              [200] = { p = {}, q = {}, n = 0, t = 1700000000 },
              [300] = { p = { 1.5 }, q = { 1 }, n = 1, t = 1700000000, e = "INVTYPE_HEAD", name = "Own Name", supply = { lots = "3,2,1,item:300" } },
              [400] = { p = { 1 }, q = { 1 }, n = 1, t = 1700000000, odd = 1 },
              [500] = { p = { 1 }, q = { 1 }, n = 1, t = 1700000000, supply = { complete = true, lots = { { 1, 1, 1 } } } } },
    [old] = { [100] = { p = { 1 }, q = { 1 }, n = 1, t = 1 } } })
  db.prices.ahByHouse, db.prices.names = true, { [100] = "Old Name", [300] = "Names Name" }
  db.prices.scans = { [key] = { finishedAt = 1700000000 }, [old] = { finishedAt = 1700000000 - 31 * 86400 } }
  local h = fresh({ db = db, realm = REALM, player = "Horde", npc = "Horde", listings = {}, replicate = { { 100, 1, 10 } } })
  h.event("ADDON_LOADED", "SomeOtherAddon")
  assert(type(db.prices.ah[key][100]) == "table", "another addon's ADDON_LOADED packs nothing")
  h.event("ADDON_LOADED", "KutzInventory")
  local ah = db.prices.ah[key]
  assert(ah[100] == "1700000000|3|7|9||34,50|3,1|=100,3,2,;50,1,1,", "packed with names[id]: " .. tostring(ah[100]))
  assert(ah[200] == "1700000000|0||||||", "packed, none listed: " .. tostring(ah[200]))
  assert(ah[300] == "1700000000|1|||INVTYPE_HEAD|1.5|1|!3,2,1,item:300|Own Name", "packed with its own name: " .. tostring(ah[300]))
  assert(type(ah[400]) == "table" and type(ah[500]) == "table", "an unknown key or a stack without its variant stays a table")
  assert(db.prices.ah[old] == nil and db.prices.scans[old], "a house last read over 30 days ago is dropped, its scan record kept")
  local back = h.ns.UnpackAH(ah[100], db.prices.names[100])
  assert(back.name == "Old Name" and back.p[2] == 50 and back.q[1] == 3 and back.n == 3 and back.t == 1700000000 and back.c == 7
         and back.s == 9 and back.e == nil and back.supply.complete == true and back.supply.lots == "100,3,2,;50,1,1,", "unpacked")
  back = h.ns.UnpackAH(ah[300], db.prices.names[300])
  assert(back.name == "Own Name" and back.p[1] == 1.5 and back.supply.complete == false and back.e == "INVTYPE_HEAD", "unpacked, own name")
  assert(h.ns.PackAH({ p = { 0.1 + 0.2 }, q = { 1 }, n = 1 }, nil) == "|1||||" .. string.format("%.17g", 0.1 + 0.2) .. "|1|", "a fraction reads back exactly: " .. tostring(h.ns.PackAH({ p = { 0.1 + 0.2 }, q = { 1 }, n = 1 }, nil)))
  -- the Horde house names item 100 "Item 100": the Alliance entry keeps "Old Name"
  h.event("AUCTION_HOUSE_SHOW"); h.ns.StartAH(false, true)
  assert(db.prices.lastFull == nil, "the 15-minute wait is not stamped before the download arrives")
  h.event("REPLICATE_ITEM_LIST_UPDATE")
  assert(db.prices.lastFull == 1700000000, "the 15-minute wait starts when the download arrives")
  for _ = 1, 40 do if h.running() then h.tick(0.1) end end
  assert(db.prices.names[100] == "Item 100" and db.prices.ah[horde][100].name == "Item 100", "the new name")
  assert(ah[100] == "1700000000|3|7|9||34,50|3,1|=100,3,2,;50,1,1,|Old Name", "the packed entry kept its name: " .. tostring(ah[100]))
  h.event("PLAYER_LOGOUT")
  assert(type(db.prices.ah[horde][100]) == "string", "this session's scan is packed at logout")
end
-- 13) a finished scan drops the house's items it did not read again; a stopped one keeps them
do
  local key = REALM .. "|alliance"
  local db = recipeDB({ a = char(REALM, "Alliance", { 100 }) }, { [key] = { [777] = { p = { 5 }, q = { 1 }, n = 1, t = 1 }, [778] = "1|1||||5|1|" } })
  db.prices.ahByHouse = true
  local h = fresh({ db = db, realm = REALM, player = "Alliance", npc = "Alliance", listings = { [100] = { { 5, 1 } } } })
  h.event("AUCTION_HOUSE_SHOW"); h.ns.StartAH(true)
  h.tick(0.1); h.event("COMMODITY_SEARCH_RESULTS_UPDATED", h.queries[#h.queries])
  h.event("AUCTION_HOUSE_CLOSED"); h.tick(0.1)
  assert(db.prices.ah[key][777] and db.prices.ah[key][778], "a stopped scan keeps the older readings")
  h.event("AUCTION_HOUSE_SHOW"); h.ns.StartAH(true)
  local guard = 0
  while h.running() and guard < 200 do
    guard = guard + 1
    local before = #h.queries
    h.tick(0.1)
    if #h.queries > before then h.event("COMMODITY_SEARCH_RESULTS_UPDATED", h.queries[#h.queries]) end
  end
  assert(db.prices.ah[key][777] == nil and db.prices.ah[key][778] == nil and db.prices.ah[key][100], "a finished scan keeps only what it read")
end
-- 14) the whole-AH download is read a few milliseconds a frame (debugprofilestop), and saved the same way
do
  local key, calls, rows = REALM .. "|alliance", 0, {}
  for i = 1, 1000 do rows[i] = { 100 + (i % 50), 1, 10 + i } end
  local db = recipeDB({ a = char(REALM, "Alliance", { 100 }) })
  local h = fresh({ db = db, realm = REALM, player = "Alliance", npc = "Alliance", listings = {}, replicate = rows,
                    profile = function() calls = calls + 1; return calls * 2 end })
  h.event("AUCTION_HOUSE_SHOW"); h.ns.StartAH(false, true); h.event("REPLICATE_ITEM_LIST_UPDATE")
  local ticks = 0
  for _ = 1, 100 do if h.running() then h.tick(0.1); ticks = ticks + 1 end end
  assert(not h.running() and ticks >= 14, "read in slices: " .. ticks .. " frames")
  local ah = db.prices.ah[key]
  assert(ah[100] and ah[100].n == 20 and ah[100].p[1] == 60 and ah[100].p[2] == 110 and ah[100].p[3] == 160, "the 3 cheapest, cheapest first: " .. tostring(ah[100] and ah[100].p[1]))
  assert(ah[149] and ah[149].n == 20 and db.prices.scans[key].rows == 1000 and db.prices.scans[key].complete == true, "every listing read")
  assert(#h.frames() == 2, "no progress strip created when AuctionHouseFrame is absent")
end
-- 15) AH scan progress strip: created lazily on first scan onto AuctionHouseFrame, updates phases, supports Stop, and auto-hides
do
  local ahFrame = { IsShown = function() return true end, GetWidth = function() return 800 end }
  local timers = {}
  local db = recipeDB({ a = char(REALM, "Alliance", { 100, 200 }) })
  local h = fresh({ db = db, realm = REALM, player = "Alliance", npc = "Alliance", ah = ahFrame, timers = timers,
                    listings = { [100] = { { 10, 1 } }, [200] = { { 20, 1 } } },
                    replicate = { { 100, 1, 50 }, { 200, 1, 80 } } })
  assert(#h.frames() == 2, "login / init creates zero progress strip frames")
  h.event("AUCTION_HOUSE_SHOW"); h.ns.StartAH(false, true)
  local strip = h.frames()[3]
  assert(strip and strip.shown and strip.text._text:find("Waiting for AH download"), "strip created and waiting: " .. tostring(strip and strip.text._text))
  h.event("REPLICATE_ITEM_LIST_UPDATE")
  for _ = 1, 30 do if h.running() then h.tick(0.2) end end
  assert(strip.shown and strip.text._text:find("AH scan done"), "completion banner shown: " .. tostring(strip.text._text))
  assert(not strip.stop.shown and #timers > 0, "stop hidden and auto-hide scheduled")
  timers[#timers]()
  assert(not strip.shown, "auto-hide timer hides finished strip")
  -- Slow scan + Stop button click
  h.ns.StartAH(true)
  assert(strip.shown and strip.text._text:find("Scanning crafting: 0 / 3"), "slow scan phase shown: " .. tostring(strip.text._text))
  h.tick(0.2)
  assert(strip.text._text:find("Scanning crafting: 1 / 3"), "slow scan progresses: " .. tostring(strip.text._text))
  strip.stop.scripts.OnClick()
  assert(not h.running() and strip.shown and strip.text._text:find("AH scan stopped"), "stop button cancels scan: " .. tostring(strip.text._text))
end
print("OK prices per auction house, scan records, legacy migration, no-answer items left out, whole-AH scans, item names, exact supply, vendor prices read again each session, packed at rest, old houses dropped, finished scans pruned, read and saved in slices")
`;

const L = lauxlib.luaL_newstate();
lualib.luaL_openlibs(L);
if (lauxlib.luaL_dostring(L, to_luastring(code)) !== 0) {
  console.error("FAIL " + to_jsstring(lua.lua_tostring(L, -1)));
  process.exit(1);
}
