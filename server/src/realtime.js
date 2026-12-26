import { WebSocketServer } from 'ws';
import { pool } from './db.js';
import {
  getMatch,
  matchMeta,
  ballJson,
  getLeaderboard,
} from './api.js';
import {
  clusterEnabled,
  initEventSubscriber,
  publishEvent,
} from './redis.js';

let wss;

export function initializeRealtime(server) {
  wss = new WebSocketServer({
    server,
    path: '/ws',
  });

  wss.on('connection', async (ws, req) => {
    ws.matchId = null;
    ws.lastSeq = 0;

    const url = new URL(req.url, 'http://localhost');
    const queryMatchId = url.searchParams.get('matchId');
    const since = Number(url.searchParams.get('since') || 0);

    if (queryMatchId) {
      await subscribe(ws, queryMatchId, Number.isInteger(since) && since >= 0 ? since : 0);
      return;
    }

    // Legacy subscribe-message protocol.
    ws.on('message', async (message) => {
      try {
        const data = JSON.parse(message.toString());
        if (data.type !== 'subscribe') return;
        const { matchId, afterSeq = 0 } = data;
        if (typeof matchId !== 'string' || !Number.isInteger(afterSeq) || afterSeq < 0) {
          ws.send(JSON.stringify({ type: 'error', message: 'Invalid subscription' }));
          return;
        }
        await subscribe(ws, matchId, afterSeq, true);
      } catch (error) {
        console.error('WebSocket message error:', error);
      }
    });

    ws.on('close', () => {
      ws.matchId = null;
    });
  });

  console.log('WebSocket server ready at /ws');

  // In cluster mode every instance subscribes to the Redis event bus
  // and fans events out to its own connected clients.
  initEventSubscriber(routeEvent);
}

async function subscribe(ws, matchId, since, silent = false) {
  const match = await getMatch(matchId);
  if (!match) {
    ws.send(JSON.stringify({ type: 'error', message: 'Match not found' }));
    return;
  }

  const meta = matchMeta(match);
  ws.matchId = matchId;
  ws.lastSeq = since;

  // Replay balls the client missed while disconnected.
  const { rows } = await pool.query(
    `SELECT * FROM balls
     WHERE match_id = $1 AND seq > $2
     ORDER BY seq ASC
     LIMIT 300`,
    [matchId, since]
  );

  if (ws.readyState !== 1) return;

  for (const row of rows) {
    // `replay` lets clients distinguish catch-up history from live
    // deliveries (e.g. so only live fours/sixes trigger celebrations).
    ws.send(JSON.stringify({ type: 'ball', ...ballJson(row, meta), replay: true }));
    ws.lastSeq = Math.max(ws.lastSeq, Number(row.seq));
  }

  ws.send(JSON.stringify({
    type: 'resync',
    matchId,
    latestSeq: match.last_seq,
  }));

  if (!silent) {
    console.log(`Subscribed ${matchId} from seq ${since} (${rows.length} replayed)`);
  }
}

export function clientCount(matchId) {
  if (!wss) return 0;
  let count = 0;
  for (const ws of wss.clients) {
    if (ws.readyState === 1 && ws.matchId === matchId) count += 1;
  }
  return count;
}

function eachClient(matchId, fn) {
  if (!wss) return;
  for (const ws of wss.clients) {
    if (ws.readyState === 1 && ws.matchId === matchId) {
      fn(ws);
    }
  }
}

function matchIdFor(event) {
  switch (event.type) {
    case 'chat':
      return event.message?.matchId;
    default:
      return event.matchId;
  }
}

// Deliver an already-shaped WS payload to this instance's clients.
function routeEvent(event) {
  const matchId = matchIdFor(event);
  if (!matchId) return;

  eachClient(matchId, (ws) => {
    if (event.type === 'ball' && event.seq <= ws.lastSeq) return;
    ws.send(JSON.stringify(event));
    if (event.type === 'ball') ws.lastSeq = event.seq;
  });
}

// Fan an event out to every connected fan — across all server
// instances when Redis is configured, locally otherwise.
function emit(event) {
  if (clusterEnabled) {
    publishEvent(event).catch((error) => {
      console.error('Redis publish failed, using local delivery:', error.message);
      routeEvent(event);
    });
    return;
  }

  routeEvent(event);
}

export function broadcastBall(ball) {
  // `ball` is already a serialized camelCase ball payload.
  emit({ type: 'ball', ...ball });
}

export function broadcastChat(message) {
  emit({ type: 'chat', message });
}

export function broadcastLeaderboard(matchId, leaderboard) {
  emit({ type: 'leaderboard', matchId, leaderboard });
}

export function broadcastOverScored(matchId) {
  emit({ type: 'over_scored', matchId });
}

export function broadcastInningsSummary(matchId, summary) {
  emit({ type: 'innings_summary', matchId, ...summary });
}

export function broadcastMatchEnd(matchId, result) {
  emit({ type: 'match_end', matchId, ...result });
}

export function broadcastAiCommentary(matchId, seq, text) {
  emit({ type: 'ai_commentary', matchId, seq, text });
}

export function broadcastReactions(matchId, seq, reactions, emoji) {
  emit({ type: 'reactions', matchId, seq, reactions, emoji });
}
