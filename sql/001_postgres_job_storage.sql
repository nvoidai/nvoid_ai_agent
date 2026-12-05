-- Run this against PostgreSQL DATABASE career.
-- Preserves existing rows and expands the table for full descriptions and PostgreSQL-primary crawler lifecycle.
CREATE SCHEMA IF NOT EXISTS monalisa;

CREATE TABLE IF NOT EXISTS monalisa.agent_jobs (
    id VARCHAR(32) PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    company VARCHAR(255),
    location JSONB NOT NULL,
    remote BOOLEAN NOT NULL DEFAULT FALSE,
    work_mode TEXT,
    job_type TEXT,
    level TEXT,
    experience JSONB,
    notice_period_days INTEGER,
    salary JSONB,
    skills JSONB NOT NULL DEFAULT '[]'::jsonb,
    summary TEXT,
    posted_at TIMESTAMPTZ,
    first_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    valid_through TIMESTAMPTZ,
    source JSONB,
    url TEXT,
    apply_url TEXT,
    description TEXT NOT NULL DEFAULT '',
    quality SMALLINT NOT NULL DEFAULT 0,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    dedupe_key TEXT,
    content_hash TEXT,
    board_key TEXT,
    remote_countries JSONB NOT NULL DEFAULT '[]'::jsonb
);

ALTER TABLE monalisa.agent_jobs ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';
ALTER TABLE monalisa.agent_jobs ADD COLUMN IF NOT EXISTS quality SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE monalisa.agent_jobs ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
UPDATE monalisa.agent_jobs SET last_seen_at = COALESCE(first_seen, NOW()) WHERE last_seen_at IS NULL;
ALTER TABLE monalisa.agent_jobs ALTER COLUMN last_seen_at SET DEFAULT NOW();
ALTER TABLE monalisa.agent_jobs ALTER COLUMN last_seen_at SET NOT NULL;
ALTER TABLE monalisa.agent_jobs ADD COLUMN IF NOT EXISTS dedupe_key TEXT;
ALTER TABLE monalisa.agent_jobs ADD COLUMN IF NOT EXISTS content_hash TEXT;
ALTER TABLE monalisa.agent_jobs ADD COLUMN IF NOT EXISTS board_key TEXT;
ALTER TABLE monalisa.agent_jobs ADD COLUMN IF NOT EXISTS remote_countries JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE monalisa.agent_jobs ALTER COLUMN job_type TYPE TEXT USING job_type::text;
ALTER TABLE monalisa.agent_jobs ALTER COLUMN level TYPE TEXT USING level::text;

UPDATE monalisa.agent_jobs SET last_seen_at = COALESCE(first_seen, NOW());

