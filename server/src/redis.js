import Redis from 'ioredis';

// Optional Redis layer for horizontal scaling. When REDIS_URL is set,
// realtime events are fanned out through pub/sub so every server
// instance delivers balls to its own WebSocket clients, and a Redis
// lock elects a single instance to run the ball simulators.
// Without REDIS_URL the server behaves exactly as a single instance.

const REDIS_URL = process.env.REDIS_URL || '';
const CHANNEL = 'krikbuzz:events';

export const clusterEnabled = Boolean(REDIS_URL);

let publisher = null;
let subscriber = null;

function makeClient(role) {
  const client = new Redis(REDIS_URL, {
    maxRetriesPerRequest: 3,
    retryStrategy: (times) => Math.min(times * 500, 5000),
  });

  client.on('error', (error) => {
    console.error(`Redis ${role} error:`, error.message);
  });

  return client;
}

// General-purpose connection: publishes events and runs lock commands.
export function commandClient() {
  if (!clusterEnabled) return null;
  if (!publisher) publisher = makeClient('client');
  return publisher;
}

// Subscribe-side connection (a client in subscribe mode can't run
// normal commands, so it gets its own connection).
export function initEventSubscriber(onEvent) {
  if (!clusterEnabled || subscriber) return false;

  subscriber = makeClient('subscriber');

  subscriber.on('message', (channel, message) => {
    if (channel !== CHANNEL) return;
    try {
      onEvent(JSON.parse(message));
    } catch (error) {
      console.error('Redis event parse error:', error.message);
    }
  });

  subscriber.subscribe(CHANNEL).catch((error) => {
    console.error('Redis subscribe failed:', error.message);
  });

  return true;
}

export async function publishEvent(event) {
  const client = commandClient();
  if (!client) return;
  await client.publish(CHANNEL, JSON.stringify(event));
}

export async function closeRedis() {
  const closers = [];
  if (publisher) closers.push(publisher.quit().catch(() => {}));
  if (subscriber) closers.push(subscriber.quit().catch(() => {}));
  await Promise.all(closers);
}
