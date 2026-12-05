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
ALTER TABLE monalisa.agent_jobs ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE monalisa.agent_jobs ADD COLUMN IF NOT EXISTS dedupe_key TEXT;
ALTER TABLE monalisa.agent_jobs ADD COLUMN IF NOT EXISTS content_hash TEXT;
ALTER TABLE monalisa.agent_jobs ADD COLUMN IF NOT EXISTS board_key TEXT;
ALTER TABLE monalisa.agent_jobs ADD COLUMN IF NOT EXISTS remote_countries JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE monalisa.agent_jobs ALTER COLUMN job_type TYPE TEXT USING job_type::text;
ALTER TABLE monalisa.agent_jobs ALTER COLUMN level TYPE TEXT USING level::text;

UPDATE monalisa.agent_jobs SET last_seen_at = COALESCE(last_seen_at, first_seen, NOW()) WHERE last_seen_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_agent_jobs_title_lower ON monalisa.agent_jobs (LOWER(title));
CREATE INDEX IF NOT EXISTS idx_agent_jobs_title_fts ON monalisa.agent_jobs USING GIN (to_tsvector('simple', COALESCE(title,'')));
CREATE INDEX IF NOT EXISTS idx_agent_jobs_company_lower ON monalisa.agent_jobs (LOWER(company));
CREATE INDEX IF NOT EXISTS idx_agent_jobs_country ON monalisa.agent_jobs ((location->>'country'));
CREATE INDEX IF NOT EXISTS idx_agent_jobs_city_lower ON monalisa.agent_jobs (LOWER(location->>'city'));
CREATE INDEX IF NOT EXISTS idx_agent_jobs_job_type ON monalisa.agent_jobs (job_type);
CREATE INDEX IF NOT EXISTS idx_agent_jobs_first_seen ON monalisa.agent_jobs (first_seen DESC);
CREATE INDEX IF NOT EXISTS idx_agent_jobs_sort ON monalisa.agent_jobs (COALESCE(posted_at, first_seen) DESC, first_seen DESC, id);
CREATE INDEX IF NOT EXISTS idx_agent_jobs_last_seen ON monalisa.agent_jobs (last_seen_at);
CREATE INDEX IF NOT EXISTS idx_agent_jobs_source_id ON monalisa.agent_jobs ((source->>'id'));
CREATE INDEX IF NOT EXISTS idx_agent_jobs_board_key ON monalisa.agent_jobs (board_key);
CREATE INDEX IF NOT EXISTS idx_agent_jobs_dedupe_key ON monalisa.agent_jobs (dedupe_key);
CREATE INDEX IF NOT EXISTS idx_agent_jobs_skills_gin ON monalisa.agent_jobs USING GIN (skills);
CREATE INDEX IF NOT EXISTS idx_agent_jobs_remote_countries_gin ON monalisa.agent_jobs USING GIN (remote_countries);
