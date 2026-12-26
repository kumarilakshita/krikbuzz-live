import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  oversText,
  runRate,
  ballJson,
  matchMeta,
  parseTeams,
} from '../src/api.js';

// Pure-function tests — no database or server needed.

test('oversText formats legal balls as overs.balls', () => {
  assert.equal(oversText(0), '0.0');
  assert.equal(oversText(6), '1.0');
  assert.equal(oversText(7), '1.1');
  assert.equal(oversText(30), '5.0');
  assert.equal(oversText(23), '3.5');
  assert.equal(oversText('12'), '2.0');
  assert.equal(oversText(null), '0.0');
});

test('runRate divides runs by overs faced', () => {
  assert.equal(runRate(0, 0), '0.00');
  assert.equal(runRate(60, 30), '12.00'); // 60 runs in 5 overs
  assert.equal(runRate(10, 6), '10.00'); // 10 runs in 1 over
  assert.equal(runRate(1, 1), '6.00'); // 1 run in 1 ball = 0.1 over
});

test('ballJson maps a ball row to the camelCase contract', () => {
  const meta = { team1: 'India', team2: 'Australia', cycle: 1 };
  const row = {
    seq: 42,
    match_id: 'demo',
    innings: 1,
    over: 2,
    ball_in_over: 3,
    batter: 'Rohit Sharma',
    bowler: 'Pat Cummins',
    runs_bat: 4,
    extras: 0,
    extra_type: null,
    is_legal: true,
    wicket: false,
    wicket_type: null,
    out_batter: null,
    fielder: null,
    commentary: 'FOUR!',
    created_at: '2026-01-01T00:00:00Z',
  };

  const ball = ballJson(row, meta);
  assert.equal(ball.seq, 42);
  assert.equal(ball.matchId, 'demo');
  assert.equal(ball.innings, 1);
  assert.equal(ball.battingTeam, 'India');
  assert.equal(ball.bowlingTeam, 'Australia');
  assert.equal(ball.runs, 4);
  assert.equal(ball.fours, true);
  assert.equal(ball.sixes, false);
  assert.equal(ball.legal, true);
  // legacy snake_case aliases for older clients
  assert.equal(ball.runs_bat, 4);
  assert.equal(ball.is_legal, true);
});

test('ballJson counts no-ball penalty in batter-facing runs', () => {
  const meta = { team1: 'A', team2: 'B', cycle: 1 };
  const ball = ballJson(
    {
      seq: 1, match_id: 'm', innings: 2, over: 1, ball_in_over: 1,
      batter: 'X', bowler: 'Y', runs_bat: 1, extras: 1,
      extra_type: 'no-ball', is_legal: false, wicket: false,
      wicket_type: null, out_batter: null, fielder: null,
      commentary: '', created_at: '',
    },
    meta
  );
  assert.equal(ball.runs, 2); // 1 batting run + 1 no-ball penalty
  assert.equal(ball.extras, 1);
  assert.equal(ball.legal, false);
  assert.equal(ball.battingTeam, 'B'); // innings 2 → team2 bats
});

test('matchMeta falls back to parsing the match name', () => {
  const meta = matchMeta({
    id: 'm1',
    name: 'India vs Australia',
    team1: null,
    team2: null,
    last_seq: 5,
  });
  assert.equal(meta.team1, 'India');
  assert.equal(meta.team2, 'Australia');
});

test('parseTeams splits on " vs "', () => {
  assert.deepEqual(parseTeams('India vs Australia'), ['India', 'Australia']);
});
