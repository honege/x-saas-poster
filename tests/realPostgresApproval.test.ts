import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { PrismaClient } from '@prisma/client';
import {
  acquireTestPostReservation,
  updateTestPostReservationStatus,
} from '../src/lib/testPostReservation';

test('=== PHASE 5-2: Real Isolated PostgreSQL One-Time Approval & Advisory Lock Verification ===', async (t) => {
  const PG_URL = 'postgresql://postgres:password@localhost:5434/test_xdriver';
  const prisma = new PrismaClient({
    datasources: { db: { url: PG_URL } },
  });

  const testAccountId = 'acc-master-demo';
  const approvalToken = `appr_real_pg_${Date.now()}`;

  // テスト前のPostLogクリーンアップ（テストの完全独立性保証）
  await prisma.postLog.deleteMany({
    where: { xAccountId: testAccountId },
  });

  await t.test('1. [実PostgreSQL] 単一承認での正常な送信権取得と先行PROCESSING永続化', async () => {
    const res = await acquireTestPostReservation({
      prisma,
      xAccountId: testAccountId,
      idempotencyKey: `idemp-pg-001-${Date.now()}`,
      approvalToken,
      postType: 'TEST_NORMAL_POST',
    });

    assert.equal(res.acquired, true);
    if (res.acquired) {
      // DBに先行PROCESSINGレコードが作成されたことを直接SQLクエリで検証
      const client = new Client({ connectionString: PG_URL });
      await client.connect();
      const dbRow = await client.query(`
        SELECT id, "xAccountId", "postType", status, "replyPosted", "replyContent"
        FROM "PostLog"
        WHERE id = $1;
      `, [res.logId]);
      await client.end();

      const { computeTokenHash } = await import('../src/lib/testPostApproval');
      const expectedTokenHash = computeTokenHash(approvalToken);

      assert.equal(dbRow.rows.length, 1);
      assert.equal(dbRow.rows[0].status, 'PROCESSING');
      assert.equal(dbRow.rows[0].replyPosted, true);
      assert.ok(!dbRow.rows[0].replyContent.includes(approvalToken), '平文トークンはDBに保存されないこと');
      assert.ok(dbRow.rows[0].replyContent.includes(`approval:${expectedTokenHash}`), 'トークンハッシュがDBに保存されていること');

      // 完了ステータス更新
      await updateTestPostReservationStatus({
        prisma,
        logId: res.logId,
        status: 'SUCCESS',
        newPostId: 'tweet-real-123',
      });
    }
  });

  await t.test('2. [実PostgreSQL] 異なるidempotencyKeyでも同一approvalTokenの再利用をDBレベルで永久拒否', async () => {
    const res = await acquireTestPostReservation({
      prisma,
      xAccountId: testAccountId,
      idempotencyKey: `idemp-pg-brand-new-different-key`, // ★全く異なる一意キー
      approvalToken, // ★使用済みの同一承認
      postType: 'TEST_NORMAL_POST',
    });

    assert.equal(res.acquired, false);
    if (!res.acquired) {
      assert.equal(res.reason, 'APPROVAL_ALREADY_USED');
      assert.equal(res.existingStatus, 'SUCCESS');
      assert.equal(res.existingTweetId, 'tweet-real-123');
    }
  });

  await t.test('3. [実PostgreSQL] 2並行接続での実アドバイザリロック排他制御（同時リクエスト）', async () => {
    const concurrentToken = `appr_concurrent_pg_${Date.now()}`;

    // 2つの並行トランザクションを同時に発射
    const [resA, resB] = await Promise.all([
      acquireTestPostReservation({
        prisma,
        xAccountId: testAccountId,
        idempotencyKey: `concurrent-a-${Date.now()}`,
        approvalToken: concurrentToken,
        postType: 'TEST_NORMAL_POST',
      }),
      acquireTestPostReservation({
        prisma,
        xAccountId: testAccountId,
        idempotencyKey: `concurrent-b-${Date.now()}`,
        approvalToken: concurrentToken,
        postType: 'TEST_NORMAL_POST',
      }),
    ]);

    const results = [resA, resB];
    const acquiredCount = results.filter((r) => r.acquired === true).length;
    const rejectedCount = results.filter((r) => r.acquired === false).length;

    assert.equal(acquiredCount, 1, '実PostgreSQLアドバイザリロックにより送信権取得は厳格に1件のみ');
    assert.equal(rejectedCount, 1, 'もう一方のリクエストは拒否されること');
  });

  await t.test('4. [実PostgreSQL] サーバー再起動・セッション切断後の永続性検証', async () => {
    // Prismaクライアントを切断し再接続（サーバー再起動を模擬）
    await prisma.$disconnect();
    const restartedPrisma = new PrismaClient({
      datasources: { db: { url: PG_URL } },
    });

    // 再起動後の新規クライアントから使用済みapprovalTokenでリクエスト
    const res = await acquireTestPostReservation({
      prisma: restartedPrisma,
      xAccountId: testAccountId,
      idempotencyKey: `after-restart-${Date.now()}`,
      approvalToken,
      postType: 'TEST_NORMAL_POST',
    });

    assert.equal(res.acquired, false);
    if (!res.acquired) {
      assert.equal(res.reason, 'APPROVAL_ALREADY_USED');
    }

    await restartedPrisma.$disconnect();
  });

  await t.test('5. [実PostgreSQL] 新規承認トークン・新規一意キーであっても同一slotScopeの2回目実行を実DBレベルで物理的に永久遮断', async () => {
    const slotScope = `slot_real_pg_${Date.now()}`;
    const tokenA = `appr_token_a_${Date.now()}`;
    const tokenB = `appr_token_b_newly_issued_${Date.now()}`;

    // 1回目（tokenA, keyA, slotScope）: 取得成功
    const resA = await acquireTestPostReservation({
      prisma,
      xAccountId: testAccountId,
      idempotencyKey: `idemp-slot-a-${Date.now()}`,
      approvalToken: tokenA,
      slotScope,
      postType: 'TEST_NORMAL_POST',
    });

    assert.equal(resA.acquired, true);

    // 実DBのreplyContentが三重複合形式になっていることを直接SQLで検証
    const client = new Client({ connectionString: PG_URL });
    await client.connect();
    const dbRow = await client.query(`
      SELECT "replyContent", status
      FROM "PostLog"
      WHERE id = $1;
    `, [(resA as any).logId]);
    await client.end();

    assert.equal(dbRow.rows.length, 1);
    const content = dbRow.rows[0].replyContent;
    assert.ok(content.startsWith(`slot:${slotScope}:`), 'slotScopeプレフィックスで開始');
    assert.ok(content.includes('approval:'), 'ハッシュ化された承認情報を含む');
    assert.ok(content.includes('idempotency:'), '一意キー情報を含む');

    // 2回目（★新トークン tokenB, 新一意キー keyB, 同一 slotScope）: DBが物理的に拒否
    const resB = await acquireTestPostReservation({
      prisma,
      xAccountId: testAccountId,
      idempotencyKey: `idemp-slot-b-${Date.now()}`,
      approvalToken: tokenB,
      slotScope,
      postType: 'TEST_NORMAL_POST',
    });

    assert.equal(resB.acquired, false);
    if (!resB.acquired) {
      assert.equal(resB.reason, 'TEST_SLOT_ALREADY_USED');
    }
  });

  await t.test('6. [実PostgreSQL] PROCESSING または UNKNOWN の状態であっても同一slotScopeの再送を物理的に永久拒否', async () => {
    const slotScope = `slot_unknown_pg_${Date.now()}`;
    const token = `appr_token_unk_${Date.now()}`;

    // 1回目: 取得成功し、状態を UNKNOWN に更新（タイムアウト・ソケット切断事故のシミュレーション）
    const resA = await acquireTestPostReservation({
      prisma,
      xAccountId: testAccountId,
      idempotencyKey: `idemp-slot-unk-a-${Date.now()}`,
      approvalToken: token,
      slotScope,
      postType: 'TEST_NORMAL_POST',
    });

    assert.equal(resA.acquired, true);

    await updateTestPostReservationStatus({
      prisma,
      logId: (resA as any).logId,
      status: 'UNKNOWN',
      errorDetail: 'Socket closed / ETIMEDOUT during write',
    });

    // 2回目: UNKNOWNのまま再送信（別キー・別トークン・自動再送）を試行 -> DBが物理的に拒否
    const resB = await acquireTestPostReservation({
      prisma,
      xAccountId: testAccountId,
      idempotencyKey: `idemp-slot-unk-b-${Date.now()}`,
      approvalToken: `appr_token_unk_brand_new_${Date.now()}`,
      slotScope,
      postType: 'TEST_NORMAL_POST',
    });

    assert.equal(resB.acquired, false);
    if (!resB.acquired) {
      assert.equal(resB.reason, 'TEST_SLOT_ALREADY_USED');
      assert.equal(resB.existingStatus, 'UNKNOWN');
    }
  });
});
