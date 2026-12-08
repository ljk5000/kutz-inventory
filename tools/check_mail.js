// Mailbox (1.24.0): the real addon (every .toc file) in a fake client. Read only while the mailbox is open, after the
// inbox update, debounced; nothing that changes mail is ever called (nor GetInboxText, which marks mail read), in the
// code or at run time; no sender name, subject or cash-on-delivery amount is saved; kinds sold / won / own; returns;
// the empty box; more than 50 mails; an expiry read again stays as saved; a read the client has not answered in full
// saves nothing, but a mail already past its expiry is only left out; a cold item cache (names not loaded yet) keeps
// the saved names, links, icons and qualities; links are kept in the short form; a mail whose first item was taken
// lists the rest; a client without the mail functions records nothing. Then the saved file through the exporter and
// the 3.x schema.
"use strict";
const { run, script, namesInCode } = require("./fake_game");
const { convertSavedVariables } = require("./convert");
const { validateExport } = require("./validate_export");

let failed = false;
const fail = (m) => { console.log("FAIL " + m); failed = true; };

// 1) in the code: none of the calls that change mail or mark it read
const FORBIDDEN = /^(GetInboxText|TakeInboxItem|TakeInboxMoney|TakeInboxTextItem|AutoLootMailItem|ReturnInboxItem|DeleteInboxItem|SendMail|CheckInbox)$/;
const names = namesInCode();
const used = [...names.keys()].filter((n) => FORBIDDEN.test(n));
if (used.length) fail("the addon's code names mail-changing calls: " + used.map((n) => `${n} (${names.get(n).join(", ")})`).join("; "));
else console.log("OK   no addon file's code names GetInboxText, TakeInbox*, ReturnInboxItem, DeleteInboxItem, SendMail or CheckInbox");

const API = `
FORBIDDEN_CALLS = {}
for _, name in ipairs({ "GetInboxText", "TakeInboxItem", "TakeInboxMoney", "TakeInboxTextItem", "AutoLootMailItem",
                        "ReturnInboxItem", "DeleteInboxItem", "SendMail", "CheckInbox" }) do
  _G[name] = function() FORBIDDEN_CALLS[#FORBIDDEN_CALLS + 1] = name end
end
-- the inbox: { sender, subject, money, cod, daysLeft, items = { { name, id, icon, count, quality, link } }, invoice, canDelete, itemCount }
INBOX, TOTAL, READS = {}, nil, 0
local function L(id, name) return "|cffffffff|Hitem:" .. id .. "::::::::60:::::::|h[" .. name .. "]|h|r" end
function mail(t) t.items = t.items or {}; return t end
function item(id, name, count, quality) return { name = name, id = id, icon = 100000 + id, count = count, quality = quality or 1, link = L(id, name) } end
GetInboxNumItems = function() READS = READS + 1; return #INBOX, TOTAL or #INBOX end
GetInboxHeaderInfo = function(i)
  local m = INBOX[i]
  if not m then return nil end
  local n = m.itemCount
  if n == nil then n = #m.items > 0 and #m.items or nil end
  return "Interface/Icons/INV_Letter_15", nil, m.sender, m.subject, m.money or 0, m.cod or 0, m.daysLeft, n, false, false, false, true, false
end
GetInboxItem = function(i, j)
  local it = INBOX[i] and INBOX[i].items[j]
  if not it then return nil end
  return it.name, it.id, it.icon, it.count, it.quality, true
end
GetInboxItemLink = function(i, j) local it = INBOX[i] and INBOX[i].items[j]; return it and it.link end
GetInboxInvoiceInfo = function(i)
  local m = INBOX[i]
  if m and m.invoice then return m.invoice, "Some Item", "Buyername", 100, 200, 10, 5, 0, 0, 0, 1, false end
end
InboxItemCanDelete = function(i) local m = INBOX[i]; if m then return m.canDelete ~= false end end
`;

const ALT = `KutzInventoryDB = { chars = {
  ["Altone-Realm"] = { name = "Altone", realm = "Realm", guid = "Player-1-0000000B", lastSeen = 1690000000 },
}, forgotten = { ["Oldalt-Realm"] = { name = "Oldalt", realm = "Realm", guid = "Player-1-0000000C" } } }`;

const main = script({ setup: API + ALT, test: `
login()
local c = KutzInventoryDB.chars["Tester-Realm"]
INBOX = {
  mail({ sender = "Auction House", subject = "Auction successful: Linen Cloth", money = 9500, daysLeft = 29.97, invoice = "seller" }),
  mail({ sender = "Auction House", subject = "Auction won: Silk Cloth", daysLeft = 29.5, invoice = "buyer", items = { item(4306, "Silk Cloth", 20) } }),
  mail({ sender = "Altone", subject = "stuff for you", daysLeft = 2.2, items = { item(2589, "Linen Cloth", 14),
    { name = "Wool Cloth", id = 2592, icon = 102592, count = 7, quality = 1, link = "|cnIQ1:|Hitem:2592::::::::22:1489:::::::::|h[Wool Cloth]|h|r" } } }),
  mail({ sender = "Oldalt-Realm", subject = "from the old one", daysLeft = 10.04, money = 50 }),
  mail({ sender = "Strangerguy", subject = "Secret subject", daysLeft = 3.0, cod = 12345, canDelete = false, items = { item(4338, "Mageweave Cloth", 5, 1) } }),
}
TOTAL = 5

-- closed mailbox: an inbox update reads nothing
emit("MAIL_INBOX_UPDATE"); advance(5)
check(c.mail == nil and READS == 0, "nothing read while the mailbox is closed")

-- open: nothing at MAIL_SHOW itself, one read a second after the (repeated) inbox updates
emit("MAIL_SHOW"); advance(3)
check(c.mail == nil and READS == 0, "MAIL_SHOW alone reads nothing")
emit("MAIL_INBOX_UPDATE"); emit("MAIL_INBOX_UPDATE"); advance(0.5); emit("MAIL_INBOX_UPDATE"); advance(1)
check(READS == 1, "one read for a burst of updates: " .. READS)
local m = c.mail
check(m and m.at == 1700000009, "saved with the time of the read: " .. tostring(m and m.at))
check(c.updated.mail == m.at and m.total == 5 and #m.list == 5, "five mails, total, updated.mail: " .. dump(m))
local H = 3600
local function exp(days) return math.floor((m.at + days * 86400) / H + 0.5) * H end
check(dump(m.list[1]) == dump({ expiresAt = exp(29.97), kind = "sold", money = 9500, items = {} }), "sold: " .. dump(m.list[1]))
check(dump(m.list[2]) == dump({ expiresAt = exp(29.5), kind = "won", items = { { id = 4306, name = "Silk Cloth", count = 20, quality = 1,
  icon = 104306, link = "|cffffffff|Hitem:4306|h[Silk Cloth]|h|r" } } }), "won (the link in the short form): " .. dump(m.list[2]))
check(m.list[3].kind == "own" and #m.list[3].items == 2 and m.list[3].items[2].count == 7, "from an alt: own, two items")
check(m.list[3].items[2].link == "|cffffffff|Hitem:2592|h[Wool Cloth]|h|r",
  "WoW Forever's quality-number link (|cnIQ1:) is kept in the same short form: " .. tostring(m.list[3].items[2].link))
check(m.list[4].kind == "own" and m.list[4].money == 50, "a set-aside alt with a realm in its name is still own")
check(m.list[5].kind == nil and m.list[5].cod == true and m.list[5].returns == true and m.list[5].money == nil, "stranger: no kind, cod flag, returns")
for _, x in ipairs(m.list) do check(x.expiresAt % 3600 == 0, "expiry on the hour") end
local all = dump(KutzInventoryDB)
for _, word in ipairs({ "Strangerguy", "Secret subject", "Auction House", "stuff for you", "12345", "Buyername", "Interface/Icons" }) do
  check(not all:find(word, 1, true), "never saved: " .. word)
end

-- read again 40 minutes later, the days left a little off: nothing rewritten
local saved, at = c.mail, c.mail.at
advance(2400)
INBOX[1].daysLeft = 29.97 - 2400 / 86400 + 0.004; INBOX[3].daysLeft = 2.2 - 2400 / 86400 - 0.01
emit("MAIL_INBOX_UPDATE"); advance(2)
check(READS == 2 and c.mail == saved and c.mail.at == at and c.updated.mail == at, "same mail again: not rewritten")

-- an hour boundary crossed by the jitter alone keeps the saved expiry too
INBOX[2].daysLeft = 29.5 - 2402 / 86400 + 1500 / 86400
emit("MAIL_INBOX_UPDATE"); advance(2)
check(c.mail == saved, "an expiry within two hours keeps the saved one")
keep()

-- one taken, and a mail past its expiry still listed: the list changes, at moves; the expired one is left out
table.remove(INBOX, 3); TOTAL = 5
INBOX[#INBOX + 1] = mail({ sender = "Altone", subject = "old", daysLeft = -0.01, items = { item(2840, "Copper Bar", 4) } })
emit("MAIL_INBOX_UPDATE"); advance(2)
check(c.mail ~= saved and #c.mail.list == 4 and c.mail.at > at and c.updated.mail == c.mail.at and c.mail.total == 5,
      "a taken mail changes the record, an expired one does not stop the read: " .. dump(c.mail))
check(not dump(c.mail):find("2840", 1, true), "the expired mail is left out")
check(c.mail.list[1].expiresAt == saved.list[1].expiresAt, "the others keep their saved expiry")
table.remove(INBOX); TOTAL = 4
emit("MAIL_INBOX_UPDATE"); advance(2)
check(c.mail.total == 4 and #c.mail.list == 4, "gone from the server's total too")

-- a cold item cache (after a restart): the same item in the same mail without name, link, icon or quality keeps the saved ones
saved = c.mail
local silk = INBOX[2].items[1]
INBOX[2].items[1] = { id = 4306, count = 20 }
emit("MAIL_INBOX_UPDATE"); advance(2)
check(c.mail == saved, "a cold cache rewrites nothing: " .. dump(c.mail and c.mail.list[2]))
INBOX[2].items[1] = silk

-- the first of two items taken: the slot left empty, the rest listed
INBOX[#INBOX + 1] = mail({ sender = "Altone", subject = "two", daysLeft = 5, itemCount = 1, items = { [2] = item(2592, "Wool Cloth", 7) } })
TOTAL = 5
emit("MAIL_INBOX_UPDATE"); advance(2)
local two = c.mail.list[5]
check(two and #two.items == 1 and two.items[1].id == 2592 and two.items[1].count == 7, "the rest of a mail whose first item was taken: " .. dump(two))
table.remove(INBOX); TOTAL = 4
emit("MAIL_INBOX_UPDATE"); advance(2)

-- an item the client has not loaded yet (no count): nothing saved, one retry 2 s later
saved = c.mail
INBOX[#INBOX + 1] = mail({ sender = "Altone", subject = "x", daysLeft = 30, items = { { name = "Bolt", id = 2996, icon = 1, count = nil, quality = 1 } } })
TOTAL = 5
local reads = READS
emit("MAIL_INBOX_UPDATE"); advance(1.5)
check(c.mail == saved and READS == reads + 1, "an item without its count saves nothing")
INBOX[#INBOX].items[1].count = 3
advance(2)
check(READS == reads + 2 and #c.mail.list == 5 and c.mail.list[5].items[1].count == 3, "the retry reads it once loaded")

-- a header with one attachment more than the client lists: nothing saved
saved = c.mail
INBOX[#INBOX].itemCount = 2
emit("MAIL_INBOX_UPDATE"); advance(4)
check(c.mail == saved, "fewer attachments than the header says: nothing saved")
INBOX[#INBOX].itemCount = nil

-- secret answers: a secret expiry stops the read; a secret sender is not own; a secret count is not a count
INBOX[1].daysLeft = SECRET
emit("MAIL_INBOX_UPDATE"); advance(4)
check(c.mail == saved, "a secret expiry saves nothing")
INBOX[1].daysLeft = 29.9
INBOX[5].sender = SECRET
emit("MAIL_INBOX_UPDATE"); advance(4)
check(c.mail ~= saved and c.mail.list[5].kind == nil and not KutzInventoryDB.lastError, "a secret sender is not own, read without error")

-- the empty box: an empty list, total 0
INBOX, TOTAL = {}, 0
emit("MAIL_INBOX_UPDATE"); advance(2)
check(c.mail.total == 0 and #c.mail.list == 0, "the empty box: " .. dump(c.mail))

-- more than 50: the 50 the client lists, the server's total
for i = 1, 50 do INBOX[i] = mail({ sender = "Auction House", subject = "s" .. i, daysLeft = 1 + i / 10, money = i, invoice = "seller" }) end
TOTAL = 73
emit("MAIL_INBOX_UPDATE"); advance(2)
check(#c.mail.list == 50 and c.mail.total == 73, "50 listed, 73 on the server")

-- closed again: updates read nothing
local count = READS
emit("MAIL_CLOSED"); emit("MAIL_INBOX_UPDATE"); advance(5)
check(READS == count, "closed: nothing read")
check(#FORBIDDEN_CALLS == 0, "never called: " .. table.concat(FORBIDDEN_CALLS, ", "))
check(not KutzInventoryDB.lastError, "no error")
keep()
` });

// a client without the mail functions: nothing saved, nothing raised
const bare = script({ setup: `KutzInventoryDB = { chars = {} }`, test: `
login()
emit("MAIL_SHOW"); emit("MAIL_INBOX_UPDATE"); advance(10)
local c = KutzInventoryDB.chars["Tester-Realm"]
check(c.mail == nil and c.updated.mail == nil and not KutzInventoryDB.lastError, "no functions: nothing")
` });

const r = run([main, bare]);
if (!r.ok) failed = true;
else console.log("OK   mailbox: read only while open, debounced, kinds sold / won / own, cod and returns flags, no sender, subject or COD amount, stable expiry, incomplete reads save nothing, empty and over-50 boxes, no mail-changing call at run time; a client without the functions records nothing");

// 3) the saved file through the exporter: schema-valid, money summed, nothing private
if (r.ok) {
  for (const [n, text] of r.out.entries()) {
    const doc = convertSavedVariables([text]).inventory;
    const problems = validateExport(doc);
    if (problems.length) { fail(`export ${n + 1} does not match the 3.x schema:\n  ${problems.slice(0, 8).join("\n  ")}`); continue; }
    const me = doc.characters.find((c) => c.key === "Tester-Realm");
    if (!me || !me.mail) { fail(`export ${n + 1}: no mail`); continue; }
    const json = JSON.stringify(doc);
    if (/Strangerguy|Secret subject|Buyername|12345/.test(json)) fail(`export ${n + 1} carries a sender, subject or COD amount`);
    if (n === 0) {
      const want = 9500 + 50;
      if (me.mail.money !== want) fail(`mail.money is the sum of the mails' money: ${me.mail.money} != ${want}`);
      if (me.mail.list.length !== 5 || me.mail.list[4].cod !== true || me.mail.list[4].returns !== true) fail("export 1: list " + JSON.stringify(me.mail.list));
      if (!Number.isInteger(me.mail.at) || !Number.isInteger(me.mail.list[0].expiresAt)) fail("times are Unix seconds");
      const silk = me.mail.list.flatMap((m) => m.items).find((it) => it.id === 4306);
      if (!silk || silk.link !== "|cffffffff|Hitem:4306|h[Silk Cloth]|h|r") fail("the saved short link is exported: " + JSON.stringify(silk));
    }
    if (n === 1 && (me.mail.list.length !== 50 || me.mail.total !== 73 || me.mail.money !== 1275)) fail("export 2: " + JSON.stringify({ n: me.mail.list.length, total: me.mail.total, money: me.mail.money }));
  }
  if (!failed) console.log("OK   mailbox export: valid 3.x, money summed, no sender, subject or COD amount");
}
console.log(failed ? "" : "OK   mail checks passed");
process.exit(failed ? 1 : 0);
