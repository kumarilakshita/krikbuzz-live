import { clusterEnabled, commandClient } from './redis.js';

// Single-writer election for the ball simulators. With Redis configured,
// only the lock holder generates balls; if it dies, the lock expires and
// another instance takes over within a few seconds. Without Redis every
// instance is treated as leader (single-instance deployment).

const LOCK_KEY = 'krikbuzz:sim-leader';
const LOCK_TTL_MS = 10000;
const RENEW_MS = 4000;
const MAX_RENEW_FAILURES = 3;

const INSTANCE_ID =
  `${process.env.HOSTNAME || 'local'}-${process.pid}-` +
  Math.random().toString(36).slice(2, 8);

const RENEW_SCRIPT = `
  if redis.call('get', KEYS[1]) == ARGV[1] then
    return redis.call('set', KEYS[1], ARGV[1], 'PX', ARGV[2])
  end
  return 0
`;

let leader = false;
let renewTimer = null;
let renewFailures = 0;
let callbacks = {};

export function isSimulationLeader() {
  return !clusterEnabled || leader;
}

export function simulationInstanceId() {
  return INSTANCE_ID;
}

async function tryAcquire() {
  try {
    const client = commandClient();
    const result = await client.set(
      LOCK_KEY,
      INSTANCE_ID,
      'PX',
      LOCK_TTL_MS,
      'NX'
    );

    if (result === 'OK' && !leader) {
      leader = true;
      renewFailures = 0;
      console.log(`[cluster] ${INSTANCE_ID} is now simulation leader`);
      await callbacks.onGain?.();
    }
  } catch (error) {
    console.error('[cluster] leader acquire failed:', error.message);
  }
}

async function renew() {
  if (!leader) {
    await tryAcquire();
    return;
  }

  try {
    const client = commandClient();
    const result = await client.eval(
      RENEW_SCRIPT,
      1,
      LOCK_KEY,
      INSTANCE_ID,
      String(LOCK_TTL_MS)
    );

    renewFailures = 0;

    if (result !== 'OK') {
      // Someone else holds the lock now.
      loseLeadership();
      setTimeout(tryAcquire, 2000).unref?.();
    }
  } catch (error) {
    renewFailures += 1;
    console.error('[cluster] leader renew failed:', error.message);

    // If Redis stays unreachable longer than the lock TTL, assume we
    // lost leadership so a healthy instance can take over.
    if (renewFailures >= MAX_RENEW_FAILURES) {
      loseLeadership();
    }
  }
}

function loseLeadership() {
  if (!leader) return;
  leader = false;
  renewFailures = 0;
  console.log(`[cluster] ${INSTANCE_ID} lost simulation leadership`);
  callbacks.onLoss?.();
}

export async function initSimulationCluster({ onGain, onLoss } = {}) {
  callbacks = { onGain, onLoss };

  if (!clusterEnabled) {
    leader = true;
    await onGain?.();
    return;
  }

  console.log(`[cluster] Redis cluster mode on (${INSTANCE_ID})`);
  await tryAcquire();

  renewTimer = setInterval(renew, RENEW_MS);
  renewTimer.unref?.();
}
