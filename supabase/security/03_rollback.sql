-- ============================================================================
-- X-Driver (Project Ref: hjnbtmcpukysgzdpqedj)
-- 03_rollback.sql
-- Purpose: Roll back 02_revoke_public_data_api.sql if unexpected impact occurs.
-- Scope:   ONLY the 12 public tables. Does NOT touch autowp schema.
-- ============================================================================

BEGIN;

GRANT SELECT, INSERT, UPDATE, DELETE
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
TO anon, authenticated;

COMMIT;
