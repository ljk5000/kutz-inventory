-- Synthetic KutzGold SavedVariables fixture for uploader tests.
-- All character names, realm names, GUIDs and numbers are invented.
KutzGoldDB = {
	["meta"] = {
		["format"] = 1,
		["addon"] = "0.1.1",
		["firstAt"] = 1792627200,
		["seq"] = 8,
		["ledgerCap"] = 10000,
	},
	["chars"] = {
		["Examplebank-Example Realm"] = {
			["guid"] = "Player-9999-0A000001",
			["realm"] = "Example Realm",
			["faction"] = "Alliance",
			["keyFrom"] = "kutzinventory",
			["lastHouse"] = "Example Realm|alliance",
		},
		["Exampleminer-Example Realm"] = {
			["guid"] = "Player-9999-0A000002",
			["realm"] = "Example Realm",
			["faction"] = "Alliance",
			["keyFrom"] = "name",
			["lastHouse"] = "Example Realm|alliance",
		},
	},
	["owned"] = {
		["Examplebank-Example Realm"] = {
			["at"] = 1796155200,
			["house"] = "Example Realm|alliance",
			["complete"] = true,
			["rows"] = {
				{
					["id"] = 900901,
					["item"] = 14047,
					["qty"] = 20,
					["status"] = 0,
					["left"] = 150000,
					["band"] = 3,
					["bid"] = 86000,
					["buyout"] = 96000,
					["link"] = "|cffffffff|Hitem:14047::::::::60:::::|h[Runecloth]|h|r",
				}, -- [1]
				{
					["id"] = 900902,
					["item"] = 12363,
					["qty"] = 1,
					["status"] = 0,
					["left"] = 160000,
					["band"] = 3,
					["bid"] = 280000,
					["buyout"] = 315000,
					["hasBidder"] = true,
				}, -- [2]
			},
		},
	},
	["ledger"] = {
		{
			["seq"] = 1,
			["t"] = 1793901600,
			["char"] = "Examplebank-Example Realm",
			["kind"] = "post",
			["house"] = "Example Realm|alliance",
			["auction"] = 900101,
			["item"] = 14047,
			["qty"] = 20,
			["bid"] = 86400,
			["buyout"] = 96000,
			["link"] = "|cffffffff|Hitem:14047::::::::60:::::|h[Runecloth]|h|r",
			["leftAtPost"] = 43190,
			["durationUi"] = 2,
			["balanceDelta"] = -4800,
		}, -- [1]
		{
			["seq"] = 2,
			["t"] = 1794027600,
			["char"] = "Examplebank-Example Realm",
			["kind"] = "sale_pending",
			["house"] = "Example Realm|alliance",
			["houseGuess"] = true,
			["name"] = "Runecloth",
			["item"] = 14047,
			["qty"] = 20,
			["price"] = 96000,
			["buyout"] = 96000,
			["deposit"] = 4800,
			["cut"] = 4800,
			["proceeds"] = 96000,
		}, -- [2]
		{
			["seq"] = 3,
			["t"] = 1794031200,
			["char"] = "Examplebank-Example Realm",
			["kind"] = "notice",
			["house"] = "Example Realm|alliance",
			["note"] = "sold",
			["src"] = "chat",
			["name"] = "Runecloth",
			["auction"] = 900101,
			["item"] = 14047,
			["qty"] = 20,
			["buyout"] = 96000,
		}, -- [3]
		{
			["seq"] = 4,
			["t"] = 1794031800,
			["char"] = "Examplebank-Example Realm",
			["kind"] = "sold",
			["house"] = "Example Realm|alliance",
			["houseGuess"] = true,
			["name"] = "Runecloth",
			["item"] = 14047,
			["qty"] = 20,
			["price"] = 96000,
			["buyout"] = 96000,
			["deposit"] = 4800,
			["cut"] = 4800,
			["proceeds"] = 96000,
			["commerce"] = false,
			["mailExpires"] = 1796623800,
		}, -- [4]
		{
			["seq"] = 5,
			["t"] = 1794090000,
			["char"] = "Examplebank-Example Realm",
			["kind"] = "bought",
			["house"] = "Example Realm|alliance",
			["houseGuess"] = true,
			["name"] = "Silk Cloth",
			["item"] = 4306,
			["qty"] = 20,
			["paid"] = 52000,
			["commerce"] = false,
			["mailExpires"] = 1796682000,
		}, -- [5]
		{
			["seq"] = 6,
			["t"] = 1794262800,
			["char"] = "Exampleminer-Example Realm",
			["kind"] = "expired",
			["house"] = "Example Realm|alliance",
			["houseGuess"] = true,
			["name"] = "Thorium Bar",
			["item"] = 12359,
			["qty"] = 10,
			["mailExpires"] = 1796854800,
		}, -- [6]
		{
			["seq"] = 7,
			["t"] = 1794349200,
			["char"] = "Exampleminer-Example Realm",
			["kind"] = "cancelled",
			["house"] = "Example Realm|alliance",
			["houseGuess"] = true,
			["name"] = "Wool Cloth",
			["item"] = 2592,
			["qty"] = 20,
			["mailExpires"] = 1796941200,
		}, -- [7]
		{
			["seq"] = 8,
			["t"] = 1794435600,
			["char"] = "Exampleminer-Example Realm",
			["kind"] = "outbid",
			["refund"] = 88000,
			["mailExpires"] = 1797027600,
		}, -- [8]
	},
	["balance"] = {
		["Examplebank-Example Realm"] = {
			{
				["day"] = "2026-11-05",
				["balance"] = 1500000,
				["t"] = 1793912400,
			}, -- [1]
			{
				["day"] = "2026-11-08",
				["balance"] = 1778825,
				["t"] = 1794171600,
			}, -- [2]
		},
	},
	["seen"] = {
		{
			["s"] = "Examplebank-Example Realm|seller|Runecloth|20|96000",
			["e"] = 1796623800,
			["at"] = 1794031800,
		}, -- [1]
	},
	["pending"] = {
		{
			["t"] = 1796072400,
			["note"] = "sold",
			["src"] = "chat",
			["name"] = "Silk Cloth",
			["guid"] = "Player-9999-0A000001",
			["who"] = "Examplebank-Example Realm",
		}, -- [1]
	},
	["probe"] = {
		["at"] = 1796155200,
		["fullAt"] = 1795564800,
		["client"] = {
			["build"] = {
				["version"] = "1.60.1",
				["number"] = "71309",
				["date"] = "Dec 08 2026",
				["interface"] = 16001,
			},
			["locale"] = "enUS",
			["realm"] = "Example Realm",
			["realmNormalized"] = "ExampleRealm",
			["factionPlayer"] = "Alliance",
			["factionNpc"] = "Alliance",
			["zone"] = "Ironforge",
			["house"] = "Example Realm|alliance",
			["houseFrom"] = "npc",
			["charKey"] = "Examplebank-Example Realm",
		},
		["functions"] = {
			"GetOwnedAuctions", -- [1]
			"PostItem", -- [2]
		},
		["fineUnits"] = false,
		["throttleReady"] = true,
		["durations"] = {
			["cvar"] = 3,
		},
		["deposits"] = {
			["at"] = 1795564800,
			["ahOpen"] = true,
			["items"] = {
				{
					["item"] = 14047,
					["name"] = "Runecloth",
					["quality"] = 1,
					["itemLevel"] = 50,
					["classID"] = 7,
					["stack"] = 20,
					["maxStack"] = 20,
					["fullQty"] = 20,
					["sellPrice"] = 1000,
					["commodityStatus"] = 2,
					["postCount"] = 0,
					["byDuration"] = {
						{
							["duration"] = 1,
							["one"] = 60,
							["full"] = 1200,
						}, -- [1]
						{
							["duration"] = 2,
							["one"] = 120,
							["full"] = 2400,
						}, -- [2]
						{
							["duration"] = 3,
							["one"] = 240,
							["full"] = 4800,
						}, -- [3]
					},
				}, -- [1]
				{
					["item"] = 12363,
					["name"] = "Arcane Crystal",
					["quality"] = 2,
					["itemLevel"] = 55,
					["classID"] = 7,
					["stack"] = 1,
					["maxStack"] = 20,
					["fullQty"] = 1,
					["sellPrice"] = 0,
					["commodityStatus"] = 0,
					["postCount"] = 0,
					["byDuration"] = {
						{
							["duration"] = 1,
							["oneErr"] = "nil",
							["fullErr"] = "nil",
						}, -- [1]
						{
							["duration"] = 3,
							["oneErr"] = "secret",
							["full"] = 0,
						}, -- [2]
					},
				}, -- [2]
			},
		},
		["errors"] = {
			"probe: mail step failed", -- [1]
		},
	},
	["lastError"] = "KutzGold_Core/Logic.lua:42: example error",
}
