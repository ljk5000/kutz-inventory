"use strict";

// Coalesce changes without losing a change that arrives during an upload.
// Retry delays are capped; the saved JSON remains on disk across restarts. A Retry-After (seconds) on the failure is
// waited out, at most a minute, even when a change arrives during the upload or the wait: cr0m counts every attempt
// against its upload quota.
function createExportQueue(run, report, timers = { setTimeout, clearTimeout }) {
  let timer = null, running = false, dirty = false, stopped = false, failures = 0, holdUntil = 0;
  function schedule(delay) {
    if (timer != null) timers.clearTimeout(timer);
    timer = timers.setTimeout(drain, delay);
  }
  async function drain() {
    timer = null;
    if (running || stopped) return;
    running = true;
    dirty = false;
    let retry = false, holdMs = 0;
    try { await run(); failures = 0; }
    catch (error) {
      report(error);
      retry = error.retryable !== false;
      failures++;
      if (retry) holdMs = Math.min(60000, (Number(error.retryAfter) || 0) * 1000);
    } finally {
      running = false;
      holdUntil = holdMs > 0 ? Date.now() + holdMs : 0;
      if (!stopped && (dirty || retry)) schedule(Math.max(holdMs, dirty ? 400 : Math.min(60000, 1000 * 2 ** Math.min(failures - 1, 6))));
    }
  }
  return {
    kick() { dirty = true; if (!running && !stopped) schedule(Math.max(400, holdUntil - Date.now())); },
    stop() { stopped = true; if (timer != null) timers.clearTimeout(timer); },
  };
}
module.exports = { createExportQueue };
