import { Router } from 'express';
import { pool } from './db.js';
import {
  getMatch,
  matchMeta,
  ballJson,
  buildScoreboard,
  getNextOver,
  getScorecard,
  getLeaderboard,
} from './api.js';

export const matchesRouter = Router();

function serializeMatch(row) {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    team1: row.team1,
    team2: row.team2,
    createdAt: row.created_at,
  };
}

matchesRouter.get('/:id', async (req, res) => {
  try {
    const match = await getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });

    const meta = matchMeta(match);
    const scoreboard = await buildScoreboard(match.id);
    const nextOver = await getNextOver(match.id, match.status);

    res.json({
      match: serializeMatch(match),
      scoreboard,
      nextOver,
    });
  } catch (error) {
    console.error('Match detail error:', error);
    res.status(500).json({ error: 'Failed to load match' });
  }
});

matchesRouter.get('/:id/scorecard', async (req, res) => {
  try {
    const match = await getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });

    const scorecard = await getScorecard(match.id);
    res.json({ scorecard });
  } catch (error) {
    console.error('Scorecard error:', error);
    res.status(500).json({ error: 'Failed to load scorecard' });
  }
});

matchesRouter.get('/:id/balls', async (req, res) => {
  try {
    const match = await getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });

    const meta = matchMeta(match);
    const tail = Number(req.query.tail);
    const since = Number(req.query.since);

    let rows;
    if (Number.isInteger(tail) && tail > 0) {
      const { rows: latest } = await pool.query(
        `SELECT * FROM balls
         WHERE match_id = $1
         ORDER BY seq DESC
         LIMIT $2`,
        [match.id, Math.min(tail, 500)]
      );
      rows = latest.reverse();
    } else if (Number.isInteger(since) && since >= 0) {
      const { rows: latest } = await pool.query(
        `SELECT * FROM balls
         WHERE match_id = $1 AND seq > $2
         ORDER BY seq ASC
         LIMIT 5000`,
        [match.id, since]
      );
      rows = latest;
    } else {
      return res.status(400).json({
        error: 'Provide tail or since query parameter',
      });
    }

    res.json({
      balls: rows.map((row) => ballJson(row, meta)),
      latestSeq: match.last_seq,
    });
  } catch (error) {
    console.error('Balls feed error:', error);
    res.status(500).json({ error: 'Failed to fetch balls' });
  }
});

matchesRouter.get('/:id/leaderboard', async (req, res) => {
  try {
    const match = await getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });

    res.json({ leaderboard: await getLeaderboard(match.id) });
  } catch (error) {
    console.error('Leaderboard error:', error);
    res.status(500).json({ error: 'Failed to load leaderboard' });
  }
});

// AI-written post-match report + player of the match (null until the
// report has been generated after the match ends).
matchesRouter.get('/:id/report', async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT report, mom, status FROM matches WHERE id = $1',
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Match not found' });
    res.json({
      report: rows[0].report,
      mom: rows[0].mom,
      status: rows[0].status,
    });
  } catch (error) {
    console.error('Report error:', error);
    res.status(500).json({ error: 'Failed to load report' });
  }
});
