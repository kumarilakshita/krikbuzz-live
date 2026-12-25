
import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { createServer } from 'http';

import { initDb, pool } from './db.js';
import { authRouter, seedAdmin } from './auth.js';
import {
  simulatorRouter,
  startAutomaticCycles,
} from './simulator.js';
import { predictionsRouter } from './predictions.js';
import { initializeRealtime } from './realtime.js';
import { chatRouter } from './chat.js';

const app = express();

app.use(cors());
app.use(express.json());

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.use('/api/auth', authRouter);
app.use('/api/matches', simulatorRouter);
app.use('/api/matches', predictionsRouter);
app.use('/api/matches', chatRouter);

const port = process.env.PORT || 3000;

await initDb();
await seedAdmin();

const { rows } = await pool.query(
  'SELECT id, name, status FROM matches'
);

console.log('matches:', rows);

const server = createServer(app);

initializeRealtime(server);

// Start the automatic 7-cycle cricket simulation.
await startAutomaticCycles();

server.on('error', (err) => {
  console.error('Server error:', err.message);
  process.exit(1);
});

server.listen(port, () => {
  console.log(`server on ${port}`);
});
