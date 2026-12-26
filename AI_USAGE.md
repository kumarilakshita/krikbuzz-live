# AI Usage Report — KrikBuzz Live

This document logs every AI tool used during the project, what it was used
for, and what I (the author) directed, reviewed, and verified myself.

## Tools used

| Tool | Role | Dates used |
|------|------|-----------|
| Claude (claude.ai) | Planning assistant — architecture decisions, phase breakdown, stack selection | 21 Dec 2026 |
| Devin (Cognition) | Implementation agent — wrote and iterated on the full codebase | 25–26 Dec 2026 |
| Groq (`llama` models via API) | Runtime AI inside the product — ball commentary, match Q&A, post-match reports | Integrated 25–26 Dec |

## How AI was used

### 1. Planning (Claude — 21 Dec)

- Discussed project scope and chose the stack: Node.js + Express + `pg`
  (PostgreSQL/Neon) + `ws` (WebSocket) + React/Vite PWA, deployed as a
  single service on Render.
- Broke the build into phases: database schema → simulator → REST/WS API →
  frontend → predictions/chat/push → polish.

### 2. Implementation (Devin — 25–26 Dec)

Devin implemented the code under my direction. Major work items:

- **Backend foundation**: Express app, JWT + bcrypt auth, Postgres schema
  (`matches`, `balls`, `match_events`, `users`, `predictions`,
  `chat_messages`), health endpoint.
- **Match simulator**: ball-by-ball engine with real player rosters, bowler
  rotation, dismissal types, fielders, innings completion, and automatic
  fixture rotation across team cycles.
- **Real-time layer**: WebSocket hub at `/ws` with `since`-based replay,
  optional Redis pub/sub fan-out and leader-elected single-writer
  simulation for multi-instance deploys.
- **Product features**: over-run predictions with automatic scoring,
  per-match fan chat (auth + rate limits), per-ball emoji reactions,
  player career stats, post-match AI reports, favorite-team push alerts,
  PWA install + offline cache.
- **Frontend**: React SPA — homepage with live match cards, match center
  with Commentary/Scorecard/Predictions/Leaderboard/Ask-AI/Fan-Chat tabs,
  wagon-wheel scorecard, milestone toasts, four/six/wicket celebrations
  with synthesized sound, auth dropdown, dark broadcast theme
  (graphite/lime palette).
- **Testing & deploy**: `node --test` contract suite (24 tests) covering
  auth, roles, feed ordering, predictions, chat, reactions, and WS;
  `render.yaml` blueprint; iterative debugging of deploy issues
  (port-scan timeout, duplicate-match race, pooler-safe boot lock).

### 3. Runtime AI (Groq — product feature, not development tool)

- `/api/matches/:id/ask` — answers match questions from live data via Groq,
  degrades to data-only answers when the key is missing/rate-limited.
- Per-ball AI commentary enrichment and post-match report generation.

## What I did myself

- Defined requirements, priorities, and accepted/rejected each design
  proposal (theme direction, feature set, celebration behavior).
- Supplied credentials and environment configuration (`.env`, deploy keys).
- Ran the app locally, tested features manually on localhost and the live
  Render deployment, and reported bugs for fixing (duplicate matches,
  invisible team names, celebration gating, port timeouts).
- Verified the contract test suite passes and reviewed commits before push.
- Wrote this report and the README/ARCHITECTURE documentation requirements.

## Verification performed

- `npm test` in `server/` — 24/24 contract tests passing.
- `vite build` in `client/` — clean production build.
- Live deployment verified: homepage, match center, WS updates, chat,
  predictions, leaderboard all exercised on
  https://krikbuzz-live-de79.onrender.com.

## Notes on originality

AI generated the implementation code; the product concept, feature
selection, visual design direction (chosen from options I picked), bug
reports, and acceptance testing were mine. All commits are authored under
my account and the full history is inspectable in this repository.
