<?php
declare(strict_types=1);

/**
 * Stocks (paginated + groupBy counts + CSV bulk), Normal Posts, Queue, Logs,
 * Timeline (Phase 3 N+1 batched), Comments, and Targets Handler.
 */
final class XDriverContentHandler
{
    private const KNOWN_MOCK_POST_LOG_IDS = [
        'd7b46dc9-cf90-49bb-b59d-ded3fd985ea0',
        '962f93ed-b34a-4ee2-937f-b7aa5ba65992',
    ];

    /**
     * GET/POST/PUT/PATCH/DELETE /api/accounts/{id}/stock
     */
    public static function stock(PDO $pdo, array $user, string $accountId, string $method): void
    {
        $userId = (string)$user['id'];
        XDriverSecurity::requireOwnedAccount($pdo, $accountId, $userId);

        if ($method === 'GET') {
            $filter = (string)($_GET['filter'] ?? 'pending');
            $query = trim((string)($_GET['q'] ?? $_GET['search'] ?? ''));
            $page = max(1, (int)($_GET['page'] ?? 1));
            $pageSize = (int)($_GET['pageSize'] ?? 5);
            if (!in_array($pageSize, [5, 10, 20, 50], true)) {
                $pageSize = 5;
            }
            $offset = ($page - 1) * $pageSize;

            $where = ['`xAccountId` = ?'];
            $params = [$accountId];
            if ($filter === 'pending') {
                $where[] = '`isPosted` = 0';
            } elseif ($filter === 'posted') {
                $where[] = '`isPosted` = 1';
            }
            if ($query !== '') {
                $where[] = '(`content` LIKE ? OR `replyContent` LIKE ?)';
                $like = '%' . $query . '%';
                $params[] = $like;
                $params[] = $like;
            }

            $whereSql = implode(' AND ', $where);
            $orderSql = $filter === 'pending'
                ? '`createdAt` ASC, `id` ASC'
                : '`createdAt` DESC, `id` DESC';

            // Query 1: Paginated slice (zero full-table fetch)
            $stmt = $pdo->prepare(
                "SELECT `id`, `xAccountId`, `content`, `mediaUrls`, `replyContent`, `replyMediaUrls`, `isPosted`, `createdAt`
                 FROM `NormalPostStock` WHERE {$whereSql} ORDER BY {$orderSql} LIMIT {$pageSize} OFFSET {$offset}"
            );
            $stmt->execute($params);
            $rows = array_map(static fn($r) => [
                'id' => (string)$r['id'],
                'xAccountId' => (string)$r['xAccountId'],
                'content' => (string)$r['content'],
                'mediaUrls' => $r['mediaUrls'] ?? null,
                'replyContent' => $r['replyContent'] ?? null,
                'replyMediaUrls' => $r['replyMediaUrls'] ?? null,
                'isPosted' => (bool)$r['isPosted'],
                'createdAt' => XDriverHttp::toIsoUtc((string)$r['createdAt']),
            ], $stmt->fetchAll());

            // Query 2: Single GROUP BY count (Phase 8-27 optimization)
            $cntStmt = $pdo->prepare(
                'SELECT `isPosted`, COUNT(*) AS cnt FROM `NormalPostStock` WHERE `xAccountId` = ? GROUP BY `isPosted`'
            );
            $cntStmt->execute([$accountId]);
            $pendingCount = 0;
            $postedCount = 0;
            foreach ($cntStmt->fetchAll() as $g) {
                if ((int)$g['isPosted'] === 0) {
                    $pendingCount = (int)$g['cnt'];
                } else {
                    $postedCount = (int)$g['cnt'];
                }
            }
            $totalCount = $pendingCount + $postedCount;

            if ($query !== '') {
                $fStmt = $pdo->prepare("SELECT COUNT(*) FROM `NormalPostStock` WHERE {$whereSql}");
                $fStmt->execute($params);
                $filteredCount = (int)$fStmt->fetchColumn();
            } else {
                $filteredCount = $filter === 'pending'
                    ? $pendingCount
                    : ($filter === 'posted' ? $postedCount : $totalCount);
            }

            $totalPages = max(1, (int)ceil($filteredCount / $pageSize));

            XDriverHttp::json([
                'success' => true,
                'stocks' => $rows,
                'items' => $rows,
                'page' => $page,
                'pageSize' => $pageSize,
                'totalCount' => $filteredCount,
                'pendingCount' => $pendingCount,
                'postedCount' => $postedCount,
                'filteredCount' => $filteredCount,
                'totalPages' => $totalPages,
                'counts' => [
                    'total' => $totalCount,
                    'pending' => $pendingCount,
                    'posted' => $postedCount,
                ],
            ]);
        }

        if ($method === 'POST') {
            $body = XDriverHttp::readJsonBody();
            $itemsToInsert = [];

            // Support bulk CSV rows (`items` / `stocks` array) OR single post (`content`)
            $bulkList = $body['items'] ?? $body['stocks'] ?? null;
            if (is_array($bulkList)) {
                foreach ($bulkList as $item) {
                    if (!is_array($item)) {
                        continue;
                    }
                    $content = trim((string)($item['content'] ?? ''));
                    if ($content === '') {
                        continue;
                    }
                    $itemsToInsert[] = [
                        'content' => $content,
                        'mediaUrls' => self::normalizeMediaCsv($item['mediaUrls'] ?? null),
                        'replyContent' => self::nullIfEmpty($item['replyContent'] ?? null),
                        'replyMediaUrls' => self::normalizeMediaCsv($item['replyMediaUrls'] ?? null),
                    ];
                }
            } elseif (isset($body['content'])) {
                $content = trim((string)$body['content']);
                if ($content !== '') {
                    $itemsToInsert[] = [
                        'content' => $content,
                        'mediaUrls' => self::normalizeMediaCsv($body['mediaUrls'] ?? null),
                        'replyContent' => self::nullIfEmpty($body['replyContent'] ?? null),
                        'replyMediaUrls' => self::normalizeMediaCsv($body['replyMediaUrls'] ?? null),
                    ];
                }
            }

            if (empty($itemsToInsert)) {
                XDriverHttp::json(['error' => '登録する投稿内容が空です。'], 400);
            }

            $now = XDriverHttp::nowUtcDb();
            $ins = $pdo->prepare(
                'INSERT INTO `NormalPostStock` (`id`, `xAccountId`, `content`, `mediaUrls`, `replyContent`, `replyMediaUrls`, `isPosted`, `createdAt`)
                 VALUES (?, ?, ?, ?, ?, ?, 0, ?)'
            );
            $created = [];
            $pdo->beginTransaction();
            try {
                foreach ($itemsToInsert as $item) {
                    $id = XDriverHttp::uuidv4();
                    $ins->execute([
                        $id,
                        $accountId,
                        $item['content'],
                        $item['mediaUrls'],
                        $item['replyContent'],
                        $item['replyMediaUrls'],
                        $now,
                    ]);
                    $created[] = [
                        'id' => $id,
                        'xAccountId' => $accountId,
                        'content' => $item['content'],
                        'mediaUrls' => $item['mediaUrls'],
                        'replyContent' => $item['replyContent'],
                        'replyMediaUrls' => $item['replyMediaUrls'],
                        'isPosted' => false,
                        'createdAt' => XDriverHttp::toIsoUtc($now),
                    ];
                }
                $pdo->commit();
            } catch (Throwable $e) {
                $pdo->rollBack();
                throw $e;
            }

            XDriverHttp::json([
                'success' => true,
                'count' => count($created),
                'insertedCount' => count($created),
                'stock' => $created[0],
                'stocks' => $created,
            ], 201);
        }

        if ($method === 'PUT' || $method === 'PATCH') {
            $body = XDriverHttp::readJsonBody();
            $stockId = trim((string)($body['id'] ?? $body['stockId'] ?? $_GET['stockId'] ?? ''));
            if ($stockId === '') {
                XDriverHttp::json(['error' => 'ストックIDが必要です。'], 400);
            }

            $sets = [];
            $vals = [];
            if (array_key_exists('content', $body)) {
                $c = trim((string)$body['content']);
                if ($c === '') {
                    XDriverHttp::json(['error' => '本文は空にできません。'], 400);
                }
                $sets[] = '`content` = ?';
                $vals[] = $c;
            }
            if (array_key_exists('mediaUrls', $body)) {
                $sets[] = '`mediaUrls` = ?';
                $vals[] = self::normalizeMediaCsv($body['mediaUrls']);
            }
            if (array_key_exists('replyContent', $body)) {
                $sets[] = '`replyContent` = ?';
                $vals[] = self::nullIfEmpty($body['replyContent']);
            }
            if (array_key_exists('replyMediaUrls', $body)) {
                $sets[] = '`replyMediaUrls` = ?';
                $vals[] = self::normalizeMediaCsv($body['replyMediaUrls']);
            }
            if (array_key_exists('isPosted', $body)) {
                $sets[] = '`isPosted` = ?';
                $vals[] = $body['isPosted'] ? 1 : 0;
            }

            if (empty($sets)) {
                XDriverHttp::json(['error' => '更新項目がありません。'], 400);
            }

            $vals[] = $stockId;
            $vals[] = $accountId;
            $upd = $pdo->prepare('UPDATE `NormalPostStock` SET ' . implode(', ', $sets) . ' WHERE `id` = ? AND `xAccountId` = ?');
            $upd->execute($vals);
            if ($upd->rowCount() === 0) {
                $chk = $pdo->prepare('SELECT `id` FROM `NormalPostStock` WHERE `id` = ? AND `xAccountId` = ?');
                $chk->execute([$stockId, $accountId]);
                if (!$chk->fetch()) {
                    XDriverHttp::json(['error' => 'Stock not found'], 404);
                }
            }

            $sel = $pdo->prepare('SELECT * FROM `NormalPostStock` WHERE `id` = ? AND `xAccountId` = ?');
            $sel->execute([$stockId, $accountId]);
            $row = $sel->fetch();
            XDriverHttp::json([
                'success' => true,
                'stock' => [
                    'id' => (string)$row['id'],
                    'xAccountId' => (string)$row['xAccountId'],
                    'content' => (string)$row['content'],
                    'mediaUrls' => $row['mediaUrls'] ?? null,
                    'replyContent' => $row['replyContent'] ?? null,
                    'replyMediaUrls' => $row['replyMediaUrls'] ?? null,
                    'isPosted' => (bool)$row['isPosted'],
                    'createdAt' => XDriverHttp::toIsoUtc((string)$row['createdAt']),
                ],
            ]);
        }

        if ($method === 'DELETE') {
            $body = XDriverHttp::readJsonBody();
            $stockId = trim((string)($_GET['stockId'] ?? $_GET['id'] ?? $body['id'] ?? $body['stockId'] ?? ''));
            if ($stockId === '') {
                XDriverHttp::json(['error' => 'stockId required'], 400);
            }
            $del = $pdo->prepare('DELETE FROM `NormalPostStock` WHERE `id` = ? AND `xAccountId` = ?');
            $del->execute([$stockId, $accountId]);
            XDriverHttp::json(['success' => true, 'deleted' => $del->rowCount()]);
        }

        XDriverHttp::json(['error' => 'Method not allowed'], 405);
    }

    /**
     * GET/POST/DELETE /api/accounts/{id}/stock/clear
     * - GET: Read-only preview of deletable unposted stock count, PENDING jobs to cancel,
     *        PROCESSING-protected stock count, and posted stock count.
     * - POST/DELETE: Inside a single transaction with FOR UPDATE row locks:
     *   1. Cancels (deletes) unstarted PENDING PostJobs referencing unposted stocks so the
     *      slot's unique idempotencyKey is cleanly freed for newly imported CSV stocks.
     *   2. Deletes all unposted (`isPosted = 0`) stocks for this owned account NOT referenced
     *      by any PROCESSING PostJob.
     *   Never deletes PROCESSING stocks/jobs, COMPLETED/FAILED history, PostLog, posted stocks,
     *   other accounts/users, schedules, or R2 media files.
     */
    public static function stockClear(PDO $pdo, array $user, string $accountId, string $method = 'DELETE'): void
    {
        XDriverSecurity::requireOwnedAccount($pdo, $accountId, (string)$user['id']);

        $countSummary = static function (PDO $db, string $accId, bool $forUpdate = false): array {
            if ($forUpdate) {
                $lk = $db->prepare('SELECT `id` FROM `NormalPostStock` WHERE `xAccountId` = ? AND `isPosted` = 0 FOR UPDATE');
                $lk->execute([$accId]);
                $lk->fetchAll();

                $jlk = $db->prepare(
                    "SELECT `id` FROM `PostJob`
                     WHERE `xAccountId` = ? AND `status` IN ('PENDING', 'PROCESSING') AND `sourceStockId` IS NOT NULL FOR UPDATE"
                );
                $jlk->execute([$accId]);
                $jlk->fetchAll();
            }

            $gStmt = $db->prepare(
                'SELECT `isPosted`, COUNT(*) AS cnt FROM `NormalPostStock` WHERE `xAccountId` = ? GROUP BY `isPosted`'
            );
            $gStmt->execute([$accId]);
            $pendingCount = 0;
            $postedCount = 0;
            foreach ($gStmt->fetchAll() as $row) {
                if ((int)$row['isPosted'] === 0) {
                    $pendingCount = (int)$row['cnt'];
                } else {
                    $postedCount = (int)$row['cnt'];
                }
            }

            // Stocks protected because a PROCESSING job currently holds them
            $procStmt = $db->prepare(
                "SELECT COUNT(*) FROM `NormalPostStock` s
                 WHERE s.`xAccountId` = ?
                   AND s.`isPosted` = 0
                   AND EXISTS (
                     SELECT 1 FROM `PostJob` j
                     WHERE j.`xAccountId` = s.`xAccountId`
                       AND j.`sourceStockId` = s.`id`
                       AND j.`status` = 'PROCESSING'
                   )"
            );
            $procStmt->execute([$accId]);
            $excludedProcessingCount = (int)$procStmt->fetchColumn();

            // PENDING jobs referencing deletable unposted stocks (will be cancelled atomically)
            $cancelJobStmt = $db->prepare(
                "SELECT COUNT(*) FROM `PostJob` j
                 WHERE j.`xAccountId` = ?
                   AND j.`status` = 'PENDING'
                   AND j.`sourceStockId` IS NOT NULL
                   AND EXISTS (
                     SELECT 1 FROM `NormalPostStock` s
                     WHERE s.`id` = j.`sourceStockId`
                       AND s.`xAccountId` = j.`xAccountId`
                       AND s.`isPosted` = 0
                   )
                   AND NOT EXISTS (
                     SELECT 1 FROM (
                       SELECT DISTINCT `sourceStockId`
                       FROM `PostJob`
                       WHERE `xAccountId` = ?
                         AND `status` = 'PROCESSING'
                         AND `sourceStockId` IS NOT NULL
                     ) AS proc_refs
                     WHERE proc_refs.`sourceStockId` = j.`sourceStockId`
                   )"
            );
            $cancelJobStmt->execute([$accId, $accId]);
            $pendingJobsToCancelCount = (int)$cancelJobStmt->fetchColumn();

            $deletableCount = max(0, $pendingCount - $excludedProcessingCount);

            return [
                'deletableCount' => $deletableCount,
                'pendingJobsToCancelCount' => $pendingJobsToCancelCount,
                'excludedActiveJobCount' => $excludedProcessingCount,
                'excludedProcessingCount' => $excludedProcessingCount,
                'excludedPostedCount' => $postedCount,
                'excludedCount' => $excludedProcessingCount + $postedCount,
                'pendingCount' => $pendingCount,
                'postedCount' => $postedCount,
                'totalCount' => $pendingCount + $postedCount,
            ];
        };

        if ($method === 'GET') {
            $summary = $countSummary($pdo, $accountId, false);
            XDriverHttp::json([
                'success' => true,
                ...$summary,
            ]);
        }

        $body = XDriverHttp::readJsonBody();
        $hasExpected = array_key_exists('expectedDeletableCount', $body) && is_numeric($body['expectedDeletableCount']);
        $expectedCount = $hasExpected ? (int)$body['expectedDeletableCount'] : null;
        $hasExpectedCancel = array_key_exists('expectedPendingJobsToCancelCount', $body) && is_numeric($body['expectedPendingJobsToCancelCount']);
        $expectedCancelCount = $hasExpectedCancel ? (int)$body['expectedPendingJobsToCancelCount'] : null;

        $pdo->beginTransaction();
        try {
            $before = $countSummary($pdo, $accountId, true);

            if (
                ($expectedCount !== null && $before['deletableCount'] !== $expectedCount) ||
                ($expectedCancelCount !== null && $before['pendingJobsToCancelCount'] !== $expectedCancelCount)
            ) {
                $pdo->rollBack();
                XDriverHttp::json([
                    'success' => false,
                    'error' => 'CONFIRMATION_COUNT_MISMATCH',
                    'message' => "削除対象件数または予約取り消し件数が変化しました（現在：削除対象 {$before['deletableCount']}件／取り消し予約 {$before['pendingJobsToCancelCount']}件）。もう一度確認してください。",
                    ...$before,
                ], 409);
            }

            if ($before['deletableCount'] === 0) {
                $pdo->commit();
                XDriverHttp::json([
                    'success' => true,
                    'deletedCount' => 0,
                    'cancelledPendingJobsCount' => 0,
                    'excludedCount' => $before['excludedCount'],
                    'excludedActiveJobCount' => $before['excludedActiveJobCount'],
                    'excludedProcessingCount' => $before['excludedProcessingCount'],
                    'excludedPostedCount' => $before['excludedPostedCount'],
                    'pendingCount' => $before['pendingCount'],
                    'postedCount' => $before['postedCount'],
                    'totalCount' => $before['totalCount'],
                    'counts' => [
                        'pending' => $before['pendingCount'],
                        'posted' => $before['postedCount'],
                        'total' => $before['totalCount'],
                    ],
                ]);
            }

            // 1. Cancel (delete) unstarted PENDING PostJobs referencing deletable unposted stocks
            //    so unique idempotencyKey slots are immediately reusable for newly imported CSV stocks.
            $delJobs = $pdo->prepare(
                "DELETE FROM `PostJob`
                 WHERE `xAccountId` = ?
                   AND `status` = 'PENDING'
                   AND `sourceStockId` IS NOT NULL
                   AND `sourceStockId` IN (
                     SELECT `id` FROM `NormalPostStock`
                     WHERE `xAccountId` = ? AND `isPosted` = 0
                   )
                   AND `sourceStockId` NOT IN (
                     SELECT `sourceStockId` FROM (
                       SELECT DISTINCT `sourceStockId`
                       FROM `PostJob`
                       WHERE `xAccountId` = ?
                         AND `status` = 'PROCESSING'
                         AND `sourceStockId` IS NOT NULL
                     ) AS proc_refs
                   )"
            );
            $delJobs->execute([$accountId, $accountId, $accountId]);
            $cancelledPendingJobsCount = $delJobs->rowCount();

            // 2. Single set-based DELETE of unposted stocks NOT referenced by any PROCESSING PostJob
            $delStocks = $pdo->prepare(
                "DELETE FROM `NormalPostStock`
                 WHERE `xAccountId` = ?
                   AND `isPosted` = 0
                   AND `id` NOT IN (
                     SELECT `sourceStockId` FROM (
                       SELECT DISTINCT `sourceStockId`
                       FROM `PostJob`
                       WHERE `xAccountId` = ?
                         AND `status` = 'PROCESSING'
                         AND `sourceStockId` IS NOT NULL
                     ) AS proc_refs
                   )"
            );
            $delStocks->execute([$accountId, $accountId]);
            $deletedCount = $delStocks->rowCount();

            $after = $countSummary($pdo, $accountId, false);
            $pdo->commit();

            XDriverHttp::json([
                'success' => true,
                'deletedCount' => $deletedCount,
                'cancelledPendingJobsCount' => $cancelledPendingJobsCount,
                'excludedCount' => $after['excludedCount'],
                'excludedActiveJobCount' => $after['excludedActiveJobCount'],
                'excludedProcessingCount' => $after['excludedProcessingCount'],
                'excludedPostedCount' => $after['excludedPostedCount'],
                'pendingCount' => $after['pendingCount'],
                'postedCount' => $after['postedCount'],
                'totalCount' => $after['totalCount'],
                'counts' => [
                    'pending' => $after['pendingCount'],
                    'posted' => $after['postedCount'],
                    'total' => $after['totalCount'],
                ],
            ]);
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            error_log('[STOCK_CLEAR_ERROR] ' . $e->getMessage());
            XDriverHttp::json([
                'success' => false,
                'error' => 'DELETE_FAILED',
                'message' => '未投稿ストックの削除または予約取り消しに失敗しました。データは変更されていません。',
            ], 500);
        }
    }

    public static function normalPosts(PDO $pdo, array $user, string $accountId, string $method): void
    {
        XDriverSecurity::requireOwnedAccount($pdo, $accountId, (string)$user['id']);
        if ($method === 'GET') {
            $stmt = $pdo->prepare(
                'SELECT `id`, `xAccountId`, `content`, `mediaUrls`, `replyContent`, `replyMediaUrls`, `isPosted`, `createdAt`
                 FROM `NormalPostStock` WHERE `xAccountId` = ? ORDER BY `createdAt` DESC LIMIT 200'
            );
            $stmt->execute([$accountId]);
            $rows = array_map(static fn($r) => [
                'id' => (string)$r['id'],
                'xAccountId' => (string)$r['xAccountId'],
                'content' => (string)$r['content'],
                'mediaUrls' => $r['mediaUrls'] ?? null,
                'replyContent' => $r['replyContent'] ?? null,
                'replyMediaUrls' => $r['replyMediaUrls'] ?? null,
                'isPosted' => (bool)$r['isPosted'],
                'createdAt' => XDriverHttp::toIsoUtc((string)$r['createdAt']),
            ], $stmt->fetchAll());
            XDriverHttp::json($rows);
        }
        if ($method === 'DELETE') {
            $postId = trim((string)($_GET['postId'] ?? ''));
            if ($postId === '') {
                XDriverHttp::json(['error' => 'postId required'], 400);
            }
            $pdo->prepare('DELETE FROM `NormalPostStock` WHERE `id` = ? AND `xAccountId` = ?')
                ->execute([$postId, $accountId]);
            XDriverHttp::json(['success' => true]);
        }
        self::stock($pdo, $user, $accountId, $method);
    }

    /**
     * GET/POST/DELETE /api/accounts/{id}/queue
     */
    public static function queue(PDO $pdo, array $user, string $accountId, string $method): void
    {
        $userId = (string)$user['id'];
        XDriverSecurity::requireOwnedAccount($pdo, $accountId, $userId);

        if ($method === 'GET') {
            $stmt = $pdo->prepare(
                'SELECT * FROM `PostJob` WHERE `xAccountId` = ? ORDER BY `scheduledAt` DESC LIMIT 100'
            );
            $stmt->execute([$accountId]);
            $jobs = array_map(static fn($j) => [
                'id' => (string)$j['id'],
                'xAccountId' => (string)$j['xAccountId'],
                'jobType' => (string)$j['jobType'],
                'status' => (string)$j['status'],
                'scheduledAt' => XDriverHttp::toIsoUtc((string)$j['scheduledAt']),
                'publishedAt' => XDriverHttp::toIsoUtc($j['publishedAt'] ?? null),
                'payload' => isset($j['payload']) && is_string($j['payload'])
                    ? (json_decode($j['payload'], true) ?? $j['payload'])
                    : ($j['payload'] ?? null),
                'idempotencyKey' => (string)$j['idempotencyKey'],
                'publishedTweetId' => $j['publishedTweetId'] ?? null,
                'errorCode' => $j['errorCode'] ?? null,
                'errorMessage' => $j['errorMessage'] ?? null,
                'attemptCount' => (int)($j['attemptCount'] ?? 0),
                'maxAttempts' => (int)($j['maxAttempts'] ?? 3),
                'createdAt' => XDriverHttp::toIsoUtc((string)$j['createdAt']),
                'updatedAt' => XDriverHttp::toIsoUtc((string)$j['updatedAt']),
            ], $stmt->fetchAll());
            XDriverHttp::json(['success' => true, 'jobs' => $jobs]);
        }

        if ($method === 'POST') {
            if (!XDriverDb::isXDispatchEnabled()) {
                XDriverHttp::json([
                    'success' => false,
                    'paused' => true,
                    'error' => '全体送信停止中（X_API_DISPATCH_ENABLED=false）のため新規予約Job生成は停止しています。',
                ], 403);
            }
            $res = XDriverNodeCliBridge::invoke('sync-schedule', [
                'userId' => $userId,
                'accountId' => $accountId,
            ]);
            XDriverHttp::json($res['body'], $res['status']);
        }

        if ($method === 'DELETE') {
            $jobId = trim((string)($_GET['jobId'] ?? ''));
            if ($jobId === '') {
                XDriverHttp::json(['error' => 'jobId required'], 400);
            }
            // Only PENDING jobs may be cancelled (never delete COMPLETED/FAILED history or running PROCESSING jobs!)
            $del = $pdo->prepare(
                "DELETE FROM `PostJob` WHERE `id` = ? AND `xAccountId` = ? AND `status` = 'PENDING'"
            );
            $del->execute([$jobId, $accountId]);
            XDriverHttp::json(['success' => true, 'deleted' => $del->rowCount()]);
        }

        XDriverHttp::json(['error' => 'Method not allowed'], 405);
    }

    /**
     * GET /api/accounts/{id}/logs
     */
    public static function logs(PDO $pdo, array $user, string $accountId): void
    {
        XDriverSecurity::requireOwnedAccount($pdo, $accountId, (string)$user['id']);
        $limit = min(100, max(1, (int)($_GET['limit'] ?? 50)));
        $stmt = $pdo->prepare(
            "SELECT * FROM `PostLog` WHERE `xAccountId` = ? ORDER BY `createdAt` DESC LIMIT {$limit}"
        );
        $stmt->execute([$accountId]);
        $logs = array_map(static fn($l) => [
            'id' => (string)$l['id'],
            'xAccountId' => (string)$l['xAccountId'],
            'postType' => (string)$l['postType'],
            'targetHandle' => $l['targetHandle'] ?? null,
            'originalPostId' => $l['originalPostId'] ?? null,
            'newPostId' => $l['newPostId'] ?? null,
            'status' => (string)$l['status'],
            'apiProvider' => $l['apiProvider'] ?? 'OFFICIAL',
            'apiCostUsd' => isset($l['apiCostUsd']) ? (float)$l['apiCostUsd'] : null,
            'replyContent' => $l['replyContent'] ?? null,
            'replyMediaUrls' => $l['replyMediaUrls'] ?? null,
            'replyPosted' => (bool)($l['replyPosted'] ?? false),
            'createdAt' => XDriverHttp::toIsoUtc((string)$l['createdAt']),
        ], $stmt->fetchAll());
        XDriverHttp::json(['success' => true, 'logs' => $logs]);
    }

    /**
     * GET /api/accounts/{id}/timeline — Phase 3 N+1-free batched enrichment + Phase 8-44 metrics.
     */
    public static function timeline(PDO $pdo, array $user, string $accountId): void
    {
        $acc = XDriverSecurity::requireOwnedAccount($pdo, $accountId, (string)$user['id']);
        $page = max(1, (int)($_GET['page'] ?? 1));
        $limit = min(50, max(1, (int)($_GET['limit'] ?? 10)));
        $offset = ($page - 1) * $limit;

        $njStmt = $pdo->prepare(
            "SELECT `id`, `scheduledAt`, `jobType` FROM `PostJob`
             WHERE `xAccountId` = ? AND `status` = 'PENDING' ORDER BY `scheduledAt` ASC LIMIT 1"
        );
        $njStmt->execute([$accountId]);
        $nextJob = $njStmt->fetch();

        $mockPh = implode(',', array_fill(0, count(self::KNOWN_MOCK_POST_LOG_IDS), '?'));
        $whereSql = "`xAccountId` = ? AND `status` = 'SUCCESS' AND `newPostId` IS NOT NULL AND `newPostId` NOT LIKE 'mock_%' AND `id` NOT IN ({$mockPh})";
        $baseParams = array_merge([$accountId], self::KNOWN_MOCK_POST_LOG_IDS);

        $cntStmt = $pdo->prepare("SELECT COUNT(*) FROM `PostLog` WHERE {$whereSql}");
        $cntStmt->execute($baseParams);
        $totalCount = (int)$cntStmt->fetchColumn();

        $logStmt = $pdo->prepare(
            "SELECT * FROM `PostLog` WHERE {$whereSql} ORDER BY `createdAt` DESC LIMIT {$limit} OFFSET {$offset}"
        );
        $logStmt->execute($baseParams);
        $logs = $logStmt->fetchAll();

        $numericIds = [];
        foreach ($logs as $l) {
            $pid = trim((string)($l['newPostId'] ?? ''));
            if (preg_match('/^\d+$/', $pid)) {
                $numericIds[] = $pid;
            }
        }

        // Batch fetch matching PostJobs (1 query, zero N+1)
        $jobByTweet = [];
        if (!empty($numericIds)) {
            $jPh = implode(',', array_fill(0, count($numericIds), '?'));
            $jStmt = $pdo->prepare(
                "SELECT `id`, `publishedTweetId`, `payload`, `jobType`
                 FROM `PostJob` WHERE `xAccountId` = ? AND `publishedTweetId` IN ({$jPh})"
            );
            $jStmt->execute(array_merge([$accountId], $numericIds));
            foreach ($jStmt->fetchAll() as $j) {
                $jobByTweet[(string)$j['publishedTweetId']] = $j;
            }
        }

        $cleanHandle = ltrim((string)$acc['handle'], '@');
        $items = [];
        foreach ($logs as $l) {
            $pid = trim((string)($l['newPostId'] ?? ''));
            if (!preg_match('/^\d+$/', $pid)) {
                continue;
            }
            $job = $jobByTweet[$pid] ?? null;
            $snap = ($job && !empty($job['payload']))
                ? json_decode((string)$job['payload'], true)
                : null;
            $text = is_array($snap)
                ? (string)($snap['text'] ?? $snap['content'] ?? $snap['commentText'] ?? '')
                : '';
            $mediaUrls = [];
            if (is_array($snap) && !empty($snap['mediaUrls'])) {
                $mediaUrls = is_array($snap['mediaUrls'])
                    ? $snap['mediaUrls']
                    : array_values(array_filter(array_map('trim', explode(',', (string)$snap['mediaUrls']))));
            }
            $items[] = [
                'id' => (string)$l['id'],
                'postId' => $pid,
                'postUrl' => "https://x.com/{$cleanHandle}/status/{$pid}",
                'postType' => (string)$l['postType'],
                'status' => (string)$l['status'],
                'content' => $text,
                'mediaUrls' => $mediaUrls,
                'replyContent' => $l['replyContent'] ?? null,
                'replyPosted' => (bool)($l['replyPosted'] ?? false),
                'createdAt' => XDriverHttp::toIsoUtc((string)$l['createdAt']),
                'metrics' => [
                    'available' => false,
                    'impressions' => null,
                    'likes' => null,
                    'retweets' => null,
                    'replies' => null,
                ],
            ];
        }

        XDriverHttp::json([
            'success' => true,
            'account' => [
                'id' => (string)$acc['id'],
                'handle' => (string)$acc['handle'],
                'normalPostEnabled' => (bool)$acc['normalPostEnabled'],
            ],
            'nextJob' => $nextJob ? [
                'id' => (string)$nextJob['id'],
                'scheduledAt' => XDriverHttp::toIsoUtc((string)$nextJob['scheduledAt']),
                'jobType' => (string)$nextJob['jobType'],
            ] : null,
            'posts' => $items,
            'items' => $items,
            'pagination' => [
                'page' => $page,
                'limit' => $limit,
                'totalCount' => $totalCount,
                'totalPages' => max(1, (int)ceil($totalCount / $limit)),
            ],
        ]);
    }

    /**
     * GET/POST/DELETE /api/accounts/{id}/comments[/{commentId}]
     */
    public static function comments(PDO $pdo, array $user, string $accountId, string $method, ?string $commentId = null): void
    {
        XDriverSecurity::requireOwnedAccount($pdo, $accountId, (string)$user['id']);
        if ($method === 'GET') {
            $stmt = $pdo->prepare('SELECT * FROM `CommentStock` WHERE `xAccountId` = ? ORDER BY `createdAt` DESC');
            $stmt->execute([$accountId]);
            XDriverHttp::json($stmt->fetchAll());
        }
        if ($method === 'POST') {
            $body = XDriverHttp::readJsonBody();
            $content = trim((string)($body['content'] ?? ''));
            if ($content === '') {
                XDriverHttp::json(['error' => 'コメント内容が必要です。'], 400);
            }
            $id = XDriverHttp::uuidv4();
            $now = XDriverHttp::nowUtcDb();
            $pdo->prepare('INSERT INTO `CommentStock` (`id`, `xAccountId`, `content`, `createdAt`) VALUES (?, ?, ?, ?)')
                ->execute([$id, $accountId, $content, $now]);
            XDriverHttp::json(['id' => $id, 'xAccountId' => $accountId, 'content' => $content, 'createdAt' => XDriverHttp::toIsoUtc($now)], 201);
        }
        if ($method === 'DELETE' && $commentId !== null) {
            $pdo->prepare('DELETE FROM `CommentStock` WHERE `id` = ? AND `xAccountId` = ?')
                ->execute([$commentId, $accountId]);
            XDriverHttp::json(['success' => true]);
        }
        XDriverHttp::json(['error' => 'Method not allowed'], 405);
    }

    /**
     * GET/POST/PATCH/DELETE /api/accounts/{id}/targets[/{targetId}]
     */
    public static function targets(PDO $pdo, array $user, string $accountId, string $method, ?string $targetId = null): void
    {
        XDriverSecurity::requireOwnedAccount($pdo, $accountId, (string)$user['id']);
        if ($method === 'GET') {
            $stmt = $pdo->prepare('SELECT * FROM `TargetAccount` WHERE `xAccountId` = ? ORDER BY `createdAt` DESC');
            $stmt->execute([$accountId]);
            $rows = array_map(static fn($r) => [
                'id' => (string)$r['id'],
                'xAccountId' => (string)$r['xAccountId'],
                'handle' => (string)$r['handle'],
                'xUserId' => $r['xUserId'] ?? null,
                'isActive' => (bool)$r['isActive'],
                'createdAt' => XDriverHttp::toIsoUtc((string)$r['createdAt']),
            ], $stmt->fetchAll());
            XDriverHttp::json($rows);
        }
        if ($method === 'POST') {
            $body = XDriverHttp::readJsonBody();
            $rawHandle = trim((string)($body['handle'] ?? ''));
            if ($rawHandle === '') {
                XDriverHttp::json(['error' => 'ターゲットハンドルが必要です。'], 400);
            }
            $handle = str_starts_with($rawHandle, '@') ? $rawHandle : '@' . $rawHandle;
            $id = XDriverHttp::uuidv4();
            $now = XDriverHttp::nowUtcDb();
            $minLikes = max(0, (int)($body['minLikesFilter'] ?? 0));
            $pdo->prepare('INSERT INTO `TargetAccount` (`id`, `xAccountId`, `handle`, `minLikesFilter`, `isActive`, `createdAt`, `updatedAt`) VALUES (?, ?, ?, ?, 1, ?, ?)')
                ->execute([$id, $accountId, $handle, $minLikes, $now, $now]);
            XDriverHttp::json(['id' => $id, 'xAccountId' => $accountId, 'handle' => $handle, 'minLikesFilter' => $minLikes, 'isActive' => true, 'createdAt' => XDriverHttp::toIsoUtc($now), 'updatedAt' => XDriverHttp::toIsoUtc($now)], 201);
        }
        if ($method === 'PATCH' && $targetId !== null) {
            $body = XDriverHttp::readJsonBody();
            if (array_key_exists('isActive', $body)) {
                $pdo->prepare('UPDATE `TargetAccount` SET `isActive` = ? WHERE `id` = ? AND `xAccountId` = ?')
                    ->execute([$body['isActive'] ? 1 : 0, $targetId, $accountId]);
            }
            XDriverHttp::json(['success' => true]);
        }
        if ($method === 'DELETE' && $targetId !== null) {
            $pdo->prepare('DELETE FROM `TargetAccount` WHERE `id` = ? AND `xAccountId` = ?')
                ->execute([$targetId, $accountId]);
            XDriverHttp::json(['success' => true]);
        }
        XDriverHttp::json(['error' => 'Method not allowed'], 405);
    }

    public static function targetTweetStocks(PDO $pdo, array $user, string $accountId): void
    {
        XDriverSecurity::requireOwnedAccount($pdo, $accountId, (string)$user['id']);
        $stmt = $pdo->prepare('SELECT * FROM `TargetTweetStock` WHERE `xAccountId` = ? ORDER BY `createdAt` DESC LIMIT 50');
        $stmt->execute([$accountId]);
        XDriverHttp::json($stmt->fetchAll());
    }

    private static function nullIfEmpty(mixed $v): ?string
    {
        $s = trim((string)($v ?? ''));
        return $s === '' ? null : $s;
    }

    private static function normalizeMediaCsv(mixed $v): ?string
    {
        if (is_array($v)) {
            $clean = array_values(array_filter(array_map(static fn($x) => trim((string)$x), $v)));
            return empty($clean) ? null : implode(',', $clean);
        }
        $s = trim((string)($v ?? ''));
        return $s === '' ? null : $s;
    }
}
