import { pool } from './db.js';

// Post-match AI report. Runs once when a match completes: gathers the
// final stats, asks Groq for a short report + player of the match, and
// stores both on the matches row. Falls back to a template report if
// the LLM is unavailable so the feature never depends on Groq quota.

const GROQ_API_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODEL = 'openai/gpt-oss-120b';

async function gatherStats(matchId) {
  const { rows: innings } = await pool.query(
    `SELECT innings,
            COALESCE(SUM(runs_bat + extras), 0)::int AS runs,
            COUNT(*) FILTER (WHERE wicket)::int AS wickets,
            COUNT(*) FILTER (WHERE is_legal)::int AS legal_balls
     FROM balls
     WHERE match_id = $1
     GROUP BY innings
     ORDER BY innings`,
    [matchId]
  );

  const { rows: batters } = await pool.query(
    `SELECT batter AS name,
            SUM(runs_bat + CASE WHEN extra_type = 'no-ball' THEN extras ELSE 0 END)::int AS runs,
            COUNT(*) FILTER (WHERE is_legal OR extra_type = 'no-ball')::int AS balls,
            COUNT(*) FILTER (WHERE runs_bat = 4)::int AS fours,
            COUNT(*) FILTER (WHERE runs_bat = 6)::int AS sixes
     FROM balls
     WHERE match_id = $1 AND is_legal
     GROUP BY batter
     ORDER BY runs DESC
     LIMIT 3`,
    [matchId]
  );

  const { rows: bowlers } = await pool.query(
    `SELECT bowler AS name,
            COUNT(*) FILTER (
              WHERE wicket AND (wicket_type IS NULL OR wicket_type <> 'run_out')
            )::int AS wickets,
            COALESCE(SUM(runs_bat + extras), 0)::int AS runs_conceded,
            COUNT(*) FILTER (WHERE is_legal)::int AS balls
     FROM balls
     WHERE match_id = $1
     GROUP BY bowler
     HAVING COUNT(*) FILTER (WHERE is_legal) > 0
     ORDER BY wickets DESC, runs_conceded ASC
     LIMIT 3`,
    [matchId]
  );

  const { rows: extras } = await pool.query(
    `SELECT COUNT(*) FILTER (WHERE runs_bat = 4)::int AS fours,
            COUNT(*) FILTER (WHERE runs_bat = 6)::int AS sixes,
            COUNT(*) FILTER (WHERE wicket)::int AS wickets
     FROM balls
     WHERE match_id = $1`,
    [matchId]
  );

  return { innings, batters, bowlers, extras: extras[0] || {} };
}

function templateReport(match, stats) {
  const inn1 = stats.innings.find((i) => Number(i.innings) === 1);
  const inn2 = stats.innings.find((i) => Number(i.innings) === 2);
  const top = stats.batters[0];
  const best = stats.bowlers[0];

  const lines = [
    `${match.name} finished with ${match.team1} scoring ` +
      `${inn1?.runs ?? 0}/${inn1?.wickets ?? 0} and ${match.team2} ` +
      `${inn2?.runs ?? 0}/${inn2?.wickets ?? 0}.`,
  ];

  if (top) {
    lines.push(
      `${top.name} was the leading run scorer with ${top.runs} runs.`
    );
  }
  if (best && best.wickets > 0) {
    lines.push(
      `${best.name} led the bowling with ${best.wickets} wickets.`
    );
  }
  lines.push(
    `The innings produced ${stats.extras.fours || 0} fours, ` +
      `${stats.extras.sixes || 0} sixes and ${stats.extras.wickets || 0} wickets.`
  );

  return {
    report: lines.join('\n\n'),
    mom: top?.name || best?.name || null,
  };
}

export async function generateMatchReport(matchId) {
  try {
    const { rows } = await pool.query(
      `SELECT id, name, team1, team2, status FROM matches WHERE id = $1`,
      [matchId]
    );
    const match = rows[0];
    if (!match) return;

    const stats = await gatherStats(matchId);
    const fallback = templateReport(match, stats);

    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey) {
      await saveReport(matchId, fallback);
      return;
    }

    const context = {
      match: match.name,
      team1: match.team1,
      team2: match.team2,
      innings: stats.innings,
      topBatters: stats.batters,
      topBowlers: stats.bowlers,
      totals: stats.extras,
    };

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
            content:
              'You are a cricket journalist. Write a short post-match ' +
              'report (3 short paragraphs) and name the player of the ' +
              'match. Use ONLY the supplied stats — never invent numbers ' +
              'or players. Reply as JSON: ' +
              '{"report": "...", "mom": "Player Name"}.',
          },
          {
            role: 'user',
            content: JSON.stringify(context),
          },
        ],
        temperature: 0.5,
        max_tokens: 500,
        response_format: { type: 'json_object' },
      }),
    });

    if (!groqResponse.ok) {
      console.error('Report Groq error:', groqResponse.status);
      await saveReport(matchId, fallback);
      return;
    }

    const groqData = await groqResponse.json();
    const content = groqData.choices?.[0]?.message?.content?.trim();
    const parsed = content ? JSON.parse(content) : null;

    if (parsed?.report) {
      await saveReport(matchId, {
        report: parsed.report,
        mom: parsed.mom || fallback.mom,
      });
    } else {
      await saveReport(matchId, fallback);
    }
  } catch (error) {
    console.error('Match report failed:', error.message);
  }
}

async function saveReport(matchId, { report, mom }) {
  await pool.query(
    `UPDATE matches SET report = $2, mom = $3 WHERE id = $1`,
    [matchId, report, mom]
  );
}
