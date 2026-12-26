# KrikBuzz Live — Architecture

A live cricket score platform: a ball-by-ball match simulator streams events over WebSockets to a React client, with predictions, fan chat, AI commentary, and push notifications on top.

## High-level

```
React client (Vite)  ──HTTPS/REST──▶  Express API  ──▶  Postgres (Neon)
       │                                 │
       └────WebSocket /ws───────────────▶│──▶ broadcast to subscribers
                                         │
                                  Simulator cluster (leader-elected)
                                         │
                                  Redis pub/sub (optional, multi-instance)
```

- **Client**: `client/` — React + Vite SPA. Built to `client/dist/` and served by Express in production (`npm run build` in `client/`).
- **Server**: `server/` — single Node.js process hosting the REST API, WebSocket hub, and (when leader) the match simulators.
- **Database**: Postgres via `DATABASE_URL` (Neon). Schema in `server/src/schema.sql`.
- **Cache/pub-sub**: Redis when `REDIS_URL` is set; everything degrades gracefully without it.

## Request flow

1. **REST** (`server/src/index.js`): mounts routers under `/api/*` — auth, matches, players, predictions, chat, reactions, simulator control, push.
2. **WebSocket** (`server/src/realtime.js`): `WebSocketServer` on `/ws`. Clients subscribe with `?matchId=…&since=…`; the hub replays missed balls from `match_events` then streams live ones. Ball payloads carry a `replay` flag so clients don't re-celebrate history.
3. **Simulation** (`server/src/simulator.js` + `cluster.js`): each live match runs an interval-based simulator that generates deliveries, writes `balls`/`match_events` rows, and broadcasts via `realtime.js`. On match completion it triggers `reports.js` (AI match report) and resets/rotates fixtures.

## Multi-instance safety (Render)

- **Single-writer election** (`cluster.js`): with Redis, a lock (`krikbuzz:sim-leader`, 10s TTL, renewed every 4s) ensures only one instance runs simulators; failover is automatic. Without Redis, every instance simulates (single-instance mode).
- **Boot lock** (`schema.sql` `sim_boot_lock` table): match-cycle boot is serialized across instances with an atomic per-statement lock (2-min expiry). This replaced a `pg_advisory_lock`, which leaked under Neon's transaction-mode pooler.
- **Port-first boot**: `server.listen()` runs before `initSimulationCluster()` so Render's port scan never times out; boot retries in the background every 15s on failure.

## Data model (core tables)

- `matches` — fixtures, scores, status, `report`, `mom`
- `balls` — every delivery (batting/bowling figures derivable)
- `match_events` — WS replay log
- `users`, `predictions`, `chat_messages`, `reactions`
- `sim_boot_lock` — distributed boot mutex

## Feature modules

| Module | Purpose |
|---|---|
| `auth.js` | JWT-ish sessions, roles (admin seed), `optionalAuth` |
| `matches.js` / `api.js` | Match CRUD, scorecard, leaderboards, `ballJson` |
| `players.js` | Player profiles + career stats aggregation |
| `predictions.js` | Predict runs/wickets/outcome, scoring on over boundaries |
| `chat.js` | Per-match fan chat rooms |
| `reactions.js` | Per-ball emoji reactions, WS broadcast |
| `commentary.js` | Ball-by-ball text; Groq AI upgrades when configured |
| `reports.js` | Post-match AI report generation |
| `push.js` | Web Push subscriptions + match notifications |
| `redis.js` | Optional pub/sub fan-out so all instances broadcast |

## Client structure

Single-page `App.jsx` with two views: **home** (hero + live match cards, 15s polling) and **match center** (scoreboard + tabs: Commentary, Scorecard, Predictions, Leaderboard, Ask AI, Fan Chat). Match moments (celebrations, milestones, sounds) only render inside the match view.

## Commands

```bash
# server (nodemon)
cd server && npm run dev        # API + WS on :3000

# client dev server
cd client && npm run dev        # Vite on :5173, proxies /api + /ws

# production build + serve
cd client && npm run build      # → client/dist, served by Express
cd server && npm start

# tests
cd server && npm test           # node --test contract suite
```

## Trade-offs

- **Simulation over real data**: matches are procedurally generated (real player names, plausible scores) because there is no licensed ball-by-ball feed. This keeps the platform self-contained and always-live, at the cost of not reflecting real fixtures.
- **Postgres for everything**: balls, events, chat, and predictions all live in one Neon Postgres instance — simple and consistent, but the free tier sleeps and the WS replay log grows unbounded (mitigated by `tail`/`since` pagination).
- **Leader-elected single writer**: guarantees exactly-once ball generation without distributed coordination overhead; a leader crash means up to ~10s of simulation gap before failover.
- **AI is best-effort**: Groq calls (commentary, Q&A, reports) degrade gracefully to template/data-only responses when the key is missing or rate-limited — features never hard-fail on AI outage.
- **In-memory reactions**: per-ball emoji reactions are session-scoped, not persisted — chosen for simplicity; chat/predictions (which matter) are durable.
- **Single SPA view**: homepage + match center share one `App.jsx`; simpler state management, but the file is large and a route-based split would scale better.

## Deployment

`render.yaml` blueprint: one web service builds `client/` then runs `server/`. Env: `DATABASE_URL` (Neon), optional `REDIS_URL`, `GROQ_API_KEY` (AI features), `VAPID_*` (push). Free tier sleeps when idle — first request after sleep is slow.
