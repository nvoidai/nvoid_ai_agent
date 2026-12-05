-- Run this in PostgreSQL DATABASE career after Redis-to-PostgreSQL backfill and verification.
-- Builds search/order indexes before switching API reads to PostgreSQL.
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
