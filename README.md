# KrikBuzz Live

A live cricket experience: ball-by-ball simulated matches, live scoreboards,
player scorecards, over-run predictions with a leaderboard, fan chat,
AI match Q&A, and PWA push notifications. The API and frontend are served
from a single Node.js process, so it deploys as one service.

## Stack

- **Backend**: Node.js + Express + `pg` (PostgreSQL/Neon) + `ws` (WebSocket)
- **Auth**: JWT + bcrypt
- **AI**: Groq (`/api/matches/:id/ask`, per-ball commentary)
- **Push**: Web Push (VAPID) for wicket/innings/match alerts
- **Frontend**: React + Vite PWA in `client/` (built to `client/dist`,
  served by Express; installable, offline cache)

## Features

- 5 simulated matches run continuously in 7-cycle rotation; each completed
  match is replaced automatically
- Real batting pairs, bowler rotation per over, dismissal types, fielders
- Scoreboard with both innings, run rate, overs; player scorecard with
  batting/bowling figures and man-of-the-match
- "Predict next over" — one-tap run-bucket predictions scored automatically
  when the over completes (10 pts exact, 3 adjacent)
- Fan chat (moderated, rate-limited) and Groq-powered "Ask the match"
- PWA: install prompt, service-worker offline caching, push alerts

## Setup

```bash
cd server
cp ../.env.example .env   # fill in DATABASE_URL, JWT_SECRET, GROQ_API_KEY, ADMIN_*
npm install
npm run dev               # or: npm start
```

Open http://localhost:3000 — the API and the PWA are served together.

Optional: set `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` /
`VAPID_SUBJECT` to enable push notifications
(`npx web-push generate-vapid-keys`).

## Scaling with Redis (optional)

Set `REDIS_URL` (e.g. `redis://localhost:6379` or a hosted Redis) to run
multiple instances behind a load balancer:

- **WebSocket fan-out**: ball/chat/leaderboard events are published to a
  Redis channel; every instance delivers them to its own connected
  clients, so a fan stays live whichever instance they land on.
- **Single writer**: a Redis lock elects one instance to run the ball
  simulators, so balls are never generated twice. If the leader dies,
  another instance takes over within ~10 seconds.

Without `REDIS_URL` the server runs exactly as a single instance.

## API highlights

- `GET /api/matches` — live matches
- `GET /api/matches/:id` — match + scoreboard + next predictable over
- `GET /api/matches/:id/scorecard` — batting/bowling figures
- `GET /api/matches/:id/balls?tail=80` — recent deliveries
- `GET|POST /api/matches/:id/chat` — fan chat
- `POST /api/matches/:id/predictions` — lock a prediction
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/ask` — AI Q&A (auth required)
- `WS /ws?matchId=<id>&since=<seq>` — live ball/chat/leaderboard events
