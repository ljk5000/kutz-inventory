"use strict";
const fs = require("fs");
const path = require("path");

// Contains inventory only, never credentials. Keep the exact snapshot until acknowledged.
// The site answers these for a document it will never take, however often it is sent again: invalid (400), too large
// (413), unprocessable (422). Keeping such a snapshot as pending would send it at every start and stop every upload
// after it, so it is moved to the set-aside file (one, the latest) and the error says so with `setAside: true`.
const REFUSED = new Set([400, 413, 422]);
const setAsidePath = file => file.replace(/(\.pending)?\.json$/, "") + ".rejected.json";

function createOutbox(file, upload) {
  const rejected = setAsidePath(file);
  function setAside() {
    try { fs.renameSync(file, rejected); }
    catch { try { fs.unlinkSync(file); } catch {} }
  }
  async function flush() {
    if (!fs.existsSync(file)) return undefined;
    const text = fs.readFileSync(file, "utf8");
    let data;
    try { data = JSON.parse(text); }
    catch {
      setAside();
      throw Object.assign(new Error("The waiting upload could not be read; it was set aside."), { setAside: true, retryable: false });
    }
    let result;
    try { result = await upload(data); }
    catch (error) {
      if (error && REFUSED.has(error.status)) { setAside(); error.setAside = true; }
      throw error;
    }
    fs.unlinkSync(file);
    return result;
  }
  return {
    flush,
    rejected,
    async send(data) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temporary = file + ".tmp";
      fs.writeFileSync(temporary, JSON.stringify(data), { mode: 0o600 });
      fs.renameSync(temporary, file);
      return flush();
    },
  };
}

module.exports = { createOutbox, setAsidePath };
