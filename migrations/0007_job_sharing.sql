-- Job ownership and sharing.
-- Statements are split on semicolons by the test harness, so keep semicolons out of comments.

CREATE TABLE users (
  sub text PRIMARY KEY,
  name text NOT NULL,
  photo_url text,
  last_login_at text NOT NULL
);

CREATE INDEX idx_users_name ON users (name COLLATE NOCASE);

-- Backfill the directory so existing owners have display names. Job creators first, then the
-- newest live session of each user wins over the name recorded on the job.
INSERT OR IGNORE INTO users (sub, name, photo_url, last_login_at)
SELECT created_by_sub, created_by_name, NULL, MAX(created_at)
FROM jobs
GROUP BY created_by_sub;

INSERT INTO users (sub, name, photo_url, last_login_at)
SELECT s.sub, s.name, s.photo_url, s.created_at
FROM sessions s
WHERE s.created_at = (SELECT MAX(s2.created_at) FROM sessions s2 WHERE s2.sub = s.sub)
ON CONFLICT (sub) DO UPDATE SET
  name = excluded.name,
  photo_url = excluded.photo_url,
  last_login_at = MAX(users.last_login_at, excluded.last_login_at);

ALTER TABLE jobs ADD COLUMN owner_sub text NOT NULL DEFAULT '';

UPDATE jobs SET owner_sub = created_by_sub;

ALTER TABLE jobs ADD COLUMN general_access text NOT NULL DEFAULT 'off' CHECK (general_access IN ('off', 'view', 'edit'));

-- Existing jobs stay open to every member so nobody loses access on rollout. The column default
-- stays off, so new jobs are private.
UPDATE jobs SET general_access = 'edit';

CREATE INDEX idx_jobs_owner ON jobs (owner_sub);

CREATE TABLE job_shares (
  job_id text NOT NULL REFERENCES jobs (id),
  user_sub text NOT NULL,
  level text NOT NULL CHECK (level IN ('viewer', 'editor')),
  created_at text NOT NULL,
  created_by_sub text NOT NULL,
  PRIMARY KEY (job_id, user_sub)
);

CREATE INDEX idx_job_shares_user ON job_shares (user_sub);
