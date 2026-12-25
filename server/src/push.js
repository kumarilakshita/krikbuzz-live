import { setVapidDetails, sendNotification } from 'web-push';
import { pool } from './db.js';

const {
  VAPID_PUBLIC_KEY,
  VAPID_PRIVATE_KEY,
  VAPID_SUBJECT,
} = process.env;

const enabled = !!(VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY);

if (enabled) {
  setVapidDetails(
    VAPID_SUBJECT || 'mailto:admin@example.com',
    VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY
  );
} else {
  console.log('Push notifications disabled (VAPID keys not set)');
}

export function pushConfig() {
  return {
    enabled,
    publicKey: enabled ? VAPID_PUBLIC_KEY : null,
  };
}

export async function saveSubscription(subscription, matchId) {
  const endpoint = subscription?.endpoint;
  const keys = subscription?.keys;

  if (typeof endpoint !== 'string' || !endpoint || typeof keys !== 'object' || !keys) {
    return false;
  }

  await pool.query(
    `INSERT INTO push_subscriptions (endpoint, keys, match_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (endpoint) DO UPDATE
       SET keys = EXCLUDED.keys, match_id = EXCLUDED.match_id`,
    [endpoint, JSON.stringify(keys), matchId || null]
  );

  return true;
}

export async function notifyMatch(matchId, payload) {
  if (!enabled) return;

  try {
    const { rows } = await pool.query(
      `SELECT id, endpoint, keys FROM push_subscriptions
       WHERE match_id IS NULL OR match_id = $1`,
      [matchId]
    );

    if (!rows.length) return;

    const body = JSON.stringify({
      title: payload.title,
      body: payload.body,
      url: payload.url || '/',
      tag: payload.tag,
    });

    await Promise.allSettled(
      rows.map(async (sub) => {
        try {
          await sendNotification(
            { endpoint: sub.endpoint, keys: sub.keys },
            body
          );
        } catch (error) {
          // Prune subscriptions the push service has dropped.
          if (error.statusCode === 404 || error.statusCode === 410) {
            await pool.query(
              'DELETE FROM push_subscriptions WHERE id = $1',
              [sub.id]
            );
          }
        }
      })
    );
  } catch (error) {
    console.error('Push notify error:', error.message);
  }
}
