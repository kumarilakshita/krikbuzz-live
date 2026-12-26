import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { createServer } from 'http';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { initDb } from './db.js';
import { authRouter, seedAdmin, optionalAuth } from './auth.js';
import {
  simulatorRouter,
  startAutomaticCycles,
  stopAutomaticCycles,
} from './simulator.js';
import { initSimulationCluster } from './cluster.js';
import { predictionsRouter } from './predictions.js';
import { initializeRealtime } from './realtime.js';
import { chatRouter } from './chat.js';
import { matchesRouter } from './matches.js';
import { playersRouter } from './players.js';
import { reactionsRouter } from './reactions.js';
import { pushConfig, saveSubscription } from './push.js';

const app = express();

app.use(cors());
app.use(express.json({ limit: '512kb' }));

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.use('/api/auth', authRouter);
app.use('/api/matches', matchesRouter);
app.use('/api/players', playersRouter);
app.use('/api/matches', predictionsRouter);
app.use('/api/matches', chatRouter);
app.use('/api/matches', reactionsRouter);
app.use('/api/matches', simulatorRouter);

app.get('/api/push/config', (req, res) => {
  res.json(pushConfig());
});

app.post('/api/push/subscribe', optionalAuth, async (req, res) => {
  try {
    const ok = await saveSubscription(
      req.body?.subscription,
      req.body?.matchId,
      req.user?.id || null
    );
    if (!ok) {
      return res.status(400).json({ error: 'Invalid subscription' });
    }
    res.json({ ok: true });
  } catch (error) {
    console.error('Push subscribe error:', error);
    res.status(500).json({ error: 'Could not save subscription' });
  }
});

// Serve the built React client (client/dist). Build it with
// `npm run build` inside client/ after changing frontend code.
const dir = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(dir, '..', '..', 'client', 'dist');
const legacyPublicDir = path.join(dir, '..', '..', 'public');

app.use(express.static(distDir));
app.use(express.static(legacyPublicDir));
app.get(/^(?!\/api\/).*/, (req, res) => {
  const indexHtml = path.join(distDir, 'index.html');
  res.sendFile(existsSync(indexHtml) ? indexHtml : path.join(legacyPublicDir, 'index.html'));
});

const port = process.env.PORT || 3000;

await initDb();
await seedAdmin();

const server = createServer(app);

// On Windows the old process can hold the port for a moment after a
// restart, so retry briefly before giving up.
function listenWithRetry(attempt = 0) {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && attempt < 10) {
      console.log(`Port ${port} in use, retrying in 2s…`);
      setTimeout(() => listenWithRetry(attempt + 1), 2000);
      return;
    }
    console.error('Server error:', err.message);
    process.exit(1);
  });

  server.listen(port, () => {
    console.log(`server on ${port}`);
  });
}

initializeRealtime(server);

// Bind the port before booting the simulators: Render's port scan only
// needs the listener up, and a slow/stuck match boot must never keep
// the whole service from coming online.
listenWithRetry();

// With REDIS_URL set, only the elected leader instance runs the ball
// simulators; every instance still serves the API and WebSocket hub
// (events arrive via Redis pub/sub). Without Redis this boots the
// simulators directly, exactly as a single-instance deployment.
// Failures retry in the background so a transient DB hiccup at boot
// doesn't leave the site without live matches until the next deploy.
const bootCycles = () =>
  startAutomaticCycles().catch((error) => {
    console.error('[boot] match cycles failed:', error.message);
    setTimeout(bootCycles, 15000).unref?.();
  });

await initSimulationCluster({
  onGain: bootCycles,
  onLoss: () => stopAutomaticCycles(),
});
