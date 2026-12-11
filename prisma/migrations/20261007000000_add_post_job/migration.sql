-- CreateEnum
CREATE TYPE "JobType" AS ENUM ('NORMAL_POST', 'NORMAL_REPLY', 'QUOTE_POST', 'BUZZ_REPLY', 'VIDEO_POST');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "PostJob" (
    "id" TEXT NOT NULL,
    "xAccountId" TEXT NOT NULL,
    "jobType" "JobType" NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'PENDING',
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "idempotencyKey" TEXT NOT NULL,
    "workerId" TEXT,
    "lockedAt" TIMESTAMP(3),
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "nextRetryAt" TIMESTAMP(3),
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "publishedTweetId" TEXT,
    "sourceStockId" TEXT,
    "parentJobId" TEXT,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PostJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PostJob_idempotencyKey_key" ON "PostJob"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PostJob_status_scheduledAt_idx" ON "PostJob"("status", "scheduledAt");

-- CreateIndex
CREATE INDEX "PostJob_status_lockedAt_idx" ON "PostJob"("status", "lockedAt");

-- CreateIndex
CREATE INDEX "PostJob_xAccountId_status_idx" ON "PostJob"("xAccountId", "status");

-- AddForeignKey
ALTER TABLE "PostJob" ADD CONSTRAINT "PostJob_xAccountId_fkey" FOREIGN KEY ("xAccountId") REFERENCES "XAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
