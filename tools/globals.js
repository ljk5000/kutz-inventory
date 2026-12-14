const fs = require("fs"); const luaparse = require("luaparse");
const dir = process.argv[2];
const all = new Set(); let bad = 0;
for (const f of fs.readdirSync(dir).filter(f => f.endsWith(".lua"))) {
  let ast;
  try { ast = luaparse.parse(fs.readFileSync(dir + "/" + f, "utf8"), { luaVersion: "5.1", scope: true }); }
  catch (e) { bad++; console.log("SYNTAX FAIL " + f + ": " + e.message); continue; }
  const globals = new Set();
  (function walk(n) {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (n.type === "Identifier" && n.isLocal === false) globals.add(n.name);
    for (const k of Object.keys(n)) if (k !== "loc" && k !== "range" && k !== "globals") walk(n[k]);
  })(ast.body);
  globals.forEach(g => all.add(g));
  console.log("OK   " + f);
}
const known = new Set(("_G ipairs pairs pcall select type unpack tostring tonumber string math table wipe strsplit strlower strtrim " +
 "GetAddOnMemoryUsage UpdateAddOnMemoryUsage collectgarbage setmetatable IsInRaid GetLocale GetCVar SetCVar ReloadUI C_AddOns GetRealmName LoadAddOn error LibStub GetCVarBool GetFramerate GetNetStats GetCursorPosition GetGuildInfo IsInGuild Constants UnitFactionGroup UnitLevel UnitRace UnitIsAFK UnitIsDND UnitIsConnected UnitIsGhost GetBindingKey SetOverrideBindingClick ClearOverrideBindings ColorPickerFrame CreateFrame UIParent GameTooltip hooksecurefunc InCombatLockdown C_Timer GetTime UnitExists UnitName UnitClass UnitReaction UnitIsPlayer " +
 "C_BattleNet C_FriendList C_SummonInfo C_MerchantFrame GetCoinTextureString CanMerchantRepair GetRepairAllCost CanGuildBankRepair GetGuildBankWithdrawMoney RepairAllItems GetMoney GetNumLootItems LootSlot LootSlotHasItem IsGuildMember CancelDuel AcceptGroup StaticPopup_Hide Screenshot C_NamePlate GetInventoryItemLink C_Container CreateColor C_Map next UnitGUID UnitIsUnit TooltipUtil TooltipDataProcessor GetItemQualityColor C_Item GetCVarDefault UnitXP UnitXPMax GetXPExhaustion StatusTrackingBarManager StatusTrackingBarInfo UnitHealth UnitHealthMax UnitPower UnitPowerMax UnitPowerType UnitIsConnected UnitIsDeadOrGhost UnitHealthPercent UnitPowerPercent UnitAffectingCombat PlayerFrame_UpdateStatus UnitCanAttack GetUnitName UnitGroupRolesAssigned GetBuildInfo debugprofilestop geterrorhandler seterrorhandler BuyMerchantItem GetMerchantItemInfo GetMerchantItemMaxStack MerchantFrame AuctionHouseFrame " +
 "UnitCastingInfo UnitChannelInfo UnitCastingDuration UnitChannelDuration issecretvalue CurveConstants RAID_CLASS_COLORS FACTION_BAR_COLORS " +
 "PowerBarColor STANDARD_TEXT_FONT RegisterUnitWatch UnregisterUnitWatch C_DamageMeter C_Spell C_DeathRecap UnitIsDead date time GameTooltip GameTooltip_SetDefaultAnchor SlashCmdList Enum CreateAbbreviateConfig AbbreviateNumbers " +
 "AbbreviateLargeNumbers KutzUIDB SLASH_KUTZUI1 print SetPortraitTexture KEY_BUTTON1 KEY_MOUSEWHEELUP KEY_MOUSEWHEELDOWN " +
 // KutzInventory / Prices.lua. These are real client APIs (or this addon's saved-file global), not typos.
 "KutzInventoryDB SLASH_KUTZINVENTORY1 GetCurrentRegion C_AuctionHouse C_Bank C_ClassTalents C_CurrencyInfo C_GossipInfo C_Reputation C_SkillInfo C_SpecializationInfo C_SpellBook C_TradeSkillUI C_Traits " +
 "GetAchievementCriteriaInfo GetAchievementInfo GetAchievementNumCriteria GetArmorPenetration GetAverageItemLevel GetAvoidance GetBlockChance GetCategoryInfo GetCategoryNumAchievements GetCombatRating GetCombatRatingBonus GetCritChance GetCurrentGuildBankTab GetDodgeChance GetExpertise " +
 "GetGuildBankItemInfo GetGuildBankItemLink GetGuildBankMoney GetGuildBankTabInfo GetHaste GetBindLocation GetHitModifier GetInstanceInfo GetInventoryItemDurability GetInventoryItemQuality GetInventorySlotInfo GetItemInfo GetItemStats GetLifesteal GetMasteryEffect GetMeleeHaste " +
 "GetMerchantItemID GetMerchantItemLink GetMerchantNumItems GetNumSkillLines GetNumTrainerServices GetPVPLifetimeStats GetPVPSessionStats GetPVPYesterdayStats GetParryChance GetPersonalRatedInfo GetProfessionInfo GetProfessions GetRangedCritChance GetRangedHaste GetRangedHitModifier GetRealZoneText GetShieldBlock GetSkillLineInfo " +
 "GetSpecialization GetSpecializationInfo GetSpeed GetSpellBonusDamage GetSpellBonusHealing GetSpellCritChance GetSpellHitModifier GetSpellInfo GetSpellPenetration GetStatistic GetStatisticsCategoryList GetSubZoneText GetTalentTabInfo GetTotalAchievementPoints " +
 "GetTrainerServiceCost GetTrainerServiceInfo GetTrainerServiceLevelReq GetTrainerServiceSkillReq GetTrainerServiceTypeFilter GetUnitSpeed GetUnspentTalentPoints GetVersatilityBonus GetZoneText IsTradeskillTrainer " +
 "IsInInstance IsInGroup GetNumGroupMembers " +   // Raids.lua
 "KutzInventoryObsDB GetAddOnMetadata GetLootRollItemLink GetLootRollItemInfo GetLootThreshold LOOT_ROLL_YOU_WON LOOT_ROLL_YOU_WON_NO_SPAM_NEED LOOT_ROLL_YOU_WON_NO_SPAM_GREED LOOT_ROLL_YOU_WON_NO_SPAM_DE LOOT_ROLL_YOU_WON_NO_SPAM_TRANSMOG GetLootSlotInfo GetLootSlotLink GetLootSourceInfo IsFishingLoot UnitClassification GetQuestID GetTitleText GetQuestText GetObjectiveText GetProgressText GetRewardText " +   // Observations.lua
 "GetQuestItemInfo GetQuestItemLink GetQuestReward GetNumQuestChoices GetNumQuestRewards GetMerchantItemCostInfo GetMerchantItemCostItem " +
 "C_Trainer C_TooltipInfo GetTrainerServiceNumAbilityReq GetTrainerServiceAbilityReq GetMerchantFilter SetMerchantFilter LE_LOOT_FILTER_ALL " +
 "C_LootHistory CanLootUnit " +
 "StaticPopupDialogs StaticPopup_Show YES NO " +
 "UnitPlayerControlled UnitTokenFromGUID UNKNOWNOBJECT UnitCreatureType UnitCreatureFamily CheckInteractDistance GetMaxPlayerLevel " +   // Observations.lua npcs
 "C_TaxiMap GetTaxiMapID NumTaxiNodes TaxiNodeName TaxiNodeGetType TaxiNodeCost GetNumRoutes TakeTaxiNode UnitOnTaxi " +   // Observations.lua taxi
 "C_PetInfo GetPetFoodTypes HasPetSpells GetSpellBookItemName GetSpellBookItemInfo C_UnitAuras UnitAura UnitCreatureID " +   // Observations.lua hunter tames
 "UnitIsTapDenied GetItemCount GetNumQuestLogEntries GetQuestLogTitle " +   // Observations.lua objective credit
 "ExpandQuestHeader CollapseQuestHeader GetNumQuestLeaderBoards GetQuestLogLeaderBoard " +   // KutzInventory.lua quest log
 "C_QuestLog GetRewardXP IsXPUserDisabled GetGossipText GetGreetingText ItemTextGetCreator ItemTextGetMaterial ItemTextGetItem ItemTextGetPage ItemTextGetText ItemTextHasNextPage " +   // Observations.lua quest extras
 "GetRewardMoney GetRewardTitle GetRewardSkillLineID GetRewardSkillPoints C_QuestInfoSystem " +   // Observations.lua quest rewards (1.23.0); never GetMoney
 "GetInboxNumItems GetInboxHeaderInfo GetInboxItem GetInboxItemLink GetInboxInvoiceInfo InboxItemCanDelete " +   // Mail.lua (read only)
 "RequestRaidInfo GetNumSavedInstances GetSavedInstanceInfo GetSavedInstanceEncounterInfo " +   // Lockouts.lua
 "GetSpellCooldown GetItemCooldown " +   // Cooldowns.lua
 "SetTrainerServiceTypeFilter UnitArmor UnitAttackPower UnitAttackSpeed UnitDamage UnitDefenseSkill UnitHonor UnitHonorLevel UnitHonorMax UnitRangedAttackPower UnitRangedDamage UnitResistance UnitSex UnitSpellHaste UnitStat").split(" "));
const odd = [...all].filter(g => !known.has(g)).sort();
console.log("\nglobals used that are NOT in the expected WoW/Lua list (check for typos):\n  " + (odd.join(", ") || "(none)"));
process.exit(bad ? 1 : 0);
