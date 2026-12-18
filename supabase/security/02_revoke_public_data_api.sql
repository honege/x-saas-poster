-- ============================================================================
-- X-Driver (Project Ref: hjnbtmcpukysgzdpqedj)
-- 02_revoke_public_data_api.sql
--
-- Classification:
--   All 12 tables in public schema are accessed EXCLUSIVELY via Prisma
--   direct/pooler connection (postgres role). Zero client Data API usage.
--
-- Scope:
--   - ONLY revokes anon & authenticated privileges on the 12 public tables.
--   - DOES NOT touch autowp schema (21 tables).
--   - DOES NOT affect postgres or service_role access.
--
-- IMPORTANT: Do NOT run during Phase 2-A. Execute only after explicit Phase 2-B approval.
-- ============================================================================

BEGIN;

REVOKE SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
ON TABLE
  public."_prisma_migrations",
  public."Account",
  public."CommentStock",
  public."NormalPostStock",
  public."PostJob",
  public."PostLog",
  public."Session",
  public."TargetAccount",
  public."TargetTweetStock",
  public."User",
  public."VerificationToken",
  public."XAccount"
FROM anon, authenticated;

-- Prevent future Prisma migrations in public schema from auto-granting to anon/authenticated
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLES FROM anon, authenticated;

COMMIT;

-- Post-execution verification (expect 0 rows):
SELECT
  table_name,
  grantee,
  privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND grantee IN ('anon', 'authenticated')
  AND table_name IN (
    '_prisma_migrations', 'Account', 'CommentStock', 'NormalPostStock',
    'PostJob', 'PostLog', 'Session', 'TargetAccount',
    'TargetTweetStock', 'User', 'VerificationToken', 'XAccount'
  );
