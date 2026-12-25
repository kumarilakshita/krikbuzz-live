import pg from 'pg';
import dns from 'node:dns';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';

// Prefer IPv4: some home ISPs have flaky IPv6 routes to cloud hosts.
dns.setDefaultResultOrder('ipv4first');

const { Pool } = pg;

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 10000,
  connectionTimeoutMillis: 30000, // allow time for a suspended Neon compute to wake
  keepAlive: true,
});

// Without this handler, an error on an idle connection can crash the process.
pool.on('error', (err) => {
  console.error('Unexpected idle client error:', err.message);
});

// Checked-out clients need their own error listener too (Neon drops
// idle connections). Attach once per physical client — 'connect' fires
// only when the pool creates a new client, so listeners don't pile up
// on reused connections.
pool.on('connect', (client) => {
  client.on('error', (err) => {
    console.error('DB client error:', err.message);
  });
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function initDb() {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const sql = fs.readFileSync(path.join(dir, 'schema.sql'), 'utf8');

  // Retry on startup: the database may still be waking up.
  const attempts = 6;
  for (let i = 1; i <= attempts; i++) {
    try {
      await pool.query(sql);
      await pool.query(
        `INSERT INTO matches (id, name, status) VALUES ('demo', 'Demo Match', 'live')
         ON CONFLICT (id) DO NOTHING`
      );
      return;
    } catch (err) {
      console.error(`DB init attempt ${i}/${attempts} failed: ${err.message}`);
      if (i === attempts) throw err;
      await sleep(2000 * i);
    }
  }
}