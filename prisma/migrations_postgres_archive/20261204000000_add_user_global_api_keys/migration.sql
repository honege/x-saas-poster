-- Phase 8-33: Add user-scoped global external API key columns (AES-256-GCM encrypted)
-- Additive-only migration; explicitly targets "public"."User" to avoid session search_path ambiguity.
ALTER TABLE "public"."User" ADD COLUMN IF NOT EXISTS "globalTwitterApisApiKey" TEXT;
ALTER TABLE "public"."User" ADD COLUMN IF NOT EXISTS "globalTwitterApiIoApiKey" TEXT;
