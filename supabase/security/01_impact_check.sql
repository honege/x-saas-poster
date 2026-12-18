-- ============================================================================
-- X-Driver (Project Ref: hjnbtmcpukysgzdpqedj)
-- 01_impact_check.sql  [READ-ONLY]
-- Purpose: Inspect current RLS status and anon/authenticated grants on
--          public schema's 12 tables and verify autowp schema is untouched.
-- ============================================================================

-- 1. Check RLS state on public schema's 12 tables
SELECT
  schemaname,
  tablename,
  rowsecurity AS rls_enabled
FROM pg_tables
WHERE schemaname = 'public'
  AND tablename IN (
    '_prisma_migrations',
    'Account',
    'CommentStock',
    'NormalPostStock',
    'PostJob',
    'PostLog',
    'Session',
    'TargetAccount',
    'TargetTweetStock',
    'User',
    'VerificationToken',
    'XAccount'
  )
ORDER BY tablename;

-- 2. Check current privileges granted to anon / authenticated on public schema's 12 tables
SELECT
  table_schema,
  table_name,
  grantee,
  string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privileges
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND grantee IN ('anon', 'authenticated')
  AND table_name IN (
    '_prisma_migrations',
    'Account',
    'CommentStock',
    'NormalPostStock',
    'PostJob',
    'PostLog',
    'Session',
    'TargetAccount',
    'TargetTweetStock',
    'User',
    'VerificationToken',
    'XAccount'
  )
GROUP BY table_schema, table_name, grantee
ORDER BY table_name, grantee;

-- 3. Confirm Prisma connection role (postgres / service_role) retains full ownership/privileges
SELECT
  table_schema,
  table_name,
  grantee,
  string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privileges
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND grantee IN ('postgres', 'service_role')
  AND table_name IN ('User', 'XAccount', 'PostJob', 'PostLog')
GROUP BY table_schema, table_name, grantee
ORDER BY table_name, grantee;

-- 4. Confirm autowp schema remains completely isolated (NO anon/authenticated grants)
SELECT
  table_schema,
  COUNT(DISTINCT table_name) AS table_count_with_client_grants
FROM information_schema.role_table_grants
WHERE table_schema = 'autowp'
  AND grantee IN ('anon', 'authenticated')
GROUP BY table_schema;
