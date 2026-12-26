import { Router } from 'express';
import { pool } from './db.js';

export const playersRouter = Router();

// Career stats for a player across every simulated match. Batting and
// bowling figures are aggregated straight from the balls table, so the
// numbers always match what fans saw ball-by-ball.
playersRouter.get('/:name/stats', async (req, res) => {
  try {
    const name = decodeURIComponent(req.params.name).trim();
    if (!name || name.length > 80) {
      return res.status(400).json({ error: 'Invalid player name' });
    }

    const { rows: batting } = await pool.query(
      `SELECT
         COUNT(DISTINCT match_id)::int AS matches,
         COALESCE(SUM(
           runs_bat + CASE WHEN extra_type = 'no-ball' THEN extras ELSE 0 END
         ), 0)::int AS runs,
         COUNT(*) FILTER (
           WHERE is_legal OR extra_type = 'no-ball'
         )::int AS balls,
         COUNT(*) FILTER (WHERE runs_bat = 4)::int AS fours,
         COUNT(*) FILTER (WHERE runs_bat = 6)::int AS sixes,
         COUNT(*) FILTER (WHERE wicket AND out_batter = $1)::int AS dismissals
       FROM balls
       WHERE batter = $1`,
      [name]
    );

    const { rows: bowling } = await pool.query(
      `SELECT
         COUNT(DISTINCT match_id)::int AS matches,
         COUNT(*) FILTER (WHERE is_legal)::int AS balls,
         COALESCE(SUM(runs_bat + extras), 0)::int AS runs_conceded,
         COUNT(*) FILTER (
           WHERE wicket AND (wicket_type IS NULL OR wicket_type <> 'run_out')
         )::int AS wickets
       FROM balls
       WHERE bowler = $1`,
      [name]
    );

    const { rows: dismissalRows } = await pool.query(
      `SELECT wicket_type, COUNT(*)::int AS count
       FROM balls
       WHERE out_batter = $1 AND wicket = true
       GROUP BY wicket_type`,
      [name]
    );

    // Team: derive from the player's most recent innings appearance.
    const { rows: teamRows } = await pool.query(
      `SELECT m.team1, m.team2, b.innings
       FROM balls b
       JOIN matches m ON m.id = b.match_id
       WHERE b.batter = $1 OR b.bowler = $1
       ORDER BY b.created_at DESC
       LIMIT 1`,
      [name]
    );

    const bat = batting[0] || {};
    const bowl = bowling[0] || {};
    const ballsFaced = Number(bat.balls) || 0;
    const runs = Number(bat.runs) || 0;
    const ballsBowled = Number(bowl.balls) || 0;
    const runsConceded = Number(bowl.runs_conceded) || 0;

    const dismissals = {};
    for (const row of dismissalRows) {
      dismissals[row.wicket_type || 'unknown'] = row.count;
    }

    let team = null;
    let opponent = null;
    if (teamRows[0]) {
      const t = teamRows[0];
      team = Number(t.innings) === 1 ? t.team1 : t.team2;
      opponent = Number(t.innings) === 1 ? t.team2 : t.team1;
    }

    res.json({
      name,
      team,
      opponent,
      matches: Math.max(
        Number(bat.matches) || 0,
        Number(bowl.matches) || 0
      ),
      batting: {
        runs,
        balls: ballsFaced,
        fours: Number(bat.fours) || 0,
        sixes: Number(bat.sixes) || 0,
        strikeRate: ballsFaced
          ? Number(((runs / ballsFaced) * 100).toFixed(1))
          : 0,
        dismissals,
      },
      bowling: {
        wickets: Number(bowl.wickets) || 0,
        runsConceded,
        balls: ballsBowled,
        overs: Number((ballsBowled / 6).toFixed(1)),
        economy: ballsBowled
          ? Number(((runsConceded / ballsBowled) * 6).toFixed(2))
          : 0,
      },
    });
  } catch (error) {
    console.error('Player stats error:', error);
    res.status(500).json({ error: 'Failed to load player stats' });
  }
});
