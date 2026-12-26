import 'dotenv/config';
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';

// Contract tests for the Krikbuzz Live API. They run against a live
// server — start it first (`npm run dev` in server/) or point
// TEST_BASE_URL at a deployed instance.
//
//   cd server && npm test
//
// These tests write a few rows (test users, one prediction, chat
// messages) into the configured database — they are safe to re-run.

const BASE = process.env.TEST_BASE_URL || 'http://localhost:3000';
const WS_BASE = BASE.replace(/^http/, 'ws');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

let fanToken;
let fanUser;
let adminToken;
let demoLatestSeq = 0;

async function api(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    // no JSON body
  }
  return { status: res.status, json };
}

before(async () => {
  const health = await api('/health');
  assert.equal(
    health.status,
    200,
    `server not reachable at ${BASE} — start it with "npm run dev" in server/`
  );
  assert.equal(health.json?.status, 'ok');
});

// ---------- M1: auth & roles ----------

test('auth: signup returns token and fan role', async () => {
  const email = `test-${Date.now()}@krikbuzz.test`;
  const res = await api('/auth/signup', {
    method: 'POST',
    body: { email, password: 'password123', name: 'Test Fan' },
  });
  assert.equal(res.status, 201);
  assert.ok(res.json.token);
  assert.equal(res.json.user.role, 'fan');
  assert.equal(res.json.user.email, email);
  fanToken = res.json.token;
  fanUser = res.json.user;
});

test('auth: duplicate signup is rejected', async () => {
  const res = await api('/auth/signup', {
    method: 'POST',
    body: {
      email: fanUser.email,
      password: 'password123',
      name: 'Test Fan',
    },
  });
  assert.equal(res.status, 409);
});

test('auth: weak signup payloads are rejected', async () => {
  for (const body of [
    { email: 'not-an-email', password: 'password123', name: 'X' },
    { email: 'a@b.co', password: 'short', name: 'X' },
    { email: 'a@b.co', password: 'password123', name: '' },
  ]) {
    const res = await api('/auth/signup', { method: 'POST', body });
    assert.equal(res.status, 400, JSON.stringify(body));
  }
});

test('auth: login returns a token; wrong password is 401', async () => {
  const ok = await api('/auth/login', {
    method: 'POST',
    body: { email: fanUser.email, password: 'password123' },
  });
  assert.equal(ok.status, 200);
  assert.ok(ok.json.token);

  const bad = await api('/auth/login', {
    method: 'POST',
    body: { email: fanUser.email, password: 'wrong-password' },
  });
  assert.equal(bad.status, 401);
});

test('auth: /me requires a bearer token', async () => {
  assert.equal((await api('/auth/me')).status, 401);
  const res = await api('/auth/me', { token: fanToken });
  assert.equal(res.status, 200);
  assert.equal(res.json.user.id, fanUser.id);
});

test('roles: fan cannot call admin-only /simulate', async () => {
  const res = await api('/matches/demo/simulate', {
    method: 'POST',
    token: fanToken,
    body: { action: 'stop' },
  });
  assert.equal(res.status, 403);
});

// ---------- M2: live feed & data model ----------

test('matches: list includes the always-live demo match', async () => {
  const res = await api('/matches');
  assert.equal(res.status, 200);
  const ids = (res.json.matches || []).map((m) => m.id);
  assert.ok(ids.includes('demo'));
});

test('feed: balls?since replays in seq order', async () => {
  const tail = await api('/matches/demo/balls?tail=20');
  assert.equal(tail.status, 200);
  const oldest = tail.json.balls[0]?.seq ?? 0;

  const replay = await api(`/matches/demo/balls?since=${Math.max(0, oldest - 5)}`);
  assert.equal(replay.status, 200);
  assert.ok(Array.isArray(replay.json.balls));

  const seqs = replay.json.balls.map((b) => b.seq);
  for (let i = 1; i < seqs.length; i += 1) {
    assert.ok(seqs[i] > seqs[i - 1], 'seqs must be strictly increasing');
  }
  if (seqs.length) demoLatestSeq = seqs[seqs.length - 1];
});

test('feed: scoreboard has runs, wickets, overs, run rate', async () => {
  const res = await api('/matches/demo');
  assert.equal(res.status, 200);
  const sb = res.json.scoreboard;
  assert.ok(sb, 'scoreboard missing');
  const cur = sb.current || sb.innings?.find((i) => i.current) || sb;
  assert.ok('runs' in cur && 'wickets' in cur && 'oversText' in cur);
});

test('feed: scorecard returns batting and bowling figures', async () => {
  const res = await api('/matches/demo/scorecard');
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.json.scorecard?.batsmen));
  assert.ok(Array.isArray(res.json.scorecard?.bowlers));
});

// ---------- M3: realtime ----------

test('realtime: WS delivers live balls after since', async () => {
  const latest = await api('/matches/demo/balls?tail=1');
  const since = latest.json.balls?.at(-1)?.seq ?? demoLatestSeq;

  const ws = new WebSocket(`${WS_BASE}/ws?matchId=demo&since=${since}`);
  const got = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('no ball received within 20s')),
      20000
    );
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'ball') {
        clearTimeout(timer);
        resolve(msg);
      }
    });
    ws.on('error', reject);
  });

  assert.ok(got.seq > since, `expected seq > ${since}, got ${got.seq}`);
  ws.close();
});

// ---------- M4: predictions & leaderboard ----------

async function nextOverFor(matchId) {
  const res = await api(`/matches/${matchId}`);
  return res.json.nextOver;
}

test('predictions: rejects unauthenticated and invalid buckets', async () => {
  assert.equal(
    (await api('/matches/demo/predictions', {
      method: 'POST',
      body: { innings: 1, over: 1, bucket: '0-5' },
    })).status,
    401
  );

  const res = await api('/matches/demo/predictions', {
    method: 'POST',
    token: fanToken,
    body: { innings: 1, over: 1, bucket: 'lots' },
  });
  assert.equal(res.status, 400);
});

test('predictions: locks, accepts once, scores on leaderboard', async () => {
  // The next over can start mid-test on a live simulator — retry a few
  // times with a fresh nextOver each round.
  let res = null;
  let next = null;

  for (let attempt = 0; attempt < 4 && res?.status !== 201; attempt += 1) {
    next = await nextOverFor('demo');
    if (!next) {
      await new Promise((r) => setTimeout(r, 3000));
      continue;
    }

    res = await api('/matches/demo/predictions', {
      method: 'POST',
      token: fanToken,
      body: { innings: next.innings, over: next.over, bucket: '6-10' },
    });

    if (res.status === 409) {
      await new Promise((r) => setTimeout(r, 1500));
      continue;
    }
    break;
  }

  assert.ok(next, 'demo match has no predictable over right now');
  assert.equal(res.status, 201, JSON.stringify(res.json));
  assert.equal(res.json.prediction.bucket, '6-10');

  // One prediction per fan per over — duplicate must be rejected.
  const dup = await api('/matches/demo/predictions', {
    method: 'POST',
    token: fanToken,
    body: { innings: next.innings, over: next.over, bucket: '0-5' },
  });
  assert.equal(dup.status, 409);
});

test('leaderboard: returns ranked rows', async () => {
  const res = await api('/matches/demo/leaderboard');
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.json.leaderboard));
});

// ---------- Reactions ----------

test('reactions: validates emoji, counts, dedupes per user', async () => {
  // latest ball seq from the feed
  const ballsRes = await api('/matches/demo/balls?tail=1');
  assert.equal(ballsRes.status, 200);
  const seq = ballsRes.json.balls.at(-1)?.seq;
  assert.ok(seq, 'no balls to react to');

  // invalid emoji rejected
  const bad = await api(`/matches/demo/reactions`, {
    method: 'POST',
    body: { seq, emoji: 'not-an-emoji' },
  });
  assert.equal(bad.status, 400);

  // valid reaction counted once per user (second POST is a no-op)
  const first = await api(`/matches/demo/reactions`, {
    method: 'POST',
    token: fanToken,
    body: { seq, emoji: '🔥' },
  });
  assert.equal(first.status, 200);
  assert.equal(first.json.reactions['🔥'], 1);

  const second = await api(`/matches/demo/reactions`, {
    method: 'POST',
    token: fanToken,
    body: { seq, emoji: '🔥' },
  });
  assert.equal(second.status, 200);
  assert.equal(second.json.reactions['🔥'], 1);

  // GET reflects stored counts
  const list = await api(`/matches/demo/reactions`);
  assert.equal(list.status, 200);
  assert.equal(list.json.reactions[String(seq)]['🔥'], 1);
});

// ---------- M5: fan chat ----------

test('chat: requires auth, rejects abuse, rate-limits', async () => {
  // unauthenticated
  assert.equal(
    (await api('/matches/demo/chat', {
      method: 'POST',
      body: { text: 'hello' },
    })).status,
    401
  );

  // moderation blocklist (deterministic, no LLM needed)
  const abusive = await api('/matches/demo/chat', {
    method: 'POST',
    token: fanToken,
    body: { text: 'you are an idiot' },
  });
  assert.equal(abusive.status, 422);

  // rate limit: 5 per 10s per user per match — 6th must be 429
  const statuses = [];
  for (let i = 0; i < 6; i += 1) {
    const r = await api('/matches/demo/chat', {
      method: 'POST',
      token: fanToken,
      body: { text: `test message ${i}` },
    });
    statuses.push(r.status);
  }
  assert.deepEqual(statuses.slice(0, 5), [201, 201, 201, 201, 201]);
  assert.equal(statuses[5], 429);
});

// ---------- M6: AI ----------

test('ask: answers from match data (needs GROQ_API_KEY)', async (t) => {
  // Groq's shared free-tier quota is often exhausted — the endpoint is
  // designed to degrade to 502 in that case, which still satisfies the
  // contract (auth + sane error). When quota allows, we also verify a
  // real grounded answer comes back.
  const res = await api('/matches/demo/ask', {
    method: 'POST',
    token: fanToken,
    body: { question: 'What is the current score?' },
  });

  assert.ok(
    res.status === 200 || res.status === 502,
    `unexpected status ${res.status}: ${JSON.stringify(res.json)}`
  );

  if (res.status === 200) {
    assert.ok(
      typeof res.json.answer === 'string' && res.json.answer.length > 0
    );
  } else {
    t.diagnostic('Groq unavailable — ask endpoint returned designed 502');
  }
});

// ---------- roles: admin path ----------

test('roles: admin token reaches /simulate (bogus match → 404)', async () => {
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD) {
    // Skip gracefully when admin creds aren't configured.
    return;
  }
  const login = await api('/auth/login', {
    method: 'POST',
    body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  assert.equal(login.status, 200);
  adminToken = login.json.token;

  // Nonexistent match → 404 proves the request passed auth + role checks
  // without mutating any simulator.
  const res = await api('/matches/no-such-match/simulate', {
    method: 'POST',
    token: adminToken,
    body: { action: 'start' },
  });
  assert.equal(res.status, 404);
});
