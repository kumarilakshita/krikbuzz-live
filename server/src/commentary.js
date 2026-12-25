import { pool } from './db.js';
import { clientCount, broadcastAiCommentary } from './realtime.js';

const GROQ_API_URL =
  'https://api.groq.com/openai/v1/chat/completions';

const GROQ_MODEL = 'openai/gpt-oss-120b';
const REQUEST_TIMEOUT_MS = 8000;
const RATE_LIMIT_PAUSE_MS = 60000;

const inFlight = new Map();
const requestTimes = [];
let groqDisabledUntil = 0;

// Stay well under Groq's requests-per-minute cap across ALL matches.
const GLOBAL_RPM_LIMIT = 20;
const RPM_WINDOW_MS = 60000;

async function callGroq(prompt) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(GROQ_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages: [
          {
            role: 'system',
            content:
              'You are a crisp cricket commentator. Write exactly one ' +
              'short commentary line (maximum 18 words) for the ball ' +
              'described. Use only the facts provided — never invent ' +
              'runs, players or events. No markdown, no quotes.',
          },
          { role: 'user', content: prompt },
        ],
        temperature: 0.7,
        // gpt-oss-120b is a reasoning model: it spends tokens on hidden
        // reasoning before the visible answer, so leave generous headroom.
        max_tokens: 400,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const error = new Error(`Groq responded ${response.status}`);
      error.status = response.status;
      throw error;
    }

    const data = await response.json();
    return data.choices?.[0]?.message?.content?.trim() || null;
  } finally {
    clearTimeout(timer);
  }
}

// Generates one LLM commentary line for a ball. Runs fully async after the
// ball has already been broadcast, so the live feed is never blocked.
// Skipped entirely when nobody is watching the match or Groq is unavailable.
export function maybeGenerateCommentary(matchId, ball) {
  if (!process.env.GROQ_API_KEY) return;
  if (clientCount(matchId) === 0) return;
  if (inFlight.has(matchId)) return;
  if (Date.now() < groqDisabledUntil) return;

  const now = Date.now();
  while (requestTimes.length && now - requestTimes[0] > RPM_WINDOW_MS) {
    requestTimes.shift();
  }
  if (requestTimes.length >= GLOBAL_RPM_LIMIT) return;
  requestTimes.push(now);

  const task = (async () => {
    try {
      const facts = {
        battingTeam: ball.battingTeam,
        bowlingTeam: ball.bowlingTeam,
        innings: ball.innings,
        over: ball.over,
        ball: ball.ball,
        batsman: ball.batsman,
        bowler: ball.bowler,
        runs: ball.runs,
        extras: ball.extras,
        extraType: ball.extraType,
        wicket: ball.wicket,
        wicketType: ball.wicketKind,
        outBatter: ball.outBatter,
        fielder: ball.fielder,
        legal: ball.legal,
      };

      const text = await callGroq(
        `Commentate this delivery:\n${JSON.stringify(facts)}`
      );

      if (!text) return;

      // Persist so replays and refreshes show the AI line too.
      await pool.query(
        'UPDATE balls SET commentary = $1 WHERE match_id = $2 AND seq = $3',
        [text, matchId, ball.seq]
      );

      broadcastAiCommentary(matchId, ball.seq, text);
    } catch (error) {
      if (error.status === 429) {
        groqDisabledUntil = Date.now() + RATE_LIMIT_PAUSE_MS;
        console.warn('Groq rate limited — AI commentary paused for 60s');
      } else {
        console.error('AI commentary failed:', error.message);
      }
    } finally {
      inFlight.delete(matchId);
    }
  })();

  inFlight.set(matchId, task);
}
