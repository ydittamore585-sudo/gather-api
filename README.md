# Gather API

REST API for Gather — Family Calendar. Same record shapes as the on-device
store (`gather.mobile.data.v1`), so the kiosk, Muse, and any touchscreen
share one family calendar. Zero dependencies, Node 18+.

Base URL: wherever the server runs, e.g. `http://192.168.1.226:8787` on the
home PC, or the Render URL. All endpoints under `/api/v1`. JSON in/out, CORS
open (`*`) so browser kiosks on other origins can call it.

## Auth

One API key. Send it as `Authorization: Bearer <key>` or `X-API-Key: <key>`.
Everything except `/health` and `/api/v1/docs` requires it. 401 otherwise.

Where the key comes from:

- `GATHER_API_KEY` env var set (Render / home PC service): that is the key.
  Only its SHA-256 hash is stored. To rotate, change the env var, restart.
- No env var: first run generates a key and writes it **once** to
  `gather-api-key.txt` next to the data file (mode 600). Read it there.
  The server only stores the hash after that.
- Rotate anytime: `POST /api/v1/auth/rotate` (with current key) returns the
  new key once and kills the old one immediately. Refused when the env var
  is set (rotate there instead).

Never put the key in chat, git, or a web page. Kiosk Settings stores it in
that device's localStorage only.

## Run it

Home PC / LAN (durable — data file on disk):

```
cd gather/api
node server.js            # PORT=8787 default; GATHER_DATA_FILE to relocate data
```

Then any touchscreen on the LAN opens `http://<pc-ip>:8787/` for the kiosk
(served by this same server), or the GitHub Pages kiosk with the API base +
key entered in Settings → API sync.

Render: `render.yaml` in this folder (free web service, health `/health`).
Set `GATHER_API_KEY` in the Render dashboard env vars. **Free-tier disk is
ephemeral** — data resets on redeploy/restart unless a persistent disk is
attached (paid). Treat Render as a relay/demo; home PC is the durable copy.

## Endpoints

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | no auth. `{ok, service, build, updatedAt}` |
| GET | `/api/v1/docs` | no auth. This file. |
| GET | `/api/v1/snapshot` | members+events+tasks+lists+meals+display+updatedAt |
| GET | `/api/v1/export` | whole store (kiosk pull). No key hash, no PIN hash. |
| POST | `/api/v1/import` | replace whole store (kiosk push). Key hash + PIN hashes preserved server-side. |
| POST | `/api/v1/auth/rotate` | new key, shown once |
| GET/POST | `/api/v1/members` | profiles. POST `{name, color}` |
| GET/PUT/PATCH/DELETE | `/api/v1/members/:id` | delete unassigns their events/chores/lists |
| GET/POST | `/api/v1/events` | `?from=&to=` (ms or ISO). POST `{title, startsAt, endsAt, memberId?, location?, description?, color?, allDay?}` — times ms epoch or ISO 8601 |
| GET/PUT/PATCH/DELETE | `/api/v1/events/:id` | |
| GET/POST | `/api/v1/tasks` | chores. `?memberId=`. POST `{title, memberId?, points?, recurrence?: none\|daily\|weekly\|monthly, dueAt?, priority?, status?}` |
| POST | `/api/v1/tasks/:id/toggle` | `{status:"done"\|"open"}` — completing a recurring chore spawns the next one; returns `{task, spawned}` |
| POST | `/api/v1/tasks/clear-completed` | |
| GET/PUT/PATCH/DELETE | `/api/v1/tasks/:id` | |
| GET/POST | `/api/v1/lists` | grocery/to-do items. POST `{title, category?: grocery\|todo\|errand, memberId?}` |
| POST | `/api/v1/lists/:id/toggle` | `{status}` |
| POST | `/api/v1/lists/clear-done` | |
| GET/PUT/PATCH/DELETE | `/api/v1/lists/:id` | |
| GET/POST | `/api/v1/meals` | `?dateKey=YYYY-MM-DD`. POST `{dateKey, title, mealType?, ingredients?, notes?}` |
| POST | `/api/v1/meals/:id/ingredients-to-list` | splits ingredients (comma/newline) into grocery items |
| GET/PUT/PATCH/DELETE | `/api/v1/meals/:id` | |
| GET | `/api/v1/display` | all screens (PIN never returned, `lockPinSet` only) |
| GET/PUT | `/api/v1/display/:screenKey` | sleep schedule, screen name, `lockPin` (blank keeps, `""` clears) |
| POST | `/api/v1/display/:screenKey/verify-pin` | `{pin}` → `{ok, lockPinSet}` |
| GET/POST | `/api/v1/photos` | screensaver photos as `data:image/...` URLs, max 24, ~2.5 MB each — shrink first |
| DELETE | `/api/v1/photos/:id` | |

Errors: `{error: "..."}` with 400 validation, 401 auth, 404 missing,
409 conflict, 413 too large.

## Examples

```
curl $BASE/health
curl -H "Authorization: Bearer $KEY" $BASE/api/v1/snapshot
curl -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"title":"Practice","startsAt":"2026-12-23T17:00:00-06:00","endsAt":"2026-12-23T18:00:00-06:00"}' \
  $BASE/api/v1/events
curl -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"title":"Milk","category":"grocery"}' $BASE/api/v1/lists
```

## Sync model

Local-first. The kiosk always works offline from its on-device store.
Settings → API sync: enter base URL + key, then **Pull** (API → this device,
replaces local), **Push** (this device → API, replaces server), or turn on
**Auto-sync** (pull on open if the server is newer, push after changes).
Whole-store, last-write-wins — fine for one family; two people editing
different devices at the same minute, the later push wins.
