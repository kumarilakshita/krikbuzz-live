import { Router } from 'express';
import { getMatch } from './api.js';
import { optionalAuth } from './auth.js';
import { broadcastReactions } from './realtime.js';

// Ephemeral fan reactions to individual balls. Kept in memory — they are
// a live-moment feature, not match data, so a restart losing them is fine.
// NOTE: in multi-instance (Redis) mode each instance keeps its own store;
// counts converge through the event bus but GET may briefly disagree.

const EMOJIS = new Set(['🔥', '😮', '💯', '🙌', '😂']);
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 30;
const MAX_SEQS_PER_MATCH = 150;
const MAX_MATCHES = 60;

// matchId -> Map(seq -> { emoji -> { count, users: Set } })
const store = new Map();
// ip -> timestamps[]
const hits = new Map();

function shape(perSeq) {
  const out = {};
  for (const [seq, emojis] of perSeq.entries()) {
    out[seq] = {};
    for (const [emoji, entry] of Object.entries(emojis)) {
      out[seq][emoji] = entry.count;
    }
  }
  return out;
}

export const reactionsRouter = Router();

reactionsRouter.get('/:id/reactions', async (req, res) => {
  const match = await getMatch(req.params.id);
  if (!match) {
    return res.status(404).json({ error: 'Match not found' });
  }
  res.json({ reactions: shape(store.get(req.params.id) || new Map()) });
});

reactionsRouter.post('/:id/reactions', optionalAuth, async (req, res) => {
  const match = await getMatch(req.params.id);
  if (!match) {
    return res.status(404).json({ error: 'Match not found' });
  }

  const { seq, emoji } = req.body || {};
  if (!Number.isInteger(seq) || seq < 1 || !EMOJIS.has(emoji)) {
    return res.status(400).json({ error: 'Invalid reaction' });
  }

  // Rate limit per IP so one fan can't flood the feed.
  const ip = req.ip || 'unknown';
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_PER_WINDOW) {
    return res.status(429).json({ error: 'Slow down' });
  }
  recent.push(now);
  hits.set(ip, recent);

  let perSeq = store.get(req.params.id);
  if (!perSeq) {
    perSeq = new Map();
    store.set(req.params.id, perSeq);
    if (store.size > MAX_MATCHES) {
      store.delete(store.keys().next().value);
    }
  }

  if (!perSeq.has(seq)) {
    if (perSeq.size >= MAX_SEQS_PER_MATCH) {
      perSeq.delete(perSeq.keys().next().value);
    }
    perSeq.set(seq, {});
  }

  const emojis = perSeq.get(seq);
  if (!emojis[emoji]) {
    emojis[emoji] = { count: 0, users: new Set() };
  }

  // One reaction per user per emoji per ball — repeats are no-ops.
  const userKey = req.user?.id || ip;
  if (!emojis[emoji].users.has(userKey)) {
    emojis[emoji].users.add(userKey);
    emojis[emoji].count += 1;
  }

  const counts = {};
  for (const [e, entry] of Object.entries(emojis)) {
    counts[e] = entry.count;
  }

  broadcastReactions(req.params.id, seq, counts, emoji);
  res.json({ ok: true, reactions: counts });
});
