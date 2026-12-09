# Export formats

These JSON Schema 2020-12 files describe the local exporter's output. The Companion uses inventory 3.x; the CLI can select 2.x. [The root guide](../README.md#privacy-and-uploads) explains when anything is uploaded. This repository contains the producer/validator, not the receiving server.

| Schema | Version | Contents |
| --- | --- | --- |
| `inventory-export.v3.schema.json` | **3.17.0**, default | Inventory, selected character records, Legacy Trees, Legacy challenges, current quest log, mailbox, saved instances, profession cooldowns, first seen, tracked raids, crafted history, hearth, retained observations (with quest rewards, kill reputation and disenchanting), the NPC summary (with health and power), item facts and kills per day |
| `inventory-export.schema.json` | **2.1.0**, `--format 2` | Broader character profile including stats/sheet/talents/reputation/PvP, without raids/observations/crafted/hearth/questLog/mail/lockouts/cooldowns/firstSeen |
| `auction-scan.schema.json` | **1.2.0** | One realm/auction house's prices and optional exact stack supply |
| `quest-cache.schema.json` | **1.0.0** | Quest facts from the game client's `questcache.wdb` (no quest text), sent by Companion 0.12.8 |
| `inventory-export.v1.schema.json` | Historical 1.x | Older inventory with crafting estimates and AH prices; current tools do not write it |

The exporter writes `inventory.json` and `auction-scans.json` (an **array** of scan documents). Uploads send inventory to the import endpoint and **one scan document per request** to the auction endpoint. `examples/` contains visibly synthetic identities and data. `KutzInventory.example.lua` and the v2/v3 JSON are generated from `tools/fixtures/example-KutzInventory.lua`; game item/zone names remain illustrative game content.

From the repository root:

```sh
npm ci --prefix tools
node tools/validate_export.js schema/examples/inventory-export.v3.example.json schema/examples/auction-scan.example.json
node tools/examples.js
```

The validator selects a schema from the document version and handles auction arrays. `examples.js --write` regenerates the inventory examples and saved Lua; inspect changes before committing. `check_all.js` checks output against schemas and rejection cases.

## Inventory fields and conversion

`tools/convert.js` reads saved Lua tables/values without executing them (maximum table nesting 64). It merges characters by their saved stable key, choosing the latest `lastSeen` for duplicates; guild banks use their latest `updated`, and the latest warband snapshot wins. It merges price books and the newest monitor report. Multiple account folders are not preserved as an account list in the export.

Both formats include `schemaVersion`, `exportedAt`, `characters`, vendor `prices`, `warband`, `guildBanks` and `uiHealth` (null if absent). Money/prices use copper. Snapshot/export timestamps are ISO-8601 UTC or null, while some open game-data objects retain numeric Unix times. Observation `t` is explicitly Unix seconds. Container slots and equipped slots become sorted lists; empty slots are absent.

Common character fields include identity (`key`, `name`, optional `surname`, realm, level/class/race/faction/sex/guild/GUID), money/XP/rested XP, item levels, last seen, save diagnostics, location, trainers, update stamps, bags/bank, equipped gear, professions, currencies, skills, spells and recipes. Fields can be null/absent when unavailable; consult the schema's required/optional definitions rather than assuming every client API supplied a value.

### Format 3.x versus 2.x

Format 3 removes `stats`, `sheet`, ordinary `talents`, `spec`, `role`, `reputation`, `pvp`, `achievementPoints`, and their associated update stamps (`stats`, `sheet`, `talents`, `reputation`, `pvp`). 3.0.0 to 3.13.0 also removed `statistics` and its stamp; 3.14.0 exports them again, because the receiving site has no other source for them, so a reader must treat a 3.x character without `statistics` as not exported rather than as having none. Equipped items reduce to `{ slotId, id, link }`; links can still contain enchant/suffix IDs. This reduces duplicate profile data for a receiving site that obtains it elsewhere; **the exporter itself never fetches a profile API**. The addon still records these fields locally; format 2 retains them.

Format 3 additionally exports `raids` (an empty array if none recorded), `observations` when valid retained events exist, and optional character `crafted`, `hearth`, `questLog`, (3.16.0) `legacyChallenges` and (3.17.0) `firstSeen`, `mail`, `lockouts` and `cooldowns`. Turning off observation recording does not remove existing observations from export. Format 2 never includes these additions. Records set aside with `/kinv forget` (`KutzInventoryDB.forgotten`, 1.24.0) are never exported in either format. Both current formats support `legacyTree`.

Inventory 2.0 removed per-character computed `crafting`, plus AH/buy-price fields from inventory `prices`. Profit/levelling estimates remain a local report from `buildAll`, not an uploaded inventory section. Auction data are separate documents.

### Stable character keys (2.0.1 / 3.7.1)

The addon selects a character's table by GUID before writing identity or inventory. Existing owners retain the exact `Name-Realm` key; a legacy entry with no GUID is claimed on its next login. A different GUID looks for its own same-name entry, then starts empty at `Name-Surname-Realm` or `Name-<guid tail>-Realm`. If taken, it appends the full GUID and, if needed, a number before the realm. A later surname change keeps the key found by GUID. Previously overwritten records cannot be reconstructed.

Treat `characters[].key` as opaque; do not split/rebuild it. Real realm names can contain spaces/hyphens. Warband `updatedBy` and the recording character's raid `by`, `looter` and roster identity use the stable key. Other raid names use client-supplied `Name-Realm`; an unrecognized loot-message name can remain as written. Guild banks use guild/realm keys. Observations carry name/surname directly, not an inventory key.

### Legacy Trees (2.1.0 / 3.8.0)

Optional `characters[].legacyTree`:

```json
{
  "currency": { "available": 12, "spent": 4, "max": 16 },
  "trees": { "1187": { "spentInTree": 3, "nodes": { "100": 2 } } },
  "choices": { "101": 201 }
}
```

The addon reads trees 1187/1188/1189 (or client constants) with talents at login, trait events, manual scans and queued checkpoints. Values represent applied ranks/currency, not staged window changes. It preserves the last complete reading if any API/config/tree is unavailable. Currency comes from the first tree's shared currency, not a sum. The exporter keeps nonnegative integer currency/spend, positive ranks/selected entries and numeric map keys, removes unknown/invalid entries and emits nothing without a usable tree. This is per character, not warband.

### Crafted history (3.4.0) and hearth (3.5.0)

`characters[].crafted` contains `since`, `total`, `items: [{ itemId, name, count, crafts, lastAt }]` and `days: [{ date, items: [{ itemId, count }] }]`. Counts are items; crafts count the character's own “You create” messages (including conjuring). The addon counts from the first observed craft, always on, independent of drop tracking. Export keeps up to 5,000 most recently crafted item types, sorted by item ID, and the newest 120 crafting dates (`YYYY-MM-DD`, local date). Invalid entries are dropped; unusable names/times become null. Running `total` is not reduced by pruning.

Optional `characters[].hearth` is the bind-location name from `GetBindLocation`, recorded after loading screens and `HEARTHSTONE_BOUND`; `updated.hearth` is its read time. Absent until a usable reading.

### Quest log (3.15.0)

Optional `characters[].questLog` (KutzInventory 1.21.0, format 3.x only):

```text
{
  at: integer 1-100000000000       Unix seconds (time()) when the log was read
  quests: [ 0-35 of {              in quest log order; [] = recorded and empty
    id:      integer 1-2147483647  questID (C_QuestLog.GetInfo, else GetQuestLogTitle)
    title:   string 1-200          quest log title, UI markup removed, character's own name replaced with $N
    lv?:     integer 1-255         quest level as shown in the log
    header?: string 1-120          preceding zone/category header in the log, UI markup removed, $N scrubbed
    done?:   true                  complete, ready to turn in (C_QuestLog.IsComplete / ReadyForTurnIn, else isComplete == 1)
    failed?: true                  failed, e.g. timer ran out (C_QuestLog.IsFailed, else isComplete == -1); never with done
    obj: [ 0-12 of {               objectives in client order (C_QuestLog.GetQuestObjectives, else GetQuestLogLeaderBoard)
      text:  string 1-400          objective text as the client shows it, e.g. "Kobold Vermin slain: 3/10", $N scrubbed
      have?: integer 0-2147483647  numFulfilled (from C_QuestLog.GetQuestObjectives)
      need?: integer 0-2147483647  numRequired (from C_QuestLog.GetQuestObjectives)
      done:  boolean               whether this objective is finished
      type?: string 1-40           objective type, e.g. "monster", "item", "event" (^[a-z][a-z0-9_-]{0,39}$)
    } ]
  } ]
}
```

Absent `questLog` means not recorded (older addon or unavailable API); `quests: []` means recorded and the quest log is empty. The addon reads the log after login, on `QUEST_LOG_UPDATE`, `QUEST_ACCEPTED`, `QUEST_REMOVED` and `QUEST_TURNED_IN` (debounced), on `/kinv scan`, and at safe pre-logout checkpoints. Collapsed headers are expanded for the read and collapsed back afterwards when out of combat; in combat, a log with collapsed headers waits for combat to end. The exporter drops duplicate quest IDs and invalid entries, enforces the 35-quest and 12-objective caps, and omits `questLog` from format 2.

### Legacy challenges (3.16.0)

Optional `characters[].legacyChallenges` (KutzInventory 1.23.0, format 3.x only): this character's view of the Legacy challenge achievements.

```text
{
  at: integer 1-100000000000       Unix seconds (time()) of the last read that changed the content (also updated.legacyChallenges)
  list: [ 1-130 of {               sorted by id, ids unique
    id:             integer >= 1   achievement ID
    set:            60 | 61        60: the Legacy challenges (the 65 ids of the platform's legacy-challenges dataset, build
                                   1.60.1.70938); 61: ids 63969-64033, present only when completed or started
    completed:      boolean        GetAchievementInfo return 4
    wasEarnedByMe?: boolean        return 13, when a plain boolean
    earnedBy?:      string 1-64    return 14, when a non-empty string: the owner's character that earned it (private)
    date?:          "YYYY-MM-DD"   from returns 5-7 (month, day, years since 2000), only when completed and a real date
    criteria: [ 0-40 of {          GetAchievementCriteriaInfo for each of GetAchievementNumCriteria's criteria, client order
      id:           integer >= 1   return 10 (a criterion without one is left out)
      completed:    boolean        return 3
      quantity?:    integer >= 0   return 4
      reqQuantity?: integer >= 0   return 5
    } ]
  } ]
}
```

Absent means not recorded (older addon, a client without the achievement functions, or no achievement answered yet), never "none done". `GetAchievementInfo` returns the date as month, day, year (11, 12, 26 is `2026-11-12`; checked on build 71139), and an empty `earnedBy` with `wasEarnedByMe: true` is a completion by this character: `earnedBy` is then absent, never "unknown". The data was there about 4 s after login. The addon reads the list 16 s after login, after `RECEIVED_ACHIEVEMENT_LIST`, `ACHIEVEMENT_EARNED`, `CRITERIA_EARNED` and `CRITERIA_UPDATE` (one read per 30 s at most, coalesced, never in combat: a read that comes due in combat waits for combat to end), on `/kinv scan`, and at a pre-logout checkpoint when a read is waiting. It saves only when the reading differs from the saved one, so `at` is when something last changed; a read in which no achievement answered keeps the saved reading. Secret, missing or wrongly typed values leave the field out (an achievement without a boolean `completed` is left out whole). The exporter drops duplicate ids, entries whose `set` does not fit the id, invalid criteria and impossible dates, enforces the 130-entry and 40-criteria caps, and omits the field from format 2 (format 2's open `updated` still passes the `legacyChallenges` stamp through, as it does `questLog`'s). The addon holds only ids; names and rewards come from the receiving site's own dataset.

### Mailbox, saved instances, cooldowns and first seen (3.17.0)

Optional, KutzInventory 1.24.0, format 3.x only. Times are Unix seconds except `firstSeen` (ISO, like `lastSeen`). Each is absent when not recorded; each `at` moves only when a read changed the content (also `updated.mail`, `updated.lockouts`, `updated.cooldowns`).

```text
firstSeen?: ISO time               when the addon first made this character's record (1.24.0 or later on that install; never
                                   backfilled); with two files holding the character, the earliest. Display only
mail?: {                           read while the mailbox is open (private: the owner's items and money)
  at:     integer 1-100000000000
  total?: integer >= 0             mails on the server (GetInboxNumItems' 2nd return), can exceed the 50 listed
  money?: integer >= 1             the list's money added up, copper; absent when none
  list: [ 0-50 of {                inbox order; [] = read, no mail
    expiresAt: integer             read time + days left (GetInboxHeaderInfo return 7), rounded to the hour; a re-read
                                   within 2 hours keeps the saved value
    returns?:  true                goes back to its sender on expiry (InboxItemCanDelete false)
    kind?:     "sold" | "won" | "own"   GetInboxInvoiceInfo seller / buyer, or sent by another of the owner's characters
    cod?:      true                cash on delivery (the amount is never recorded)
    money?:    integer >= 1        copper on the mail
    items: [ 0-16 of { id, count, link?, name?, quality?, icon? } ]   link: the item's short link only, as in observations
  } ]
}
lockouts?: {                       the Raid Info list (GetSavedInstanceInfo), read on UPDATE_INSTANCE_INFO
  at:   integer 1-100000000000
  list: [ 0-30 of {                game order; [] = read, saved to nothing; locked entries only
    name: string 1-120, map?: integer >= 1 (return 14), difficulty?: integer >= 0, raid: boolean,
    resetAt: integer               read time + seconds left; a re-read within 5 minutes keeps the saved value
    killed?, total?: integer >= 0  encounters done / in the instance (killed <= total)
    bosses?: [ 1-40 of { name, killed: boolean } ]   only when every encounter answered (or kept from the same lockout)
  } ]
}
cooldowns?: {                      profession cooldowns of an hour or more, and the Salt Shaker (item 15846)
  at:   integer 1-100000000000
  list: [ 1-60 of {                spells by id, then items by id; each id once
    spellId | itemId: integer >= 1 exactly one of the two
    name?: string, profession?: string
    readyAt?:  integer             when it can be used again; absent = your profession window said it is ready (a time
                                   that has passed also means ready)
    duration?: integer >= 1        full cooldown in seconds, from a reading as it began (a cast or use); never rewritten
    group?:    integer >= 1        shared cooldown category (310: every transmute)
  } ]
}
```

No mail field names a person: no sender, subject, letter text or COD amount is read into the saved file, and `kind` is one of three words. The addon never calls `GetInboxText` (which marks a letter read) or any call that takes, returns or deletes mail. A cooldown is marked ready only by `C_TradeSkillUI.GetRecipeCooldown` with your own profession window open; spell and item cooldown calls that answer 0 change nothing, because they may simply not know (after a relog, for example).

### Raids (3.1.0)

`raids: [{ string, events }]` contains tracked raids with recorded events. `string` is the exact `KR1.<CODE>.<instanceId>.<startUnix>.<sig>` input. The addon checks shape, not signature; receiving servers must decide authorization themselves.

Events have ISO `t` and `kind`: `start` (instance ID/name/type/difficulty, `by`), `end` (instance ID/name), `encounter_start`/`encounter_end` (encounter ID/name, difficulty, group size, plus success on end), `loot` (item ID/link/count, `looter`) or `roster` (`members`). Missing API values are omitted. Account files tracking the same raid string merge their events. The addon records only during the two-hours-before/eight-hours-after window while grouped in an instance; exact matching instance IDs are preferred, with a window fallback. It retains at most 20 raids, 2,000 events each, pruning raids more than 14 days after start on load/add.

### Observations (3.2.0–3.13.0)

`observations: { v: 1, addon, install?, events: [...], npcs? }` comes from the **same saved file's** `KutzInventoryObsDB` table. The addon retains up to 5,000 events, 30 days and roughly 2 MB; export deduplicates by event ID, sorts by time/ID and caps count/serialized size. IDs combine a random install prefix and counter; they are not cryptographic identities or guaranteed globally unique.

Events include `id`, Unix `t`, optional game build `b`, `type`, `where` and `who`:

- `where`: instance/map ID, UI map, instance type/difficulty inside an instance, otherwise `x`/`y` from 0–1 rounded to four places.
- `who`: recording character's level, numeric class, faction, and optional **name/surname** (3.3.0). No realm or player GUID in this block.
- `loot`: `src` with kind (mob/boss/chest/fishing/herb/mine/skin/container/other, plus schema-compatible future kinds), NPC/object/item ID, creature/object GUID when known, level and attribution method; `items: [{ id, n, link?, won? }]`. Coins-only windows have empty items. Known reopened corpses are deduplicated, with skinning separate.
- `quest`: `act` (`accept`/`turnin`), quest ID, NPC/object giver/ender; turn-in can include item rewards/choice IDs/selected choice; from 3.16.0 both acts can carry the rewards as the window listed them, including the quest's listed money ([below](#quest-rewards-kill-reputation-creature-health-and-disenchanting-3160)). From 3.11.0, accept may carry the quest's level, group size, daily/weekly, time limit and starting item, and turn-in the XP and the reputation changes ([below](#quest-extras-3110)). From 3.12.0, accept may also carry `obj` and `poi` ([below](#quest-objectives-and-places-3120)); from 3.13.0, `rows` beside `obj`.
- `vendor`: NPC ID, items with quantity, copper `price` per that quantity, optional item/currency costs and limited stock/null. Same vendor and stock are recorded at most once an hour in a session. From 3.9.0, optional `rx` and `filtered` (below).
- `trainer` (3.9.0): a class or profession trainer's whole list, with costs, spell IDs and `rx` (below).
- `taxi` and `flight` (3.11.0): a flight master's reachable nodes with their prices, and how long a flight took ([below](#flight-masters-and-flights-3110)).
- `gossip` (3.12.0): game-authored NPC or object gossip and quest greetings ([below](#game-text-3120)).
- `read` (3.12.0): game-authored pages from world objects ([below](#game-text-3120)).
- `line` (3.12.0): game-authored creature speech and emotes ([below](#game-text-3120)).
- `tame` (3.13.0): a hunter's tamed beast and what its new pet showed ([below](#hunter-tames-3130)).
- `credit` (3.13.0): which creature, item or object counted for a quest objective ([below](#objective-credit-3130)).
- `killrep` (3.16.0): the reputation one kill gave ([below](#quest-rewards-kill-reputation-creature-health-and-disenchanting-3160)).
- `npcs` and `install` (3.10.0) are not events but a cumulative per-install summary of the creatures the player looked at ([below](#npc-summary-3100)).

From 3.3.0, short links retain only colour, matching item ID and item name: `|cffRRGGBB|Hitem:<id>|h[<name>]|h|r`. Full game link payloads are excluded from these observation item fields.

From 3.6.0, quests can include `text`: accept has title/details/objectives; turn-in has title/progress/completion. Limits: title 200, details/completion 8,000, objectives/progress 4,000. Lua truncates by UTF-8 bytes; the exporter/schema also apply string-length limits. The recorder replaces the recording character's given name, surname and full name with `$N`. The new event must fit under the half caps. Quest prose is deduplicated by quest and action for the session and across reloads while the earlier event is retained. Class/race wording remains. Shared/auto-accepted quests may lack window text.

From 3.7.0, loot `src.via: "roll"` is a group-loot roll list even when another player opened the corpse. `src.threshold` is the group's quality threshold (0–7); this is a partial view for items at/above that quality. Items already recorded in the character's loot window are not repeated. The corpse can be inferred from the client handle, a matching window or recent boss kill; otherwise kind is `other`. `src.encounter` identifies a boss encounter where known; `items[].won: true` reflects only the recording character's own system win message. Merge known corpse GUIDs carefully; these are observations, not a complete loot census.

From KutzInventory 1.22.0 (no schema change) a roll list another player opened can also get its corpse from the game's loot flags: `UNIT_LOOT` says which corpses hold loot for the character, a corpse holding an item under roll keeps its flag until `LOOT_ROLLS_COMPLETE`, and the list is given a corpse only when exactly one flagged corpse lost its flag within 0.5 s of the rolls' end, or one corpse alone was flagged throughout and held loot at their end, or (a boss) the game's loot history files the rolls under an encounter the character saw end and one corpse alone was flagged as it ended. Otherwise kind stays `other`. The saved event notes which it was (`src.by`: `flip`, `sole` or `end`); the export does not carry that yet. `src.encounter` may now also stand on a roll list of kind `other`: the game's loot history filed the rolls under that encounter, but the boss's corpse was not known.

From 3.9.0 (KutzInventory 1.16.0), `observations.v` stays `1`: readers ignore event types they do not know, so an older reader skips trainer events and the new vendor fields.

**`rx`** (vendor and trainer events) is `UnitReaction("npc", "player")` when the window was read: an integer 1–8 (1 hated, 4 neutral, 5 friendly, 6 honored, 7 revered, 8 exalted), absent when the client gave none. Every price and cost in these events is what the game showed this character, which **already includes its reputation discount**; `rx` is what lets a reader tell a list price from a discounted one. Prices and costs are game prices, not the player's money.

**Vendor reads** are made under the merchant window's "all" item filter (`SetMerchantFilter(LE_LOOT_FILTER_ALL)`) and the player's filter is put back immediately, in the same frame. `filtered: true` means the filter (this class only) could not be switched, so the items it hides are missing from `items`; it is absent when the read was unfiltered or the client has no merchant filter. `rx` and `filtered` are part of the once-an-hour same-stock check.

**Trainer events** are recorded at `TRAINER_SHOW` (about 0.5 s after the window opens; again on `TRAINER_UPDATE` while the first read was empty, at most 5 reads per window) with all three type filters (available, unavailable, used) switched on for the read and put back afterwards. Exact contract (the exporter drops anything else; a row without a usable `name`, `cost` or `st` is dropped; an event with no usable row, no `npc` or another `kind` is dropped):

```text
{ id, t, b?, type: "trainer", where, who,
  npc:  integer >= 1             the trainer's NPC ID, from UnitGUID("npc") (required; the GUID itself is never kept)
  kind: "class" | "profession"   profession = C_Trainer.GetTrainerType() is Tradeskills; class = any other general trainer
  rx?:  integer 1-8              UnitReaction("npc", "player")
  rows: [ 1-400 of {
    s?:        integer >= 1      spell ID from C_TooltipInfo.GetTrainerService(i) when its type is Spell; absent otherwise
    name:      string 1-120      GetTrainerServiceInfo name
    rank?:     string 1-40       its sub text: "Rank 4", "Journeyman"
    lv?:       integer >= 1      required character level
    skill?:    string 1-64       GetTrainerServiceSkillReq skill name
    skillReq?: integer >= 1      the skill rank it needs
    needs?:    [ 1-5 strings, each 1-120 ]   GetTrainerServiceAbilityReq ability names
    cost:      integer >= 0      copper, as the trainer shows it to this character (after any reputation discount)
    st:        "a" | "u" | "k"   available (learnable now) / unavailable (not yet) / known
  } ] }
```

Strings are game labels as shown: the addon trims them and cuts them to the limit in UTF-8 bytes; the exporter and schema refuse (drop) a label with `|` markup, a control character, more than the limit in characters, or anything shaped like a GUID (`Player-1-2`, `Creature-0-…`). Rows keep the window's order with headers left out. The hunter's Beast Training window (trainer type Pet: no trainer NPC, and it costs training points) is never recorded, nor is a window whose `npc` unit has no creature ID. The same `npc` with the same list and `rx` is recorded at most once in 7 days, checked against the retained events, so it holds across sessions while the earlier event is still kept (30 days, or less once the size caps prune it); the comparison uses each row's name, rank, cost, level and skill rank but not `st` (learning a spell does not re-record the list) and not `s`. One realistic 60-row class trainer event is about 5.2 KB of JSON (about 82 bytes per row, 1.1 KB gzipped); 400 rows is about 33 KB.

### Game text (3.12.0)

KutzInventory 1.19.0 records these events with the usual `id`, `t`, `b?`, `where` and `who` while drop tracking is enabled. New text can be saved only when fewer than 2,500 events are already saved and the added event fits within the first 1,000,000 bytes of the approximate 2,000,000-byte cap. The addon's separate saved FIFO dedup indexes keep the 2,000 most recently inserted distinct keys per event type across sessions and event pruning. Hits leave insertion order unchanged. An evicted key may be recorded again. Indexes never export. Export deduplicates by event ID as usual.

**Gossip** comes from `C_GossipInfo.GetText()` at `GOSSIP_SHOW` (legacy `GetGossipText()` when the modern read is unavailable) or `GetGreetingText()` at `QUEST_GREETING`. Dedup uses subject type, subject ID and a checksum of the normalized, capped text, shared between both kinds. A secret or invalid subject or text is skipped. Before capping the text, the recorder drops amounts expressed as a number followed by gold, silver or copper, regardless of case. It replaces the recording character's given name, surname and full name with `$N` and skips text that still contains a roster or player target name or when those checks are unavailable. Class and race words are preserved. Object gossip and greetings also use the say/yell capitalized-word rule below, with the object's name in place of the speaker's and the same ASCII check for filtering. Gossip options, player chat and mail are excluded.

```text
{ id, t, b?, type: "gossip", where, who,
  npc:     integer 1-2147483647   creature or vehicle ID from UnitGUID("npc"), exactly one of npc or object
  object:  integer 1-2147483647   game object ID from UnitGUID("npc"), exactly one of npc or object
  kind:    "gossip" | "greeting"  the window that supplied the text
  text:    prose 1-4000           normalized game text, line breaks allowed
}
```

The recorder trims prose, removes control characters other than line feeds, and caps it in UTF-8 bytes on a character boundary. Pipe markup and GUID shapes are excluded. The exporter and schema enforce string-length limits. The exporter drops events without a valid required field or with both subject IDs valid, and projects only the documented fields. Subject GUIDs are never stored in these events.

**Readable pages** come from world game objects in addon 1.19.0. A page is read at `ITEM_TEXT_READY` after `ITEM_TEXT_BEGIN`, with the same game object GUID in `UnitGUID("npc")` and the same title at both events. Bag items and title-only recording are disabled in this version. Mail events, visible mail frames and overlapping bag use invalidate reads. A bag use also blocks new page opens for at least one second. At begin and before each body read, `ItemTextGetCreator()` must succeed and return exactly `nil`. An empty string is refused. `ItemTextGetMaterial()` must also succeed and return a plain value. A nil or empty material is allowed, and other values must be usable labels without “mail”, “letter” or “stationery”. The title and body replace the recording character's given name, surname and full name with `$N`. Dedup uses object ID and page number, even if a revisit shows a different body.

```text
{ id, t, b?, type: "read", where, who,
  object?:   integer 1-2147483647   world game object ID, always present on pages recorded in 1.19.0
  item?:     integer 1-2147483647   bag item ID supported by the format
  title:     label 1-200           ItemTextGetItem(), required
  page:      integer 1-2147483647   ItemTextGetPage(), first page is 1
  last?:     true                  successful ItemTextHasNextPage() returns plain false or nil
  material?: label 1-40            ItemTextGetMaterial() when nonempty and usable
  text:      prose 1-8000          ItemTextGetText(), line breaks allowed
}
```

The exporter still accepts pages with a single source ID or a title alone. It drops events with invalid required fields, both source IDs valid, a non-nil creator value or explicit mail metadata. Invalid optional fields are omitted. Pipe markup and GUID shapes are excluded from labels and prose. Control characters are excluded, with line feeds allowed in prose. The addon caps labels and text in UTF-8 bytes. Consumers render these strings as text.

**NPC lines** come from `CHAT_MSG_MONSTER_SAY`, `CHAT_MSG_MONSTER_YELL`, `CHAT_MSG_MONSTER_WHISPER`, `CHAT_MSG_MONSTER_EMOTE` and `CHAT_MSG_RAID_BOSS_EMOTE`. Argument 12 must contain a plain creature GUID that resolves to a current unit the client identifies as neither a player, player-controlled nor a non-combat pet. Bodies over 8,000 bytes are refused. The recorder replaces its own and any supplied recipient's names with `$N`. It checks and scrubs roster and player target names when a capital appears beyond sentence starts. Curly quotes, en and em dashes, and ellipses become ASCII. Remaining non-ASCII text is refused.

Whispers, creature emotes and raid boss emotes refuse any capitalized word left after scrubbing except `I`, `I'd`, `I'll`, `I'm` and `I've`. Say and yell lines also allow words from the speaker's name, zone or subzone, familiar openers and a bundled list of common English words. A common word or opener used at a sentence start needs a following lowercase word, which may follow punctuation.

```text
{ id, t, b?, type: "line", where, who,
  npc:     integer 1-2147483647                        creature ID from the event's sender GUID
  kind:    "say" | "yell" | "whisper" | "emote" | "boss"  source event, in the order listed above
  text:    ASCII prose 1-2000                          normalized text with line feeds and without pipe markup,
                                                       GUID shapes or other control characters
}
```

Dedup uses NPC ID and a checksum of the normalized, capped text across all five kinds. A cached accepted repeat can skip unit, roster and location reads. A rejected repeat hashes the raw body, checks a session-only cache and skips those reads while its key is kept. That cache holds up to 2,000 rejections and also keys on kind, speaker GUID and recipient checksum. Speaker GUIDs and recipient metadata are never saved. The exporter drops events with invalid required fields. Location uses the usual `where` precision.

**Consumer guidance.** `line` and `gossip` text can still contain a player name the recorder could not recognize, including an unknown lowercase name or a name that matches an allowed word. Publish a text only when two different recorders independently sent the same text for the same subject. Repeated uploads from one recorder count once.

### Flight masters and flights (3.11.0)

From 3.11.0 (KutzInventory 1.18.0) observations may be of type `taxi` and `flight`; `observations.v` stays `1` (an older reader skips both types).

**Taxi events** are recorded at `TAXIMAP_OPENED` while the window's `npc` unit is a creature (its NPC ID from `UnitGUID("npc")`; an object or a player is never recorded). Node ids come from `C_TaxiMap.GetAllTaxiNodes(GetTaxiMapID())`, joined by `slotIndex` to the window's slot functions `TaxiNodeGetType`, `TaxiNodeCost`, `GetNumRoutes` and `TaxiNodeName` (`TaxiNodeGetType` falls back to the node's `state` when the client has no such function). **Nothing is recorded** when the client gives no node ids (names are never used as ids), a node id or slot appears twice, there is not exactly one current node, a reachable slot has no node or no cost, a slot's name disagrees with its node's name, or more than 200 nodes are reachable: a list cut short would read as those nodes being unreachable, so it is refused rather than truncated. The same `npc`, `node`, list of nodes and costs and `rx` is recorded at most once in 7 days, checked against the retained events (`hops` is not part of the check). Exact contract (the exporter drops the whole event when `npc` or `node` is missing or any `to` entry has no usable `node` or `cost`, repeats a node or names `node` itself; a `hops` outside 1-100 is left out):

```text
{ id, t, b?, type: "taxi", where, who,
  npc:  integer >= 1             the flight master's NPC ID, from UnitGUID("npc") (required; the GUID itself is never kept)
  node: integer >= 1             its own taxi node id: the window's one CURRENT node (required)
  rx?:  integer 1-8              UnitReaction("npc", "player")
  to: [ 0-200 of {               every REACHABLE node, sorted by node, each once, never node itself; [] when none yet
    node:  integer >= 1          the taxi node id
    cost:  integer >= 0          copper, TaxiNodeCost as the window shows it to this character (after any reputation
                                 discount; see rx): a game price, not the player's money
    hops?: integer 1-100         GetNumRoutes: the flight legs of the route; absent when the client gave none
  } ] }
```

Nodes the character has not discovered or cannot reach (`DISTANT`, `NONE`) are not listed, so `to` says what this character could reach from here at the time, not the whole network. Node names are not kept; a reader maps node ids to names from game data.

**Flight events** time one flight. It starts when `TakeTaxiNode(slot)` (hooked with `hooksecurefunc`, never called by the addon) picks a node in a taxi window that was read as above (also when its list was not re-recorded that week), followed within 10 seconds by `PLAYER_CONTROL_LOST` with `UnitOnTaxi("player")` a plain `true` (asked again every 0.5 s for 5 s; the start is the moment control was lost). It ends at the next `PLAYER_CONTROL_GAINED` after which `UnitOnTaxi` is a plain `false` (asked again for 3 s while it still says `true`; control regained mid-flight keeps the flight). The landing is trusted only when the player's position on the taxi map (`C_Map.GetPlayerMapPosition(GetTaxiMapID(), "player")`) is within 0.01 map units of the chosen node and no other node of that window is closer, or, when that position cannot be read, when the next taxi window opened within 2 minutes has the chosen node as its current one. Anything else (another landing spot, a secret or missing answer, tracking switched off on the way, under 5 seconds or over an hour) records nothing. One flight per `from` and `to` in 30 days, checked against the retained events. Exact contract (the exporter drops the event when any field fails its check):

```text
{ id, t, b?, type: "flight", who,      no where: never a position or route trail
  t:    integer                  when it landed, from time() (Unix seconds)
  from: integer >= 1             the taxi node id it started at (the flight master's own node)
  to:   integer >= 1             the taxi node id it landed at, the one chosen in the window; never equal to from
  sec:  integer 5-3600           whole seconds from losing control to landing (GetTime, rounded)
}
```

`sec` is this character's flight as flown (the game's flight speed, with any detour of the route); it is not a price and says nothing about money. **Privacy:** a taxi event has the same `where` and `who` as any event (where the flight master stands); a flight event adds only which two nodes and how long, with no position, path or time other than the landing's `t`. Measured as compact JSON with a named `who`: a taxi event with 40 reachable nodes is about 1.6 KB (about 33 bytes per node beyond a 260-byte event with none; 430 bytes gzipped), a flight event about 200 bytes.

### Quest extras (3.11.0)

From 3.11.0 (KutzInventory 1.18.0) quest events may carry a few more facts; `observations.v` stays `1` and every one is optional (an older reader ignores them). Each is left out when the client did not say or the addon was not sure, so a missing field is never proof of "no".

**On accept**, read at `QUEST_ACCEPTED` from the quest log (`C_QuestLog.GetLogIndexForQuestID`, then `C_QuestLog.GetInfo`; the entry must be this quest by its own `questID` and not a header; when the quest is not in the log yet it is read once more about a second later and the fields are added to the saved event), plus the item that started it from the offer window (`QUEST_DETAIL`'s `questStartItemID`, kept only when that window showed this very quest). **On turn-in**: `xp` is what the reward window showed (`GetRewardXP` at `QUEST_COMPLETE`), only while the character is under the level cap (`UnitLevel("player")` below `GetMaxPlayerLevel()`, both known) and XP is not turned off (`IsXPUserDisabled` a plain `false`, or a client without it). `rep` compares standings: every faction's standing is read when the reward window opens (`QUEST_COMPLETE`, out of combat; collapsed headers of the reputation list are opened for the read and closed again, as the addon's reputation scan does) and the same factions again about a second after that quest's `QUEST_TURNED_IN` (by `C_Reputation.GetFactionDataByID`); only the differences are kept, never a standing. Headers without a standing of their own, renown factions (`C_Reputation.IsMajorFaction`; their standing restarts each level), the Guild faction (1168; it is the guild's, not the quest's) and factions first met by this turn-in are left out. **`rep` is dropped whole** when something else could have moved a standing in between: a loot window (`LOOT_OPENED`), combat (`PLAYER_REGEN_DISABLED`, or `InCombatLockdown` not a plain `false` at either read), another reward window or turn-in before the second read, or more than 5 minutes from the window to the turn-in; also on a client without `C_Timer`, when more than 6 factions changed, when one changed by more than 100000, or when nothing changed. Accepting another quest within that second (the next quest of a chain) does not drop it: an accept cannot change a reputation. Exact contract (the exporter leaves out each accept field that fails its check, an `xp` that is not an integer >= 1, and the whole `rep` when any entry fails, a faction repeats or there are more than 6; the schema refuses accept fields on a turn-in and `xp`/`rep` on an accept):

```text
{ id, t, b?, type: "quest", act: "accept", quest, npc? | object?, where, who, text?,
  lv?:        integer 1-255      the quest's level in the quest log (on a client that scales quests, as shown to this character)
  group?:     integer 2-40       the quest log's suggested group size; absent for 0 or 1
  freq?:      "daily" | "weekly" the quest log's frequency (Enum.QuestFrequency Daily / Weekly); absent for any other
  timed?:     true               C_QuestLog.GetTimeAllowed(quest) above 0 when accepted; absent otherwise
  startItem?: integer >= 1       the item that started it (QUEST_DETAIL questStartItemID); absent for 0
}
{ id, t, b?, type: "quest", act: "turnin", quest, npc? | object?, where, who, text?, rewards?,
  xp?:  integer >= 1             GetRewardXP() in the reward window, as offered to this character (it may include the
                                 character's XP bonuses); absent at the level cap, with XP turned off, or when 0
  rep?: [ 1-6 of {               the reputation the turn-in changed, sorted by f, each faction once
    f: integer >= 1              the faction ID (factionID)
    d: integer, -100000 to 100000, never 0   the change in reputation points: positive gained, negative lost
  } ] }
```

`d` is what this character received, not the quest's listed reward: it includes the character's reputation bonuses, and `rep` includes any spill-over to other factions, so the same quest can differ between characters.

**Never recorded:** the player's money (`GetMoney` is never called and the money argument of `QUEST_TURNED_IN` is never read; from 3.16.0 the quest's own listed reward, `GetRewardMoney` with its window open, is recorded as `rewards.money`), and any standing, reputation level or renown level: `d` is a change, so a reader cannot tell from it where the character stands. Measured as compact JSON with a named `who`: the five accept fields add about 65 bytes to an accept (`lv` alone about 8), `xp` about 10 bytes to a turn-in and each `rep` entry about 20 (xp with two changes about 50; six changes about 120).

### Quest objectives and places (3.12.0)

These optional fields are on the existing `type: "quest", act: "accept"` event only. They are read on `QUEST_ACCEPTED`. Each missing field can be filled once on the same retained event from the first usable read within 10 seconds, on a quest-data, quest-log, quest-POI or combat-end update or a one-second fallback. Each field is independent. Abandoning or turning in the quest, or switching tracking off, cancels its pending read.

```text
obj?: [ 1-12 of {                first valid rows in C_QuestLog.GetQuestObjectives(quest) order
  t:    string 1-40              objective type as supplied, matching [a-z][a-z0-9_-]{0,39}
  n:    integer 0-2147483647     numRequired
  text: prose 1-400             objective wording, with progress counters stripped and the recorder's names replaced with $N
} ]
rows?: integer 1-40              from 3.13.0, only with obj: how many rows C_QuestLog.GetQuestObjectives(quest) listed at
                                 that read, unusable ones included (so never fewer than obj's length); absent on older
                                 events and when the client listed more than 40
poi?: [ 1-8 of {                 first distinct usable quest points in API order, on the accept event's where.uiMap
  map:  integer 1-2147483647     UI map ID
  x:    number 0-100             horizontal map percent, rounded to two decimal places
  y:    number 0-100             vertical map percent, rounded to two decimal places
} ]
```

`obj` is recorded only if it fits under the count and size half caps. Text retains line breaks and excludes pipe markup, GUID shapes and other control characters. The recorder strips leading or trailing ASCII fraction/percent counters and refuses text with a remaining such counter. It caps prose in UTF-8 bytes. Only the required amount is kept. `finished` is never read; `numFulfilled` is read only in memory, from 3.13.0, to see an objective's count rise ([objective credit](#objective-credit-3130)), and is never saved or exported. The exporter drops invalid rows, retains the first 12 valid rows, and omits an empty `obj`. `obj[k]` is the client's k-th objective exactly when `obj`'s length equals `rows`; `rows` is what lets an [objective credit](#objective-credit-3130)'s `i` be matched to a row. The exporter keeps `rows` only beside `obj` and only when it is an integer from `obj`'s length to 40; the schema refuses `rows` without `obj` and on a turn-in.

`poi` comes only from `C_QuestLog.GetQuestsOnMap(uiMapID)` rows for this quest and map, skipping offer markers. Reads require a plain out-of-combat state and the player's map to still be the acceptance map; a quest flagged ready to turn in is skipped when the client supplies that check. There is no UI or map state change. Secret, missing, out-of-range and zero-origin points are omitted. Points are deduplicated after rounding. The exporter also enforces the acceptance map, deduplicates and caps the array, and omits an empty `poi`. These are game quest markers and can represent an objective area. They contain no player progress counts. A missing `obj` or `poi` means the recorder had no usable reading.

### Hunter tames (3.13.0)

From 3.13.0 (KutzInventory 1.20.0) observations may be of type `tame`; `observations.v` stays `1` (an older reader skips the type). Only a hunter's own tames are recorded, from passive reads: the addon watches the player's own Tame Beast cast and never casts, targets or clicks anything.

**How a tame is recognised.** `UNIT_SPELLCAST_START` or `UNIT_SPELLCAST_CHANNEL_START` for `"player"` with Tame Beast (spell 1515, or a spell with the same name in the client's language), while `UnitClass("player")` says hunter and the player has no pet (`UnitGUID("pet")` empty), arms a tame. At that moment the target must be a creature: `UnitGUID("target")` a plain `Creature-`/`Vehicle-` GUID, `UnitIsPlayer` and `UnitPlayerControlled` a plain `false`, and `UnitName("target")` readable. The NPC id is taken from that GUID, with `UnitLevel("target")`, `UnitCreatureFamily("target")` and `where`; the target's name and level are also kept **in memory only** (never saved or exported) to compare with the pet's. When the client named the cast's target in `UNIT_SPELLCAST_SENT` (its `target` argument, at most 2 seconds before) and that name is not the target's, the cast went to another unit (a mouseover or focus macro) and nothing is armed. `UNIT_SPELLCAST_INTERRUPTED` of Tame Beast, or a Call Pet or Revive Pet cast, disarms it; after `UNIT_SPELLCAST_CHANNEL_STOP` of Tame Beast a pet must come within 2 seconds. The tame is confirmed by `UNIT_PET("player")` within 30 seconds of the start with a pet present that bears the target's name (`UnitName("pet")`: a fresh tame keeps the creature's name), whose level (`UnitLevel("pet")`) equals the target's whenever both were read, whose `UnitCreatureID("pet")` equals the NPC id whenever the client has that function and it answers, and whose family equals the target's whenever both were read. Anything else records nothing: when in doubt, no event. The pet is then read again every 2 seconds, and on `PET_BAR_UPDATE` and `SPELLS_CHANGED`, until its book (the same in two reads in a row), an aura-free attack speed and its diet are in, or 60 seconds have passed; the event is then recorded with what was read. A pet that is dismissed, dies or is replaced before that ends the tame without a record. The pet's GUID and name are compared in memory only; neither they nor the target's name are kept.

**No creature id, no event.** Without a creature GUID in the target when Tame Beast began (no target, a secret value, a player), nothing is recorded, and the id is never taken from the pet's GUID or guessed from a name. A pet of unknown origin is not a fact about any creature: a reader could not tell its natural abilities, level or speed from a trained pet's.

```text
{ id, t, b?, type: "tame", where, who,      where: where the tame began
  npc:      integer 1-2147483647     the tamed creature's NPC ID, from UnitGUID("target") at the cast's start (required)
  lv?:      integer 1-255            UnitLevel("target") then; absent for a skull or when unreadable
  fam?:     integer 1-100000 | label 1-40   UnitCreatureFamily("target"): the family id (stable; prefer it), else the
                                     family's name in the client's language (see loc)
  spells?:  [ 1-24 of {              the new pet's spellbook, sorted by s, each spell ID once; the same in two reads in a
                                     row; absent = not read (see below), never "no abilities"
    s:      integer 1-2147483647     spell ID: C_SpellBook.GetSpellBookItemInfo(i, Enum.SpellBookSpellBank.Pet).spellID,
                                     else the low 24 bits of its actionID (the old API: GetSpellBookItemName(i, "pet"),
                                     then GetSpellBookItemInfo); kept only when the spell's own name is the book's name
    name:   label 1-120              the book's name for it
    rank?:  label 1-40               its subtext ("Rank 2")
  } ]
  spd?:     integer 10-2000          UnitAttackSpeed("pet") main hand, in hundredths of a second, with the pet alive and
                                     neither the pet nor the player in combat
  spdAura?: true                     only with spd: the pet had at least one aura (C_UnitAuras.GetAuraDataByIndex, else
                                     UnitAura, HELPFUL and HARMFUL) at every read, so spd may include a haste or slow
  diet?:    [ 1-8 labels 1-40 ]      C_PetInfo.GetPetFoodTypes() (else GetPetFoodTypes()), sorted, each once: display
                                     labels in the client's language, not ids
  loc?:     string, 4 chars          GetLocale() when recorded, matching ^[a-z]{2}[A-Z]{2}$ (e.g. "enUS"): the language of
                                     a fam name and of diet; absent when the client did not say
}
```

Future spells and flyouts in the book are skipped; the pet bar's commands (Attack, Follow, Stay) and reactions drop out because their action ids name no spell of that name, so no id list or id range is used. **An absent `spells` means "not read"**: the book listed nothing, or never the same twice in a row, within the minute (a client without `C_Timer` reads once and so never has two reads); it is not evidence that the beast has no abilities. The exporter drops the event without a valid `npc` and leaves out each other field that fails its check (a row of `spells`, a `diet` label alone, a `loc` that is not four letters as above). The addon records the same `npc`, `lv`, spells with ranks and `spd` (with its aura flag) at most once per install (a saved index of the last 2,000 keys, as for game text; each key is `npc:lv:` plus a 16-character checksum of the rest, about 24 characters whatever the book holds), at most 20 tames a session, and only under the half caps. Measured as compact JSON with a named `who`: about 395 bytes with two abilities and two foods; about 600 with six abilities and six foods. A hunter tames a few beasts a session at most, so the cost is about 1 to 2 KB a session and at most about 12 KB.

**Consumer guidance.** `npc`, `lv` and `fam` are the creature's. When `fam` is an integer it is the stable family id; when it is a string, and for every `diet` label, it is a display string in the recorder's language: use those only when `loc` is present and a locale you know (an event without `loc` has unknown-language labels). `spells` are what the pet's book listed right after the tame, which for a new pet are the beast's natural abilities; a reader should still prefer two agreeing tames of the same `npc` before it publishes them. A missing `spells` says nothing about the beast. Treat `spd` without `spdAura` as the beast's attack speed; with `spdAura`, as a hint only.

### Objective credit (3.13.0)

From 3.13.0 (KutzInventory 1.20.0) observations may be of type `credit`: which creature, item or object counted for one objective of a quest in the player's log. `observations.v` stays `1`. The addon reads only what the game already showed this player and asks for nothing: no target, cast, click or query is made for it.

**How a credit is told.** About a second after `QUEST_LOG_UPDATE`, `QUEST_WATCH_UPDATE` or `UNIT_QUEST_LOG_CHANGED("player")` (one read for a burst), the addon reads every quest in the log (`C_QuestLog.GetNumQuestLogEntries` / `GetInfo`, else `GetQuestLogTitle`; headers left out, at most 100 quests) with `C_QuestLog.GetQuestObjectives(quest)`, and for each `monster`, `item` or `object` objective among the first 12 compares `numFulfilled` with the last read. `numFulfilled` is held in memory only, to see a rise: it is never saved or exported. The first read of a session, a quest new to the log and a quest missing from the last read only set the comparison; a fall or no change records nothing (after a fall, that objective's next read is a baseline again, so a brief 0 while the client loads is no rise), and so does a quest whose list holds more than 40 objectives. A rise is matched to this player's own evidence of the 6 seconds before the read, of the objective's type, not already used by an earlier read:

- `monster`: a creature a unit token showed dead (`UNIT_HEALTH` with `UnitIsDead` plainly true), once per corpse, with a `Creature-`/`Vehicle-` GUID, `UnitIsPlayer`, `UnitPlayerControlled` and `UnitIsTapDenied` all plainly false (tapped by another player: no evidence; no tap API: no evidence). `UNIT_HEALTH` for `player`, `pet`, `party*` and `raid*` tokens is dropped before anything is read.
- `item`: an item this player's own loot line named (`CHAT_MSG_LOOT` matching `LOOT_ITEM_SELF(_MULTIPLE)` or `LOOT_ITEM_PUSHED_SELF(_MULTIPLE)`, with the English forms as a fallback). Other players' loot lines never match.
- `object`: a world object whose window this player opened (`GOSSIP_SHOW`, `QUEST_GREETING`, `QUEST_DETAIL`, `ITEM_TEXT_BEGIN` with a `GameObject-` GUID on `"npc"`), with the name `UnitName("npc")` gave it. Loot windows (chests, herb and mining nodes) give no object name and are no evidence.

The cause: `by: "name"` when exactly one candidate's name (the creature's `UnitName`, the item link's name, the object's name) appears as whole words in the objective's text (bytes of 128 and above count as letters, so an accented name is not found inside a longer word); for items, the bag count (`C_Item.GetItemCount`, else `GetItemCount`) must also equal the new count, or reach the required amount when the objective is done, whenever the client gives one. Else, **for a creature only**, `by: "sole"` when it is the only candidate, the player is not grouped (`IsInGroup` plainly false) and no pet of the player's was out at the read or within the 6 seconds before it (`UnitGUID("pet")` at each piece of evidence and at the read, and any `UNIT_PET("player")` in that time), because a group member's or the pet's kill out of sight counts too. Items and objects are told by name only: a quest item can arrive by trade, mail or the bank with no loot line while something else is looted, and an object with no window leaves no evidence at all. Anything else (no candidate, two named, a lone item or object not named) records nothing. The objective's text and the names are compared in memory and never kept.

```text
{ id, t, b?, type: "credit", where, who,      where: the player's place at the read
  quest: integer 1-2147483647      the quest id
  i:     integer 1-12              the objective's position in C_QuestLog.GetQuestObjectives(quest), from 1
  rows:  integer 1-40              how many objectives that call listed for the quest at the read (always >= i);
                                   written on every credit (absent only on events of earlier development builds)
  ot:    "monster" | "item" | "object"   the objective's type as the client gave it
  npc:    integer 1-2147483647     ot monster only: the creature id, from the dead creature's GUID
  item:   integer 1-2147483647     ot item only: the item id, from the player's own loot line
  object: integer 1-2147483647     ot object only: the object id, from the opened object's GUID
  by:    "name" | "sole"           how the cause was told; "sole" only with ot monster
}
```

Never recorded: the objective's progress (`numFulfilled`, `numRequired`) or text, the creature's GUID or name, other players' kills, names or loot, and no position but the event's usual `where`. The exporter drops an event without a valid `quest`, `i`, `ot`, `by` or the one id field its `ot` names, with another id field, with `by: "sole"` on an item or object, or with a `rows` that is not an integer from `i` to 40; the schema refuses the same (`rows` is optional there so that events of earlier development builds stay valid). The addon records each `quest`, `i`, `ot` and id at most once per install (a saved index of the last 2,000 keys, as for game text), at most 200 a session, and only under the half caps. One event is about 295 bytes as compact JSON with a named `who` (about 300 with the longest ids). A questing session credits a few objectives per quest with one to three ids each, about 20 to 60 events or 6 to 18 KB; the session cap bounds it at about 60 KB.

**Consumer guidance.** Line a credit up with the quest's definition this way: credit `i` refers to the accept event's `obj[i]` (counting from 1) **only when** that accept's `obj` length equals its `rows` and equals the credit's `rows`; then also expect `obj[i].t` to equal `ot`. Otherwise (no `rows` on either, the accept skipped an unusable row or stopped at 12, or the quest listed a different number of objectives then) keep the credit by `quest`, `i` and `ot` without a definition. One objective can count several creatures or items, each its own event. Prefer `name`; treat `sole` as a hint until another recorder agrees, since an unseen cause with one unrelated death in the same 6 seconds can still be taken for it. Evidence that an earlier read used is not reused, but one kill that counts for two quests in the same read credits both. Credits from `event` objectives (escorts and the like), from spells cast on creatures that do not die, from objects that open no window or only a loot window, and from items no loot line named are missing by design. About 20 to 60 events a session is an estimate, not a measurement.

### NPC summary (3.10.0)

From 3.10.0 (KutzInventory 1.17.0) the observations section may carry `npcs` and `install`; `observations.v` stays `1` (an older reader ignores the two new keys). A section can now hold `npcs` with an empty `events` array (an install that saw creatures but recorded no event yet); without `npcs`, `events` still has at least one event. **A receiver must accept an observations section whose `events` is empty.**

**It is a cumulative per-install summary, not events.** The addon keeps one entry per NPC ID in `KutzInventoryObsDB.npcs` and updates it in place, so a later export from the same install **replaces** the earlier one: counts are running totals, not deltas, and must not be added to what an earlier upload said. `install` is the key for that replacement: the saved file's random per-install prefix, the one the event IDs start with (`k1f9c2` in `k1f9c2-000017`). When one export merges several saved files that hold a summary (several game accounts on one PC), their entries are merged (level ranges widened, cell counts added, the other fields from the most recent sighting) and `install` is their prefixes sorted and joined by `+` (`aa1100+zz9900`); a receiver should let a summary replace every earlier one whose `install` shares a part with it. Two copies of the same install (same prefix) are never added up: the copy with the latest `day` wins, else the larger. Like the event IDs, the prefix is random, not cryptographic and not guaranteed globally unique. A saved file without a valid prefix exports no summary.

When the addon records: on `PLAYER_TARGET_CHANGED` ("target"), `UPDATE_MOUSEOVER_UNIT` ("mouseover"), an open vendor, trainer, flight master or quest window or another interaction window (since 3.11.0, `svc` below) ("npc", "questnpc") and a loot window's corpse while it is the target, mouseover or focus. Only while drop tracking is on (the same switch and agreement as the events), only for creatures (`Creature-`/`Vehicle-` GUIDs) that no player controls (`UnitPlayerControlled` a plain false: no pets, guardians, totems or charmed mobs; a client without the API records nothing) and that are not companions (creature type 12), only where the player has map coordinates (never inside an instance), and at most once per NPC per 30 seconds (sooner only the first time the player comes near it). Nothing is stored while the GUID, `UnitIsPlayer` or `UnitPlayerControlled` is secret; any other value the client marks secret is left out. Exact contract (the exporter drops an entry without a valid `npc` or `day` and leaves out any other field that fails its check):

```text
observations: { v: 1, addon, install?, events: [...], npcs?: [...] }   install is present exactly when npcs is
install: string                     "[0-9a-z]{4,16}", or several of those sorted and joined by "+"
npcs: [ 1-3000 of {                 sorted by npc; the most recently seen kept; at most about 1 MB of JSON
  npc:   integer >= 1               NPC ID from UnitGUID (the GUID itself is never kept)
  name?: label 1-80                 UnitName(unit) as last seen, in the client's language, under the same rules as sub
                                    below (never the recording character's name, markup, a GUID shape, an owner title
                                    or anything with "'s "); never the client's UNKNOWNOBJECT ("Unknown", a unit not
                                    loaded yet). A refused name leaves the last good one
  lv?:   [min, max]                 integers 1-255, min <= max: UnitLevel over all sightings; a skull (-1) is never a level
  boss?: true                       UnitLevel was -1 while UnitClassification was "worldboss" or the character was at the
                                    level cap (GetMaxPlayerLevel); a skull seen by a lower character only says
                                    "10+ levels above" and is not kept
  cls?:  "normal" | "elite" | "rare" | "rareelite" | "worldboss" | "trivial" | "minus"   UnitClassification, last seen
  ct?:   integer 1-100000 | label 1-40      UnitCreatureType: its type id (1 Beast, 7 Humanoid, ...) when the client gives
                                    one, else the localized name (companions, type 12, are never recorded)
  fam?:  integer 1-100000 | label 1-40      UnitCreatureFamily: its family id, else the localized name
  rxA?:  integer 1-8                UnitReaction(unit, "player") last seen by an Alliance character, read only while the NPC
                                    was alive and out of combat (a neutral mob reads hostile once fought, and so does its corpse)
  rxH?:  integer 1-8                the same, by a Horde character (an NPC is often friendly to one side, hostile to the other)
  sub?:  label 1-80                 the subtitle under its name ("Journeyman Tailor") from C_TooltipInfo.GetUnit, taken only
                                    when line 1 is the unit's own name, line 3 is a level line and line 2 is not; "<...>"
                                    brackets removed; never a line naming an owner (the client's pet and summon title
                                    formats), anything with "'s ", the recording character's name, markup, a GUID shape
                                    or over 80 bytes (the exporter refuses "'s " too). Read only while the player is out of
                                    combat, once a session per NPC until one is found; a read stopped by a secret value is
                                    tried again on a later sighting
  svc?:  [ 1-13 of "vendor" | "repair" | "flight" | "trainer" | "bank" | "guildbank" | "inn" | "auction" | "stable" |
         "battlemaster" | "spirit" | "guild" | "tabard" ]   since 3.11.0: the services it was seen to offer, each once,
                                    sorted; a set summed over all sightings (never removed). Sources: the interaction type
                                    of PLAYER_INTERACTION_MANAGER_FRAME_SHOW, matched by its Enum.PlayerInteractionType name
                                    (Merchant vendor, TaxiNode flight, Trainer trainer, Banker bank, GuildBanker guildbank,
                                    Registrar or PetitionVendor guild, GuildTabardVendor or TabardVendor tabard, Binder inn,
                                    Auctioneer auction, StableMaster stable, BattleMaster battlemaster, SpiritHealer or
                                    AreaSpiritHealer spirit); the vendor, trainer and flight master windows the addon reads;
                                    repair when CanMerchantRepair() is true in a merchant window; inn at CONFIRM_BINDER or
                                    HEARTHSTONE_BOUND while talking to it. Only for the "npc" unit when it is a creature (a
                                    mailbox, guild vault or other object never is). Each is a near sighting; within the
                                    30 s only the flags are added. No gossip text or options
  spd?:  integer 10-2000            beasts only (type id 1, or "Beast" without an id): UnitAttackSpeed main hand in
                                    hundredths of a second, read alive and out of combat; the value seen most often over
                                    up to 4 distinct readings (a tie keeps the one that got there first)
  day:   integer 1-1157407          the last day it was seen: floor(unix time / 86400), days since 1970-01-01 UTC
  cells?: [ 1-40 of [uiMap, cx, cy, n] ]    sorted by uiMap, cx, cy
         uiMap integer >= 1           C_Map.GetBestMapForUnit("player")
         cx, cy integer 0-99          floor(x * 100), floor(y * 100) of the player's map position (0-1, four places)
         n integer >= 1               how often the player stood in that 1% square while within about 10 yards of the NPC
                                      (CheckInteractDistance(unit, 3); "not near" when the client refuses, as in combat)
                                      or with a window open with it, so the player's position stands for the NPC's. At most
                                      one count per NPC and square per 10 minutes of a session. At most 40 squares: the addon
                                      keeps the most counted only approximately (a new square at the limit replaces the
                                      least counted one, often a count-1 square); the exporter sends the 40 most counted
} ]
```

Labels follow the trainer label rules above (no `|` markup, control characters or GUID-shaped text, at most the limit in characters). **Privacy:** the summary holds no time finer than a day (one `day` per NPC, the last), no player names (`name` and `sub` are the NPC's own, with the guards above), no GUIDs and no ordered trail: cells are unordered counts sorted by place, and nothing older than 180 days is kept. It still says which NPCs this install's characters looked at, the last day for each, and roughly where the player stood beside them. The addon drops an NPC not seen for 180 days when the game loads, and keeps at most 3,000 NPCs (the least recently seen go first: oldest `day`, then fewest counts) and about 500 KB of saved data for them (its own cap, apart from the events' 2 MB, so the summary and the events never push each other out; 3,000 realistic entries with names measured about 440 KB), and at most 40 squares per NPC. Measured with realistic data (every NPC named, most with 0-3 squares, about one in eight with a subtitle), compact JSON is about 140 bytes per NPC (before `svc`, which adds roughly 15 bytes of saved data per service flag, about 10 in compact JSON): 500 NPCs 70 KB (13 KB gzipped), 3,000 NPCs 432 KB (77 KB gzipped); the exporter's indented file is about 1.8 times that (500 NPCs 127 KB, 3,000 NPCs 791 KB; 15 KB and 93 KB gzipped).

No observation field is intended for coin loot, the player's money, player chat, guild data or other players' names/GUIDs; the only money is a quest's listed reward (`rewards.money`, 3.16.0), a game fact like a vendor price. Ordinary inventory, monitor errors and raids have different data and must be reviewed separately. Recording defaults on in new installs since addon 1.13.0; existing off choices persist. `/kinv track drops off` also stops the NPC summary; old retained events and the summary still export after it.

### Quest rewards, kill reputation, creature health and disenchanting (3.16.0)

All optional and additive (KutzInventory 1.23.0); `observations.v` stays 1. The full spec, with how each call was checked and what is still to be seen in the game, is [docs/quest-rewards-and-creature-facts.md](../docs/quest-rewards-and-creature-facts.md).

**Quest rewards as the window listed them, on both acts.** An accept may now carry `rewards` (read at `QUEST_DETAIL`, kept only when that window showed this very quest and listed at least one reward), and a turn-in's `rewards` gains the same keys (read at `QUEST_COMPLETE`). `rewards.items`, `choices` and `chose` keep their meaning; `choices` and `chose` stay turn-in only, so the schema now requires only `items`.

```text
rewards: {
  items:   [ { id, n, link? } ]         the rewards everyone gets (as before)
  choose?: [ 1-10 of { id, n, link? } ] the choose-one items in the window's order, with counts
  money?:  integer >= 1                 the quest's listed money reward in copper (GetRewardMoney with that window open)
  xp?:     integer >= 1                 GetRewardXP, under the level cap with XP not turned off
  spells?: [ 1-8 ids ]                  C_QuestInfoSystem.GetQuestRewardSpells, ascending
  title?:  string 1-80                  GetRewardTitle
  cap?:    true                         the character was at the level cap (money can then include converted XP)
  skill?:  { line, pts 1-1000 }         GetRewardSkillLineID / GetRewardSkillPoints, only when both are known
  cur?:    [ 1-8 of { id, n } ]         C_QuestInfoSystem.GetQuestRewardCurrencies, sorted by id
  choices?, chose?                      turn-in only, as before
}
```

**Money.** `rewards.money` is a fact about the quest (what the window lists at this character's level), not anyone's gold. The addon never calls `GetMoney` and never reads `QUEST_TURNED_IN`'s money argument; no other money of the player is read or exported.

**`killrep` events (new type).** `{ id, t, b?, type: "killrep", npc, lv?, f, d, where, who }`: the reputation one kill gave this character, from the client's own "Reputation with %s increased by %d." line (or decreased), tied to a creature only when every creature this player saw die untapped by others from 2 s before the line to 1 s after it had the same NPC id; nothing within 5 s of a turn-in or while a reward window is open, and nothing while the player is grouped or has had a pet out in the last 6 s (a member's or the pet's kill out of sight gives the reputation too). `f` is the faction id found by name in the character's reputation list (built out of combat and cached; a name two factions share records nothing), `d` the signed change (never 0, at most 100,000 either way). Never a standing, never the creature's GUID. Once per `npc`, `lv`, `f` and `d` per install (a saved 2,000-key index), at most 100 a session, under the events' half caps.

**`npcs[].hp` and `pw`.** `hp: [ 1-6 of { lv 1-255, diff? 0-99999, v >= 1 } ]` and `pw: [ 1-6 of { lv, diff?, t 0-30, v >= 1 } ]`: a living creature's `UnitHealthMax`, and `UnitPowerType` with `UnitPowerMax` for that type, per level and (inside an instance) difficulty. Each value is the one read most often (the addon's tally `c` stays in the saved file). The six most recently read levels are kept; two installs merge per level and difficulty, the newer install winning. A creature without power has no `pw`. Show a value only when two installs agree. **The client hides these on build 1.60.1.71139:** `UnitHealthMax` and `UnitPowerMax` answered `<secret>` for creatures out of combat (`UnitPowerType` answered plainly), so the addon records nothing and an export carries no `hp` or `pw`; read their absence as "not available", not as an error.

**Disenchanting.** A loot window within 5 s of the player's own Disenchant (spell 13262, or a spell of that name) that succeeded is `src: { kind: "disenchant", item }`, where `item` is the destroyed item (from the window's `Item-` source GUID, else the bag item clicked at most 1 s before the cast began). Nothing else rides in `src`. A window without the item's id is not recorded at all; one window per cast; a bag item used after the cast makes the window that item's `container` window, as before. An older addon recorded such windows as `container`, often without `item`.

### Item facts, random suffixes and kills (3.15.0)

From 3.15.0 (KutzInventory 1.21.0) the observations section may carry `items`, and `kills` with `killsInstall`; `observations.v` stays `1` and an older reader ignores the new keys. A section may hold any of `npcs`, `items` and `kills` with an empty `events` array. All three are recorded only while drop tracking is on, and all of them still export after it is turned off.

```text
observations: { v: 1, addon, install?, killsInstall?, events: [...], npcs?, items?, kills? }
items: [ 1-4000 of {                sorted by id; the most recently changed kept; at most about 1.5 MB of JSON
  id:    integer >= 1               the item's own id. One entry per item: a random suffix is a variant, never an entry
  day:   integer 1-1157407          the last day the entry's content changed: floor(unix time / 86400)
  build?: string                    the game build the facts were read on ("1.60.1.71037")
  name:  label 1-120                the item's name without a suffix
  q?:    integer 0-20               quality (0 poor ... 5 legendary)
  bind?: integer 0-20               GetItemInfo bindType: 0 none, 1 on pickup, 2 on equip, 3 on use, 4 quest
  cls?, sub?: integer 0-1000        item class and subclass id
  ilvl?: integer 0-100000           item level
  req?:  integer 0-1000             required level (0: none)
  set?:  integer >= 1               item set id
  slot?: "INVTYPE_SHIELD"           equip location, when it can be worn
  durability?: integer >= 1         the maximum, from the tooltip's "Durability n / m" line
  stats?: { KEY: number }           GetItemStats: the client's stat key (ITEM_MOD_STAMINA_SHORT, RESISTANCE0_NAME for
                                    armor) -> the number, two decimal places at most, at most 30 keys
  tip?:  [ 1-60 of line ]           the tooltip top to bottom after the cleaner below; a line is its left text, or
                                    [left, right] when it has a right text (["Off Hand", "Shield"]); 600 characters each
  variants?: [ 1-24 of {            the random suffixes of this item that were met, sorted by suffix, then bonus ids
    suffix?: integer, not 0           the link's suffix id (not used on the Forever client)
    bonus?:  [ 1-16 of integer >= 1 ] the link's bonus ids, ascending (on the Forever client a suffix is a bonus id)
    name:    label 1-120              the copy's full name as its link showed it ("Soldier's Shield of Intellect")
    stats?:  { KEY: number }          GetItemStats for the suffixed link, only when the client answered with numbers
                                      that differ from the plain item's. Absent means not known, never "the same"
  } ]                               a variant has suffix, bonus or both
} ]
killsInstall: string                the install ids whose counts kills adds up, like install; present exactly when kills is
kills: [ 1-3000 of {                sorted by day, npc and lv; the newest 30 days
  day:   integer 1-1157407          floor(unix time / 86400)
  npc:   integer >= 1               NPC ID from the creature's GUID (the GUID itself is never kept)
  lv?:   integer 1-255              its level; absent when the client gave none (a skull)
  n:     integer >= 1               kills counted that day
} ]
```

**How an item is read.** The addon reads every item the player meets (bags, bank, warband and guild bank, worn gear, loot and roll lists, vendor stock, quest rewards), once per item and game build, from a link it builds from the item ID alone (`item:6560`), or from the ID and the suffix for a variant. It never reads the copy in the bag, so no enchant, gem, maker or unique ID is involved. The exported `day` moves only when the entry's exported content changes (first read, a changed field or build, or a new or changed variant); meeting the item again with nothing new leaves `day` unchanged. The addon keeps a separate saved-only last-met day (`m`, never exported) for its saved-file budget (200 kB, about 700 items): the least recently met are dropped and read again when met again. **An export is therefore not the whole history: a receiver keeps what earlier uploads gave it** and replaces an item's facts when a newer `day` or `build` arrives. When one export merges several saved files, an item's facts come from the file whose entry changed last and its variants from all of them.

**The tooltip is the one the client showed the reading character.** `tools/tooltip_clean.js` takes out what is that character's and not the item's: colour codes and other markup (red only says the reader does not meet a requirement, so "Requires Level 40" stays as plain text), the "Durability n / m" line (its maximum becomes `durability`), how many pieces of a set are worn ("(2/8)" becomes "(8)"; which pieces are worn is told by colour alone), "Already known", "Cooldown remaining", maker and giver lines ("<Made by ...>"), "Equipment Sets: ..." and the appearance-collection line. White space is collapsed. The cleaner is a dependency-free CommonJS module a server can copy as it is; `convert.js` carries the same text and a test fails when the two differ. It knows the English client's lines named here; a line of the reader's own that it does not know stays, so a consumer should prefer the reading most installs agree on before publishing a tooltip.

**A random-suffix item is one item.** "Soldier's Shield of Intellect" is item 6560 with a variant; no part of the export makes it an item of its own. In events, the items of a loot window or roll list, a quest's reward items and a vendor's stock rows may carry `suffix` (integer, not 0) and `bonus` (1-16 ascending integers) beside `id` and `link`; the link still names the plain item's ID and shows the copy's full name. The same pair identifies the variant under `items[].variants`.

**Kills are counts per day, cumulative per install.** A creature is counted when it dies in front of the player (`UNIT_HEALTH` with `UnitIsDead`), no other player has tapped it (`UnitIsTapDenied` is a plain false) and the player is fighting or stopped within the last two seconds, whether or not anyone loots the corpse. The addon keeps 30 days and at most 800 numbers. A day's count only grows, so a later export from the same install **replaces** the counts of the days it lists; it must not be added to an earlier upload. Two installs merged into one export are added up and named in `killsInstall`, joined by "+"; a receiver that already holds counts for one of them alone cannot replace safely and may skip, as with `npcs`. `killsInstall` is separate from `install` because either list can be present without the other. No corpse GUID, no time of day and nothing about any player is kept. The attribution is a heuristic: a kill by another group that tapped nothing (a guard, for example) while the player fights nearby can be counted, and a kill the player never had as target, mouseover, focus or nameplate is not.

**Creatures inside instances.** An `npcs[]` entry may carry `inst: [ 1-8 of [instance map, difficulty, n] ]`, sorted by map then difficulty: the instances it was seen in (`GetInstanceInfo` instance ID and difficulty ID) and how often, at most one count per NPC and instance per 10 minutes of a session, the 8 most counted. The client gives no position inside an instance, so such an entry has `inst` and no `cells` unless the creature was also seen outside.

### Vendors, statistics per day and recipes (3.15.0)

`prices[itemId]` keeps `vendorBuy` and `vendor` (the cheapest vendor seen) and may add:

```text
vendorDay?:     "YYYY-MM-DD"        the day (UTC) the cheapest vendor was last seen selling it; never a time of day
vendorLimited?: true                its stock of the item was limited when last seen
vendors?: [ 1-20 of {               every vendor seen selling it, cheapest first, then by name
  name:  string 1-120               the vendor's name (an NPC)
  npc?:  integer >= 1               its NPC ID, when the addon read it
  price: copper                     what it charges per item
  limited?: true
  day?:  "YYYY-MM-DD"
} ]
```

KutzInventory 1.21.0 keeps up to nine vendors per item in a saved file; a file saved by an older addon knows only the cheapest, which is then the one entry.

`characters[].statisticsDays: [ 1-30 of { day, values: [ 1-400 of { id, value } ] } ]`, oldest day first, lists for each of the last 30 days the statistics whose value differed from the reading before, with the value of that day's last reading. `statistics` stays the newest full list; a first reading records no day, and a day on which nothing changed is absent. Values can include amounts of gold, like `statistics`.

`characters[].recipes[].unlearned` is unchanged. KutzInventory 1.21.0 saves each unlearned recipe once per account file (`KutzInventoryDB.recipeBook`, with each character's list holding IDs) and the exporter writes the same list from either saved shape. An exporter older than 3.15.0 reading such a file writes no `unlearned` lists.

## Auction scans

A document includes `schemaVersion`, region (client region mapped to `us/kr/eu/tw/cn`, default `us` if unknown), realm (the exact client string, e.g. `Example Realm`), house (`alliance/horde/neutral`), start/scan times, completion, queued/answered counts, addon identity/version and `items` keyed by item ID.

`houseSource` is `npc` (auctioneer faction), `zone` (neutral town) or `player` (faction fallback). Optional `method` is `full` or `search`; migrated older readings omit it. `scope` is `all` for whole-house downloads, `crafting` for crafting-item searches; an absent scope is not evidence of a full house.

`items[id]`:

- `p`: up to three lowest positive integer unit prices in copper; `q`: matching quantities.
- `n`: result rows seen; `t`: ISO read time.
- Optional `c`/`s`: item class/subclass; `e`: equip-slot token; `name`: plain item name up to 120 characters.
- Optional 1.2 `supply: { complete, lots }`: each lot is `[wholeStackBuyoutCopper, unitsPerStack, identicalStackCount, variant]`. Exact buyouts survive fractional unit prices (`p` rounds up for compatibility). `q` describes only the top three, not total stock. Bid-only auctions are excluded; identical buyout/count/variant stacks aggregate.

Fungible materials use an empty variant; weapons/armor retain the `item:...` string or `unknown` if unavailable. Consumers must not present unknown variants as exact gear. Searches/old scans lack supply; totals and purchase costs then remain estimates. Failed raw reads make supply/scan incomplete.

A missing item is **unknown**, except in a **complete** `scope: "all"` snapshot where absence means not listed at scan time. An incomplete full scan cannot establish absence. `p: []` is an answered search with none listed. Legacy empty readings are omitted because old timeouts could look empty. Consume the whole scan document, not split fragments.

No seller name is retained. The JSON carries no scanning character or player GUID, but uploads authenticate with the user's key. The sender tracks latest acknowledged/rejected `scannedAt` per realm/house in `<output>.auctions-sent.json`, spaces sends 10.5 seconds apart, bounds 429 retries, skips permanently rejected scans (400/413/422) until newer, and lets authentication/account refusals reach the caller. See the [Companion guide](../companion/README.md).

## Quest cache

`quest-cache.schema.json` (1.0.0, `QUEST_CACHE_SCHEMA_VERSION` in `tools/questcache.js`) describes what the Companion (0.12.8 and later) and the CLI send to `POST /api/wow/quest-cache`: the quest facts in the game client's own cache, `Cache/WDB/<locale>/questcache.wdb`. The addon has no part in it. Example: [`examples/quest-cache.example.json`](examples/quest-cache.example.json), generated from the eight records of `tools/fixtures/questcache-71037-enUS.wdb`.

**Supported builds:** 70938, 71037, 71091 and 71139 (`SUPPORTED_BUILDS`). The reader checks the magic `WQST` (stored reversed), the build, the header's locale against its folder, the three fixed header fields, each record's size (at least the 488-byte fixed block, at most 64 KiB), that each record's first field repeats its id, no duplicate ids, the end marker with nothing after it, and the range of every value it emits. Anything else refuses the whole file with a reason and no rows; a new client build stays unread until its layout is checked and added.

**Build 71091** (the client's build on 2026-11-25) was checked on the seven quests a fresh cache held (the client starts a new cache after an update), by two independent checks per field: EG Link's quest records of build 70888 (`level`, `minLevel`, `sort` as zone or `categoryId`, `info`, `next`, `xpDifficulty`, `xpMultiplier`, `money`, `startItem` and every reputation `faction`, `tier` and `override` agreed on all seven) and the client's tables of build 70938 (every id exists: QuestV2, AreaTable or QuestSort, QuestInfo, Faction, ItemSparse; QuestXP has the row and column; `money` is a value of the QuestMoneyReward row of its level, in the column the record names at byte 52; reputation tiers exist in QuestFactionReward). The header is the same (`0x3008`, 12, 0), the 7 records are 561 to 1,290 bytes with the end marker last and nothing after it, each repeats its id, and the fixed block still ends at byte 488: the first four bytes after it are the quest's first objective id, which EG Link has on all seven. Two quests also in the 70938 caches have an identical fixed block. **Not confirmed on 71091:** `spell` (68), `items` (116), `choose` (180) and `currencies` (384): none of the seven quests had a value there, so they are read from the 71037 offsets and still await a quest that fills them (the reader's range checks refuse a file where they hold impossible numbers).

**Build 71139** (the client's build from the evening of 2026-11-25) was checked the same way on all 28 quests of its fresh cache, against EG Link's quest records of build 70888 and the client's tables of build 70938. Agreeing with EG Link on all 28: `level`, `minLevel`, `sort` (27 zones, 1 `categoryId`), `info` (3 set), `next` (13 set), `xpDifficulty`, `xpMultiplier` (one at 2.2), `money` (13 set), `startItem` (2 set), `items` (7 quests, 12 slots, one quest with all four), `choose` (7 quests, 18 slots, up to three), and every reputation `faction` and `tier` (25 quests, 26 slots); `spell`, `currencies` and reputation `override` were empty in the cache and in EG Link for all 28. In the client's tables every quest, `next` quest, zone or QuestSort, QuestInfo, Faction and item id (the 30 reward and choice items and both start items) exists; QuestXP has every row and column; each nonzero `money` is the QuestMoneyReward value of its level in the column at byte 52; every reputation tier exists in QuestFactionReward. The header is the same (`0x3008`, 12, 0), the 28 records are 840 to 1,297 bytes with the end marker last and nothing after it, each repeats its id, and the fixed block still ends at byte 488: byte 436 holds the objective count EG Link gives on all 28, the 23 quests with objectives have their first objective id at byte 488, and the 5 without one have the bit-packed text lengths and then the title there. The 14 quests also in the 70938 caches have a byte-identical fixed block. **Not confirmed on 71139:** `spell` (68) and `currencies` (384), empty on 71091 too, and reputation `override` (308 + 16k), which 71091's quests confirmed; no quest of 71139 filled them, and they are read from the 71037 offsets.

Envelope, every key required:

| Key | Type | Meaning |
| --- | --- | --- |
| `schemaVersion` | `"1.0.0"` | This contract |
| `kind` | `"quest-cache"` | Tells this document from the inventory and auction ones |
| `build` | integer | The client build in the file header, one of `supportedBuilds` |
| `locale` | `xxXX` | The header's locale, which is also its folder name |
| `supportedBuilds` | integers | The builds this sender reads |
| `companion` | `x.y.z` | Sending Companion version (the CLI sends the Companion version it ships with) |
| `total` | integer | Quests in the whole cache file, not in this document |
| `quests` | array, 0–500 | Quest rows sorted by `id` |

Quest rows (byte offsets are into the record's fixed block; every field was confirmed by at least two independent checks on the live 71037 cache and two 70938 caches (builds 71091 and 71139: see below): Blizzard's quest API, the client's QuestXP/QuestMoneyReward/QuestFactionReward tables, Questie's database, an independent cache parser and the existence of every id in the client's tables):

| Key | Presence | Byte | Meaning |
| --- | --- | --- | --- |
| `id` | always | 0 | Quest id, 1–2³¹−1 |
| `level` | always | 8 | Quest level, −1–255 |
| `minLevel` | always | 16 | Minimum level to take it, 0–255 |
| `sort` | always | 24 | Positive: AreaTable zone the quest log files it under; negative: QuestSort category; 0: none |
| `info` | when not 0 | 28 | QuestInfo id (1 Elite, 41 PvP, 62 Raid, 81 Dungeon…) |
| `next` | when not 0 | 36 | The quest the ender offers next |
| `xpDifficulty` | always | 40 | Column of QuestXP, row = `level`, 0–9 |
| `xpMultiplier` | always | 44 | Multiplier on that value (float32, 6 significant digits), 0–100 |
| `money` | always | 48 | Reward copper; 0 when none |
| `spell` | when not 0 | 68 | Spell cast at turn-in (may be one that teaches another spell) |
| `startItem` | when not 0 | 96 | Item handed over when the quest is accepted |
| `items` | when any | 116 + 16k | Items always given, up to 4 `{id, n}` in slot order |
| `choose` | when any | 180 + 12k | Items to choose one from, up to 6 `{id, n}` in slot order |
| `rep` | when any | 300 + 16k | Up to 5 `{faction, tier, override?}`: `tier` indexes QuestFactionReward row 1 (tier 5 is 100 reputation); `override`, when present, replaces it in hundredths. Before racial or other bonuses. The game's own listing is also in hundredths (quest 2138 listed 10000 for a gain of 100, checked on build 71139) and also names a header faction (469) that gains nothing: a faction that is a header in the client's faction list is not a gain, whatever the slot says |
| `currencies` | when any | 384 + 8k | Up to 4 `{id, n}`, CurrencyTypes ids |

**Never sent:** quest title, description, objectives text, completion text or any other string in the record (the variable-length tail is never read), and nothing about the player: no character, account, realm, game-folder path or key. Left out because they could not be confirmed twice, are always 0 in the verified files, or vary with the character: quest type, flags, time limit, suggested group, title, skill, honor, money difficulty columns, item drop slots, choice display ids, display spells, allowed races, map point, portraits and objectives.

Consumer guidance:

- **Absent means 0 or empty, not unknown.** An optional key is left out exactly when its slot is 0 or empty in the cache; the always-present keys are sent also when 0. A quest that is not in a document is unknown: the sender sends only quests that are new or changed since the site last accepted them (a 12-hex SHA-256 of the row per quest in `<output>.quest-cache-sent.json`, recorded after a 2xx only), so later documents usually carry a few quests while `total` still counts the whole file. A new build or locale, another site origin or account, or a missing state file sends every quest again. Store by (`build`, `locale`, `id`) and let a newer row replace an older one.
- The cache holds what the server told this client, possibly from an earlier session. Rewards can differ between builds; `money` was 0 in the cache for one quest where Blizzard's API gives money. XP is not in the cache: compute it from QuestXP\[`level`\]\[`xpDifficulty`\] × `xpMultiplier` (rounded; this matched 216 of 222 quests, missing some level-60 ones).
- A cache file with more than 500 quests to send is split into several documents with the same envelope; each stands alone.
- Expected answers: 2xx with a JSON body `{ "ok": true }` to accept (anything else counts as a failure, nothing is recorded); 404/405 if the endpoint does not exist (the Companion logs it once, records nothing and asks again only after its next start); 400/413/422 to refuse a document (it is not sent again until its quests change); 401/403/426 to refuse this endpoint (nothing is recorded, the Companion stops asking until its next start, and the inventory and auction uploads go on); 429 with `Retry-After` (three tries, capped at 60 s). Other failures are retried at the next run. Validate each document against the schema; it allows no extra keys.
- Which quest ids a user's cache holds says roughly which quests their client has been shown; treat the set as account-linked activity, not as public data.

## Trade plan

Companion 0.14.0 and later ask `GET /api/wow/gold-plan` (bearer upload key, same headers and 20-second timeout as the uploads, redirects refused) when the KutzGold addon is installed, and write the answer into `<game>/Interface/AddOns/KutzGold_Core/Plan.lua`. There is no JSON Schema file for it; this section is the contract. `tools/gold_plan_writer.js` holds the checks.

Answers: 200 `{ "ok": true, "plan": null }` (no plan now), or 200 `{ "ok": true, "plan": { ... } }`. 404/405 means no trade plan on this site or for this member (asked again after 6 hours); 401/403/426 stop it for the session; 429 with `Retry-After` (capped at 60 s); other failures are tried at the next check (every 15 minutes). Bodies over 256 kB are refused. A 2xx that is not `{ "ok": true }` with a `plan` key, or a plan that fails the checks below, changes nothing.

Plan (`at`, `pricesAt`: Unix seconds; prices: copper per unit):

| Key | Required | Check |
| --- | --- | --- |
| `v` | yes | exactly `1` |
| `at` | yes | integer 1–4,000,000,000 |
| `pricesAt` | no | integer 1–4,000,000,000 |
| `region`, `ruleset`, `house` | yes | `^[a-z0-9_-]{1,20}$` |
| `risk` | no | `^[a-z0-9_-]{1,20}$` |
| `buy` | no (empty) | list; anything else ignores the plan |
| `post` | no (empty) | list; anything else ignores the plan |

`buy` rows: `id` (1–2³¹−1), `kind` (`"flip"` or `"vendor"`), `max` (price, 1–10¹¹) and `qty` (1–100,000) are required; `name`, `sell` (price), `label` (1–3), `days` (0–365) and `why` are optional. `post` rows: `id` and `price` required; `name`, `hours` (2, 8 or 24) and `why` optional. A missing or failing required field drops the row; a failing optional field is left out; a failing top-level field ignores the whole plan. Numbers must be JSON numbers that are safe integers (no strings, fractions, negative values where the range starts at 1, or 1e999). `name` and `why` keep their first 200 code points, with U+0000–U+001F, U+007F, U+2028 and U+2029 as spaces and a lone surrogate as U+FFFD. Unknown keys are dropped. Only the first 50 valid rows of each list are kept.

The file, UTF-8 without a byte order mark, `\n` line ends, one row per line, keys in this order and only those present:

```lua
-- Written by KutzUploader 0.14.0 at 2026-12-08T12:00:00.000Z. Do not edit: it is replaced.
KutzGoldPlan = { v = 1, at = 1796800000, pricesAt = 1796799000, region = "us", ruleset = "pve", house = "alliance", risk = "balanced",
  buy = {
    { id = 3820, name = "Stranglekelp", kind = "flip", max = 1250, qty = 40, sell = 1890, label = 1, days = 2, why = "..." },
  },
  post = {
    { id = 3820, name = "Stranglekelp", price = 1890, hours = 24, why = "..." },
  },
}
```

With no plan the file is the header line and `KutzGoldPlan = nil`, written only over a plan. Strings are double-quoted with `\` written as `\\` and `"` as `\"`, nothing else escaped and long brackets never used; numbers are written as decimal integers. A file whose content after the header comment matches the new content is not rewritten.

### Item prices and trade alerts

Companion 0.15.0 and later read two more optional keys of the same answer: `{ "ok": true, "plan": ..., "prices": { ... }, "alerts": [ ... ] }`. Version 1 of both is frozen. `prices` is written into `<game>/Interface/AddOns/KutzGold_Prices/Prices.lua`, only when `KutzGold_Prices.toc` in that folder is a regular file, with the same path, link and temporary-file rules as `Plan.lua`. `tools/gold_plan_writer.js` holds the checks. The plan and the prices are handled separately: one failing never stops the other.

`prices`:

| Key | Required | Check |
| --- | --- | --- |
| `v` | yes | exactly `1` |
| `at` | yes | integer 1–4,000,000,000 (Unix seconds) |
| `pricesAt` | no | integer 1–4,000,000,000 |
| `region`, `ruleset`, `house` | yes | `^[a-z0-9_-]{1,20}$` |
| `rows` | yes | list of `[id, normal, under, day10, target]` |

Each row is a list of exactly five integers: `id` 1–2³¹−1, `normal` 1–10¹¹, `under` 0–10¹¹, `day10` −1–10,000,000, `target` 0–10¹¹ (prices in copper per unit). A row that fails is dropped; of a repeated `id` the first is kept; the first 1500 valid rows are kept and written in ascending `id` order. The site should send at most 1500 rows, ascending, each `id` once. A failing top-level key (or `rows` that is not a list) makes the prices invalid: nothing is written and the old file stays. `prices` missing or `null` means no prices: the empty form is written, only over a price list.

`alerts`: a list of at most 10 objects `{ "k": "<kind>:<id>", "id", "title", "text" }`. `k` matches `^(target|buy|sell):[0-9]{1,10}$` and its number equals `id` (1–2³¹−1); `title` is 1–60 and `text` 1–200 UTF-8 bytes after U+0000–U+001F, U+007F, U+2028 and U+2029 become spaces and a lone surrogate U+FFFD (longer strings are cut at a whole character; a string empty after that drops the alert). A failing alert is dropped, of a repeated `k` the first is kept, only the first 10 are kept, and anything but a list means none. Alerts are written into the file only with valid prices. The Companion also shows alerts it has not announced in the last 12 hours (by `k`, remembered in memory only) as one Windows notification.

The file, UTF-8 without a byte order mark, `\n` line ends, `pricesAt` only when known, `p = { },` and `alerts = { },` when empty:

```lua
-- KutzGold prices, written by KutzUploader 0.15.0. Replaced every few minutes: do not edit.
KutzGoldPrices = {
  v = 1, at = 1796800000, pricesAt = 1796799000, region = "us", ruleset = "pve", house = "alliance",
  p = {
    [2589] = "120 96 1400 0",
    [3820] = "1890 1500 40 1250",
  },
  alerts = {
    { k = "target:3820", id = 3820, title = "Stranglekelp under target", text = "..." },
  },
}
```

Each `p` value is `"normal under day10 target"`. With no prices the file is the header line and `KutzGoldPrices = nil`. Strings follow the plan's rules. The file is not rewritten when its content after the header equals the new content with the file's own `at`, unless that `at` is more than 6 hours (21,600 s) older than the new one.

## Versioning and consumers

Versions live in `SCHEMA_VERSION`, `SCHEMA_VERSION_3` and `AUCTION_SCHEMA_VERSION` in `tools/convert.js`. Keep schema/output changes together. Description-only cleanup that does not change the contract need not create a new output version; a compatibility-rule correction should use a patch.

| Change | Version change |
| --- | --- |
| Contract clarification/compatible correction | Patch |
| New optional field or enum value | Minor |
| Removed, renamed, retyped or newly required field | Major |

Consumers should tolerate unknown keys/types for forward compatibility; schema validation must still use the intended version. Open game-data objects can gain fields within a major. Format 3 intentionally excludes its dropped profile fields and permits only slotId/id/link in equipped records. A historical inventory without `schemaVersion` is treated as 1.0.0 by this validator. Server consumers should validate untrusted input independently; these client-side checks make no claim about a deployed service's implementation.

## Privacy for consumers

Inventory is private user data, not a ready-made public profile. Require an explicit sharing policy before exposing GUIDs, location/hearth, money, banks/guild tabs, activity times, diagnostics, monitor messages/stacks, raids (other players and loot), `legacyChallenges` (`earnedBy` names the owner's other characters; dates of completion) or observations (identity and location history; the NPC summary's last-seen days and the squares stood in; which items the install's characters met and the day each entry last changed; what they killed on which day). Names/guilds and all the other character details also deserve intentional sharing controls. Auction documents omit these character fields, but the authenticated receiver can associate uploads with a key and connection metadata. This repository cannot guarantee server access controls or anonymous aggregation.
