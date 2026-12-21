import assert from "node:assert";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gather-api-"));
const dataFile = path.join(dir, "data.json");
const port = 18787;
const env = { ...process.env, PORT: String(port), GATHER_DATA_FILE: dataFile };
delete env.GATHER_API_KEY;
const srv = spawn("node", [new URL("./server.js", import.meta.url).pathname], { env });
const base = `http://127.0.0.1:${port}`;
async function waitHealth() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(base + "/health"); if (r.ok) return r.json(); } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not start");
}
try {
  const health = await waitHealth();
  assert.equal(health.ok, true);
  // key generated to file, hash only in data
  const key = fs.readFileSync(path.join(dir, "gather-api-key.txt"), "utf8").trim();
  assert.ok(key.startsWith("gather_"));
  assert.ok(!fs.readFileSync(dataFile, "utf8").includes(key), "plaintext key must not be in data file");
  const H = { Authorization: "Bearer " + key, "Content-Type": "application/json" };
  const call = async (method, p, body, headers = H) => {
    const r = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: await r.json().catch(() => null), headers: r.headers };
  };
  // auth + CORS
  assert.equal((await call("GET", "/api/v1/members", null, {})).status, 401);
  assert.equal((await call("GET", "/api/v1/members", null, { Authorization: "Bearer wrong" })).status, 401);
  const opt = await fetch(base + "/api/v1/members", { method: "OPTIONS" });
  assert.equal(opt.headers.get("access-control-allow-origin"), "*");
  assert.equal((await call("GET", "/api/v1/members", null, { "X-API-Key": key })).status, 200);

  // members CRUD
  const m = await call("POST", "/api/v1/members", { name: "Austin", color: "#2563eb" });
  assert.equal(m.status, 201);
  const mid = m.json.id;
  assert.equal((await call("PUT", `/api/v1/members/${mid}`, { color: "#dc2626" })).json.color, "#dc2626");
  assert.equal((await call("POST", "/api/v1/members", {})).status, 400);

  // events + range filter, ISO dates accepted
  const ev = await call("POST", "/api/v1/events", { title: "Practice", memberId: mid,
    startsAt: "2026-12-23T17:00:00-06:00", endsAt: "2026-12-23T18:00:00-06:00" });
  assert.equal(ev.status, 201);
  assert.equal(typeof ev.json.startsAt, "number");
  assert.equal((await call("GET", "/api/v1/events?from=2026-12-24T00:00:00-06:00")).json.length, 0);
  assert.equal((await call("GET", "/api/v1/events")).json.length, 1);

  // chores: recurring toggle spawns next
  const t = await call("POST", "/api/v1/tasks", { title: "Feed dog", memberId: mid, points: 2,
    recurrence: "daily", dueAt: Date.now() });
  const tog = await call("POST", `/api/v1/tasks/${t.json.id}/toggle`, { status: "done" });
  assert.equal(tog.json.task.status, "done");
  assert.ok(tog.json.spawned && tog.json.spawned.status === "open");
  assert.equal((await call("GET", "/api/v1/tasks?memberId=" + mid)).json.length, 2);

  // lists + meals + ingredients
  const meal = await call("POST", "/api/v1/meals", { dateKey: "2026-12-23", title: "Tacos",
    ingredients: "shells, beef\ncheese" });
  assert.equal((await call("POST", `/api/v1/meals/${meal.json.id}/ingredients-to-list`, {})).json.count, 3);
  assert.equal((await call("GET", "/api/v1/lists")).json.length, 3);
  const li = (await call("GET", "/api/v1/lists")).json[0];
  assert.equal((await call("POST", `/api/v1/lists/${li.id}/toggle`, { status: "done" })).json.status, "done");
  await call("POST", "/api/v1/lists/clear-done", {});
  assert.equal((await call("GET", "/api/v1/lists")).json.length, 2);

  // display + PIN never returned, verify works
  const d = await call("PUT", "/api/v1/display/kitchen", { screenName: "Kitchen", lockPin: "1234" });
  assert.equal(d.json.lockPinSet, true);
  assert.ok(!("lockPin" in d.json));
  assert.equal((await call("POST", "/api/v1/display/kitchen/verify-pin", { pin: "1234" })).json.ok, true);
  assert.equal((await call("POST", "/api/v1/display/kitchen/verify-pin", { pin: "9999" })).json.ok, false);

  // photos
  const ph = await call("POST", "/api/v1/photos", { dataUrl: "data:image/jpeg;base64,/9j/abc" });
  assert.equal(ph.status, 201);
  assert.equal((await call("POST", "/api/v1/photos", { dataUrl: "https://x/y.jpg" })).status, 400);
  assert.equal((await call("GET", "/api/v1/photos")).json.length, 1);
  await call("DELETE", `/api/v1/photos/${ph.json.id}`);
  assert.equal((await call("GET", "/api/v1/photos")).json.length, 0);

  // snapshot / export / import round-trip (kiosk sync shapes)
  const snap = await call("GET", "/api/v1/snapshot");
  assert.equal(snap.json.members.length, 1);
  const exp = await call("GET", "/api/v1/export");
  assert.ok(!("apiKeyHash" in exp.json));
  assert.ok(!JSON.stringify(exp.json).includes("lockPin\":"), "PIN hash must not export");
  const imp = await call("POST", "/api/v1/import", { ...exp.json,
    photos: ["data:image/jpeg;base64,/9j/xyz"] });
  assert.equal(imp.json.counts.photos, 1);
  // PIN survived import that only carried lockPinSet
  assert.equal((await call("POST", "/api/v1/display/kitchen/verify-pin", { pin: "1234" })).json.ok, true);
  // auth still works after import (hash preserved)
  assert.equal((await call("GET", "/api/v1/members")).status, 200);

  // delete member unassigns
  await call("DELETE", `/api/v1/members/${mid}`);
  assert.equal((await call("GET", "/api/v1/events")).json[0].memberId, null);
  assert.equal((await call("DELETE", `/api/v1/members/${mid}`)).status, 404);

  // rotate: new key works, old dies
  const rot = await call("POST", "/api/v1/auth/rotate", {});
  assert.ok(rot.json.apiKey && rot.json.apiKey !== key);
  assert.equal((await call("GET", "/api/v1/members")).status, 401);
  assert.equal((await call("GET", "/api/v1/members", null,
    { Authorization: "Bearer " + rot.json.apiKey })).status, 200);

  console.log("gather api tests pass");
} finally {
  srv.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
