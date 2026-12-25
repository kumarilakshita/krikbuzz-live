import { pool } from './db.js';

export const OVER_COUNT = 5; // overs per innings in the simulator

export function parseCycle(matchId) {
  const m = /^cycle-(\d+)-/.exec(matchId || '');
  return m ? Number(m[1]) : null;
}

export function parseTeams(name) {
  const m = /^(.+?)\s+vs\s+(.+)$/i.exec(name || '');
  return m ? [m[1].trim(), m[2].trim()] : [name || 'Team A', 'Team B'];
}

export function matchMeta(match) {
  const [team1, team2] = match.team1 && match.team2
    ? [match.team1, match.team2]
    : parseTeams(match.name);
  return {
    matchId: match.id,
    name: match.name,
    status: match.status,
    team1,
    team2,
    cycle: parseCycle(match.id) ?? 1,
    createdAt: match.created_at,
  };
}

export function oversText(legalBalls) {
  const b = Number(legalBalls) || 0;
  return `${Math.floor(b / 6)}.${b % 6}`;
}

export function runRate(runs, legalBalls) {
  const overs = (Number(legalBalls) || 0) / 6;
  if (!overs) return '0.00';
  return (Number(runs) / overs).toFixed(2);
}

export function ballJson(row, meta) {
  const innings = Number(row.innings);
  const battingTeam = innings === 1 ? meta.team1 : meta.team2;
  const bowlingTeam = innings === 1 ? meta.team2 : meta.team1;
  const runsBat = Number(row.runs_bat) || 0;
  const extras = Number(row.extras) || 0;
  // Batter-facing runs: batting runs plus the no-ball penalty.
  const runs = runsBat + (row.extra_type === 'no-ball' ? extras : 0);
  return {
    seq: Number(row.seq),
    matchId: row.match_id,
    cycle: meta.cycle,
    innings,
    over: Number(row.over),
    ball: Number(row.ball_in_over),
    batsman: row.batter,
    bowler: row.bowler,
    battingTeam,
    bowlingTeam,
    runs,
    extras,
    extraType: row.extra_type,
    wicket: !!row.wicket,
    legal: !!row.is_legal,
    fours: runsBat === 4,
    sixes: runsBat === 6,
    wicketKind: row.wicket_type,
    outBatter: row.out_batter,
    fielder: row.fielder,
    commentary: row.commentary,
    aiCommentary: row.commentary,
    createdAt: row.created_at,
    // Snake_case aliases keep the legacy React client working.
    match_id: row.match_id,
    runs_bat: runsBat,
    is_legal: !!row.is_legal,
    ball_in_over: Number(row.ball_in_over),
    extra_type: row.extra_type,
    wicket_type: row.wicket_type,
  };
}

export async function getMatch(matchId) {
  const { rows } = await pool.query(
    'SELECT * FROM matches WHERE id = $1',
    [matchId]
  );
  return rows[0] || null;
}

export async function buildScoreboard(matchId) {
  const match = await getMatch(matchId);
  if (!match) return null;
  const meta = matchMeta(match);

  const { rows: agg } = await pool.query(
    `SELECT innings,
            COALESCE(SUM(runs_bat + extras), 0)::int AS runs,
            COUNT(*) FILTER (WHERE wicket)::int AS wickets,
            COUNT(*) FILTER (WHERE is_legal)::int AS legal_balls,
            MAX(seq) AS last_seq
     FROM balls
     WHERE match_id = $1
     GROUP BY innings
     ORDER BY innings`,
    [matchId]
  );

  const { rows: doneOvers } = await pool.query(
    `SELECT DISTINCT innings FROM balls
     WHERE match_id = $1 AND over = ${OVER_COUNT}
       AND ball_in_over = 6 AND is_legal = true`,
    [matchId]
  );
  const doneSet = new Set(doneOvers.map((r) => Number(r.innings)));

  const { rows: lastBall } = await pool.query(
    `SELECT innings FROM balls WHERE match_id = $1
     ORDER BY seq DESC LIMIT 1`,
    [matchId]
  );
  const currentInnings = lastBall[0] ? Number(lastBall[0].innings) : null;

  const inningsList = agg.map((row) => {
    const innings = Number(row.innings);
    const legal = Number(row.legal_balls);
    return {
      cycle: meta.cycle,
      innings,
      battingTeam: innings === 1 ? meta.team1 : meta.team2,
      bowlingTeam: innings === 1 ? meta.team2 : meta.team1,
      runs: Number(row.runs),
      wickets: Number(row.wickets),
      oversText: oversText(legal),
      runRate: runRate(row.runs, legal),
      complete: doneSet.has(innings) ||
        (match.status === 'completed' && innings === currentInnings),
    };
  });

  const currentRow = agg.find((r) => Number(r.innings) === currentInnings);
  const current = currentRow && currentInnings
    ? {
        cycle: meta.cycle,
        innings: currentInnings,
        battingTeam: currentInnings === 1 ? meta.team1 : meta.team2,
        bowlingTeam: currentInnings === 1 ? meta.team2 : meta.team1,
        runs: Number(currentRow.runs),
        wickets: Number(currentRow.wickets),
        balls: Number(currentRow.legal_balls),
        overs: Number(currentRow.legal_balls) / 6,
        oversText: oversText(currentRow.legal_balls),
        runRate: runRate(currentRow.runs, currentRow.legal_balls),
      }
    : null;

  return {
    matchId: match.id,
    status: match.status,
    cycle: meta.cycle,
    currentInnings,
    current,
    innings: inningsList,
  };
}

export async function getNextOver(matchId, status) {
  if (status !== 'live') return null;

  const { rows: lastBall } = await pool.query(
    `SELECT innings, over FROM balls WHERE match_id = $1
     ORDER BY seq DESC LIMIT 1`,
    [matchId]
  );

  if (!lastBall.length) {
    return { innings: 1, over: 1, cycle: parseCycle(matchId) ?? 1 };
  }

  const { innings, over } = lastBall[0];
  const inn = Number(innings);
  const ov = Number(over);

  if (ov < OVER_COUNT) {
    return { innings: inn, over: ov + 1, cycle: parseCycle(matchId) ?? 1 };
  }
  if (inn === 1) {
    return { innings: 2, over: 1, cycle: parseCycle(matchId) ?? 1 };
  }
  return null;
}

export async function getScorecard(matchId) {
  const match = await getMatch(matchId);
  if (!match) return null;
  const meta = matchMeta(match);

  const { rows: lastBall } = await pool.query(
    `SELECT innings FROM balls WHERE match_id = $1
     ORDER BY seq DESC LIMIT 1`,
    [matchId]
  );
  const innings = lastBall[0] ? Number(lastBall[0].innings) : 1;
  const battingTeam = innings === 1 ? meta.team1 : meta.team2;
  const bowlingTeam = innings === 1 ? meta.team2 : meta.team1;

  const { rows: dismissed } = await pool.query(
    `SELECT DISTINCT out_batter FROM balls
     WHERE match_id = $1 AND innings = $2 AND out_batter IS NOT NULL`,
    [matchId, innings]
  );
  const outSet = new Set(dismissed.map((r) => r.out_batter));

  const { rows: batsmen } = await pool.query(
    `SELECT batter AS name,
            COALESCE(SUM(runs_bat), 0)::int AS runs,
            COUNT(*) FILTER (WHERE is_legal)::int AS balls,
            COUNT(*) FILTER (WHERE runs_bat = 4)::int AS fours,
            COUNT(*) FILTER (WHERE runs_bat = 6)::int AS sixes
     FROM balls
     WHERE match_id = $1 AND innings = $2
     GROUP BY batter
     HAVING COUNT(*) FILTER (WHERE is_legal) > 0
     ORDER BY runs DESC, balls DESC`,
    [matchId, innings]
  );

  const { rows: bowlers } = await pool.query(
    `SELECT bowler AS name,
            COUNT(*) FILTER (
              WHERE wicket AND (wicket_type IS NULL OR wicket_type <> 'run_out')
            )::int AS wickets,
            COALESCE(SUM(runs_bat + extras), 0)::int AS runs_conceded,
            COUNT(*) FILTER (WHERE is_legal)::int AS balls,
            COUNT(*) FILTER (WHERE runs_bat = 4)::int AS fours,
            COUNT(*) FILTER (WHERE runs_bat = 6)::int AS sixes,
            COUNT(*) FILTER (WHERE wicket AND wicket_type = 'bowled')::int AS bowled,
            COUNT(*) FILTER (WHERE wicket AND wicket_type = 'caught')::int AS caught,
            COUNT(*) FILTER (WHERE wicket AND wicket_type = 'lbw')::int AS lbw,
            COUNT(*) FILTER (WHERE wicket AND wicket_type = 'stumped')::int AS stumped,
            COUNT(*) FILTER (WHERE wicket AND wicket_type = 'hit_wicket')::int AS hit_wicket
     FROM balls
     WHERE match_id = $1 AND innings = $2
     GROUP BY bowler
     HAVING COUNT(*) FILTER (WHERE is_legal) > 0
     ORDER BY wickets DESC, runs_conceded ASC`,
    [matchId, innings]
  );

  return {
    matchId: match.id,
    cycle: meta.cycle,
    innings,
    battingTeam,
    bowlingTeam,
    batsmen: batsmen.map((b) => ({
      name: b.name,
      team: battingTeam,
      runs: b.runs,
      balls: b.balls,
      fours: b.fours,
      sixes: b.sixes,
      strikeRate: b.balls ? Math.round((b.runs / b.balls) * 1000) / 10 : 0,
      notOut: !outSet.has(b.name),
    })),
    bowlers: bowlers.map((b) => {
      const overs = b.balls / 6;
      return {
        name: b.name,
        team: bowlingTeam,
        wickets: b.wickets,
        runsConceded: b.runs_conceded,
        balls: b.balls,
        fours: b.fours,
        sixes: b.sixes,
        economy: overs ? Math.round((b.runs_conceded / overs) * 100) / 100 : 0,
        dismissals: {
          bowled: b.bowled,
          caught: b.caught,
          lbw: b.lbw,
          runOut: 0,
          stumped: b.stumped,
          hitWicket: b.hit_wicket,
        },
      };
    }),
  };
}

export async function getLeaderboard(matchId) {
  const { rows } = await pool.query(
    `SELECT u.name,
            COALESCE(SUM(p.points), 0)::int AS points,
            COUNT(*) FILTER (
              WHERE p.scored_bucket IS NOT NULL
                AND p.bucket = p.scored_bucket
            )::int AS correct,
            COUNT(*) FILTER (
              WHERE p.scored_bucket IS NOT NULL
                AND p.bucket <> p.scored_bucket
                AND (
                  (p.bucket = '0-5' AND p.scored_bucket = '6-10')
                  OR (p.bucket = '6-10' AND p.scored_bucket IN ('0-5', '11+'))
                  OR (p.bucket = '11+' AND p.scored_bucket = '6-10')
                )
            )::int AS close,
            COUNT(p.id)::int AS predictions_count
     FROM users u
     LEFT JOIN predictions p
       ON p.user_id = u.id AND p.match_id = $1
     GROUP BY u.id, u.name
     ORDER BY points DESC, u.name ASC
     LIMIT 100`,
    [matchId]
  );
  return rows;
}
