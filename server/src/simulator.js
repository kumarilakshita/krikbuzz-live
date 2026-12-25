
import { Router } from 'express';
import { pool } from './db.js';
import { requireAuth, requireRole } from './auth.js';
import { broadcastBall } from './realtime.js';
import { scoreCompletedOver } from './predictions.js';

export const simulatorRouter = Router();

const simulators = new Map();
const automaticTimers = new Map();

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

// Only live matches appear in the match selector.
simulatorRouter.get('/', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, name, status, last_seq, created_at
       FROM matches
       WHERE status = 'live'
       ORDER BY created_at DESC`
    );

    res.json({ matches: result.rows });
  } catch (error) {
    console.error('Get matches error:', error);
    res.status(500).json({ error: 'Failed to fetch matches' });
  }
});

simulatorRouter.get('/:id/balls', async (req, res) => {
  const matchId = req.params.id;
  const since = Number(req.query.since ?? 0);

  if (!Number.isInteger(since) || since < 0) {
    return res.status(400).json({
      error: 'since must be a non-negative integer',
    });
  }

  try {
    const match = await pool.query(
      'SELECT id FROM matches WHERE id = $1',
      [matchId]
    );

    if (match.rows.length === 0) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const result = await pool.query(
      `SELECT *
       FROM balls
       WHERE match_id = $1 AND seq > $2
       ORDER BY seq ASC
       LIMIT 5000`,
      [matchId, since]
    );

    res.json({ balls: result.rows });
  } catch (error) {
    console.error('Balls feed error:', error);
    res.status(500).json({ error: 'Failed to fetch balls' });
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

      const result = await pool.query(
        `INSERT INTO matches (id, name, status, last_seq)
         VALUES ($1, $2, 'live', 0)
         RETURNING id, name, status, last_seq, created_at`,
        [matchId, name.trim()]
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
  constructor(matchId, cycleInfo, onComplete = null) {
    this.matchId = matchId;
    this.cycleInfo = cycleInfo;
    this.onComplete = onComplete;
    this.running = false;
    this.timer = null;

    this.state = {
      innings: 1,
      over: 1,
      legalBalls: 0,
      score: 0,
      wickets: 0,
    };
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

    if (!result.rows.length) return;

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

    console.log(
      `Restored ${this.matchId}: innings ${this.state.innings}, ` +
      `over ${this.state.over}, legal balls ${this.state.legalBalls}`
    );
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.schedule(3000);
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

    try {
      const ball = await this.generateBall();

      if (ball) {
        console.log(
          `${this.cycleInfo.teamA} vs ${this.cycleInfo.teamB}: ` +
          `Innings ${ball.innings}, Over ${ball.over}, ` +
          `Ball ${ball.ball_in_over}, Runs ` +
          `${Number(ball.runs_bat) + Number(ball.extras)}, Seq ${ball.seq}`
        );
      }

      const overComplete =
        ball !== null &&
        ball.is_legal === true &&
        Number(ball.ball_in_over) === 6;

      if (overComplete && ball) {
        try {
          await scoreCompletedOver(
            this.matchId,
            ball.innings,
            ball.over
          );
        } catch (error) {
          console.error('Prediction scoring failed:', error.message);
        }
      }

      if (!this.running) return;

      const matchComplete =
        ball !== null &&
        ball.is_legal === true &&
        Number(ball.ball_in_over) === 6 &&
        Number(ball.over) === 5 &&
        Number(ball.innings) === 2;

      if (matchComplete) {
        this.stop();

        await pool.query(
          `UPDATE matches SET status = 'completed' WHERE id = $1`,
          [this.matchId]
        );

        console.log(
          `Completed: ${this.cycleInfo.teamA} vs ${this.cycleInfo.teamB}`
        );

        if (this.onComplete) this.onComplete();
        return;
      }

      this.schedule(overComplete ? 10000 : 3000);
    } catch (error) {
      console.error('Simulator error:', error);
      this.stop();
    }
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

      let runsBat = 0;
      let extras = 0;
      let extraType = null;
      let isLegal = true;
      let wicket = false;
      let wicketType = null;

      const random = Math.random();

      if (random < 0.04) {
        extras = 1;
        extraType = 'wide';
        isLegal = false;
      } else if (random < 0.06) {
        extras = 1;
        extraType = 'no-ball';
        isLegal = false;
      } else {
        wicket = Math.random() < 0.03;

        if (wicket) {
          wicketType = 'bowled';
        } else {
          const outcomes = [
            [0, 35], [1, 30], [2, 12],
            [3, 2], [4, 15], [6, 6],
          ];

          const roll = Math.random() * 100;
          let total = 0;

          for (const [runs, weight] of outcomes) {
            total += weight;

            if (roll < total) {
              runsBat = runs;
              break;
            }
          }
        }
      }

      const battingPlayers =
        this.state.innings === 1
          ? this.cycleInfo.playersA
          : this.cycleInfo.playersB;

      const bowlingPlayers =
        this.state.innings === 1
          ? this.cycleInfo.playersB
          : this.cycleInfo.playersA;

      const batter =
        battingPlayers[Math.floor(Math.random() * battingPlayers.length)];

      const bowler =
        bowlingPlayers[Math.floor(Math.random() * bowlingPlayers.length)];

      const commentary = wicket
        ? `${batter} is out! ${bowler} takes the wicket.`
        : runsBat === 4
          ? `${batter} hits a boundary!`
          : runsBat === 6
            ? `${batter} sends it for six!`
            : extraType === 'wide'
              ? `${bowler} bowls a wide.`
              : extraType === 'no-ball'
                ? `${bowler} bowls a no-ball.`
                : `${batter} scores ${runsBat} run(s).`;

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
          is_legal, wicket, wicket_type, commentary
        )
        VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12, $13, $14
        )
        RETURNING *`,
        [
          this.matchId, seq, this.state.innings, this.state.over,
          ballInOver, batter, bowler, runsBat, extras,
          extraType, isLegal, wicket, wicketType, commentary,
        ]
      );

      if (matchComplete) {
        await client.query(
          `UPDATE matches SET status = 'completed' WHERE id = $1`,
          [this.matchId]
        );
      }

      await client.query('COMMIT');

      broadcastBall(rows[0]);

      this.state.score += runsBat + extras;

      if (wicket) this.state.wickets += 1;
      if (isLegal) this.state.legalBalls += 1;

      if (this.state.legalBalls === 6) {
        this.state.legalBalls = 0;

        if (this.state.over === 5) {
          if (this.state.innings === 1) {
            this.state.innings = 2;
            this.state.over = 1;
            this.state.score = 0;
            this.state.wickets = 0;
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
}

async function createAndStartMatch(cycleInfo) {
  const matchId = `cycle-${cycleInfo.cycle}-${Date.now()}`;
  const matchName =
    `${cycleInfo.teamA} vs ${cycleInfo.teamB}`;

  await pool.query(
    `INSERT INTO matches (id, name, status, last_seq)
     VALUES ($1, $2, 'live', 0)`,
    [matchId, matchName]
  );

  console.log(`Starting LIVE match: ${matchName}`);

  const simulator = new BallSimulator(
    matchId,
    cycleInfo,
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

export async function startAutomaticCycles() {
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

  // Start five matches at the same time.
  for (let index = 0; index < 5; index += 1) {
    const cycleInfo = cycles[index];

    await createAndStartMatch(cycleInfo);
  }
}

// Admin-only simulator control endpoint.
simulatorRouter.post(
  '/:id/simulate',
  requireAuth,
  requireRole('admin'),
  async (req, res) => {
    const matchId = req.params.id;
    const action = req.body?.action ?? 'start';

    try {
      const match = await pool.query(
        'SELECT id, status FROM matches WHERE id = $1',
        [matchId]
      );

      if (!match.rows.length) {
        return res.status(404).json({ error: 'Match not found' });
      }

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
      } else if (match.rows[0].status === 'completed') {
        return res.status(409).json({
          error: 'Match is completed. Use restart to begin again.',
        });
      }

      let simulator = simulators.get(matchId);

      if (!simulator) {
        simulator = new BallSimulator(matchId, cycles[0]);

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
