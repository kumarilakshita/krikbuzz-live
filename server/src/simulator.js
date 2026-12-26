import { Router } from 'express';
import { pool } from './db.js';
import { requireAuth, requireRole } from './auth.js';
import {
  broadcastBall,
  broadcastOverScored,
  broadcastLeaderboard,
  broadcastInningsSummary,
  broadcastMatchEnd,
} from './realtime.js';
import { scoreCompletedOver } from './predictions.js';
import { getLeaderboard, ballJson, oversText } from './api.js';
import { notifyMatch } from './push.js';
import { maybeGenerateCommentary } from './commentary.js';
import { isSimulationLeader, simulationInstanceId } from './cluster.js';
import { generateMatchReport } from './reports.js';

export const simulatorRouter = Router();

const simulators = new Map();
const automaticTimers = new Map();

// A ball is delivered at least every ~2.5s, well inside the 3s budget.
const BALL_DELAY_MS = 2500;
const OVER_DELAY_MS = 2500;

// The spec requires an always-live demo match with this exact id.
export const DEMO_MATCH_ID = 'demo';

const cycles = [
  {
    cycle: 1,
    teamA: 'India',
    teamB: 'Australia',
    playersA: [
      'Rohit Sharma', 'Virat Kohli', 'Shubman Gill',
      'KL Rahul', 'Hardik Pandya', 'Ravindra Jadeja',
      'Jasprit Bumrah', 'Mohammed Siraj', 'Kuldeep Yadav',
      'Suryakumar Yadav', 'Rishabh Pant',
    ],
    playersB: [
      'Steve Smith', 'Travis Head', 'David Warner',
      'Marnus Labuschagne', 'Glenn Maxwell', 'Mitchell Marsh',
      'Pat Cummins', 'Mitchell Starc', 'Josh Hazlewood',
      'Adam Zampa', 'Alex Carey',
    ],
  },
  {
    cycle: 2,
    teamA: 'England',
    teamB: 'South Africa',
    playersA: [
      'Jos Buttler', 'Ben Stokes', 'Joe Root',
      'Harry Brook', 'Phil Salt', 'Jofra Archer',
      'Mark Wood', 'Adil Rashid', 'Jonny Bairstow',
      'Liam Livingstone', 'Reece Topley',
    ],
    playersB: [
      'Aiden Markram', 'Quinton de Kock', 'David Miller',
      'Heinrich Klaasen', 'Kagiso Rabada', 'Anrich Nortje',
      'Marco Jansen', 'Keshav Maharaj', 'Temba Bavuma',
      'Lungi Ngidi', 'Rassie van der Dussen',
    ],
  },
  {
    cycle: 3,
    teamA: 'Pakistan',
    teamB: 'Sri Lanka',
    playersA: [
      'Babar Azam', 'Mohammad Rizwan', 'Shaheen Afridi',
      'Fakhar Zaman', 'Shadab Khan', 'Naseem Shah',
      'Haris Rauf', 'Imam-ul-Haq', 'Iftikhar Ahmed',
      'Saim Ayub', 'Mohammad Nawaz',
    ],
    playersB: [
      'Kusal Mendis', 'Pathum Nissanka', 'Charith Asalanka',
      'Wanindu Hasaranga', 'Maheesh Theekshana',
      'Angelo Mathews', 'Dhananjaya de Silva',
      'Dasun Shanaka', 'Dilshan Madushanka',
      'Dushmantha Chameera', 'Dimuth Karunaratne',
    ],
  },
  {
    cycle: 4,
    teamA: 'New Zealand',
    teamB: 'West Indies',
    playersA: [
      'Kane Williamson', 'Devon Conway', 'Daryl Mitchell',
      'Glenn Phillips', 'Mitchell Santner', 'Trent Boult',
      'Tim Southee', 'Lockie Ferguson', 'Rachin Ravindra',
      'Tom Latham', 'Matt Henry',
    ],
    playersB: [
      'Nicholas Pooran', 'Shai Hope', 'Andre Russell',
      'Rovman Powell', 'Jason Holder', 'Shimron Hetmyer',
      'Alzarri Joseph', 'Brandon King', 'Romario Shepherd',
      'Akeal Hosein', 'Evin Lewis',
    ],
  },
  {
    cycle: 5,
    teamA: 'Bangladesh',
    teamB: 'Afghanistan',
    playersA: [
      'Shakib Al Hasan', 'Litton Das', 'Mushfiqur Rahim',
      'Najmul Hossain Shanto', 'Mehidy Hasan Miraz',
      'Mustafizur Rahman', 'Taskin Ahmed', 'Mahmudullah',
      'Tamim Iqbal', 'Towhid Hridoy', 'Soumya Sarkar',
    ],
    playersB: [
      'Rashid Khan', 'Rahmanullah Gurbaz', 'Ibrahim Zadran',
      'Mohammad Nabi', 'Azmatullah Omarzai', 'Mujeeb Ur Rahman',
      'Gulbadin Naib', 'Fazalhaq Farooqi',
      'Hashmatullah Shahidi', 'Noor Ahmad', 'Najibullah Zadran',
    ],
  },
  {
    cycle: 6,
    teamA: 'India',
    teamB: 'England',
    playersA: [
      'Rohit Sharma', 'Virat Kohli', 'Shubman Gill',
      'KL Rahul', 'Hardik Pandya', 'Ravindra Jadeja',
      'Jasprit Bumrah', 'Mohammed Siraj', 'Kuldeep Yadav',
      'Suryakumar Yadav', 'Rishabh Pant',
    ],
    playersB: [
      'Jos Buttler', 'Ben Stokes', 'Joe Root',
      'Harry Brook', 'Phil Salt', 'Jofra Archer',
      'Mark Wood', 'Adil Rashid', 'Jonny Bairstow',
      'Liam Livingstone', 'Reece Topley',
    ],
  },
  {
    cycle: 7,
    teamA: 'Australia',
    teamB: 'South Africa',
    playersA: [
      'Steve Smith', 'Travis Head', 'David Warner',
      'Marnus Labuschagne', 'Glenn Maxwell', 'Mitchell Marsh',
      'Pat Cummins', 'Mitchell Starc', 'Josh Hazlewood',
      'Adam Zampa', 'Alex Carey',
    ],
    playersB: [
      'Aiden Markram', 'Quinton de Kock', 'David Miller',
      'Heinrich Klaasen', 'Kagiso Rabada', 'Anrich Nortje',
      'Marco Jansen', 'Keshav Maharaj', 'Temba Bavuma',
      'Lungi Ngidi', 'Rassie van der Dussen',
    ],
  },
];

// The permanent 'demo' match deliberately uses a fixture that is NOT
// in `cycles`: the automatic boot and the completion rotation would
// otherwise create a second live match for the same pairing (the old
// demo was India vs Australia, duplicating cycle 1).
const demoFixture = {
  cycle: 0,
  teamA: 'Australia',
  teamB: 'England',
  playersA: cycles[0].playersB,
  playersB: cycles[1].playersA,
};

const demoInfo = () => demoFixture;

const WICKET_TYPES = [
  ['bowled', 25],
  ['caught', 35],
  ['lbw', 15],
  ['run_out', 10],
  ['stumped', 10],
  ['hit_wicket', 5],
];

const RUN_OUTCOMES = [
  [0, 35], [1, 30], [2, 12], [3, 2], [4, 15], [6, 6],
];

function pickWeighted(entries) {
  const roll = Math.random() * 100;
  let total = 0;
  for (const [value, weight] of entries) {
    total += weight;
    if (roll < total) return value;
  }
  return entries[entries.length - 1][0];
}

function cycleInfoForTeams(team1, team2) {
  const found = [...cycles, demoFixture].find(
    (c) =>
      (c.teamA === team1 && c.teamB === team2) ||
      (c.teamA === team2 && c.teamB === team1)
  );
  return found || cycles[0];
}

// Only live matches appear in the match selector.
simulatorRouter.get('/', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, name, status, team1, team2, last_seq, created_at
       FROM matches
       WHERE status = 'live'
       ORDER BY created_at DESC`
    );

    res.json({
      matches: result.rows.map((m) => ({
        id: m.id,
        name: m.name,
        status: m.status,
        team1: m.team1,
        team2: m.team2,
        createdAt: m.created_at,
      })),
    });
  } catch (error) {
    console.error('Get matches error:', error);
    res.status(500).json({ error: 'Failed to fetch matches' });
  }
});

simulatorRouter.post(
  '/',
  requireAuth,
  requireRole('admin'),
  async (req, res) => {
    const { name } = req.body ?? {};

    if (typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({
        error: 'Match name is required',
      });
    }

    try {
      const matchId = `match-${Date.now()}`;
      const matchName = name.trim();
      const [team1, team2] = matchName.split(/\s+vs\s+/i).map((s) => s?.trim());

      const result = await pool.query(
        `INSERT INTO matches (id, name, status, last_seq, team1, team2)
         VALUES ($1, $2, 'live', 0, $3, $4)
         RETURNING id, name, status, team1, team2, last_seq, created_at`,
        [matchId, matchName, team1 || null, team2 || null]
      );

      res.status(201).json({
        message: 'Match created successfully',
        match: result.rows[0],
      });
    } catch (error) {
      console.error('Create match error:', error);
      res.status(500).json({ error: 'Failed to create match' });
    }
  }
);

class BallSimulator {
  constructor(matchId, cycleInfo, meta, onComplete = null) {
    this.matchId = matchId;
    this.cycleInfo = cycleInfo;
    this.meta = meta;
    this.onComplete = onComplete;
    this.running = false;
    this.timer = null;

    this.state = {
      innings: 1,
      over: 1,
      legalBalls: 0,
      score: 0,
      wickets: 0,
      pair: [],
      batIndex: 2,
      dismissed: new Set(),
    };
  }

  squad(inning) {
    return inning === 1 ? this.cycleInfo.playersA : this.cycleInfo.playersB;
  }

  bowlingSquad(inning) {
    return inning === 1 ? this.cycleInfo.playersB : this.cycleInfo.playersA;
  }

  bowlerForOver(inning, over) {
    const squad = this.bowlingSquad(inning);
    return squad[(over - 1) % squad.length];
  }

  async restoreState() {
    const result = await pool.query(
      `SELECT innings, over, ball_in_over, is_legal
       FROM balls
       WHERE match_id = $1
       ORDER BY seq DESC
       LIMIT 1`,
      [this.matchId]
    );

    if (!result.rows.length) {
      this.resetBattingPair();
      return;
    }

    const lastBall = result.rows[0];

    this.state.innings = Number(lastBall.innings);
    this.state.over = Number(lastBall.over);

    const overComplete =
      lastBall.is_legal === true &&
      Number(lastBall.ball_in_over) === 6;

    if (overComplete) {
      this.state.legalBalls = 0;

      if (this.state.over === 5 && this.state.innings === 1) {
        this.state.innings = 2;
        this.state.over = 1;
      } else if (this.state.over < 5) {
        this.state.over += 1;
      }
    } else {
      const legalResult = await pool.query(
        `SELECT COUNT(*)::int AS legal_balls
         FROM balls
         WHERE match_id = $1
           AND innings = $2
           AND over = $3
           AND is_legal = true`,
        [this.matchId, this.state.innings, this.state.over]
      );

      this.state.legalBalls = legalResult.rows[0].legal_balls;
    }

    const scoreResult = await pool.query(
      `SELECT
         COALESCE(SUM(runs_bat + extras), 0)::int AS score,
         COUNT(*) FILTER (WHERE wicket = true)::int AS wickets
       FROM balls
       WHERE match_id = $1 AND innings = $2`,
      [this.matchId, this.state.innings]
    );

    this.state.score = scoreResult.rows[0].score;
    this.state.wickets = scoreResult.rows[0].wickets;

    // Rebuild the dismissed set and active batting pair for this innings.
    const { rows: dismissedRows } = await pool.query(
      `SELECT DISTINCT out_batter FROM balls
       WHERE match_id = $1 AND innings = $2 AND out_batter IS NOT NULL`,
      [this.matchId, this.state.innings]
    );
    this.state.dismissed = new Set(
      dismissedRows.map((r) => r.out_batter)
    );

    const squad = this.squad(this.state.innings);
    const active = squad.filter((p) => !this.state.dismissed.has(p));
    this.state.pair = active.slice(0, 2);
    const used = new Set([...this.state.dismissed, ...this.state.pair]);
    const nextIdx = squad.findIndex((p) => !used.has(p));
    this.state.batIndex = nextIdx === -1 ? squad.length : nextIdx;

    if (this.state.pair.length < 2) {
      this.state.pair = squad.filter((p) => !this.state.dismissed.has(p));
    }

    console.log(
      `Restored ${this.matchId}: innings ${this.state.innings}, ` +
      `over ${this.state.over}, legal balls ${this.state.legalBalls}, ` +
      `pair ${this.state.pair.join(' & ')}`
    );
  }

  resetBattingPair() {
    const squad = this.squad(this.state.innings);
    this.state.pair = squad.slice(0, 2);
    this.state.batIndex = 2;
    this.state.dismissed = new Set();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.schedule(BALL_DELAY_MS);
  }

  stop() {
    this.running = false;

    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  schedule(delay) {
    if (!this.running) return;

    this.timer = setTimeout(() => {
      this.tick();
    }, delay);
  }

  async tick() {
    if (!this.running) return;

    // In cluster mode only the elected leader writes balls.
    if (!isSimulationLeader()) {
      this.stop();
      return;
    }

    try {
      const ball = await this.generateBall();
      this.consecutiveErrors = 0;

      if (ball) {
        console.log(
          `${this.meta.team1} vs ${this.meta.team2}: ` +
          `Innings ${ball.innings}, Over ${ball.over}, ` +
          `Ball ${ball.ball_in_over}, Runs ` +
          `${Number(ball.runs_bat) + Number(ball.extras)}, Seq ${ball.seq}`
        );
      }

      const overComplete =
        ball !== null &&
        ball.is_legal === true &&
        Number(ball.ball_in_over) === 6;

      const inningsComplete =
        overComplete && Number(ball.over) === 5;

      if (overComplete && ball) {
        try {
          await scoreCompletedOver(
            this.matchId,
            ball.innings,
            ball.over
          );

          broadcastOverScored(this.matchId);
          broadcastLeaderboard(
            this.matchId,
            await getLeaderboard(this.matchId)
          );
        } catch (error) {
          console.error('Prediction scoring failed:', error.message);
        }
      }

      if (inningsComplete && ball) {
        await this.emitInningsSummary(ball.innings);
      }

      if (!this.running) return;

      const matchComplete =
        inningsComplete && Number(ball.innings) === 2;

      if (matchComplete) {
        this.stop();

        await pool.query(
          `UPDATE matches SET status = 'completed' WHERE id = $1`,
          [this.matchId]
        );

        const result = await this.computeMatchResult();
        broadcastMatchEnd(this.matchId, result);
        notifyMatch(this.matchId, {
          title: 'Match finished',
          body: result.summary,
          tag: `match-${this.matchId}`,
        });

        // AI post-match report — fire and forget; stats are gathered
        // immediately so a fast demo restart can't wipe them first.
        generateMatchReport(this.matchId).catch((error) => {
          console.error('Report generation failed:', error.message);
        });

        console.log(
          `Completed: ${this.meta.team1} vs ${this.meta.team2}`
        );

        if (this.onComplete) this.onComplete();
        return;
      }

      this.schedule(overComplete ? OVER_DELAY_MS : BALL_DELAY_MS);
    } catch (error) {
      console.error('Simulator error:', error);

      // Transient failures (e.g. the database dropping an idle
      // connection) shouldn't permanently kill a live match — retry a
      // few times before giving up.
      this.consecutiveErrors = (this.consecutiveErrors || 0) + 1;

      if (this.consecutiveErrors >= 12) {
        this.stop();
        return;
      }

      this.schedule(5000);
    }
  }

  async emitInningsSummary(innings) {
    try {
      const { rows } = await pool.query(
        `SELECT
           COALESCE(SUM(runs_bat + extras), 0)::int AS runs,
           COUNT(*) FILTER (WHERE wicket)::int AS wickets,
           COUNT(*) FILTER (WHERE is_legal)::int AS legal_balls
         FROM balls
         WHERE match_id = $1 AND innings = $2`,
        [this.matchId, innings]
      );

      const inn = rows[0];
      const battingTeam = innings === 1 ? this.meta.team1 : this.meta.team2;
      const score = `${battingTeam} ${inn.runs}/${inn.wickets}`;
      const overs = oversText(inn.legal_balls);

      const { rows: top } = await pool.query(
        `SELECT batter AS name, SUM(runs_bat)::int AS runs
         FROM balls
         WHERE match_id = $1 AND innings = $2 AND is_legal
         GROUP BY batter
         ORDER BY runs DESC
         LIMIT 1`,
        [this.matchId, innings]
      );

      const { rows: bestBowler } = await pool.query(
        `SELECT bowler AS name,
                COUNT(*) FILTER (
                  WHERE wicket AND (wicket_type IS NULL OR wicket_type <> 'run_out')
                )::int AS wickets,
                COALESCE(SUM(runs_bat + extras), 0)::int AS runs_conceded,
                COUNT(*) FILTER (WHERE is_legal)::int AS balls
         FROM balls
         WHERE match_id = $1 AND innings = $2
         GROUP BY bowler
         HAVING COUNT(*) FILTER (WHERE is_legal) > 0
         ORDER BY wickets DESC, runs_conceded ASC
         LIMIT 1`,
        [this.matchId, innings]
      );

      const { rows: extras } = await pool.query(
        `SELECT COUNT(*) FILTER (WHERE runs_bat = 4)::int AS fours,
                COUNT(*) FILTER (WHERE runs_bat = 6)::int AS sixes,
                COUNT(*) FILTER (WHERE wicket)::int AS wickets
         FROM balls
         WHERE match_id = $1 AND innings = $2`,
        [this.matchId, innings]
      );

      const highlights = [];
      if (top[0]) {
        highlights.push(`${top[0].name} top scored ${top[0].runs}`);
      }
      const bb = bestBowler[0];
      if (bb && bb.wickets > 0) {
        const overs = (bb.balls / 6).toFixed(1);
        highlights.push(
          `${bb.name} took ${bb.wickets}/${bb.runs_conceded} in ${overs} overs`
        );
      }
      const ex = extras[0] || {};
      highlights.push(
        `${ex.fours || 0} fours, ${ex.sixes || 0} sixes, ` +
        `${ex.wickets || 0} wickets in the innings`
      );

      const summary =
        `${battingTeam} reached ${inn.runs}/${inn.wickets} ` +
        `in ${overs} overs (${innings === 1 ? '1st' : '2nd'} innings).`;

      broadcastInningsSummary(this.matchId, {
        innings,
        score,
        overs,
        summary,
        highlights,
      });

      notifyMatch(this.matchId, {
        title: `Innings ${innings} done`,
        body: summary,
        tag: `innings-${this.matchId}-${innings}`,
      });
    } catch (error) {
      console.error('Innings summary failed:', error.message);
    }
  }

  async computeMatchResult() {
    const { rows } = await pool.query(
      `SELECT innings, COALESCE(SUM(runs_bat + extras), 0)::int AS runs
       FROM balls
       WHERE match_id = $1
       GROUP BY innings
       ORDER BY innings`,
      [this.matchId]
    );

    const inn1 = rows.find((r) => Number(r.innings) === 1);
    const inn2 = rows.find((r) => Number(r.innings) === 2);
    const r1 = inn1 ? inn1.runs : 0;
    const r2 = inn2 ? inn2.runs : 0;

    let winner;
    if (r1 === r2) winner = 'Draw';
    else winner = r1 > r2 ? this.meta.team1 : this.meta.team2;

    const margin = Math.abs(r1 - r2);
    const summary = winner === 'Draw'
      ? `${this.meta.team1} and ${this.meta.team2} tied at ${r1} runs each.`
      : `${winner} won by ${margin} runs ` +
        `(${this.meta.team1} ${r1} vs ${this.meta.team2} ${r2}).`;

    return {
      winner,
      team1: this.meta.team1,
      team2: this.meta.team2,
      team1Score: r1,
      team2Score: r2,
      summary,
    };
  }

  async generateBall() {
    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const result = await client.query(
        `UPDATE matches
         SET last_seq = last_seq + 1
         WHERE id = $1 AND status = 'live'
         RETURNING last_seq`,
        [this.matchId]
      );

      if (!result.rows.length) {
        throw new Error('Match not found or already completed');
      }

      const seq = result.rows[0].last_seq;

      const innings = this.state.innings;
      const battingTeam = innings === 1 ? this.meta.team1 : this.meta.team2;
      const bowlingTeam = innings === 1 ? this.meta.team2 : this.meta.team1;

      let runsBat = 0;
      let extras = 0;
      let extraType = null;
      let isLegal = true;
      let wicket = false;
      let wicketType = null;
      let outBatter = null;
      let fielder = null;

      const random = Math.random();

      if (random < 0.04) {
        extras = 1;
        extraType = 'wide';
        isLegal = false;
      } else if (random < 0.06) {
        extras = 1;
        extraType = 'no-ball';
        isLegal = false;

        // No-balls can still produce batting runs.
        wicket = this.state.wickets < 10 && Math.random() < 0.03;
        if (!wicket) {
          runsBat = pickWeighted(RUN_OUTCOMES);
        }
      } else {
        wicket = this.state.wickets < 10 && Math.random() < 0.03;

        if (wicket) {
          wicketType = pickWeighted(WICKET_TYPES);
        } else {
          runsBat = pickWeighted(RUN_OUTCOMES);
        }
      }

      const striker = this.state.pair[0];
      const nonStriker = this.state.pair[1];
      const batter = striker || this.squad(innings)[0];
      const bowler = this.bowlerForOver(innings, this.state.over);

      const fieldingSquad = this.bowlingSquad(innings);

      if (wicket) {
        if (wicketType === 'run_out') {
          outBatter = nonStriker || batter;
        } else {
          outBatter = batter;
        }

        if (wicketType === 'caught' || wicketType === 'run_out') {
          const candidates = fieldingSquad.filter((p) => p !== bowler);
          fielder = candidates[
            Math.floor(Math.random() * candidates.length)
          ];
        }

        this.state.dismissed.add(outBatter);
        this.state.wickets += 1;

        // Replacement batsman comes in for the dismissed player.
        const squad = this.squad(innings);
        const replacement = squad[this.state.batIndex];
        if (replacement && !this.state.dismissed.has(replacement)) {
          const idx = this.state.pair.indexOf(outBatter);
          if (idx !== -1) this.state.pair[idx] = replacement;
          this.state.batIndex += 1;
        }
      }

      const commentary = this.buildCommentary({
        batter, bowler, fielder, runsBat, extras, extraType,
        isLegal, wicket, wicketType, battingTeam,
        score: this.state.score + runsBat + extras,
        wickets: this.state.wickets + (wicket ? 1 : 0),
      });

      const ballInOver = this.state.legalBalls + 1;

      const matchComplete =
        isLegal &&
        this.state.legalBalls === 5 &&
        this.state.over === 5 &&
        this.state.innings === 2;

      const { rows } = await client.query(
        `INSERT INTO balls (
          match_id, seq, innings, over, ball_in_over,
          batter, bowler, runs_bat, extras, extra_type,
          is_legal, wicket, wicket_type, out_batter, fielder,
          commentary
        )
        VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12, $13, $14, $15, $16
        )
        RETURNING *`,
        [
          this.matchId, seq, innings, this.state.over,
          ballInOver, batter, bowler, runsBat, extras,
          extraType, isLegal, wicket, wicketType, outBatter, fielder,
          commentary,
        ]
      );

      if (matchComplete) {
        await client.query(
          `UPDATE matches SET status = 'completed' WHERE id = $1`,
          [this.matchId]
        );
      }

      await client.query('COMMIT');

      const serialized = ballJson(rows[0], this.meta);
      broadcastBall(serialized);
      maybeGenerateCommentary(this.matchId, serialized);

      if (wicket) {
        notifyMatch(this.matchId, {
          title: 'Wicket!',
          body: `${outBatter} is out (${wicketType}) — ${battingTeam} ${this.state.score}/${this.state.wickets}`,
          tag: `wicket-${this.matchId}-${seq}`,
        });
      }

      this.state.score += runsBat + extras;

      if (isLegal) {
        this.state.legalBalls += 1;
        // Strike rotation on odd runs off a legal delivery.
        if (runsBat % 2 === 1 && this.state.pair.length === 2) {
          [this.state.pair[0], this.state.pair[1]] =
            [this.state.pair[1], this.state.pair[0]];
        }
      }

      if (this.state.legalBalls === 6) {
        this.state.legalBalls = 0;

        if (this.state.over === 5) {
          if (this.state.innings === 1) {
            this.state.innings = 2;
            this.state.over = 1;
            this.state.score = 0;
            this.state.wickets = 0;
            this.resetBattingPair();
          } else {
            return rows[0];
          }
        } else {
          this.state.over += 1;
        }
      }

      return rows[0];
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('Rollback failed:', rollbackError.message);
      }

      throw error;
    } finally {
      client.release();
    }
  }

  buildCommentary(ball) {
    const {
      batter, bowler, fielder, runsBat, extras, extraType,
      wicket, wicketType, battingTeam, score, wickets,
    } = ball;

    const scoreCtx = `${battingTeam} ${score}/${wickets}`;

    if (wicket) {
      switch (wicketType) {
        case 'bowled':
          return `${bowler} strikes! ${batter} is bowled — ${scoreCtx}.`;
        case 'caught':
          return `${batter} edges it and ${fielder} holds the catch — ${scoreCtx}.`;
        case 'lbw':
          return `Plumb! ${batter} is given out lbw off ${bowler} — ${scoreCtx}.`;
        case 'run_out':
          return `Run out! ${fielder} breaks the stumps on ${batter} — ${scoreCtx}.`;
        case 'stumped':
          return `${batter} misses the keeper's glove — stumped off ${bowler}! ${scoreCtx}.`;
        case 'hit_wicket':
          return `${batter} hits the ball onto their own stumps! ${scoreCtx}.`;
        default:
          return `${batter} is out! ${bowler} takes the wicket — ${scoreCtx}.`;
      }
    }

    if (extraType === 'wide') {
      return `${bowler} strays down the leg side — wide called. ${scoreCtx}.`;
    }

    if (extraType === 'no-ball') {
      return `${bowler} oversteps — no-ball. ${batter} gets a free hit. ${scoreCtx}.`;
    }

    if (runsBat === 4) {
      return `${batter} finds the gap and races to the rope — FOUR! ${scoreCtx}.`;
    }

    if (runsBat === 6) {
      return `${batter} launches it into the stands — SIX! ${scoreCtx}.`;
    }

    if (runsBat === 0) {
      return `${bowler} beats the bat — dot ball. ${scoreCtx}.`;
    }

    if (runsBat === 2) {
      return `${batter} works it into the gap for two. ${scoreCtx}.`;
    }

    if (runsBat === 3) {
      return `${batter} gambles and scrambles through for three! ${scoreCtx}.`;
    }

    return `${batter} nudges it away for a single. ${scoreCtx}.`;
  }
}

async function createAndStartMatch(cycleInfo) {
  const matchId = `cycle-${cycleInfo.cycle}-${Date.now()}`;
  const matchName = `${cycleInfo.teamA} vs ${cycleInfo.teamB}`;

  await pool.query(
    `INSERT INTO matches (id, name, status, last_seq, team1, team2)
     VALUES ($1, $2, 'live', 0, $3, $4)`,
    [matchId, matchName, cycleInfo.teamA, cycleInfo.teamB]
  );

  console.log(`Starting LIVE match: ${matchName}`);

  const meta = {
    team1: cycleInfo.teamA,
    team2: cycleInfo.teamB,
    cycle: cycleInfo.cycle,
  };

  const simulator = new BallSimulator(
    matchId,
    cycleInfo,
    meta,
    () => {
      simulators.delete(matchId);

      // Replace this completed match after a short pause.
      const nextCycle = cycles[cycleInfo.cycle % cycles.length];

      const timer = setTimeout(() => {
        automaticTimers.delete(matchId);

        createAndStartMatch(nextCycle).catch((error) => {
          console.error('Failed to replace match:', error);
        });
      }, 5000);

      automaticTimers.set(matchId, timer);
    }
  );

  simulators.set(matchId, simulator);
  simulator.start();
}

let cyclesBooted = false;

// Stop every local simulator and allow cycles to boot again — used when
// this instance loses cluster leadership.
export function stopAutomaticCycles() {
  cyclesBooted = false;

  for (const simulator of simulators.values()) {
    simulator.stop();
  }

  simulators.clear();

  for (const timer of automaticTimers.values()) {
    clearTimeout(timer);
  }

  automaticTimers.clear();
}

const CYCLES_LOCK_KEY = 'cycles';
const CYCLES_LOCK_OWNER = simulationInstanceId();

// Table-based boot lock (see schema.sql) — atomic per statement, so it
// survives Neon's transaction pooler where session advisory locks leak.
async function acquireCyclesLock() {
  const { rows } = await pool.query(
    `INSERT INTO sim_boot_lock (key, owner, expires_at)
     VALUES ($1, $2, now() + interval '2 minutes')
     ON CONFLICT (key) DO UPDATE
       SET owner = $2, expires_at = now() + interval '2 minutes'
       WHERE sim_boot_lock.expires_at < now()
     RETURNING key`,
    [CYCLES_LOCK_KEY, CYCLES_LOCK_OWNER]
  );
  return rows.length > 0;
}

async function releaseCyclesLock() {
  try {
    await pool.query(
      'DELETE FROM sim_boot_lock WHERE key = $1 AND owner = $2',
      [CYCLES_LOCK_KEY, CYCLES_LOCK_OWNER]
    );
  } catch {
    // Row expires on its own after 2 minutes anyway.
  }
}

export async function startAutomaticCycles() {
  // Guard against overlapping boots in this process.
  if (cyclesBooted) return;
  cyclesBooted = true;

  // Serialize the boot across every process sharing the database:
  // overlapping deploys can boot two instances at once, and without
  // the lock their retire+insert interleaves into duplicate 'live'
  // matches that nothing ever simulates.
  try {
    let waited = false;
    for (;;) {
      if (await acquireCyclesLock()) break;
      if (!waited) {
        waited = true;
        console.log('[boot] waiting for match-cycle lock…');
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    await bootAutomaticCycles();
  } catch (error) {
    // Allow the caller's retry to run the boot again.
    cyclesBooted = false;
    throw error;
  } finally {
    await releaseCyclesLock();
  }
}

async function bootAutomaticCycles() {
  // Stop previously registered timers/simulators to avoid duplicates.
  for (const simulator of simulators.values()) {
    simulator.stop();
  }

  simulators.clear();

  for (const timer of automaticTimers.values()) {
    clearTimeout(timer);
  }

  automaticTimers.clear();

  // Retire every live match: matches created by earlier runs would
  // otherwise stay 'live' forever and pile up in the selector.
  await pool.query(
    `UPDATE matches SET status = 'completed' WHERE status = 'live'`
  );

  // Start five matches at the same time, skipping any fixture that is
  // somehow already live (guards against overlapping boots).
  const { rows: alreadyLive } = await pool.query(
    `SELECT team1, team2 FROM matches WHERE status = 'live'`
  );
  const livePairs = new Set(
    alreadyLive.map((m) => `${m.team1}|${m.team2}`)
  );

  for (let index = 0; index < 5; index += 1) {
    const cycleInfo = cycles[index];
    const pair = `${cycleInfo.teamA}|${cycleInfo.teamB}`;

    if (livePairs.has(pair)) continue;

    await createAndStartMatch(cycleInfo);
  }

  // The spec requires an always-live match with id 'demo'.
  await startDemoMatch();
}

// (Re)starts the permanent 'demo' match. Old balls and predictions are
// wiped so scoreboards stay correct; last_seq keeps climbing so WebSocket
// sequence numbers never go backwards.
async function startDemoMatch() {
  const info = demoInfo();
  const matchName = `${info.teamA} vs ${info.teamB}`;

  await pool.query('DELETE FROM balls WHERE match_id = $1', [
    DEMO_MATCH_ID,
  ]);
  await pool.query('DELETE FROM predictions WHERE match_id = $1', [
    DEMO_MATCH_ID,
  ]);

  await pool.query(
    `INSERT INTO matches (id, name, status, last_seq, team1, team2)
     VALUES ($1, $2, 'live', 0, $3, $4)
     ON CONFLICT (id) DO UPDATE
       SET status = 'live', name = $2, team1 = $3, team2 = $4`,
    [DEMO_MATCH_ID, matchName, info.teamA, info.teamB]
  );

  console.log(`Starting LIVE demo match: ${matchName}`);

  const meta = {
    team1: info.teamA,
    team2: info.teamB,
    cycle: info.cycle,
  };

  const simulator = new BallSimulator(
    DEMO_MATCH_ID,
    info,
    meta,
    () => {
      simulators.delete(DEMO_MATCH_ID);

      const timer = setTimeout(() => {
        automaticTimers.delete(DEMO_MATCH_ID);
        startDemoMatch().catch((error) => {
          console.error('Failed to restart demo match:', error);
        });
      }, 5000);

      automaticTimers.set(DEMO_MATCH_ID, timer);
    }
  );

  simulators.set(DEMO_MATCH_ID, simulator);
  simulator.start();
}

// Admin-only simulator control endpoint.
simulatorRouter.post(
  '/:id/simulate',
  requireAuth,
  requireRole('admin'),
  async (req, res) => {
    const matchId = req.params.id;
    const action = req.body?.action ?? 'start';

    // Only the simulation leader may write balls, otherwise two
    // instances would double-generate deliveries for the same match.
    if (!isSimulationLeader()) {
      return res.status(409).json({
        error: 'This instance is not the simulation leader',
      });
    }

    try {
      const match = await pool.query(
        'SELECT * FROM matches WHERE id = $1',
        [matchId]
      );

      if (!match.rows.length) {
        return res.status(404).json({ error: 'Match not found' });
      }

      const matchRow = match.rows[0];

      if (action === 'stop') {
        const simulator = simulators.get(matchId);

        if (simulator) {
          simulator.stop();
          simulators.delete(matchId);
        }

        return res.json({ status: 'stopped', matchId });
      }

      if (action !== 'start' && action !== 'restart') {
        return res.status(400).json({
          error: 'Action must be start, stop, or restart',
        });
      }

      if (action === 'restart') {
        const existing = simulators.get(matchId);

        if (existing) {
          existing.stop();
          simulators.delete(matchId);
        }

        await pool.query(
          `UPDATE matches SET last_seq = 0, status = 'live'
           WHERE id = $1`,
          [matchId]
        );

        await pool.query(
          'DELETE FROM balls WHERE match_id = $1',
          [matchId]
        );
      } else if (matchRow.status === 'completed') {
        return res.status(409).json({
          error: 'Match is completed. Use restart to begin again.',
        });
      }

      let simulator = simulators.get(matchId);

      if (!simulator) {
        const team1 = matchRow.team1 || matchRow.name.split(/\s+vs\s+/i)[0]?.trim();
        const team2 = matchRow.team2 || matchRow.name.split(/\s+vs\s+/i)[1]?.trim();
        let cycleInfo = cycleInfoForTeams(team1, team2);

        // If the fixture is reversed relative to the roster, swap sides
        // so playersA always belongs to team1.
        if (team1 && cycleInfo.teamA !== team1 && cycleInfo.teamB === team1) {
          cycleInfo = {
            ...cycleInfo,
            teamA: cycleInfo.teamB,
            teamB: cycleInfo.teamA,
            playersA: cycleInfo.playersB,
            playersB: cycleInfo.playersA,
          };
        } else {
          cycleInfo = {
            ...cycleInfo,
            teamA: team1 || cycleInfo.teamA,
            teamB: team2 || cycleInfo.teamB,
          };
        }

        const meta = {
          team1: cycleInfo.teamA,
          team2: cycleInfo.teamB,
          cycle: cycleInfo.cycle,
        };

        simulator = new BallSimulator(matchId, cycleInfo, meta);

        await simulator.restoreState();

        simulators.set(matchId, simulator);
      }

      simulator.start();

      return res.json({ status: 'running', matchId });
    } catch (error) {
      console.error(error);

      return res.status(500).json({
        error: 'Simulator control failed',
      });
    }
  }
);
