/* Gather API — zero-dependency Node REST server.
 * Same record shapes as the on-device store (gather.mobile.data.v1) so the
 * kiosk can push/pull whole-store sync, and Muse / any touchscreen can
 * read/write members, events, chores, lists, meals, display, photos.
 *
 * Auth: one API key. Source of truth, in order:
 *   1. GATHER_API_KEY env var (Render / home PC) — only its SHA-256 hash is kept.
 *   2. Stored hash in the data file; on first run a key is generated and the
 *      plaintext written ONCE to gather-api-key.txt (mode 600) next to the
 *      data file. Read it there, then delete the file if you like.
 * Rotate: POST /api/v1/auth/rotate (auth required) returns the new key once;
 * the old key stops working immediately. With GATHER_API_KEY set, rotation is
 * refused — change the env var instead.
 * Data: JSON file (GATHER_DATA_FILE, default ./gather-data.json), atomic writes.
 * NOTE: on Render free tier the disk is ephemeral — data resets on redeploy/
 * restart unless a persistent disk is attached. Home PC/LAN is the durable home.
 */
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const BUILD = "20261220.2";
const PORT = Number(process.env.PORT || 8787);
const DATA_FILE = process.env.GATHER_DATA_FILE || path.join(__dirname, "gather-data.json");
const KEY_FILE = process.env.GATHER_KEY_FILE || path.join(path.dirname(DATA_FILE), "gather-api-key.txt");
const STATIC_DIR = process.env.GATHER_STATIC_DIR ||
  (fs.existsSync(path.join(__dirname, "mobile")) ? path.join(__dirname, "mobile")
    : path.join(__dirname, "..", "mobile"));
const MAX_BODY = 8 * 1024 * 1024;
const MAX_PHOTOS = 24, MAX_PHOTO_CHARS = 2_500_000;

function emptyStore() {
  return { version: 1, updatedAt: 0, apiKeyHash: null,
    nextIds: { familyMembers: 1, events: 1, tasks: 1, sharedLists: 1, mealPlans: 1, displaySettings: 1, photos: 1 },
    familyMembers: [], events: [], tasks: [], sharedLists: [], mealPlans: [], displaySettings: [], photos: [] };
}
let store = emptyStore();
function load() {
  try {
    const p = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    const s = emptyStore();
    for (const k of Object.keys(s)) if (p[k] !== undefined) s[k] = p[k];
    s.nextIds = Object.assign(emptyStore().nextIds, p.nextIds || {});
    store = s;
  } catch (e) { if (e.code !== "ENOENT") console.error("data load:", e.message); }
}
function save() {
  store.updatedAt = Date.now();
  const tmp = DATA_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(store), { mode: 0o600 });
  fs.renameSync(tmp, DATA_FILE);
}
function alloc(t) { const id = store.nextIds[t] || 1; store.nextIds[t] = id + 1; return id; }
const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
function newKey() { return "gather_" + crypto.randomBytes(24).toString("base64url"); }

load();
if (process.env.GATHER_API_KEY) {
  store.apiKeyHash = sha256(process.env.GATHER_API_KEY); save();
} else if (!store.apiKeyHash) {
  const key = newKey();
  store.apiKeyHash = sha256(key); save();
  fs.writeFileSync(KEY_FILE, key + "\n", { mode: 0o600 });
  console.log("Gather API key generated — read it once from: " + KEY_FILE);
}
function authed(req) {
  const h = req.headers["authorization"] || "";
  const key = h.startsWith("Bearer ") ? h.slice(7) : (req.headers["x-api-key"] || "");
  if (!key || !store.apiKeyHash) return false;
  const a = Buffer.from(sha256(key)), b = Buffer.from(store.apiKeyHash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---- helpers ----
const ms = (v) => v == null ? null : (typeof v === "number" ? v : Date.parse(v) || Number(v) || null);
function sanitize(row) { if (!row) return row; const r = { ...row };
  const set = typeof r.lockPin === "string" && r.lockPin.length > 0;
  delete r.lockPin; r.lockPinSet = set; return r; }
function hashPin(pin, salt) { return "$sha256$" + salt + "$" + sha256(salt + ":" + pin); }
function normalizePin(v) {
  if (v === undefined || v === null) return undefined;
  if (v === "") return "";
  if (String(v).startsWith("$sha256$")) return v;
  return hashPin(String(v), crypto.randomBytes(8).toString("hex"));
}
function nextOccurrence(dueAt, rec) { const n = new Date(dueAt);
  if (rec === "daily") n.setDate(n.getDate() + 1);
  if (rec === "weekly") n.setDate(n.getDate() + 7);
  if (rec === "monthly") n.setMonth(n.getMonth() + 1);
  return n.getTime(); }
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
function need(body, field) { if (body[field] === undefined || body[field] === null || body[field] === "")
  throw new HttpError(400, "missing required field: " + field); }

// Generic CRUD over a collection with field whitelists mirroring local-api.js.
function crud(coll, idKey, fields, opts = {}) {
  return {
    list: () => [...store[coll]].sort(opts.sort || ((a, b) => a.id - b.id)).map(opts.out || ((r) => ({ ...r }))),
    create(body) {
      (opts.required || []).forEach((f) => need(body, f));
      const now = Date.now(), row = { id: alloc(idKey), createdAt: now, updatedAt: now };
      for (const f of fields) row[f] = opts.coerce && opts.coerce[f] ? opts.coerce[f](body[f]) : (body[f] ?? (opts.defaults || {})[f] ?? null);
      if (opts.onCreate) opts.onCreate(row, body);
      store[coll].push(row); save();
      return (opts.out || ((r) => ({ ...r })))(row);
    },
    update(id, body) {
      const row = store[coll].find((r) => r.id === id);
      if (!row) throw new HttpError(404, "not found");
      for (const f of fields) if (body[f] !== undefined)
        row[f] = opts.coerce && opts.coerce[f] ? opts.coerce[f](body[f]) : body[f];
      if (opts.onUpdate) opts.onUpdate(row, body);
      row.updatedAt = Date.now(); save();
      return (opts.out || ((r) => ({ ...r })))(row);
    },
    remove(id) {
      const before = store[coll].length;
      store[coll] = store[coll].filter((r) => r.id !== id);
      if (store[coll].length === before) throw new HttpError(404, "not found");
      if (opts.onRemove) opts.onRemove(id);
      save(); return { id, deleted: true };
    },
  };
}
const bool01 = (v) => v ? 1 : 0;
const members = crud("familyMembers", "familyMembers", ["name", "color"], {
  required: ["name"], sort: (a, b) => String(a.name).localeCompare(String(b.name)),
  onRemove(id) { for (const c of [store.events, store.tasks, store.sharedLists])
    for (const r of c) if (r.memberId === id) r.memberId = null; } });
const events = crud("events", "events",
  ["title", "description", "startsAt", "endsAt", "color", "memberId", "location", "allDay", "isCountdown"], {
  required: ["title", "startsAt", "endsAt"],
  coerce: { startsAt: ms, endsAt: ms, allDay: bool01, isCountdown: bool01 },
  sort: (a, b) => Number(a.startsAt) - Number(b.startsAt) });
const tasks = crud("tasks", "tasks",
  ["title", "description", "dueAt", "priority", "status", "memberId", "points", "recurrence", "completedAt"], {
  required: ["title"], defaults: { priority: "medium", status: "open", points: 0, recurrence: "none" },
  coerce: { dueAt: ms, completedAt: ms },
  sort: (a, b) => String(b.status).localeCompare(String(a.status)) ||
    (a.dueAt ?? Number.MAX_SAFE_INTEGER) - (b.dueAt ?? Number.MAX_SAFE_INTEGER) });
const lists = crud("sharedLists", "sharedLists", ["title", "category", "status", "memberId"], {
  required: ["title"], defaults: { category: "grocery", status: "open" },
  sort: (a, b) => String(b.status).localeCompare(String(a.status)) || Number(a.createdAt) - Number(b.createdAt) });
const meals = crud("mealPlans", "mealPlans", ["dateKey", "mealType", "title", "notes", "ingredients"], {
  required: ["dateKey", "title"], defaults: { mealType: "dinner" },
  sort: (a, b) => String(a.dateKey).localeCompare(String(b.dateKey)) ||
    String(a.mealType).localeCompare(String(b.mealType)) });

function toggleTask(id, status) {
  const cur = store.tasks.find((r) => r.id === id);
  if (!cur) throw new HttpError(404, "not found");
  const was = cur.status, cad = ["daily", "weekly", "monthly"].includes(cur.recurrence) ? cur.recurrence : null;
  cur.status = status; cur.completedAt = status === "done" ? Date.now() : null; cur.updatedAt = Date.now();
  let spawned = null;
  if (was === "open" && status === "done" && cad && cur.dueAt) {
    spawned = { id: alloc("tasks"), title: cur.title, description: cur.description,
      dueAt: nextOccurrence(cur.dueAt, cad), priority: cur.priority, status: "open",
      memberId: cur.memberId, points: cur.points, recurrence: cur.recurrence,
      completedAt: null, createdAt: Date.now(), updatedAt: Date.now() };
    store.tasks.push(spawned);
  }
  save(); return { task: { ...cur }, spawned };
}
function upsertDisplay(screenKey, body) {
  let row = store.displaySettings.find((r) => String(r.screenKey ?? "") === screenKey);
  const pin = body.lockPin === undefined ? (row ? row.lockPin : "") : normalizePin(body.lockPin);
  const vals = { screenKey, screenName: body.screenName ?? "Calendar Display",
    sleepStart: body.sleepStart ?? "22:00", sleepEnd: body.sleepEnd ?? "06:30",
    sleepEnabled: body.sleepEnabled === undefined ? 1 : bool01(body.sleepEnabled),
    lockPin: pin ?? "", lastSeenAt: ms(body.lastSeenAt) ?? Date.now(), updatedAt: Date.now() };
  if (row) Object.assign(row, vals);
  else { row = { id: alloc("displaySettings"), ...vals }; store.displaySettings.push(row); }
  save(); return sanitize(row);
}
function publicStore() {
  const { apiKeyHash, ...rest } = store;
  return { ...rest, displaySettings: store.displaySettings.map(sanitize) };
}
function importStore(body) {
  if (!body || typeof body !== "object") throw new HttpError(400, "body must be a store object");
  const keepHash = store.apiKeyHash, s = emptyStore();
  for (const k of ["familyMembers", "events", "tasks", "sharedLists", "mealPlans", "displaySettings", "photos"])
    if (Array.isArray(body[k])) s[k] = body[k];
  s.nextIds = Object.assign(emptyStore().nextIds, body.nextIds || {});
  // Photos may arrive as bare data-URL strings from the kiosk.
  s.photos = s.photos.map((p, i) => typeof p === "string"
    ? { id: i + 1, dataUrl: p, createdAt: Date.now() } : p).slice(0, MAX_PHOTOS);
  s.nextIds.photos = Math.max(s.nextIds.photos || 1, s.photos.length + 1);
  // Preserve server-side PIN hashes when the import only carries lockPinSet.
  for (const d of s.displaySettings) {
    if (d.lockPin === undefined) {
      const ex = store.displaySettings.find((r) => String(r.screenKey ?? "") === String(d.screenKey ?? ""));
      d.lockPin = ex ? ex.lockPin : "";
    }
    delete d.lockPinSet;
  }
  store = s; store.apiKeyHash = keepHash; save();
  return { ok: true, updatedAt: store.updatedAt,
    counts: { members: store.familyMembers.length, events: store.events.length,
      tasks: store.tasks.length, lists: store.sharedLists.length,
      meals: store.mealPlans.length, photos: store.photos.length } };
}

// ---- routing ----
const RES = { members, events, tasks, lists, meals };
function route(method, seg, query, body) {
  // seg after /api/v1
  const [res, a, b] = seg;
  if (res === "snapshot" && method === "GET")
    return { members: members.list(), events: events.list(), tasks: tasks.list(),
      lists: lists.list(), meals: meals.list(),
      display: store.displaySettings.map(sanitize), updatedAt: store.updatedAt };
  if (res === "export" && method === "GET") return publicStore();
  if (res === "import" && method === "POST") return importStore(body);
  if (res === "auth" && a === "rotate" && method === "POST") {
    if (process.env.GATHER_API_KEY)
      throw new HttpError(409, "key is set via GATHER_API_KEY env var — change it there and restart");
    const key = newKey(); store.apiKeyHash = sha256(key); save();
    try { fs.writeFileSync(KEY_FILE, key + "\n", { mode: 0o600 }); } catch (e) {}
    return { apiKey: key, note: "Shown once. Old key no longer works. Also written to gather-api-key.txt next to the data file." };
  }
  if (res === "display") {
    if (method === "GET" && !a) return store.displaySettings.map(sanitize);
    if (a && method === "GET") {
      const row = store.displaySettings.find((r) => String(r.screenKey ?? "") === a);
      return row ? sanitize(row) : upsertDisplay(a, {});
    }
    if (a && method === "PUT") return upsertDisplay(a, body);
    if (a && b === "verify-pin" && method === "POST") {
      const row = store.displaySettings.find((r) => String(r.screenKey ?? "") === a);
      const stored = row && row.lockPin;
      if (!stored) return { ok: false, lockPinSet: false };
      const salt = String(stored).split("$")[2];
      return { ok: !!salt && hashPin(String(body.pin ?? ""), salt) === stored, lockPinSet: true };
    }
    throw new HttpError(404, "not found");
  }
  if (res === "photos") {
    if (method === "GET" && !a) return store.photos.map((p) => ({ id: p.id, createdAt: p.createdAt, dataUrl: p.dataUrl }));
    if (method === "POST" && !a) {
      need(body, "dataUrl");
      if (!String(body.dataUrl).startsWith("data:image/")) throw new HttpError(400, "dataUrl must be a data:image/ URL");
      if (String(body.dataUrl).length > MAX_PHOTO_CHARS) throw new HttpError(413, "photo too large (shrink it first)");
      if (store.photos.length >= MAX_PHOTOS) throw new HttpError(409, "photo limit " + MAX_PHOTOS + " reached");
      const row = { id: alloc("photos"), dataUrl: body.dataUrl, createdAt: Date.now() };
      store.photos.push(row); save(); return { id: row.id, createdAt: row.createdAt };
    }
    if (method === "DELETE" && a) {
      const id = Number(a), before = store.photos.length;
      store.photos = store.photos.filter((p) => p.id !== id);
      if (store.photos.length === before) throw new HttpError(404, "not found");
      save(); return { id, deleted: true };
    }
    throw new HttpError(404, "not found");
  }
  const r = RES[res];
  if (!r) throw new HttpError(404, "unknown resource: " + res);
  if (!a) {
    if (method === "GET") {
      let rows = r.list();
      if (res === "events") {
        const from = query.get("from"), to = query.get("to");
        rows = rows.filter((e) => (from == null || Number(e.endsAt) >= ms(from)) &&
          (to == null || Number(e.startsAt) < ms(to)));
      }
      if (res === "meals" && query.get("dateKey")) rows = rows.filter((m) => m.dateKey === query.get("dateKey"));
      if (res === "tasks" && query.get("memberId")) rows = rows.filter((t) => t.memberId === Number(query.get("memberId")));
      return rows;
    }
    if (method === "POST") return r.create(body);
  }
  if (a === "clear-completed" && res === "tasks" && method === "POST") {
    store.tasks = store.tasks.filter((t) => t.status !== "done"); save(); return { success: true };
  }
  if (a === "clear-done" && res === "lists" && method === "POST") {
    store.sharedLists = store.sharedLists.filter((t) => t.status !== "done"); save(); return { success: true };
  }
  const id = Number(a);
  if (!Number.isInteger(id)) throw new HttpError(404, "not found");
  if (b === "toggle" && method === "POST") {
    need(body, "status");
    if (res === "tasks") return toggleTask(id, body.status);
    if (res === "lists") return lists.update(id, { status: body.status });
    throw new HttpError(404, "not found");
  }
  if (b === "ingredients-to-list" && res === "meals" && method === "POST") {
    const meal = store.mealPlans.find((m) => m.id === id);
    const text = body.ingredients ?? (meal && meal.ingredients);
    if (!text) throw new HttpError(400, "no ingredients");
    const items = String(text).split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);
    for (const t of items) lists.create({ title: t, category: "grocery", status: "open" });
    return { count: items.length };
  }
  if (b) throw new HttpError(404, "not found");
  if (method === "GET") {
    const row = r.list().find((x) => x.id === id);
    if (!row) throw new HttpError(404, "not found");
    return row;
  }
  if (method === "PUT" || method === "PATCH") return r.update(id, body);
  if (method === "DELETE") return r.remove(id);
  throw new HttpError(405, "method not allowed");
}

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".md": "text/markdown" };
function send(res, status, body, type = "application/json") {
  res.writeHead(status, { "Content-Type": type, "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, X-API-Key, Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS" });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  if (req.method === "OPTIONS") return send(res, 204, "");
  if (p === "/health" || p === "/api/v1/health")
    return send(res, 200, { ok: true, service: "gather-api", build: BUILD, updatedAt: store.updatedAt });
  if (p === "/api/v1/docs" || p === "/docs") {
    try { return send(res, 200, fs.readFileSync(path.join(__dirname, "API.md"), "utf8"), "text/markdown"); }
    catch (e) { return send(res, 404, { error: "docs not found" }); }
  }
  if (p.startsWith("/api/v1/")) {
    if (!authed(req)) return send(res, 401, { error: "unauthorized — send Authorization: Bearer <api key> or X-API-Key" });
    const chunks = []; let size = 0;
    req.on("data", (c) => { size += c.length; if (size > MAX_BODY) req.destroy(); else chunks.push(c); });
    req.on("end", () => {
      let body = {};
      const text = Buffer.concat(chunks).toString("utf8");
      if (text) { try { body = JSON.parse(text); }
        catch (e) { return send(res, 400, { error: "body must be JSON" }); } }
      try {
        const seg = p.slice("/api/v1/".length).split("/").filter(Boolean).map(decodeURIComponent);
        const out = route(req.method, seg, url.searchParams, body);
        send(res, req.method === "POST" && seg.length === 1 &&
          (RES[seg[0]] || seg[0] === "photos") ? 201 : 200, out);
      } catch (e) { send(res, e.status || 500, { error: e.message }); }
    });
    return;
  }
  // Static kiosk (LAN touchscreen opens http://<pc>:8787/ full-screen).
  if (req.method === "GET" && fs.existsSync(STATIC_DIR)) {
    const rel = p === "/" ? "index.html" : p.slice(1);
    const file = path.normalize(path.join(STATIC_DIR, rel));
    if (file.startsWith(path.normalize(STATIC_DIR)) && fs.existsSync(file) && fs.statSync(file).isFile())
      return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || "application/octet-stream");
  }
  send(res, 404, { error: "not found" });
});
if (require.main === module)
  server.listen(PORT, () => console.log("Gather API build " + BUILD + " on :" + PORT +
    "  health: /health  docs: /api/v1/docs  kiosk: /"));
module.exports = { server, BUILD };
