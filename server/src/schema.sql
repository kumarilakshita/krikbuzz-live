CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'live',
  last_seq INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE matches ADD COLUMN IF NOT EXISTS team1 TEXT;
ALTER TABLE matches ADD COLUMN IF NOT EXISTS team2 TEXT;

CREATE TABLE IF NOT EXISTS balls (
  match_id TEXT NOT NULL REFERENCES matches(id),
  seq INT NOT NULL,
  innings INT NOT NULL,
  over INT NOT NULL,
  ball_in_over INT NOT NULL,
  batter TEXT NOT NULL,
  bowler TEXT NOT NULL,
  runs_bat INT NOT NULL DEFAULT 0,
  extras INT NOT NULL DEFAULT 0,
  extra_type TEXT,
  is_legal BOOLEAN NOT NULL DEFAULT TRUE,
  wicket BOOLEAN NOT NULL DEFAULT FALSE,
  wicket_type TEXT,
  out_batter TEXT,
  fielder TEXT,
  commentary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, seq)
);

CREATE TABLE IF NOT EXISTS predictions (
  id SERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id),
  user_id INT NOT NULL REFERENCES users(id),
  innings INT NOT NULL,
  over INT NOT NULL,
  bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  points INT,
  scored_bucket TEXT,
  scored_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (match_id, user_id, innings, over)
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id SERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id),
  user_id INT NOT NULL REFERENCES users(id),
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_chat_match_time ON chat_messages (match_id, created_at DESC);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id SERIAL PRIMARY KEY,
  endpoint TEXT UNIQUE NOT NULL,
  keys JSONB NOT NULL,
  match_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Migrations for databases created before these columns existed.
ALTER TABLE balls ADD COLUMN IF NOT EXISTS out_batter TEXT;
ALTER TABLE balls ADD COLUMN IF NOT EXISTS fielder TEXT;
ALTER TABLE predictions ADD COLUMN IF NOT EXISTS scored_bucket TEXT;
ALTER TABLE matches ADD COLUMN IF NOT EXISTS report TEXT;
ALTER TABLE matches ADD COLUMN IF NOT EXISTS mom TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS favorite_team TEXT;
ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS user_id INT REFERENCES users(id);

-- Cross-instance boot lock for the match simulator. A table row, not a
-- session advisory lock: Neon's transaction pooler can move a session
-- across backends between statements, which leaks pg_advisory_lock
-- forever and hangs every later boot.
CREATE TABLE IF NOT EXISTS sim_boot_lock (
  key TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);