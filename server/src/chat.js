
import { Router } from 'express';
import { pool } from './db.js';
import { requireAuth } from './auth.js';
import { broadcastChat } from './realtime.js';

export const chatRouter = Router();

const messageLimits = new Map();
const BLOCKED_WORDS = ['idiot', 'stupid', 'moron'];

const GROQ_API_URL =
  'https://api.groq.com/openai/v1/chat/completions';

const GROQ_MODEL = 'openai/gpt-oss-120b';

// ---------------- FAN CHAT ----------------

chatRouter.post('/:id/chat', requireAuth, async (req, res) => {
  try {
    const matchId = req.params.id;
    const userId = req.user.id;
    const text = req.body.text?.trim();

    if (!text || text.length > 500) {
      return res.status(400).json({
        error: 'Message must be between 1 and 500 characters',
      });
    }

    const lowerText = text.toLowerCase();

    if (BLOCKED_WORDS.some((word) => lowerText.includes(word))) {
      return res.status(422).json({
        error: 'Message rejected by moderation',
      });
    }

    const now = Date.now();
    const key = `${matchId}:${userId}`;

    const previousMessages = messageLimits.get(key) || [];
    const recentMessages = previousMessages.filter(
      (time) => now - time < 10000
    );

    if (recentMessages.length >= 5) {
      return res.status(429).json({
        error: 'Rate limit exceeded. Try again later.',
      });
    }

    recentMessages.push(now);
    messageLimits.set(key, recentMessages);

    const matchResult = await pool.query(
      'SELECT id FROM matches WHERE id = $1',
      [matchId]
    );

    if (matchResult.rows.length === 0) {
      return res.status(404).json({
        error: 'Match not found',
      });
    }

    const userResult = await pool.query(
      'SELECT name FROM users WHERE id = $1',
      [userId]
    );

    const userName = userResult.rows[0]?.name || 'Fan';

    const result = await pool.query(
      `INSERT INTO chat_messages
       (match_id, user_id, text)
       VALUES ($1, $2, $3)
       RETURNING id, match_id, user_id, text, created_at`,
      [matchId, userId, text]
    );

    const row = result.rows[0];
    const message = {
      id: row.id,
      matchId: row.match_id,
      userId: row.user_id,
      name: userName,
      text: row.text,
      createdAt: row.created_at,
    };

    broadcastChat(message);

    return res.status(201).json(message);
  } catch (error) {
    console.error('Fan Chat error:', error);

    return res.status(500).json({
      error: 'Could not send message',
    });
  }
});

// ---------------- CHAT HISTORY ----------------

chatRouter.get('/:id/chat', async (req, res) => {
  try {
    const matchId = req.params.id;
    const limit = Math.min(Number(req.query.limit) || 100, 500);

    const match = await pool.query(
      'SELECT id FROM matches WHERE id = $1',
      [matchId]
    );

    if (match.rows.length === 0) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const result = await pool.query(
      `SELECT c.id, c.match_id AS "matchId", c.user_id AS "userId",
              c.text, c.created_at AS "createdAt", u.name
       FROM chat_messages c
       JOIN users u ON u.id = c.user_id
       WHERE c.match_id = $1
       ORDER BY c.id DESC
       LIMIT $2`,
      [matchId, limit]
    );

    res.json({ messages: result.rows.reverse() });
  } catch (error) {
    console.error('Chat history error:', error);
    res.status(500).json({ error: 'Failed to load chat' });
  }
});

// ---------------- ASK MATCH AI ----------------

chatRouter.post('/:id/ask', requireAuth, async (req, res) => {
  try {
    const matchId = req.params.id;
    const question = req.body.question?.trim();

    if (!question || question.length > 500) {
      return res.status(400).json({
        error: 'Question must be between 1 and 500 characters',
      });
    }

    const apiKey = process.env.GROQ_API_KEY;

    if (!apiKey) {
      return res.status(500).json({
        error: 'GROQ_API_KEY is missing from server environment',
      });
    }

    // Get match details
    const matchResult = await pool.query(
      `SELECT id, name, status, last_seq
       FROM matches
       WHERE id = $1`,
      [matchId]
    );

    if (matchResult.rows.length === 0) {
      return res.status(404).json({
        error: 'Match not found',
      });
    }

    const match = matchResult.rows[0];

    // Get current innings scores
    const scoreResult = await pool.query(
      `SELECT
         innings,
         COALESCE(SUM(runs_bat + extras), 0)::int AS score,
         COUNT(*) FILTER (WHERE wicket = true)::int AS wickets,
         COUNT(*) FILTER (WHERE is_legal = true)::int AS legal_balls
       FROM balls
       WHERE match_id = $1
       GROUP BY innings
       ORDER BY innings`,
      [matchId]
    );

    // Get recent balls
    const ballsResult = await pool.query(
      `SELECT
         innings,
         over,
         ball_in_over,
         batter,
         bowler,
         runs_bat,
         extras,
         extra_type,
         wicket,
         wicket_type,
         commentary,
         seq
       FROM balls
       WHERE match_id = $1
       ORDER BY seq DESC
       LIMIT 30`,
      [matchId]
    );

    const recentBalls = ballsResult.rows.reverse();

    const matchContext = {
      matchName: match.name,
      status: match.status,
      lastSequence: match.last_seq,
      inningsScores: scoreResult.rows,
      recentBalls: recentBalls,
    };

    const systemPrompt = `
You are KrikBuzz AI, a knowledgeable cricket match assistant.

Answer users' cricket questions using the match information provided.

Rules:
- Be friendly, clear, and concise.
- Use the supplied match data for current scores and events.
- Do not invent runs, wickets, players, statistics, or events.
- If the requested information is unavailable, say so honestly.
- Explain cricket rules and strategies when asked.
- You are discussing the match named in the provided context.
- The match data may come from a cricket simulator.
- Respond in the same language as the user's question when possible.
`;

    const groqResponse = await fetch(GROQ_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages: [
          {
            role: 'system',
            content: systemPrompt,
          },
          {
            role: 'user',
            content: `
Match Context:
${JSON.stringify(matchContext, null, 2)}

User Question:
${question}
`,
          },
        ],
        temperature: 0.4,
        max_tokens: 700,
      }),
    });

    const groqData = await groqResponse.json();

    if (!groqResponse.ok) {
      console.error('Groq API error:', groqData);

      return res.status(502).json({
        error: 'AI could not answer right now',
      });
    }

    const answer =
      groqData.choices?.[0]?.message?.content?.trim();

    if (!answer) {
      return res.status(502).json({
        error: 'AI returned an empty response',
      });
    }

    return res.status(200).json({
      matchId,
      question,
      answer,
    });
  } catch (error) {
    console.error('Groq Ask Match error:', error);

    return res.status(500).json({
      error: 'AI could not answer right now',
    });
  }
});
