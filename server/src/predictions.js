
import { Router } from 'express';
import { pool } from './db.js';
import { requireAuth } from './auth.js';

export const predictionsRouter = Router();

// Submit a prediction for an innings and over.
predictionsRouter.post(
  '/:id/predictions',
  requireAuth,
  async (req, res) => {
    const matchId = req.params.id;
    const { innings, over, bucket } = req.body ?? {};

    if (
      !Number.isInteger(innings) ||
      innings < 1 ||
      innings > 2
    ) {
      return res.status(400).json({
        error: 'Innings must be 1 or 2',
      });
    }

    if (
      !Number.isInteger(over) ||
      over < 1 ||
      over > 5
    ) {
      return res.status(400).json({
        error: 'Over must be between 1 and 5',
      });
    }

    if (!['0-5', '6-10', '11+'].includes(bucket)) {
      return res.status(400).json({
        error: 'Bucket must be 0-5, 6-10, or 11+',
      });
    }

    try {
      const match = await pool.query(
        'SELECT id, status FROM matches WHERE id = $1',
        [matchId]
      );

      if (match.rows.length === 0) {
        return res.status(404).json({
          error: 'Match not found',
        });
      }

      if (match.rows[0].status !== 'live') {
        return res.status(409).json({
          error: 'Predictions are closed for this match',
        });
      }

      const existingBalls = await pool.query(
        `SELECT 1
         FROM balls
         WHERE match_id = $1
           AND innings = $2
           AND over = $3
         LIMIT 1`,
        [matchId, innings, over]
      );

      if (existingBalls.rows.length > 0) {
        return res.status(409).json({
          error: 'This over has already started. Predictions are closed.',
        });
      }

      const result = await pool.query(
        `INSERT INTO predictions (
           match_id,
           user_id,
           innings,
           over,
           bucket,
           points
         )
         VALUES ($1, $2, $3, $4, $5, 0)
         RETURNING id, match_id, innings, over, bucket, points, created_at`,
        [matchId, req.user.id, innings, over, bucket]
      );

      return res.status(201).json({
        prediction: result.rows[0],
      });
    } catch (error) {
      if (error.code === '23505') {
        return res.status(409).json({
          error: 'You have already predicted for this over',
        });
      }

      console.error('Prediction error:', error);

      return res.status(500).json({
        error: 'Failed to submit prediction',
      });
    }
  }
);

// Get the match leaderboard.
predictionsRouter.get(
  '/:id/leaderboard',
  async (req, res) => {
    const matchId = req.params.id;

    try {
      const match = await pool.query(
        'SELECT id FROM matches WHERE id = $1',
        [matchId]
      );

      if (match.rows.length === 0) {
        return res.status(404).json({
          error: 'Match not found',
        });
      }

      const result = await pool.query(
        `SELECT
           u.id AS user_id,
           u.name,
           COALESCE(SUM(p.points), 0)::int AS points,
           COUNT(p.id)::int AS predictions_count
         FROM users u
         LEFT JOIN predictions p
           ON p.user_id = u.id
          AND p.match_id = $1
         GROUP BY u.id, u.name
         ORDER BY points DESC, u.name ASC
         LIMIT 100`,
        [matchId]
      );

      return res.json({
        leaderboard: result.rows,
      });
    } catch (error) {
      console.error('Leaderboard error:', error);

      return res.status(500).json({
        error: 'Failed to load leaderboard',
      });
    }
  }
);

// Score predictions when an over is completed.
// Exact bucket prediction earns 10 points.
export async function scoreCompletedOver(matchId, innings, over) {
  const result = await pool.query(
    `SELECT
       COALESCE(SUM(runs_bat + extras), 0)::int AS total_runs
     FROM balls
     WHERE match_id = $1
       AND innings = $2
       AND over = $3`,
    [matchId, innings, over]
  );

  const totalRuns = result.rows[0].total_runs;

  let actualBucket;

  if (totalRuns <= 5) {
    actualBucket = '0-5';
  } else if (totalRuns <= 10) {
    actualBucket = '6-10';
  } else {
    actualBucket = '11+';
  }

  await pool.query(
    `UPDATE predictions
     SET points = CASE
      WHEN bucket = $4 THEN 10
      WHEN (bucket = '0-5' AND $4 = '6-10')
        OR (bucket = '6-10' AND $4 = '0-5')
        OR (bucket = '6-10' AND $4 = '11+')
        OR (bucket = '11+' AND $4 = '6-10')
      THEN 3
      ELSE 0
    END,
         scored_at = NOW()
     WHERE match_id = $1
       AND innings = $2
       AND over = $3
       AND scored_at IS NULL`,
    [matchId, innings, over, actualBucket]
  );

  console.log(
    `Predictions scored: Match ${matchId}, ` +
    `Innings ${innings}, Over ${over}, ` +
    `Total runs ${totalRuns}, Bucket ${actualBucket}`
  );
}
