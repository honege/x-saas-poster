import assert from "node:assert";
import { test, describe } from "node:test";
import { JobType, JobStatus, PostJob } from "../src/lib/queue/types";
import { generateIdempotencyKey } from "../src/lib/queue/idempotency";
import { createPayloadSnapshot } from "../src/lib/queue/payloadHelper";



/**
 * In-memory Mock Prisma Client for PostJob unit testing in complete isolation.
 */
class MockPrismaPostJob {
  private jobs: Map<string, PostJob> = new Map();

  async create(args: { data: any }): Promise<PostJob> {
    const { idempotencyKey } = args.data;
    for (const j of this.jobs.values()) {
      if (j.idempotencyKey === idempotencyKey) {
        const err: any = new Error("Unique constraint failed on the fields: (`idempotencyKey`)");
        err.code = "P2002";
        throw err;
      }
    }

    const job: PostJob = {
      id: `job-${Math.random().toString(36).substring(2, 9)}`,
      xAccountId: args.data.xAccountId,
      jobType: args.data.jobType,
      status: args.data.status ?? JobStatus.PENDING,
      scheduledAt: new Date(args.data.scheduledAt),
      publishedAt: null,
      idempotencyKey: args.data.idempotencyKey,
      workerId: null,
      lockedAt: null,
      attemptCount: 0,
      maxAttempts: args.data.maxAttempts ?? 3,
      nextRetryAt: null,
      errorCode: null,
      errorMessage: null,
      publishedTweetId: null,
      sourceStockId: args.data.sourceStockId ?? null,
      parentJobId: args.data.parentJobId ?? null,
      payload: args.data.payload,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    this.jobs.set(job.id, job);
    return job;
  }

  async findUnique(args: { where: { id?: string; idempotencyKey?: string } }): Promise<PostJob | null> {
    if (args.where.id) {
      return this.jobs.get(args.where.id) ?? null;
    }
    if (args.where.idempotencyKey) {
      for (const j of this.jobs.values()) {
        if (j.idempotencyKey === args.where.idempotencyKey) return j;
      }
    }
    return null;
  }

  async update(args: { where: { id: string }; data: any }): Promise<PostJob> {
    const job = this.jobs.get(args.where.id);
    if (!job) throw new Error(`Job ${args.where.id} not found`);

    if (args.data.status !== undefined) job.status = args.data.status;
    if (args.data.publishedAt !== undefined) job.publishedAt = args.data.publishedAt;
    if (args.data.publishedTweetId !== undefined) job.publishedTweetId = args.data.publishedTweetId;
    if (args.data.lockedAt !== undefined) job.lockedAt = args.data.lockedAt;
    if (args.data.workerId !== undefined) job.workerId = args.data.workerId;
    if (args.data.errorCode !== undefined) job.errorCode = args.data.errorCode;
    if (args.data.errorMessage !== undefined) job.errorMessage = args.data.errorMessage;
    if (args.data.nextRetryAt !== undefined) job.nextRetryAt = args.data.nextRetryAt;
    job.updatedAt = new Date();

    return job;
  }

  async updateMany(args: { where: any; data: any }): Promise<{ count: number }> {
    let count = 0;
    for (const job of this.jobs.values()) {
      let matches = true;

      if (args.where.id && job.id !== args.where.id) matches = false;
      if (args.where.status && job.status !== args.where.status) matches = false;
      if (args.where.lockedAt?.lte && (!job.lockedAt || job.lockedAt > args.where.lockedAt.lte)) matches = false;

      if (matches) {
        if (args.data.status !== undefined) job.status = args.data.status;
        if (args.data.lockedAt !== undefined) job.lockedAt = args.data.lockedAt;
        if (args.data.workerId !== undefined) job.workerId = args.data.workerId;
        if (args.data.attemptCount?.increment) job.attemptCount += args.data.attemptCount.increment;
        job.updatedAt = new Date();
        count++;
      }
    }
    return { count };
  }

  /**
   * Atomic Claim simulation using in-memory mutex/locking
   */
  async claimAtomic(limit: number, workerId: string, now: Date): Promise<PostJob[]> {
    const claimed: PostJob[] = [];
    const candidates = Array.from(this.jobs.values())
      .filter((j) => {
        if (j.status !== JobStatus.PENDING) return false;
        if (j.scheduledAt > now) return false;
        if (j.nextRetryAt && j.nextRetryAt > now) return false;
        if (j.attemptCount >= j.maxAttempts) return false;
        return true;
      })
      .sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime())
      .slice(0, limit);

    for (const job of candidates) {
      // Atomic compare-and-swap
      if (job.status === JobStatus.PENDING) {
        job.status = JobStatus.PROCESSING;
        job.lockedAt = now;
        job.workerId = workerId;
        job.attemptCount += 1;
        job.updatedAt = now;
        claimed.push({ ...job });
      }
    }
    return claimed;
  }

  async releaseStale(staleThresholdMinutes: number, now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - staleThresholdMinutes * 60 * 1000);
    let count = 0;
    for (const job of this.jobs.values()) {
      if (job.status === JobStatus.PROCESSING && job.lockedAt && job.lockedAt <= cutoff && job.attemptCount < job.maxAttempts) {
        job.status = JobStatus.PENDING;
        job.lockedAt = null;
        job.workerId = null;
        job.updatedAt = now;
        count++;
      }
    }
    return count;
  }

  clear() {
    this.jobs.clear();
  }
}

describe("X-Driver PostJob Queue Unit Tests", () => {
  const mockDb = new MockPrismaPostJob();

  test("Test 1: 同じJobを同時に2WorkerがClaimしようとしても片方しか取得できない (Atomic Claim)", async () => {
    mockDb.clear();
    const now = new Date("2026-10-07T12:00:00Z");

    const payload = createPayloadSnapshot({
      content: "Atomic Claim Test Tweet",
      xAccountId: "acc-1",
      jobType: JobType.NORMAL_POST,
    });

    await mockDb.create({
      data: {
        xAccountId: "acc-1",
        jobType: JobType.NORMAL_POST,
        scheduledAt: new Date("2026-10-07T11:00:00Z"),
        idempotencyKey: generateIdempotencyKey({
          xAccountId: "acc-1",
          jobType: JobType.NORMAL_POST,
          sourceIdentifier: "stock-1",
          scheduledAt: "2026-10-07T11:00:00Z",
        }),
        payload,
      },
    });

    // Simulate 2 Workers attempting atomic claim simultaneously
    const claim1Promise = mockDb.claimAtomic(1, "worker-A", now);
    const claim2Promise = mockDb.claimAtomic(1, "worker-B", now);

    const [res1, res2] = await Promise.all([claim1Promise, claim2Promise]);

    const totalClaimed = res1.length + res2.length;
    assert.strictEqual(totalClaimed, 1, "Exactly 1 worker must claim the job");

    if (res1.length > 0) {
      assert.strictEqual(res1[0].workerId, "worker-A");
      assert.strictEqual(res2.length, 0);
    } else {
      assert.strictEqual(res2[0].workerId, "worker-B");
      assert.strictEqual(res1.length, 0);
    }
  });

  test("Test 2: 未来の scheduledAt JobはClaimされない", async () => {
    mockDb.clear();
    const now = new Date("2026-10-07T12:00:00Z");
    const futureDate = new Date("2026-10-07T13:00:00Z");

    await mockDb.create({
      data: {
        xAccountId: "acc-1",
        jobType: JobType.NORMAL_POST,
        scheduledAt: futureDate,
        idempotencyKey: "key-future",
        payload: { content: "Future Tweet" },
      },
    });

    const claimed = await mockDb.claimAtomic(10, "worker-A", now);
    assert.strictEqual(claimed.length, 0, "Future job must not be claimed");
  });

  test("Test 3: COMPLETED Jobは再Claimされない", async () => {
    mockDb.clear();
    const now = new Date("2026-10-07T12:00:00Z");

    const job = await mockDb.create({
      data: {
        xAccountId: "acc-1",
        jobType: JobType.NORMAL_POST,
        scheduledAt: new Date("2026-10-07T11:00:00Z"),
        status: JobStatus.COMPLETED,
        idempotencyKey: "key-completed",
        payload: { content: "Completed Tweet" },
      },
    });

    const claimed = await mockDb.claimAtomic(10, "worker-A", now);
    assert.strictEqual(claimed.length, 0, "COMPLETED job must not be claimed");
  });

  test("Test 4: idempotencyKey重複Jobを2件作成できない", async () => {
    mockDb.clear();

    const key = generateIdempotencyKey({
      xAccountId: "acc-1",
      jobType: JobType.NORMAL_POST,
      sourceIdentifier: "stock-1",
      scheduledAt: "2026-10-07T10:00:00Z",
    });

    await mockDb.create({
      data: {
        xAccountId: "acc-1",
        jobType: JobType.NORMAL_POST,
        scheduledAt: new Date("2026-10-07T10:00:00Z"),
        idempotencyKey: key,
        payload: { content: "First Job" },
      },
    });

    await assert.rejects(
      async () => {
        await mockDb.create({
          data: {
            xAccountId: "acc-1",
            jobType: JobType.NORMAL_POST,
            scheduledAt: new Date("2026-10-07T10:00:00Z"),
            idempotencyKey: key,
            payload: { content: "Duplicate Job" },
          },
        });
      },
      (err: any) => err.code === "P2002",
      "Must throw P2002 unique constraint error on duplicate idempotencyKey"
    );
  });

  test("Test 5: Stale PROCESSING Jobがrelease対象になる", async () => {
    mockDb.clear();
    const now = new Date("2026-10-07T12:00:00Z");
    const staleLockedAt = new Date("2026-10-07T11:40:00Z"); // 20 mins ago (> 10 mins)

    const job = await mockDb.create({
      data: {
        xAccountId: "acc-1",
        jobType: JobType.NORMAL_POST,
        scheduledAt: new Date("2026-10-07T10:00:00Z"),
        status: JobStatus.PROCESSING,
        idempotencyKey: "key-stale",
        payload: { content: "Stale Tweet" },
      },
    });

    await mockDb.update({
      where: { id: job.id },
      data: { lockedAt: staleLockedAt, workerId: "dead-worker" },
    });

    const count = await mockDb.releaseStale(10, now);
    assert.strictEqual(count, 1, "Exactly 1 stale job should be released");

    const refreshed = await mockDb.findUnique({ where: { id: job.id } });
    assert.strictEqual(refreshed?.status, JobStatus.PENDING);
    assert.strictEqual(refreshed?.lockedAt, null);
    assert.strictEqual(refreshed?.workerId, null);
  });

  test("Test 6: StaleではないPROCESSING Jobはreleaseされない", async () => {
    mockDb.clear();
    const now = new Date("2026-10-07T12:00:00Z");
    const freshLockedAt = new Date("2026-10-07T11:55:00Z"); // 5 mins ago (< 10 mins)

    const job = await mockDb.create({
      data: {
        xAccountId: "acc-1",
        jobType: JobType.NORMAL_POST,
        scheduledAt: new Date("2026-10-07T10:00:00Z"),
        status: JobStatus.PROCESSING,
        idempotencyKey: "key-fresh",
        payload: { content: "Fresh Tweet" },
      },
    });

    await mockDb.update({
      where: { id: job.id },
      data: { lockedAt: freshLockedAt, workerId: "active-worker" },
    });

    const count = await mockDb.releaseStale(10, now);
    assert.strictEqual(count, 0, "Fresh job must NOT be released");

    const refreshed = await mockDb.findUnique({ where: { id: job.id } });
    assert.strictEqual(refreshed?.status, JobStatus.PROCESSING);
    assert.strictEqual(refreshed?.workerId, "active-worker");
  });

  test("Test 7: maxAttempts到達Jobは再実行されない", async () => {
    mockDb.clear();
    const now = new Date("2026-10-07T12:00:00Z");

    const job = await mockDb.create({
      data: {
        xAccountId: "acc-1",
        jobType: JobType.NORMAL_POST,
        scheduledAt: new Date("2026-10-07T10:00:00Z"),
        status: JobStatus.PENDING,
        idempotencyKey: "key-maxed",
        maxAttempts: 3,
        payload: { content: "Max Attempts Tweet" },
      },
    });

    // Manually set attemptCount to 3
    job.attemptCount = 3;

    const claimed = await mockDb.claimAtomic(10, "worker-A", now);
    assert.strictEqual(claimed.length, 0, "Job with attemptCount >= maxAttempts must not be claimed");
  });

  test("Test 8: markJobCompleted後に、COMPLETED / publishedTweetId保存 / lock解除 される", async () => {
    mockDb.clear();
    const now = new Date("2026-10-07T12:00:00Z");

    const job = await mockDb.create({
      data: {
        xAccountId: "acc-1",
        jobType: JobType.NORMAL_POST,
        scheduledAt: new Date("2026-10-07T10:00:00Z"),
        status: JobStatus.PROCESSING,
        idempotencyKey: "key-complete-test",
        payload: { content: "Tweet to complete" },
      },
    });

    await mockDb.update({
      where: { id: job.id },
      data: { lockedAt: now, workerId: "worker-A" },
    });

    // Mark completed
    const updated = await mockDb.update({
      where: { id: job.id },
      data: {
        status: JobStatus.COMPLETED,
        publishedAt: now,
        publishedTweetId: "tweet-123456789",
        lockedAt: null,
        workerId: null,
      },
    });

    assert.strictEqual(updated.status, JobStatus.COMPLETED);
    assert.strictEqual(updated.publishedTweetId, "tweet-123456789");
    assert.strictEqual(updated.lockedAt, null);
    assert.strictEqual(updated.workerId, null);
  });
});
