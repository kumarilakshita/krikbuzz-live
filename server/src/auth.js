import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { pool } from './db.js';

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) throw new Error('JWT_SECRET is not set');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function publicUser(u) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    favoriteTeam: u.favorite_team || null,
  };
}

function signToken(user) {
  return jwt.sign({ sub: user.id }, JWT_SECRET, { expiresIn: '7d' });
}

export const authRouter = Router();

authRouter.post('/signup', async (req, res) => {
  const { email, password, name } = req.body ?? {};
  if (typeof email !== 'string' || !EMAIL_RE.test(email))
    return res.status(400).json({ error: 'Valid email required' });
  if (typeof password !== 'string' || password.length < 8)
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  if (typeof name !== 'string' || !name.trim())
    return res.status(400).json({ error: 'Name required' });

  try {
    const hash = await bcrypt.hash(password, 10);
    // role is never taken from the request: new accounts are always 'fan'
    const { rows } = await pool.query(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ($1, $2, $3, 'fan')
       RETURNING id, email, name, role, favorite_team`,
      [email.trim().toLowerCase(), name.trim(), hash]
    );
    const user = rows[0];
    res.status(201).json({ token: signToken(user), user: publicUser(user) });
  } catch (err) {
    if (err.code === '23505')
      return res.status(409).json({ error: 'Email already registered' });
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

authRouter.post('/login', async (req, res) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== 'string' || typeof password !== 'string')
    return res.status(400).json({ error: 'Email and password required' });

  try {
    const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [
      email.trim().toLowerCase(),
    ]);
    const user = rows[0];
    // same message for unknown email and wrong password
    const ok = user && (await bcrypt.compare(password, user.password_hash));
    if (!ok) return res.status(401).json({ error: 'Invalid email or password' });
    res.json({ token: signToken(user), user: publicUser(user) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

export async function requireAuth(req, res, next) {
  const header = req.headers.authorization ?? '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token)
    return res.status(401).json({ error: 'Missing bearer token' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    // load the user so the role always comes from the database
    const { rows } = await pool.query(
      'SELECT id, email, name, role, favorite_team FROM users WHERE id = $1',
      [payload.sub]
    );
    if (!rows[0]) return res.status(401).json({ error: 'User no longer exists' });
    req.user = rows[0];
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function requireRole(role) {
  return (req, res, next) => {
    if (req.user?.role !== role)
      return res.status(403).json({ error: 'Forbidden' });
    next();
  };
}

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({
    user: { ...req.user, favoriteTeam: req.user.favorite_team || null },
  });
});

// Follow/unfollow a team — stored on the user so push notifications
// and the UI can personalize to it.
authRouter.put('/favorite', requireAuth, async (req, res) => {
  const team = req.body?.team;

  if (team !== null && (typeof team !== 'string' || !team.trim() || team.length > 60)) {
    return res.status(400).json({ error: 'Invalid team' });
  }

  try {
    const value = typeof team === 'string' && team.trim() ? team.trim() : null;
    const { rows } = await pool.query(
      'UPDATE users SET favorite_team = $2 WHERE id = $1 RETURNING id, email, name, role, favorite_team',
      [req.user.id, value]
    );
    res.json({ user: publicUser(rows[0]) });
  } catch (error) {
    console.error('Favorite team error:', error);
    res.status(500).json({ error: 'Could not update favorite team' });
  }
});

// Like requireAuth but never rejects — used for endpoints that work
// anonymously but personalize when a token is present (push subscribe).
export async function optionalAuth(req, res, next) {
  const header = req.headers.authorization ?? '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) return next();
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const { rows } = await pool.query(
      'SELECT id, email, name, role, favorite_team FROM users WHERE id = $1',
      [payload.sub]
    );
    if (rows[0]) req.user = rows[0];
  } catch {
    // invalid token → treat as anonymous
  }
  next();
}

export async function seedAdmin() {
  const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD) return;
  const hash = await bcrypt.hash(ADMIN_PASSWORD, 10);
  await pool.query(
    `INSERT INTO users (email, name, password_hash, role)
     VALUES ($1, 'Admin', $2, 'admin')
     ON CONFLICT (email) DO UPDATE SET role = 'admin', password_hash = $2`,
    [ADMIN_EMAIL.trim().toLowerCase(), hash]
  );
}