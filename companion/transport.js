"use strict";
// Only this module knows the cr0m HTTP contract. Never expose response bodies to logs.
const zlib = require("zlib");
const { COMPANION_VERSION } = require("./version");
const GOLD_PLAN_MAX_BYTES = 256 * 1024;
function endpoint(base, route) {
  const url = new URL(base);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname))) throw new Error("Use HTTPS for cr0m.");
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") throw new Error("Enter a site origin, such as https://wow.cr0m.com.");
  return new URL(route, url).href;
}
// cr0m refuses an upload from a key that is fine when the person has not linked Battle.net (or none of the uploaded
// characters are on the linked account). That is not a rejected key: fixing it on the site is enough, so the session
// keeps watching (resumable). Only the two exact codes and the server's sentence are used; nothing else of the body is kept.
const ACCOUNT_REFUSALS = {
  bnet_link_required: { fallback: "Link your Battle.net account to upload.", hint: " Open Settings on wow.cr0m.com, Battle.net." },
  no_account_characters: { fallback: "None of these characters are on your Battle.net account.", hint: "" },
};
async function accountRefusal(res, key, readJson) {
  let body;
  try { body = await readJson(res); } catch { return null; }   // not JSON: the old key case
  const code = body && body.code;
  if (typeof code !== "string" || !Object.hasOwn(ACCOUNT_REFUSALS, code)) return null;
  const known = ACCOUNT_REFUSALS[code];
  let text = typeof body.error === "string" ? body.error.trim().slice(0, 200).trim() : "";
  if (!text || (key && text.includes(key))) text = known.fallback;
  return Object.assign(new Error(text + known.hint), {
    status: 403, code, authentication: false, retryable: false, resumable: true,
    retryAfter: null, detail: null,
  });
}
// A body over maxBytes is refused as soon as it is known to be (Content-Length, or while reading), without buffering more.
async function cappedJson(res, maxBytes) {
  const tooLarge = () => Object.assign(new Error("The service's answer is too large."), { tooLarge: true });
  const length = Number(res.headers && res.headers.get ? res.headers.get("content-length") : NaN);
  if (Number.isFinite(length) && length > maxBytes) { try { await res.body.cancel(); } catch {} throw tooLarge(); }
  if (!res.body || typeof res.body.getReader !== "function") {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) throw tooLarge();
    return JSON.parse(text);
  }
  const reader = res.body.getReader(), chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) { try { await reader.cancel(); } catch {} throw tooLarge(); }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
async function request(base, key, route, data, fetcher = fetch, signal, { maxBytes = 0 } = {}) {
  const readJson = maxBytes > 0 ? res => cappedJson(res, maxBytes) : res => res.json();
  if (!key || /[\r\n]/.test(key)) throw Object.assign(new Error("Enter a valid API key."), { retryable: false });
  let url;
  try { url = endpoint(base, route); }
  catch { throw Object.assign(new Error("Enter a valid HTTPS site origin."), { retryable: false }); }
  let res;
  try {
    res = await fetcher(url, {
      method: data === undefined ? "GET" : "POST", redirect: "error",
      headers: { Authorization: "Bearer " + key, Accept: "application/json", "X-Kutz-Uploader": COMPANION_VERSION, ...(data === undefined ? {} : { "Content-Type": "application/json", "Content-Encoding": "gzip" }) },
      // gzipped JSON, about 10x smaller; cr0m detects gzip by its first two bytes
      ...(data === undefined ? {} : { body: zlib.gzipSync(Buffer.from(JSON.stringify(data), "utf8")) }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
    });
  } catch { throw Object.assign(new Error("Connection unavailable; the saved snapshot will be retried."), { retryable: true }); }
  if (!res.ok) {
    if (res.status === 403) {
      const refusal = await accountRefusal(res, key, readJson);
      if (refusal) throw refusal;
    }
    const auth = res.status === 401 || res.status === 403;
    // A receiver can echo the bearer key in an error. Redact before truncating or persisting it as auction state.
    let detail = null;
    if (!auth) { try { const e = (await readJson(res)).error; detail = typeof e === "string" ? e.split(key).join("[redacted]").slice(0, 200) : null; } catch { detail = null; } }
    // cr0m no longer reads this Companion, addon or export format: its sentence says which one to update.
    if (res.status === 426 && detail) throw Object.assign(new Error(detail), { status: 426, detail, retryAfter: null, retryable: false, authentication: false });
    throw Object.assign(new Error(auth ? "Key rejected or permission removed. Reconnect in Settings." : `Upload service returned HTTP ${res.status}${detail ? ": " + detail : ""}.`), {
      status: res.status, detail, retryAfter: Number(res.headers && res.headers.get ? res.headers.get("retry-after") : null) || null,
      retryable: res.status === 408 || res.status === 429 || res.status >= 500, authentication: auth,
    });
  }
  let result;
  try { result = await readJson(res); } catch { throw Object.assign(new Error("The service returned an invalid acknowledgement."), { retryable: false }); }
  if (result.ok !== true || (route.endsWith("identity") && (typeof result.username !== "string" || !result.username.trim()))) {
    throw Object.assign(new Error("The service returned an invalid acknowledgement."), { retryable: false });
  }
  return result;
}
module.exports = {
  endpoint,
  verify: (base, key, fetcher, signal) => request(base, key, "/api/wow/identity", undefined, fetcher, signal),
  upload: (base, key, data, fetcher, signal) => request(base, key, "/api/wow/import", data, fetcher, signal),
  // one auction-scan document; 200 { ok, accepted, stale, house } is an acknowledgement even when accepted is 0
  uploadAuctions: (base, key, doc, fetcher, signal) => request(base, key, "/api/wow/auctions", doc, fetcher, signal),
  // one quest-cache document (schema/quest-cache.schema.json); a 2xx { ok: true } is the acknowledgement
  uploadQuestCache: (base, key, doc, fetcher, signal) => request(base, key, "/api/wow/quest-cache", doc, fetcher, signal),
  // one KutzGold saved file (KutzGoldDB, format 1); a 2xx { ok: true, firstAt, seq } is the acknowledgement
  uploadGoldLedger: (base, key, doc, fetcher, signal) => request(base, key, "/api/wow/gold-ledger", doc, fetcher, signal),
  // the member's trade plan; 2xx { ok: true, plan: null | {...} }, at most 256 kB (tools/gold_plan_writer.js checks it)
  fetchGoldPlan: (base, key, fetcher, signal) => request(base, key, "/api/wow/gold-plan", undefined, fetcher, signal, { maxBytes: GOLD_PLAN_MAX_BYTES }),
  GOLD_PLAN_MAX_BYTES,
};
