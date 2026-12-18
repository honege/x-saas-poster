# X-Driver PostgreSQL → MariaDB (Xserver) 最小移植チェックリスト

1. **Prisma Schema 切替**: `schema.mariadb.prisma`（`provider = "mysql"`, `VARCHAR(191)` 主キー・外部キー・UNIQUE、`DATETIME(3)`、`Json`、`ENUM`）で `prisma generate && prisma db push`（または新規MariaDB用マイグレーション作成）。
2. **`mode: 'insensitive'` の削除（4行のみ）**:
   - `src/app/api/accounts/[accountId]/stock/route.ts:54-55`
   - `src/lib/oauthService.ts:257, 273`
   - MariaDB の `utf8mb4_unicode_ci` は標準で大文字小文字を区別しないため削除のみで同等動作。
3. **Atomic Claim (`FOR UPDATE SKIP LOCKED`) の MariaDB 10.6+ 対応（3箇所）**:
   - `src/lib/queue/jobQueueService.ts:50-71`: PostgreSQL CTE `UPDATE ... RETURNING` を MariaDB トランザクション内 `SELECT id FROM PostJob WHERE status = 'PENDING' AND scheduledAt <= ? AND (nextRetryAt IS NULL OR nextRetryAt <= ?) AND attemptCount < maxAttempts ORDER BY scheduledAt ASC LIMIT ? FOR UPDATE SKIP LOCKED` → `UPDATE PostJob SET status='PROCESSING', lockedAt=?, workerId=?, attemptCount=attemptCount+1, updatedAt=? WHERE id IN (...)` → `SELECT * FROM PostJob WHERE id IN (...)` へ置換（既存の `catch` 内 Prisma `$transaction` + `updateMany(status: PENDING)` フォールバックもそのまま安全に動作）。
   - `src/lib/queue/scopedStockTestExecutor.ts:188-206` および `scopedQuoteTestExecutor.ts:188-206`: 同上。
4. **Raw SQL 行ロックの識別子・キャスト調整（2ファイル）**:
   - `src/lib/scopedStockApproval.ts:333-355`
   - `src/lib/testPostReservation.ts:52-76`
5. **型付きJSONからのデータ投入**:
   - `encrypted/xdriver_mariadb_ready_20261219_final.json.enc.json` を復号し、FK順（`User` → `Account`/`Session`/`VerificationToken` → `XAccount` → `CommentStock`/`NormalPostStock`/`TargetAccount`/`TargetTweetStock`/`PostJob`/`PostLog`）で投入、`idempotencyKey` と暗号化カラムSHA-256、件数（12テーブル）の一致を検証。
6. **Xserver分離配置**:
   - 専用アプリ `/home/<user>/apps/x-driver/`、専用MariaDB DB＋専用DBユーザー、専用Cron `/home/<user>/bin/xdriver-cron-runner.sh`（`flock`排他＋Bearer認証）、専用ログ `/home/<user>/logs/xdriver-*.log`。
