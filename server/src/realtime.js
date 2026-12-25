
import { WebSocketServer } from 'ws';
import { pool } from './db.js';

let wss;

export function initializeRealtime(server) {
  wss = new WebSocketServer({
    server,
    path: '/ws',
  });

  wss.on('connection', (ws) => {
    console.log('A fan connected to WebSocket');

    ws.matchId = null;
    ws.isReplaying = false;
    ws.pendingBalls = [];
    ws.lastSentSeq = 0;

    ws.on('message', async (message) => {
      try {
        const data = JSON.parse(message.toString());

        if (data.type !== 'subscribe') {
          return;
        }

        const { matchId, afterSeq = 0 } = data;

        if (
          typeof matchId !== 'string' ||
          !Number.isInteger(afterSeq) ||
          afterSeq < 0
        ) {
          ws.send(JSON.stringify({
            type: 'error',
            message: 'Invalid subscription',
          }));
          return;
        }

        const match = await pool.query(
          'SELECT id FROM matches WHERE id = $1',
          [matchId]
        );

        if (match.rows.length === 0) {
          ws.send(JSON.stringify({
            type: 'error',
            message: 'Match not found',
          }));
          return;
        }

        // Begin buffering live balls before fetching replay.
        ws.matchId = matchId;
        ws.isReplaying = true;
        ws.pendingBalls = [];
        ws.lastSentSeq = afterSeq;

        const { rows } = await pool.query(
          `SELECT *
           FROM balls
           WHERE match_id = $1 AND seq > $2
           ORDER BY seq ASC`,
          [matchId, afterSeq]
        );

        if (ws.readyState !== 1) {
          return;
        }

        // Send previously missed balls first.
        ws.send(JSON.stringify({
          type: 'replay',
          matchId,
          balls: rows,
        }));

        if (rows.length > 0) {
          ws.lastSentSeq = rows[rows.length - 1].seq;
        }

        // Remove duplicates and sort buffered live balls.
        const uniquePending = new Map();

        for (const ball of ws.pendingBalls) {
          if (ball.seq > ws.lastSentSeq) {
            uniquePending.set(ball.seq, ball);
          }
        }

        const pending = [...uniquePending.values()]
          .sort((a, b) => a.seq - b.seq);

        ws.pendingBalls = [];
        ws.isReplaying = false;

        // Deliver buffered balls after replay.
        for (const ball of pending) {
          if (ws.readyState !== 1) {
            break;
          }

          ws.send(JSON.stringify({
            type: 'ball',
            matchId,
            ball,
          }));

          ws.lastSentSeq = ball.seq;
        }

        console.log(
          `Replay sent for ${matchId}: ${rows.length} balls`
        );
      } catch (error) {
        console.error('WebSocket message error:', error);
      }
    });

    ws.on('close', () => {
      console.log('A fan disconnected');
    });
  });

  console.log('WebSocket server ready at /ws');
}

export function broadcastBall(ball) {
  if (!wss) return;

  for (const ws of wss.clients) {
    if (
      ws.readyState === 1 &&
      ws.matchId === ball.match_id
    ) {
      // Buffer balls while replay is in progress.
      if (ws.isReplaying) {
        ws.pendingBalls.push(ball);
        continue;
      }

      // Prevent duplicate or older sequence numbers.
      if (ball.seq <= ws.lastSentSeq) {
        continue;
      }

      ws.send(JSON.stringify({
        type: 'ball',
        matchId: ball.match_id,
        ball,
      }));

      ws.lastSentSeq = ball.seq;
    }
  }
}
export function broadcastChat(message) {
  if (!wss) return;

  for (const ws of wss.clients) {
    if (
      ws.readyState === 1 &&
      ws.matchId === message.match_id
    ) {
      ws.send(JSON.stringify({
        type: 'chat',
        matchId: message.match_id,
        message,
      }));
    }
  }
}