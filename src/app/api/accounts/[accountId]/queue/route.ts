import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { JobStatus } from "@prisma/client";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ accountId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { accountId } = await params;
    const userId = (session.user as any).id;

    // Verify tenant ownership
    const account = await prisma.xAccount.findFirst({
      where: { id: accountId, userId },
    });
    if (!account) {
      return NextResponse.json({ error: "Account not found or access denied" }, { status: 404 });
    }

    const url = new URL(req.url);
    const statusFilter = url.searchParams.get("status");

    const whereClause: any = { xAccountId: accountId };
    if (statusFilter && statusFilter !== "ALL") {
      if (statusFilter === "MANUAL_VERIFICATION_REQUIRED") {
        whereClause.errorCode = "MANUAL_VERIFICATION_REQUIRED";
      } else if (Object.values(JobStatus).includes(statusFilter as JobStatus)) {
        whereClause.status = statusFilter as JobStatus;
      }
    }

    const jobs = await (prisma.postJob as any).findMany({
      where: whereClause,
      orderBy: { scheduledAt: "desc" },
      take: 50,
    });

    // Counts summary
    const allJobs = await (prisma.postJob as any).findMany({
      where: { xAccountId: accountId },
      select: { status: true, errorCode: true },
    });

    const counts = {
      all: allJobs.length,
      pending: allJobs.filter((j: any) => j.status === JobStatus.PENDING).length,
      processing: allJobs.filter((j: any) => j.status === JobStatus.PROCESSING).length,
      completed: allJobs.filter((j: any) => j.status === JobStatus.COMPLETED).length,
      failed: allJobs.filter((j: any) => j.status === JobStatus.FAILED).length,
      manualVerification: allJobs.filter((j: any) => j.errorCode === "MANUAL_VERIFICATION_REQUIRED").length,
    };

    return NextResponse.json({ jobs, counts });
  } catch (err: any) {
    console.error("[Queue API GET Error]", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ accountId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { accountId } = await params;
    const userId = (session.user as any).id;

    const account = await prisma.xAccount.findFirst({
      where: { id: accountId, userId },
    });
    if (!account) {
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }

    const body = await req.json();
    const { action, jobId, verifiedNotPosted, tweetId } = body;

    const job = await (prisma.postJob as any).findFirst({
      where: { id: jobId, xAccountId: accountId },
    });

    if (!job) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    if (action === "retry") {
      // Safety check: if job requires manual verification, strictly require verifiedNotPosted confirmation!
      if (job.errorCode === "MANUAL_VERIFICATION_REQUIRED" && !verifiedNotPosted) {
        return NextResponse.json(
          {
            error:
              "二重投稿防止ガード: このジョブは通信切断により存否が不明です。Xのタイムラインを確認し、『未投稿を確認した』のチェックを入れない限り再送できません。",
          },
          { status: 400 }
        );
      }

      await (prisma.postJob as any).update({
        where: { id: jobId },
        data: {
          status: JobStatus.PENDING,
          errorCode: null,
          errorMessage: verifiedNotPosted
            ? "手動確認（未投稿確定）後に再キューイング"
            : "ユーザーによる手動再試行",
          scheduledAt: new Date(),
          nextRetryAt: null,
          attemptCount: 0,
          lockedAt: null,
          workerId: null,
        },
      });

      return NextResponse.json({ success: true, message: "ジョブを再キューイングしました。" });
    }

    if (action === "mark_completed") {
      // User confirmed the tweet WAS actually posted on X
      await (prisma.postJob as any).update({
        where: { id: jobId },
        data: {
          status: JobStatus.COMPLETED,
          errorCode: null,
          errorMessage: "ユーザーによる手動完了確認",
          publishedTweetId: tweetId || "MANUALLY_CONFIRMED",
          publishedAt: new Date(),
          lockedAt: null,
          workerId: null,
        },
      });

      return NextResponse.json({
        success: true,
        message: "ジョブを投稿済み（COMPLETED）として確定しました。",
      });
    }

    if (action === "cancel") {
      await (prisma.postJob as any).update({
        where: { id: jobId },
        data: {
          status: JobStatus.SKIPPED,
          errorMessage: "ユーザーによる手動取消",
          lockedAt: null,
          workerId: null,
        },
      });

      return NextResponse.json({ success: true, message: "ジョブを取り消しました。" });
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (err: any) {
    console.error("[Queue API POST Error]", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
