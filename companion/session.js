"use strict";
const fs = require("fs");
const path = require("path");
const { exportAll } = require("../tools/inventory_export");
const { createOutbox } = require("../tools/upload_outbox");
const { ackContext, parseAck, mergeMarks, trimExport, readAckState, writeAckState } = require("../tools/upload_ack");
const { createAuctionSender } = require("../tools/auction_sender");
const { createQuestCacheSender, questCacheContext } = require("../tools/quest_cache_sender");
const { createGoldLedgerSender, goldLedgerContext, findGoldLedgerFiles } = require("../tools/gold_ledger_sender");
const { createGoldPlanWriter, createAlertMemory, alertNotice, PLAN_INTERVAL_MS } = require("../tools/gold_plan_writer");
const { createExportQueue } = require("../tools/export_queue");
const { acquireOutputLock } = require("../tools/output_lock");
const transport = require("./transport");
function savedFiles(game) {
  const root = path.join(game, "WTF", "Account");
  if (!fs.existsSync(root) || !fs.existsSync(path.join(game, "Interface"))) throw new Error("Select the game client folder containing WTF and Interface (for example _forever_).");
  return fs.readdirSync(root).map(account => path.join(root, account, "SavedVariables", "KutzInventory.lua")).filter(f => fs.existsSync(f));
}
// Linking Battle.net on cr0m does not touch the game file, so after a link refusal the session tries again on its own.
const RESUME_AFTER_MS = 5 * 60 * 1000;
const { COMPANION_VERSION } = require("./version");
async function createSession({ game, output, base, key, username = "", companionVersion = COMPANION_VERSION, report, upload = transport.upload, uploadAuctions = transport.uploadAuctions, uploadQuestCache = transport.uploadQuestCache, uploadGoldLedger = transport.uploadGoldLedger, fetchGoldPlan = transport.fetchGoldPlan, interval = 1000, resumeAfterMs = RESUME_AFTER_MS, auctionGapMs = 10500, sendInventory = true, sendAuctions = true, sendQuestCache = true, sendGoldLedger = true, writeGoldPlan = true, planIntervalMs = PLAN_INTERVAL_MS, tradeAlerts = true, alertMemory = createAlertMemory() }) {
  // What this PC shares: its characters (/api/wow/import), auction house prices (/api/wow/auctions), or both.
  // A price-gathering "service" character turns off the first; a player who doesn't share prices, the second.
  if (!sendInventory && !sendAuctions) throw new Error("Choose at least one thing to upload: your characters or auction house prices.");
  savedFiles(game); // Validate before acquiring a resource.
  const release = await acquireOutputLock(output);
  const abort = new AbortController();
  const ackFile = output + ".ack.json";
  let stopped = false, blocked = false, signature = "", active = Promise.resolve(), timer, resumeTimer = null, refused = false, refusedSig = "";
  const notify = event => { if (!stopped) report(event); };
  const outbox = createOutbox(output + ".pending.json", async data => {
    notify({ state: "uploading" });
    const result = await upload(base, key, data, undefined, abort.signal);
    refused = false;
    notify({ state: "watching", acknowledgedAt: new Date().toISOString() });
    return result;
  });
  // A wait that Pause / Exit cancels, so a 10 s gap or a Retry-After never holds the session open.
  const sleep = ms => new Promise((resolve, reject) => {
    if (abort.signal.aborted) { reject(Object.assign(new Error("Paused."), { retryable: false })); return; }
    const t = setTimeout(resolve, ms);
    abort.signal.addEventListener("abort", () => { clearTimeout(t); reject(Object.assign(new Error("Paused."), { retryable: false })); }, { once: true });
  });
  // Auction prices: one document per auction house, each scan sent once (state beside the export, no key in it).
  const auctions = createAuctionSender(output + ".auctions-sent.json", doc => uploadAuctions(base, key, doc, undefined, abort.signal), {
    minGapMs: auctionGapMs, sleep,
    log: message => { if (/rejected/.test(message)) notify({ state: "watching", message }); },
  });
  // The game's quest cache (Cache/WDB/<locale>/questcache.wdb): quest facts the server sent the client, new or changed
  // quests only, started after the inventory and auction prices of a run and never waited for, so it cannot fail or delay
  // those. A site without the endpoint (404/405) or one that refuses it (401/403/426) is asked again only after the next
  // start; other failures wait for the next run. Silent in the
  // tray (nothing there for the person to do). State beside the export, no key in it.
  const questCache = createQuestCacheSender(output + ".quest-cache-sent.json", doc => uploadQuestCache(base, key, doc, undefined, abort.signal), {
    context: questCacheContext({ origin: base, username }), companion: companionVersion, minGapMs: auctionGapMs, sleep,
  });
  let questCacheTaken = sendQuestCache, questActive = null;
  // KutzGold (SavedVariables/KutzGold.lua per account): trading data only, started after inventory and auctions and never
  // waited for. A 404/405 puts only the sender on a 6-hour wait (never stops the whole session); 401/403/426 stops it for
  // the session. Silent in the tray; state beside the export, no key in it.
  const goldLedger = createGoldLedgerSender(output + ".gold-ledger-sent.json", doc => uploadGoldLedger(base, key, doc, undefined, abort.signal), {
    context: goldLedgerContext({ origin: base, username }), minGapMs: auctionGapMs, sleep,
  });
  let goldLedgerTaken = sendGoldLedger, goldActive = null;
  // The trade plan (GET /api/wow/gold-plan), written into <game>/Interface/AddOns/KutzGold_Core/Plan.lua, and the price
  // list and trade alerts of the same answer into KutzGold_Prices/Prices.lua: the two files the Companion writes under
  // the game folder. Checked once after the first run and then every 15 minutes, started and never waited for; nothing
  // is asked without KutzGold installed. Its own 6-hour wait after 404/405, stopped for the session by 401/403/426.
  // Silent in the tray except one message per session and file when a file cannot be written.
  // Trade alerts not announced in the last 12 hours (alertMemory: the worker's, so Pause and Start do not repeat them)
  // go to the tray as one notification event { event: "alerts", title, text, count }, only while tradeAlerts is on
  // (a boolean, or a function the worker changes without a restart). Off: nothing announced, nothing marked.
  const alertsOn = typeof tradeAlerts === "function" ? tradeAlerts : () => tradeAlerts !== false;
  const announce = alerts => {
    if (!alerts.length || !alertsOn()) return;
    const notice = alertNotice(alertMemory.fresh(alerts));
    // A site that echoes the upload key into an alert never gets it onto the screen.
    const clean = value => (key && key.length >= 8 ? value.split(key).join("[redacted]") : value);
    if (notice) notify({ event: "alerts", title: clean(notice.title), text: clean(notice.text), count: notice.count });
  };
  const goldPlan = createGoldPlanWriter(() => fetchGoldPlan(base, key, undefined, abort.signal), {
    version: companionVersion, intervalMs: planIntervalMs, sleep, warn: message => notify({ state: "watching", message }), onAlerts: announce,
  });
  const startPlan = () => { if (writeGoldPlan && !stopped) goldPlan.start(game); };
  let replay = true, deliveredFor = "";
  // The export of a run that failed ({ sig, all }): its retry reuses it while the saved files are unchanged instead of
  // parsing them again. Dropped when a run succeeds, so an idle session does not keep it in memory.
  let lastExport = null;
  const fileSignature = files => files.map(f => { const s = fs.statSync(f); return `${f}:${s.mtimeMs}:${s.size}`; }).join("|");
  const watchSignature = () => {
    const inv = fileSignature(savedFiles(game));
    if (!sendGoldLedger) return inv;
    const gold = findGoldLedgerFiles(game).map(g => {
      try { const s = fs.statSync(g.file); return `${g.file}:${s.mtimeMs}:${s.size}`; } catch { return ""; }
    }).filter(Boolean).join("|");
    return gold ? inv + "||" + gold : inv;
  };
  async function run() {
    if (blocked || stopped) return;
    if (replay) {
      // A leftover snapshot the site refuses as invalid (400/413/422, e.g. one an older Companion built) is set aside by
      // the outbox; this run then sends a fresh export instead of stopping on it at every Start.
      if (sendInventory) { try { await outbox.flush(); } catch (error) { if (!(error && error.setAside === true)) throw error; } }
      replay = false;
    }
    const files = savedFiles(game);
    if (!files.length) { notify({ state: "watching", message: "Waiting for your first game save. Enable Inventory, then /reload." }); startPlan(); return; }
    const sig = fileSignature(files);
    const all = lastExport && lastExport.sig === sig ? lastExport.all : exportAll(files, output);
    lastExport = { sig, all };
    // A retry after a failed auction upload does not upload the same inventory again.
    if (sendInventory && sig !== deliveredFor) {
      try {
        // Unchanged since cr0m refused it: send that same pending snapshot again, not a fresh export.
        if (sig === refusedSig && fs.existsSync(output + ".pending.json")) {
          await outbox.flush();
        } else {
          const ctx = ackContext({
            origin: base, username, files,
            schemaVersion: all.inventory && all.inventory.schemaVersion,
            companionVersion,
          });
          const marks = readAckState(ackFile, ctx);
          const payload = trimExport(all.inventory, marks);
          const trimmed = payload !== all.inventory;
          const answer = await outbox.send(payload);
          const ack = parseAck(answer && typeof answer === "object" ? answer.ack : null);
          if (ack) {
            const next = mergeMarks(marks, ack, { trimmed });
            if (next) { try { writeAckState(ackFile, ctx, next); } catch {} }
          }
        }
      } catch (error) { if (error && error.resumable === true) refusedSig = sig; throw error; }
      deliveredFor = sig; refusedSig = "";
    }
    if (sendAuctions) await auctions.send(all.auctions);
    // Started, not waited for: a slow, throttled or refusing quest-cache endpoint never holds up the next inventory
    // upload. One send at a time; a run that finds one still going starts none.
    if (questCacheTaken && !stopped && !questActive) {
      questActive = questCache.send(game)
        .then(sent => { if (sent.unsupported || sent.refused) questCacheTaken = false; }, () => {})
        .then(() => { questActive = null; });
    }
    if (goldLedgerTaken && !stopped && !goldActive) {
      goldActive = goldLedger.send(game)
        .then(sent => { if (sent.refused) goldLedgerTaken = false; }, () => {})
        .then(() => { goldActive = null; });
    }
    lastExport = null;
    startPlan();   // the first run starts it; later runs find it started
  }
  const clearResume = () => { if (resumeTimer) clearTimeout(resumeTimer); resumeTimer = null; };
  const queue = createExportQueue(() => (active = run().then(() => {
    clearResume();
    // The refused part may have been the auction prices only; say that the attention state is over.
    if (refused) { refused = false; notify({ state: "watching", acknowledgedAt: new Date().toISOString() }); }
  })), error => {
    if (error.resumable === true) {
      // Not a key problem: keep watching, and try again on a slow timer because the fix happens on the site.
      refused = true; clearResume();
      if (!stopped) resumeTimer = setTimeout(() => { resumeTimer = null; queue.kick(); }, resumeAfterMs);
      notify({ state: "attention", message: error.message });
      return;
    }
    if (error.retryable === false) blocked = true;
    notify({ state: blocked ? "attention" : "retrying", message: error.message });
  });
  function poll() {
    if (stopped || blocked) return;
    try {
      const next = watchSignature();
      if (next !== signature) { signature = next; queue.kick(); }
    } catch { notify({ state: "attention", message: "Game folder unavailable. Restore it or pause and select it again." }); }
  }
  notify({ state: "watching" });
  timer = setInterval(poll, interval);
  poll(); queue.kick();
  return { async stop() {
    if (stopped) return;
    stopped = true; queue.stop(); clearInterval(timer); clearResume(); abort.abort();
    await active.catch(() => {}); if (questActive) await questActive; if (goldActive) await goldActive; await goldPlan.stop(); await release(); key = "";
    report({ state: "paused" });
  } };
}
module.exports = { savedFiles, createSession, COMPANION_VERSION };
