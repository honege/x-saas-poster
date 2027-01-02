<?php
declare(strict_types=1);

/**
 * Accounts, Overview, Summary, Schedule, Reply Settings, Global Settings & Bulk Apply Handler.
 * Zero N+1 queries; strict ownership enforcement; AES-256-GCM encryption via XDriverCrypto.
 */
final class XDriverAccountsHandler
{
    private const KNOWN_MOCK_POST_LOG_IDS = [
        'd7b46dc9-cf90-49bb-b59d-ded3fd985ea0',
        '962f93ed-b34a-4ee2-937f-b7aa5ba65992',
    ];

    public static function listAccounts(PDO $pdo, array $user): void
    {
        $stmt = $pdo->prepare('SELECT * FROM `XAccount` WHERE `userId` = ? ORDER BY `createdAt` ASC');
        $stmt->execute([(string)$user['id']]);
        $rows = $stmt->fetchAll();
        $out = array_map(static fn($r) => XDriverHttp::sanitizeAccount($r, $user), $rows);
        XDriverHttp::json($out);
    }

    public static function createAccount(PDO $pdo, array $user): void
    {
        $body = XDriverHttp::readJsonBody();
        $userId = (string)$user['id'];
        $tier = (string)($user['subscriptionTier'] ?? 'FREE');
        $limits = ['FREE' => 3, 'TRIAL' => 1, 'LITE' => 3, 'STANDARD' => 10, 'PREMIUM' => 20, 'MASTER' => 30];
        $maxAccounts = $limits[$tier] ?? 3;
        $isOwner = strtolower((string)($user['email'] ?? '')) === 'cjp490114@gmail.com';

        $cntStmt = $pdo->prepare('SELECT COUNT(*) FROM `XAccount` WHERE `userId` = ?');
        $cntStmt->execute([$userId]);
        $currentCount = (int)$cntStmt->fetchColumn();
        if (!$isOwner && $currentCount >= $maxAccounts) {
            XDriverHttp::json(['error' => "現在のプラン({$tier})のアカウント登録上限({$maxAccounts}件)に達しています。"], 403);
        }

        $rawHandle = trim((string)($body['handle'] ?? ''));
        if ($rawHandle === '') {
            XDriverHttp::json(['error' => 'Xハンドル（@username）が必要です。'], 400);
        }
        $handle = str_starts_with($rawHandle, '@') ? $rawHandle : '@' . $rawHandle;

        $id = XDriverHttp::uuidv4();
        $now = XDriverHttp::nowUtcDb();

        $enc = static function (mixed $v): ?string {
            $s = trim((string)($v ?? ''));
            return $s === '' ? null : XDriverCrypto::encrypt($s);
        };

        $rawDisplayName = trim((string)($body['displayName'] ?? ''));
        if (mb_strlen($rawDisplayName) > 100) {
            $rawDisplayName = mb_substr($rawDisplayName, 0, 100);
        }
        $displayName = $rawDisplayName !== '' ? $rawDisplayName : null;

        $ins = $pdo->prepare(
            'INSERT INTO `XAccount`
             (`id`, `userId`, `handle`, `displayName`, `apiKey`, `apiSecret`, `accessToken`, `accessSecret`,
              `isActive`, `normalPostEnabled`, `postingApiProvider`, `normalPostOrder`, `normalPostFluctuation`,
              `dailyApiLimit`, `createdAt`, `updatedAt`)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, 15, 45, ?, ?)'
        );
        $ins->execute([
            $id,
            $userId,
            $handle,
            $displayName,
            $enc($body['apiKey'] ?? null),
            $enc($body['apiSecret'] ?? null),
            $enc($body['accessToken'] ?? null),
            $enc($body['accessSecret'] ?? null),
            in_array($body['postingApiProvider'] ?? 'OFFICIAL', ['OFFICIAL', 'TWITTER_APIS', 'TWITTERAPI_IO'], true)
                ? (string)$body['postingApiProvider'] : 'OFFICIAL',
            'SEQUENTIAL',
            $now,
            $now,
        ]);

        $created = XDriverSecurity::requireOwnedAccount($pdo, $id, $userId);
        XDriverHttp::json(XDriverHttp::sanitizeAccount($created, $user), 201);
    }

    /**
     * GET /api/accounts/overview — Phase 8-41/43 batched zero-N+1 overview for all accounts.
     */
    public static function overview(PDO $pdo, array $user): void
    {
        $userId = (string)$user['id'];
        $stmt = $pdo->prepare(
            'SELECT `id`, `handle`, `displayName`, `isActive`, `normalPostEnabled`, `postingApiProvider`, `createdAt`
             FROM `XAccount` WHERE `userId` = ? ORDER BY `createdAt` ASC'
        );
        $stmt->execute([$userId]);
        $accounts = $stmt->fetchAll();

        if (empty($accounts)) {
            XDriverHttp::json([
                'success' => true,
                'isSystemDispatchEnabled' => XDriverDb::isXDispatchEnabled(),
                'summary' => [
                    'totalAccounts' => 0,
                    'autoPostOnCount' => 0,
                    'autoPostOffCount' => 0,
                    'totalPendingStocks' => 0,
                ],
                'accounts' => [],
            ]);
        }

        $ids = array_column($accounts, 'id');
        $ph = implode(',', array_fill(0, count($ids), '?'));

        // Batch 1: Pending + total stock counts (single query, zero N+1)
        $stockStmt = $pdo->prepare(
            "SELECT
                `xAccountId`,
                COUNT(*) AS total_cnt,
                SUM(CASE WHEN `isPosted` = 0 THEN 1 ELSE 0 END) AS pending_cnt
             FROM `NormalPostStock`
             WHERE `xAccountId` IN ({$ph})
             GROUP BY `xAccountId`"
        );
        $stockStmt->execute($ids);
        $pendingMap = [];
        $totalMap = [];
        foreach ($stockStmt->fetchAll() as $r) {
            $aid = (string)$r['xAccountId'];
            $pendingMap[$aid] = (int)($r['pending_cnt'] ?? 0);
            $totalMap[$aid] = (int)($r['total_cnt'] ?? 0);
        }

        // Batch 2: Next pending job per account
        $jobStmt = $pdo->prepare(
            "SELECT `xAccountId`, `scheduledAt`, `jobType` FROM `PostJob`
             WHERE `xAccountId` IN ({$ph}) AND `status` = 'PENDING'
             ORDER BY `scheduledAt` ASC"
        );
        $jobStmt->execute($ids);
        $nextJobMap = [];
        foreach ($jobStmt->fetchAll() as $j) {
            $aid = (string)$j['xAccountId'];
            if (!isset($nextJobMap[$aid])) {
                $nextJobMap[$aid] = $j;
            }
        }

        // Batch 3: Latest real successful PostLog per account
        $mockPh = implode(',', array_fill(0, count(self::KNOWN_MOCK_POST_LOG_IDS), '?'));
        $logStmt = $pdo->prepare(
            "SELECT `id`, `xAccountId`, `postType`, `newPostId`, `createdAt` FROM `PostLog`
             WHERE `xAccountId` IN ({$ph})
               AND `status` = 'SUCCESS'
               AND `newPostId` IS NOT NULL
               AND `newPostId` NOT LIKE 'mock_%'
               AND `id` NOT IN ({$mockPh})
             ORDER BY `createdAt` DESC
             LIMIT 300"
        );
        $logStmt->execute(array_merge($ids, self::KNOWN_MOCK_POST_LOG_IDS));
        $latestLogMap = [];
        foreach ($logStmt->fetchAll() as $l) {
            $aid = (string)$l['xAccountId'];
            $pid = trim((string)($l['newPostId'] ?? ''));
            if (!isset($latestLogMap[$aid]) && preg_match('/^\d+$/', $pid)) {
                $latestLogMap[$aid] = $l;
            }
        }

        $onCount = 0;
        $offCount = 0;
        $totalPending = 0;
        $totalStocksAll = 0;
        $items = [];

        foreach ($accounts as $acc) {
            $aid = (string)$acc['id'];
            $enabled = (bool)$acc['normalPostEnabled'];
            if ($enabled) {
                $onCount++;
            } else {
                $offCount++;
            }
            $pending = $pendingMap[$aid] ?? 0;
            $accTotal = $totalMap[$aid] ?? 0;
            $totalPending += $pending;
            $totalStocksAll += $accTotal;

            $nj = $nextJobMap[$aid] ?? null;
            $ll = $latestLogMap[$aid] ?? null;
            $cleanHandle = ltrim((string)$acc['handle'], '@');

            $items[] = [
                'id' => $aid,
                'handle' => (string)$acc['handle'],
                'displayName' => isset($acc['displayName']) && trim((string)$acc['displayName']) !== '' ? trim((string)$acc['displayName']) : null,
                'createdAt' => isset($acc['createdAt']) ? XDriverHttp::toIsoUtc((string)$acc['createdAt']) : null,
                'isActive' => (bool)$acc['isActive'],
                'normalPostEnabled' => $enabled,
                'postingApiProvider' => (string)($acc['postingApiProvider'] ?: 'OFFICIAL'),
                'pendingStockCount' => $pending,
                'totalStockCount' => $accTotal,
                'nextScheduledAt' => $nj ? XDriverHttp::toIsoUtc((string)$nj['scheduledAt']) : null,
                'nextJobType' => $nj ? (string)$nj['jobType'] : null,
                'latestSuccessPost' => $ll ? [
                    'postId' => (string)$ll['newPostId'],
                    'postUrl' => "https://x.com/{$cleanHandle}/status/{$ll['newPostId']}",
                    'postedAt' => XDriverHttp::toIsoUtc((string)$ll['createdAt']),
                    'contentPreview' => '',
                    'postType' => (string)$ll['postType'],
                ] : null,
            ];
        }

        XDriverHttp::json([
            'success' => true,
            'isSystemDispatchEnabled' => XDriverDb::isXDispatchEnabled(),
            'summary' => [
                'totalAccounts' => count($accounts),
                'autoPostOnCount' => $onCount,
                'autoPostOffCount' => $offCount,
                'totalPendingStocks' => $totalPending,
                'totalStocks' => $totalStocksAll,
            ],
            'accounts' => $items,
        ]);
    }

    public static function getAccount(PDO $pdo, array $user, string $accountId): void
    {
        $row = XDriverSecurity::requireOwnedAccount($pdo, $accountId, (string)$user['id']);
        XDriverHttp::json(XDriverHttp::sanitizeAccount($row, $user));
    }

    /**
     * Cancels ONLY unstarted PENDING auto-post parent jobs (NORMAL_POST / VIDEO_POST)
     * and any PENDING child jobs referencing those cancelled parents.
     * NEVER touches PROCESSING jobs, COMPLETED jobs, reply/LINE/cleanup jobs, or stock consumption.
     * Must be called inside an active PDO transaction.
     */
    private static function cancelPendingAutoPostJobsTx(PDO $pdo, string $accountId, string $now): int
    {
        $sel = $pdo->prepare(
            "SELECT `id` FROM `PostJob`
             WHERE `xAccountId` = ?
               AND `status` = 'PENDING'
               AND `jobType` IN ('NORMAL_POST', 'VIDEO_POST')
             FOR UPDATE"
        );
        $sel->execute([$accountId]);
        $parentIds = array_column($sel->fetchAll(PDO::FETCH_ASSOC), 'id');
        if (empty($parentIds)) {
            return 0;
        }

        $ph = implode(',', array_fill(0, count($parentIds), '?'));
        $cancelParents = $pdo->prepare(
            "UPDATE `PostJob`
             SET `status` = 'SKIPPED',
                 `errorCode` = 'CANCELLED_BY_AUTO_POST_OFF',
                 `errorMessage` = '自動投稿マスターOFFにより未着手予約ジョブをキャンセルしました。',
                 `updatedAt` = ?
             WHERE `xAccountId` = ?
               AND `status` = 'PENDING'
               AND `id` IN ({$ph})"
        );
        $cancelParents->execute(array_merge([$now, $accountId], $parentIds));
        $cancelledCount = (int)$cancelParents->rowCount();

        // Also cancel any PENDING child jobs depending strictly on the cancelled parent jobs
        $cancelChildren = $pdo->prepare(
            "UPDATE `PostJob`
             SET `status` = 'SKIPPED',
                 `errorCode` = 'CANCELLED_BY_PARENT_OFF',
                 `errorMessage` = '親投稿ジョブの停止により未着手の子ジョブをキャンセルしました。',
                 `updatedAt` = ?
             WHERE `xAccountId` = ?
               AND `status` = 'PENDING'
               AND `parentJobId` IN ({$ph})"
        );
        $cancelChildren->execute(array_merge([$now, $accountId], $parentIds));
        $cancelledCount += (int)$cancelChildren->rowCount();

        return $cancelledCount;
    }

    public static function updateAccount(PDO $pdo, array $user, string $accountId): void
    {
        $userId = (string)$user['id'];
        $existing = XDriverSecurity::requireOwnedAccount($pdo, $accountId, $userId);
        $body = XDriverHttp::readJsonBody();

        // Action: verify external API provider connection via fixed Node CLI bridge
        if (($body['action'] ?? '') === 'test_external_api_connection' || ($body['action'] ?? '') === 'verify_provider') {
            $res = XDriverNodeCliBridge::invoke('verify-provider', [
                'userId' => $userId,
                'accountId' => $accountId,
                'provider' => (string)($body['provider'] ?? $existing['postingApiProvider'] ?? 'TWITTER_APIS'),
                'apiKey' => isset($body['apiKey']) ? (string)$body['apiKey'] : '',
            ]);
            XDriverHttp::json($res['body'], $res['status']);
        }

        $sets = [];
        $vals = [];

        $boolFields = ['isActive', 'normalPostEnabled', 'autoReplyEnabled', 'autoAiRewriteEnabled'];
        foreach ($boolFields as $f) {
            if (array_key_exists($f, $body)) {
                $sets[] = "`{$f}` = ?";
                $vals[] = $body[$f] ? 1 : 0;
            }
        }

        $intFields = ['normalPostFluctuation', 'normalPostReplyDelay', 'replyThreshold', 'autoCleanupHours', 'dailyApiLimit'];
        foreach ($intFields as $f) {
            if (array_key_exists($f, $body) && is_numeric($body[$f])) {
                $sets[] = "`{$f}` = ?";
                $vals[] = (int)$body[$f];
            }
        }

        if (array_key_exists('displayName', $body)) {
            $dn = trim((string)($body['displayName'] ?? ''));
            if (mb_strlen($dn) > 100) {
                $dn = mb_substr($dn, 0, 100);
            }
            $sets[] = '`displayName` = ?';
            $vals[] = $dn !== '' ? $dn : null;
        }
        if (isset($body['postingApiProvider']) && in_array($body['postingApiProvider'], ['OFFICIAL', 'TWITTER_APIS', 'TWITTERAPI_IO'], true)) {
            $sets[] = '`postingApiProvider` = ?';
            $vals[] = (string)$body['postingApiProvider'];
        }
        if (isset($body['normalPostOrder']) && in_array($body['normalPostOrder'], ['SEQUENTIAL', 'RANDOM'], true)) {
            $sets[] = '`normalPostOrder` = ?';
            $vals[] = (string)$body['normalPostOrder'];
        }
        if (isset($body['selfReplyMode']) && in_array($body['selfReplyMode'], ['NOTIFY_ONLY', 'AUTO_POST', 'BOTH'], true)) {
            $sets[] = '`selfReplyMode` = ?';
            $vals[] = (string)$body['selfReplyMode'];
        }
        if (array_key_exists('replyTemplate', $body)) {
            $sets[] = '`replyTemplate` = ?';
            $vals[] = $body['replyTemplate'] === null ? null : (string)$body['replyTemplate'];
        }
        if (array_key_exists('replyMediaUrl', $body)) {
            $sets[] = '`replyMediaUrl` = ?';
            $vals[] = $body['replyMediaUrl'] === null ? null : (string)$body['replyMediaUrl'];
        }
        if (array_key_exists('scheduleSlots', $body) || array_key_exists('scheduleConfig', $body)) {
            $rawSlots = array_key_exists('scheduleSlots', $body) ? $body['scheduleSlots'] : $body['scheduleConfig'];
            $sc = is_string($rawSlots)
                ? $rawSlots
                : json_encode($rawSlots, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            $sets[] = '`scheduleSlots` = ?';
            $vals[] = $sc;
        }

        // Encrypted credential fields: NEVER overwrite with empty string unless explicitly requested!
        $encFields = ['apiKey', 'apiSecret', 'accessToken', 'accessSecret', 'lineNotifyToken', 'twitterApisApiKey', 'twitterApiIoApiKey'];
        foreach ($encFields as $f) {
            if (isset($body[$f]) && is_string($body[$f]) && trim($body[$f]) !== '') {
                $sets[] = "`{$f}` = ?";
                $vals[] = XDriverCrypto::encrypt(trim($body[$f]));
            }
        }

        $cancelledJobsCount = 0;
        $turningAutoPostOff = array_key_exists('normalPostEnabled', $body) && !$body['normalPostEnabled'];

        if (!empty($sets)) {
            $now = XDriverHttp::nowUtcDb();
            $sets[] = '`updatedAt` = ?';
            $vals[] = $now;
            $vals[] = $accountId;
            $vals[] = $userId;
            $sql = 'UPDATE `XAccount` SET ' . implode(', ', $sets) . ' WHERE `id` = ? AND `userId` = ?';

            if ($turningAutoPostOff) {
                $pdo->beginTransaction();
                try {
                    $pdo->prepare($sql)->execute($vals);
                    $cancelledJobsCount = self::cancelPendingAutoPostJobsTx($pdo, $accountId, $now);
                    $pdo->commit();
                } catch (Throwable $e) {
                    if ($pdo->inTransaction()) {
                        $pdo->rollBack();
                    }
                    throw $e;
                }
            } else {
                $pdo->prepare($sql)->execute($vals);
            }
        }

        // Sync schedule via fixed Node CLI bridge only when dispatch is enabled AND schedule/ON changed
        $turningAutoPostOn = array_key_exists('normalPostEnabled', $body) && (bool)$body['normalPostEnabled'];
        $scheduleTouched = array_key_exists('scheduleSlots', $body) || array_key_exists('scheduleConfig', $body) || $turningAutoPostOn;
        $syncStatus = null;
        if ($scheduleTouched && !$turningAutoPostOff && XDriverDb::isXDispatchEnabled()) {
            $syncRes = XDriverNodeCliBridge::invoke('sync-schedule', [
                'userId' => $userId,
                'accountId' => $accountId,
            ]);
            $syncStatus = $syncRes['body'];
        }

        $updated = XDriverSecurity::requireOwnedAccount($pdo, $accountId, $userId);
        $out = XDriverHttp::sanitizeAccount($updated, $user);
        if ($turningAutoPostOff) {
            $out['cancelledJobsCount'] = $cancelledJobsCount;
        }
        if ($syncStatus !== null) {
            $out['scheduleSync'] = $syncStatus;
        }
        XDriverHttp::json($out);
    }

    public static function deleteAccount(PDO $pdo, array $user, string $accountId): void
    {
        $userId = (string)$user['id'];
        XDriverSecurity::requireOwnedAccount($pdo, $accountId, $userId);
        $stmt = $pdo->prepare('DELETE FROM `XAccount` WHERE `id` = ? AND `userId` = ?');
        $stmt->execute([$accountId, $userId]);
        XDriverHttp::json(['success' => true]);
    }

    public static function summary(PDO $pdo, array $user, string $accountId): void
    {
        $userId = (string)$user['id'];
        $acc = XDriverSecurity::requireOwnedAccount($pdo, $accountId, $userId);

        $stockStmt = $pdo->prepare(
            "SELECT
                `isPosted`,
                COUNT(*) AS cnt,
                SUM(CASE WHEN `stockType` = 'MEDIA' THEN 1 ELSE 0 END) AS media_cnt,
                SUM(CASE WHEN `stockType` = 'TEXT_B' THEN 1 ELSE 0 END) AS text_b_cnt,
                SUM(CASE WHEN `stockType` = 'TEXT_A' OR `stockType` IS NULL OR `stockType` = '' THEN 1 ELSE 0 END) AS text_a_cnt
             FROM `NormalPostStock`
             WHERE `xAccountId` = ?
             GROUP BY `isPosted`"
        );
        $stockStmt->execute([$accountId]);
        $unposted = 0;
        $posted = 0;
        $mediaCount = 0;
        $textACount = 0;
        $textBCount = 0;
        foreach ($stockStmt->fetchAll() as $r) {
            $cnt = (int)$r['cnt'];
            $mediaCount += (int)($r['media_cnt'] ?? 0);
            $textACount += (int)($r['text_a_cnt'] ?? 0);
            $textBCount += (int)($r['text_b_cnt'] ?? 0);
            if ((int)$r['isPosted'] === 0) {
                $unposted = $cnt;
            } else {
                $posted = $cnt;
            }
        }
        $totalStock = $unposted + $posted;
        $textCount = $textACount + $textBCount;

        $allStockStmt = $pdo->prepare(
            'SELECT COUNT(*) FROM `NormalPostStock` s
             INNER JOIN `XAccount` a ON a.`id` = s.`xAccountId`
             WHERE a.`userId` = ?'
        );
        $allStockStmt->execute([$userId]);
        $allAccountsTotalStock = (int)$allStockStmt->fetchColumn();

        $njStmt = $pdo->prepare(
            "SELECT `id`, `scheduledAt`, `status` FROM `PostJob`
             WHERE `xAccountId` = ? AND `status` = 'PENDING' ORDER BY `scheduledAt` ASC LIMIT 1"
        );
        $njStmt->execute([$accountId]);
        $nextJob = $njStmt->fetch();

        $tStmt = $pdo->prepare('SELECT COUNT(*) FROM `TargetAccount` WHERE `xAccountId` = ?');
        $tStmt->execute([$accountId]);
        $targetCount = (int)$tStmt->fetchColumn();

        $monthStart = (new DateTimeImmutable('first day of this month 00:00:00', new DateTimeZone('UTC')))->format('Y-m-d H:i:s');
        $mStmt = $pdo->prepare(
            "SELECT `status`, COUNT(*) AS cnt FROM `PostLog`
             WHERE `xAccountId` = ? AND `createdAt` >= ? AND `status` IN ('SUCCESS', 'FAILED')
             GROUP BY `status`"
        );
        $mStmt->execute([$accountId, $monthStart]);
        $monthlySuccess = 0;
        $monthlyFailed = 0;
        foreach ($mStmt->fetchAll() as $r) {
            if ($r['status'] === 'SUCCESS') {
                $monthlySuccess = (int)$r['cnt'];
            } elseif ($r['status'] === 'FAILED') {
                $monthlyFailed = (int)$r['cnt'];
            }
        }

        $provider = (string)($acc['postingApiProvider'] ?: 'OFFICIAL');
        $estimatedCost = $provider === 'TWITTER_APIS'
            ? sprintf('$%.4f USD', $monthlySuccess * 0.0016)
            : ($provider === 'TWITTERAPI_IO'
                ? sprintf('$%.4f USD', $monthlySuccess * 0.0020)
                : '公式BYOK（X社直接請求）');

        XDriverHttp::json([
            'accountId' => (string)$acc['id'],
            'handle' => (string)$acc['handle'],
            'isActive' => (bool)$acc['isActive'],
            'normalPostEnabled' => (bool)$acc['normalPostEnabled'],
            'hasCredentials' => !empty($acc['apiKey']) && !empty($acc['accessToken']),
            'autoReplyEnabled' => (bool)$acc['autoReplyEnabled'],
            'postingApiProvider' => $provider,
            'targetCount' => $targetCount,
            'stats' => [
                'unpostedStockCount' => $unposted,
                'postedStockCount' => $posted,
                'totalStockCount' => $totalStock,
                'textStockCount' => $textCount,
                'textAStockCount' => $textACount,
                'textBStockCount' => $textBCount,
                'mediaStockCount' => $mediaCount,
                'allAccountsTotalStockCount' => $allAccountsTotalStock,
                'nextJob' => $nextJob ? [
                    'id' => (string)$nextJob['id'],
                    'scheduledAt' => XDriverHttp::toIsoUtc((string)$nextJob['scheduledAt']),
                    'status' => (string)$nextJob['status'],
                ] : null,
            ],
            'monthlyStats' => [
                'successCount' => $monthlySuccess,
                'failedCount' => $monthlyFailed,
                'estimatedCost' => $estimatedCost,
                'provider' => $provider,
            ],
        ]);
    }

    public static function schedule(PDO $pdo, array $user, string $accountId, string $method): void
    {
        $userId = (string)$user['id'];
        $acc = XDriverSecurity::requireOwnedAccount($pdo, $accountId, $userId);

        if ($method === 'GET') {
            $parsed = null;
            if (!empty($acc['scheduleSlots'])) {
                $parsed = json_decode((string)$acc['scheduleSlots'], true);
            }
            XDriverHttp::json([
                'scheduleSlots' => $acc['scheduleSlots'] ?? null,
                'slots' => $parsed ?? [],
                'normalPostFluctuation' => (int)($acc['normalPostFluctuation'] ?? 15),
                'normalPostOrder' => (string)($acc['normalPostOrder'] ?? 'SEQUENTIAL'),
            ]);
        }

        $body = XDriverHttp::readJsonBody();
        $scRaw = $body['scheduleSlots'] ?? $body['slots'] ?? $body['scheduleConfig'] ?? $body;
        $scStr = is_string($scRaw) ? $scRaw : json_encode($scRaw, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

        $pdo->prepare('UPDATE `XAccount` SET `scheduleSlots` = ?, `updatedAt` = ? WHERE `id` = ? AND `userId` = ?')
            ->execute([$scStr, XDriverHttp::nowUtcDb(), $accountId, $userId]);

        $syncRes = null;
        if (XDriverDb::isXDispatchEnabled()) {
            $syncRes = XDriverNodeCliBridge::invoke('sync-schedule', ['userId' => $userId, 'accountId' => $accountId])['body'];
        }
        XDriverHttp::json(['success' => true, 'scheduleSlots' => $scStr, 'scheduleSync' => $syncRes]);
    }

    public static function replySettings(PDO $pdo, array $user, string $accountId, string $method): void
    {
        $userId = (string)$user['id'];
        $acc = XDriverSecurity::requireOwnedAccount($pdo, $accountId, $userId);
        if ($method === 'GET') {
            XDriverHttp::json([
                'autoReplyEnabled' => (bool)$acc['autoReplyEnabled'],
                'replyThreshold' => (int)$acc['replyThreshold'],
                'selfReplyMode' => (string)$acc['selfReplyMode'],
                'replyTemplate' => $acc['replyTemplate'],
                'replyMediaUrl' => $acc['replyMediaUrl'],
                'hasLineNotifyToken' => !empty($acc['lineNotifyToken']),
            ]);
        }
        self::updateAccount($pdo, $user, $accountId);
    }

    /**
     * GET/PUT/POST /api/global-settings
     */
    public static function globalSettings(PDO $pdo, array $user, string $method): void
    {
        $userId = (string)$user['id'];

        if ($method === 'GET') {
            $stmt = $pdo->prepare(
                'SELECT `id`, `handle`, `displayName`, `isActive`, `normalPostEnabled`, `postingApiProvider`,
                        `normalPostOrder`, `normalPostFluctuation`, `autoAiRewriteEnabled`, `twitterApisApiKey`, `twitterApiIoApiKey`
                 FROM `XAccount` WHERE `userId` = ? ORDER BY `createdAt` ASC'
            );
            $stmt->execute([$userId]);
            $rows = $stmt->fetchAll();

            $hasApis = !empty(trim((string)($user['globalTwitterApisApiKey'] ?? '')));
            $hasApiIo = !empty(trim((string)($user['globalTwitterApiIoApiKey'] ?? '')));
            $hasGemini = !empty(trim((string)($user['geminiApiKey'] ?? '')));
            $aiLevel = in_array($user['aiRewriteLevel'] ?? 'standard', ['mild', 'standard', 'creative'], true)
                ? (string)$user['aiRewriteLevel'] : 'standard';

            XDriverHttp::json([
                'hasGlobalTwitterApisKey' => $hasApis,
                'hasGlobalTwitterApiIoApiKey' => $hasApiIo,
                'hasGeminiApiKey' => $hasGemini,
                'aiRewriteLevel' => $aiLevel,
                'globalKeys' => [
                    'hasGlobalTwitterApisKey' => $hasApis,
                    'hasGlobalTwitterApiIoKey' => $hasApiIo,
                    'hasGeminiApiKey' => $hasGemini,
                ],
                'accounts' => array_map(static fn($acc) => [
                    'id' => (string)$acc['id'],
                    'handle' => (string)$acc['handle'],
                    'displayName' => isset($acc['displayName']) && trim((string)$acc['displayName']) !== '' ? trim((string)$acc['displayName']) : null,
                    'isActive' => (bool)$acc['isActive'],
                    'normalPostEnabled' => (bool)$acc['normalPostEnabled'],
                    'postingApiProvider' => (string)($acc['postingApiProvider'] ?: 'OFFICIAL'),
                    'normalPostOrder' => (string)($acc['normalPostOrder'] ?: 'SEQUENTIAL'),
                    'normalPostFluctuation' => (int)($acc['normalPostFluctuation'] ?? 15),
                    'autoAiRewriteEnabled' => (bool)($acc['autoAiRewriteEnabled'] ?? false),
                    'hasIndividualTwitterApisKey' => !empty(trim((string)($acc['twitterApisApiKey'] ?? ''))),
                    'hasIndividualTwitterApiIoKey' => !empty(trim((string)($acc['twitterApiIoApiKey'] ?? ''))),
                ], $rows),
            ]);
        }

        $body = XDriverHttp::readJsonBody();

        // POST: Verify global key connection via fixed CLI bridge
        if ($method === 'POST') {
            $res = XDriverNodeCliBridge::invoke('verify-provider', [
                'userId' => $userId,
                'provider' => (string)($body['provider'] ?? 'TWITTER_APIS'),
                'apiKey' => isset($body['apiKey']) ? (string)$body['apiKey'] : '',
            ]);
            XDriverHttp::json($res['body'], $res['status']);
        }

        // PUT: Save encrypted global keys for the logged-in user ONLY
        $sets = [];
        $vals = [];
        if (isset($body['twitterApisApiKey']) && is_string($body['twitterApisApiKey']) && trim($body['twitterApisApiKey']) !== '') {
            $sets[] = '`globalTwitterApisApiKey` = ?';
            $vals[] = XDriverCrypto::encrypt(trim($body['twitterApisApiKey']));
        }
        if (isset($body['twitterApiIoApiKey']) && is_string($body['twitterApiIoApiKey']) && trim($body['twitterApiIoApiKey']) !== '') {
            $sets[] = '`globalTwitterApiIoApiKey` = ?';
            $vals[] = XDriverCrypto::encrypt(trim($body['twitterApiIoApiKey']));
        }
        if (isset($body['geminiApiKey']) && is_string($body['geminiApiKey']) && trim($body['geminiApiKey']) !== '') {
            $sets[] = '`geminiApiKey` = ?';
            $vals[] = XDriverCrypto::encrypt(trim($body['geminiApiKey']));
        }
        if (array_key_exists('aiRewriteLevel', $body)) {
            $lvl = (string)$body['aiRewriteLevel'];
            if (!in_array($lvl, ['mild', 'standard', 'creative'], true)) {
                XDriverHttp::json(['success' => false, 'error' => 'aiRewriteLevel の値が不正です。'], 400);
            }
            $sets[] = '`aiRewriteLevel` = ?';
            $vals[] = $lvl;
        }
        if (!empty($sets)) {
            $sets[] = '`updatedAt` = ?';
            $vals[] = XDriverHttp::nowUtcDb();
            $vals[] = $userId;
            $pdo->prepare('UPDATE `User` SET ' . implode(', ', $sets) . ' WHERE `id` = ?')->execute($vals);
        }

        $uStmt = $pdo->prepare('SELECT `globalTwitterApisApiKey`, `globalTwitterApiIoApiKey`, `geminiApiKey`, `aiRewriteLevel` FROM `User` WHERE `id` = ?');
        $uStmt->execute([$userId]);
        $u = $uStmt->fetch() ?: [];

        XDriverHttp::json([
            'success' => true,
            'message' => '設定を保存しました',
            'hasGlobalTwitterApisKey' => !empty(trim((string)($u['globalTwitterApisApiKey'] ?? ''))),
            'hasGlobalTwitterApiIoApiKey' => !empty(trim((string)($u['globalTwitterApiIoApiKey'] ?? ''))),
            'hasGeminiApiKey' => !empty(trim((string)($u['geminiApiKey'] ?? ''))),
            'aiRewriteLevel' => in_array($u['aiRewriteLevel'] ?? 'standard', ['mild', 'standard', 'creative'], true)
                ? (string)$u['aiRewriteLevel'] : 'standard',
        ]);
    }

    /**
     * POST /api/global-settings/apply — Bulk settings & Phase 8-38 bulk normalPostEnabled ON/OFF.
     * Supports BOTH standard `fields` payload AND legacy top-level `apply*`/`bulkAutoPostMode` format.
     * Rejects unknown keys, invalid values, and contradicting mixed payloads before updating.
     * Strictly updates ONLY owned accounts and ONLY explicitly specified fields (`isActive` untouched!).
     * On normalPostEnabled=false, atomically cancels PENDING auto-post jobs in the same transaction.
     */
    public static function applyGlobalSettings(PDO $pdo, array $user): void
    {
        $userId = (string)$user['id'];
        $body = XDriverHttp::readJsonBody();
        $accountIds = array_values(array_unique(array_filter(
            is_array($body['accountIds'] ?? null) ? $body['accountIds'] : [],
            static fn($v) => is_string($v) && trim($v) !== ''
        )));

        if (empty($accountIds)) {
            XDriverHttp::json([
                'success' => false,
                'totalCount' => 0,
                'successCount' => 0,
                'failedCount' => 0,
                'results' => [],
                'error' => '適用対象のアカウントを1件以上選択してください。',
            ], 400);
        }

        $allowedFields = ['normalPostEnabled', 'postingApiProvider', 'normalPostOrder', 'normalPostFluctuation', 'autoAiRewriteEnabled'];
        $resolved = [];

        // 1. Parse standard `fields` object
        if (array_key_exists('fields', $body)) {
            if (!is_array($body['fields'])) {
                XDriverHttp::json(['success' => false, 'error' => 'fields の形式が不正です。'], 400);
            }
            foreach ($body['fields'] as $k => $v) {
                if (!in_array($k, $allowedFields, true)) {
                    XDriverHttp::json(['success' => false, 'error' => "許可されていない設定項目です: {$k}"], 400);
                }
                $resolved[$k] = $v;
            }
        }

        // 2. Parse legacy top-level format (compatibility) & reject contradictions
        $assignCompat = static function (string $key, mixed $value) use (&$resolved): void {
            if (array_key_exists($key, $resolved) && $resolved[$key] !== $value) {
                XDriverHttp::json([
                    'success' => false,
                    'error' => "新旧リクエスト形式で設定値が矛盾しています: {$key}",
                ], 400);
            }
            $resolved[$key] = $value;
        };

        if (!empty($body['applyPostingApiProvider']) && array_key_exists('postingApiProvider', $body)) {
            $assignCompat('postingApiProvider', $body['postingApiProvider']);
        }
        if (!empty($body['applyNormalPostOrder']) && array_key_exists('normalPostOrder', $body)) {
            $assignCompat('normalPostOrder', $body['normalPostOrder']);
        }
        if (!empty($body['applyNormalPostFluctuation']) && array_key_exists('normalPostFluctuation', $body)) {
            $assignCompat('normalPostFluctuation', $body['normalPostFluctuation']);
        }
        if (array_key_exists('bulkAutoPostMode', $body)) {
            $bulkMode = (string)$body['bulkAutoPostMode'];
            if ($bulkMode === 'ON') {
                $assignCompat('normalPostEnabled', true);
            } elseif ($bulkMode === 'OFF') {
                $assignCompat('normalPostEnabled', false);
            } elseif ($bulkMode !== 'NO_CHANGE' && $bulkMode !== 'UNCHANGED' && $bulkMode !== '') {
                XDriverHttp::json(['success' => false, 'error' => 'bulkAutoPostMode の値が不正です。'], 400);
            }
        }

        if (empty($resolved)) {
            XDriverHttp::json([
                'success' => false,
                'totalCount' => count($accountIds),
                'successCount' => 0,
                'failedCount' => count($accountIds),
                'results' => [],
                'error' => '一括適用する設定項目を1つ以上選択してください。',
            ], 400);
        }

        // 3. Strict validation (false and 0 are valid explicit values!)
        $sets = [];
        $vals = [];

        if (array_key_exists('normalPostEnabled', $resolved)) {
            if (!is_bool($resolved['normalPostEnabled'])) {
                XDriverHttp::json(['success' => false, 'error' => 'normalPostEnabled は true/false で指定してください。'], 400);
            }
            $sets[] = '`normalPostEnabled` = ?';
            $vals[] = $resolved['normalPostEnabled'] ? 1 : 0;
        }
        if (array_key_exists('autoAiRewriteEnabled', $resolved)) {
            if (!is_bool($resolved['autoAiRewriteEnabled'])) {
                XDriverHttp::json(['success' => false, 'error' => 'autoAiRewriteEnabled は true/false で指定してください。'], 400);
            }
            $sets[] = '`autoAiRewriteEnabled` = ?';
            $vals[] = $resolved['autoAiRewriteEnabled'] ? 1 : 0;
        }
        if (array_key_exists('postingApiProvider', $resolved)) {
            $prov = (string)$resolved['postingApiProvider'];
            if (!is_string($resolved['postingApiProvider']) || !in_array($prov, ['OFFICIAL', 'TWITTER_APIS', 'TWITTERAPI_IO'], true)) {
                XDriverHttp::json(['success' => false, 'error' => 'postingApiProvider の値が不正です。'], 400);
            }
            $sets[] = '`postingApiProvider` = ?';
            $vals[] = $prov;
        }
        if (array_key_exists('normalPostOrder', $resolved)) {
            $ord = (string)$resolved['normalPostOrder'];
            if (!is_string($resolved['normalPostOrder']) || !in_array($ord, ['SEQUENTIAL', 'RANDOM'], true)) {
                XDriverHttp::json(['success' => false, 'error' => 'normalPostOrder の値が不正です。'], 400);
            }
            $sets[] = '`normalPostOrder` = ?';
            $vals[] = $ord;
        }
        if (array_key_exists('normalPostFluctuation', $resolved)) {
            $rawFluct = $resolved['normalPostFluctuation'];
            if (!is_int($rawFluct) && !(is_float($rawFluct) && floor($rawFluct) === $rawFluct) && !(is_string($rawFluct) && preg_match('/^-?\d+$/', $rawFluct))) {
                XDriverHttp::json(['success' => false, 'error' => 'normalPostFluctuation は整数で指定してください。'], 400);
            }
            $fluct = (int)$rawFluct;
            if ($fluct < 0 || $fluct > 60) {
                XDriverHttp::json(['success' => false, 'error' => 'normalPostFluctuation は 0〜60 の範囲で指定してください。'], 400);
            }
            $sets[] = '`normalPostFluctuation` = ?';
            $vals[] = $fluct;
        }

        $now = XDriverHttp::nowUtcDb();
        $sets[] = '`updatedAt` = ?';
        $vals[] = $now;

        $ph = implode(',', array_fill(0, count($accountIds), '?'));
        $ownStmt = $pdo->prepare("SELECT `id`, `handle` FROM `XAccount` WHERE `userId` = ? AND `id` IN ({$ph})");
        $ownStmt->execute(array_merge([$userId], $accountIds));
        $ownedMap = [];
        foreach ($ownStmt->fetchAll(PDO::FETCH_ASSOC) as $r) {
            $ownedMap[(string)$r['id']] = (string)$r['handle'];
        }

        $turningOff = array_key_exists('normalPostEnabled', $resolved) && $resolved['normalPostEnabled'] === false;
        $turningOn = array_key_exists('normalPostEnabled', $resolved) && $resolved['normalPostEnabled'] === true;

        $results = [];
        $successCount = 0;
        $failedCount = 0;
        $totalCancelledJobs = 0;

        foreach ($accountIds as $accId) {
            if (!isset($ownedMap[$accId])) {
                $failedCount++;
                $results[] = [
                    'accountId' => $accId,
                    'handle' => $accId,
                    'success' => false,
                    'error' => '対象アカウントの所有権を確認できませんでした。',
                ];
                continue;
            }

            $handle = $ownedMap[$accId];
            try {
                $cancelledForAcc = 0;
                $pdo->beginTransaction();
                $sql = 'UPDATE `XAccount` SET ' . implode(', ', $sets) . ' WHERE `userId` = ? AND `id` = ?';
                $pdo->prepare($sql)->execute(array_merge($vals, [$userId, $accId]));
                if ($turningOff) {
                    $cancelledForAcc = self::cancelPendingAutoPostJobsTx($pdo, $accId, $now);
                }
                $pdo->commit();

                if ($turningOn && XDriverDb::isXDispatchEnabled()) {
                    XDriverNodeCliBridge::invoke('sync-schedule', ['userId' => $userId, 'accountId' => $accId]);
                }

                $successCount++;
                $totalCancelledJobs += $cancelledForAcc;
                $results[] = [
                    'accountId' => $accId,
                    'handle' => $handle,
                    'success' => true,
                    'cancelledJobsCount' => $cancelledForAcc,
                ];
            } catch (Throwable $e) {
                if ($pdo->inTransaction()) {
                    $pdo->rollBack();
                }
                $failedCount++;
                $results[] = [
                    'accountId' => $accId,
                    'handle' => $handle,
                    'success' => false,
                    'error' => '更新処理中にエラーが発生しました。',
                ];
            }
        }

        XDriverHttp::json([
            'success' => $failedCount === 0,
            'totalCount' => count($accountIds),
            'successCount' => $successCount,
            'failedCount' => $failedCount,
            'cancelledJobsCount' => $totalCancelledJobs,
            'updatedFields' => array_keys($resolved),
            'results' => $results,
        ], $failedCount === 0 ? 200 : 207);
    }
}
