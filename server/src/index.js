import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { createServer } from 'http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { initDb } from './db.js';
import { authRouter, seedAdmin } from './auth.js';
import {
  simulatorRouter,
  startAutomaticCycles,
} from './simulator.js';
import { predictionsRouter } from './predictions.js';
import { initializeRealtime } from './realtime.js';
import { chatRouter } from './chat.js';
import { matchesRouter } from './matches.js';
import { pushConfig, saveSubscription } from './push.js';

const app = express();

app.use(cors());
app.use(express.json({ limit: '512kb' }));

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.use('/api/auth', authRouter);
app.use('/api/matches', matchesRouter);
app.use('/api/matches', predictionsRouter);
app.use('/api/matches', chatRouter);
app.use('/api/matches', simulatorRouter);

app.get('/api/push/config', (req, res) => {
  res.json(pushConfig());
});

app.post('/api/push/subscribe', async (req, res) => {
  try {
    const ok = await saveSubscription(req.body?.subscription, req.body?.matchId);
    if (!ok) {
      return res.status(400).json({ error: 'Invalid subscription' });
    }
    res.json({ ok: true });
  } catch (error) {
    console.error('Push subscribe error:', error);
    res.status(500).json({ error: 'Could not save subscription' });
  }
});

// Serve the static frontend (PWA).
const dir = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(dir, '..', '..', 'public');

app.use(express.static(publicDir));
app.get(/^(?!\/api\/).*/, (req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

const port = process.env.PORT || 3000;

await initDb();
await seedAdmin();

const server = createServer(app);

server.on('error', (err) => {
  console.error('Server error:', err.message);
  process.exit(1);
});

initializeRealtime(server);

// Start the automatic 7-cycle cricket simulation.
await startAutomaticCycles();

server.listen(port, () => {
  console.log(`server on ${port}`);
});
