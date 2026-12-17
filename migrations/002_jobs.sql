-- Background jobs. A job is written in the same transaction as the change that causes it,
-- so a notification is never lost or sent for a change that was rolled back.
CREATE TABLE jobs (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  run_after TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX jobs_ready_idx ON jobs (status, run_after);

-- Each job delivers at most one message per channel. A retry finds the existing row and skips it.
ALTER TABLE notifications ADD COLUMN job_id INTEGER REFERENCES jobs(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX notifications_job_channel_idx ON notifications (job_id, channel);
