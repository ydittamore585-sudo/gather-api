/* Gather API sync — optional, local-first.
 * The kiosk always works from the on-device store (gather.mobile.data.v1).
 * If an API base + key are set in Settings, this can push/pull the whole
 * store to the Gather API (see api/API.md). Config lives in this device's
 * localStorage only: gather.apiBase / gather.apiKey / gather.apiAuto /
 * gather.apiLastSync. The key is never written into the synced store.
 * Whole-store, last-write-wins. Any failure leaves local data untouched. */
(function () {
  "use strict";
  var LS_KEY = "gather.mobile.data.v1";
  function cfg() {
    try { return { base: (localStorage.getItem("gather.apiBase") || "").replace(/\/+$/, ""),
      key: localStorage.getItem("gather.apiKey") || "",
      auto: localStorage.getItem("gather.apiAuto") === "1",
      lastSync: Number(localStorage.getItem("gather.apiLastSync") || 0) }; }
    catch (e) { return { base: "", key: "", auto: false, lastSync: 0 }; }
  }
  function saveCfg(c) {
    try { localStorage.setItem("gather.apiBase", c.base || "");
      localStorage.setItem("gather.apiKey", c.key || "");
      localStorage.setItem("gather.apiAuto", c.auto ? "1" : "0"); } catch (e) {}
  }
  function configured() { var c = cfg(); return !!(c.base && c.key); }
  async function api(path, init) {
    var c = cfg();
    if (!c.base || !c.key) throw new Error("Set API base + key in Settings first.");
    init = init || {};
    init.headers = Object.assign({ "Authorization": "Bearer " + c.key,
      "Content-Type": "application/json" }, init.headers || {});
    var r = await fetch(c.base + path, init);
    var j = await r.json().catch(function () { return null; });
    if (!r.ok) throw new Error((j && j.error) || ("API error " + r.status));
    return j;
  }
  async function test() {
    var c = cfg();
    if (!c.base) throw new Error("Set API base first.");
    var r = await fetch(c.base + "/health");
    if (!r.ok) throw new Error("Health check failed: " + r.status);
    var h = await r.json();
    await api("/api/v1/snapshot"); // proves the key works
    return h;
  }
  function localStore() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || "null"); } catch (e) { return null; }
  }
  function localPhotos() {
    try { return JSON.parse(localStorage.getItem("gather.photos") || "[]"); } catch (e) { return []; }
  }
  async function push() {
    var s = localStore() || {};
    s.photos = localPhotos();
    var out = await api("/api/v1/import", { method: "POST", body: JSON.stringify(s) });
    try { localStorage.setItem("gather.apiLastSync", String(out.updatedAt || Date.now())); } catch (e) {}
    return out;
  }
  async function pull() {
    var s = await api("/api/v1/export");
    var photos = (s.photos || []).map(function (p) { return typeof p === "string" ? p : p.dataUrl; })
      .filter(Boolean);
    // Export strips PIN hashes — keep this device's PIN per screen.
    var local = localStore() || {};
    var pins = {};
    (local.displaySettings || []).forEach(function (d) { if (d.lockPin) pins[d.screenKey] = d.lockPin; });
    (s.displaySettings || []).forEach(function (d) {
      if (d.lockPin === undefined && pins[d.screenKey]) d.lockPin = pins[d.screenKey];
      delete d.lockPinSet;
    });
    delete s.photos; delete s.apiKeyHash;
    localStorage.setItem(LS_KEY, JSON.stringify(s));
    try { localStorage.setItem("gather.photos", JSON.stringify(photos));
      localStorage.setItem("gather.apiLastSync", String(s.updatedAt || Date.now())); } catch (e) {}
    window.dispatchEvent(new CustomEvent("gather-synced"));
    return s;
  }
  // Auto-sync: pull on open when server is newer; push (debounced) after
  // local mutations. Offline/unreachable = silent local-first fallback.
  var pushTimer = null;
  function schedulePush() {
    if (!configured() || !cfg().auto) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(function () { push().catch(function () {}); }, 1500);
  }
  var prevFetch = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    var res = await prevFetch(input, init);
    try {
      var url = typeof input === "string" ? input : (input && input.url) || "";
      var method = ((init && init.method) || "GET").toUpperCase();
      if (method === "POST" && /\/api\/trpc\//.test(url)) schedulePush();
    } catch (e) {}
    return res;
  };
  document.addEventListener("DOMContentLoaded", async function () {
    var c = cfg();
    if (!c.auto || !configured()) return;
    try {
      var r = await fetch(c.base + "/health");
      var h = await r.json();
      if (h && h.updatedAt > c.lastSync) await pull();
    } catch (e) { /* offline: local data stands */ }
  });
  window.GatherSync = { cfg: cfg, saveCfg: saveCfg, configured: configured,
    test: test, push: push, pull: pull };
})();
