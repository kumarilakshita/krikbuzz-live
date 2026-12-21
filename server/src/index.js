import express from 'express';
import { initDb, pool } from './db.js';

const app = express();
app.use(express.json());

app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

const port = process.env.PORT || 3000;
await initDb();
const { rows } = await pool.query('SELECT id, name FROM matches');
console.log('matches:', rows);
app.listen(port, () => console.log(`server on ${port}`));