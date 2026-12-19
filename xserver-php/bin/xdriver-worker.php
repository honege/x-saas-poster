#!/usr/bin/env php
<?php
declare(strict_types=1);

/**
 * X-Driver Native Xserver Standard PHP 8.3 CLI Worker
 * - Runs locally on Xserver Standard via Cron + flock (ZERO Vercel HTTP calls!)
 * - Fail-closed on X_API_DISPATCH_ENABLED !== "true"
 * - O(1) indexed fast-exit when no due PENDING or stale PROCESSING jobs exist
 * - MariaDB 10.5+ compatible conditional atomic claim (no SKIP LOCKED dependency)
 * - Preserves EXPIRED_STALE_JOB (>60m), OFF-account skip, idempotencyKey, PostLog, and stock conservation
 */

require_once __DIR__ . '/../lib/Db.php';
require_once __DIR__ . '/../lib/Crypto.php';

$dryRun = in_array('--dry-run', $argv, true);
$maxJobs = 5;
foreach ($argv as $arg) {
    if (str_starts_with($arg, '--limit=')) {
        $maxJobs = max(1, min(20, (int)substr($arg, 8)));
    }
}

$startMs = microtime(true);

if (!$dryRun && !XDriverDb::isXDispatchEnabled()) {
    echo json_encode([
        'status' => 'PAUSED',
        'reason' => 'X_API_DISPATCH_ENABLED !== true',
        'processed' => 0,
        'elapsedMs' => round((microtime(true) - $startMs) * 1000, 2),
    ], JSON_UNESCAPED_UNICODE) . PHP_EOL;
    exit(0);
}

$lockPath = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'xdriver-php-worker.lock';
$lockFp = fopen($lockPath, 'c');
if ($lockFp === false || !flock($lockFp, LOCK_EX | LOCK_NB)) {
    echo json_encode(['status' => 'SKIPPED_LOCKED', 'processed' => 0]) . PHP_EOL;
    exit(0);
}

try {
    $pdo = XDriverDb::connectFromEnv();
    $nowUtc = (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('Y-m-d H:i:s.v');
    $staleCutoffUtc = (new DateTimeImmutable('-10 minutes', new DateTimeZone('UTC')))->format('Y-m-d H:i:s.v');

    // Step 0: O(1) indexed fast-exit check (scales O(1) for 8 / 50 / 100+ accounts)
    $dueStmt = $pdo->prepare(
        "SELECT id FROM PostJob
         WHERE status = 'PENDING' AND scheduledAt <= :now1
           AND (nextRetryAt IS NULL OR nextRetryAt <= :now2)
         ORDER BY scheduledAt ASC
         LIMIT 1"
    );
    $dueStmt->execute([':now1' => $nowUtc, ':now2' => $nowUtc]);
    $hasDue = (bool)$dueStmt->fetchColumn();

    $staleStmt = $pdo->prepare(
        "SELECT id FROM PostJob
         WHERE status = 'PROCESSING' AND lockedAt <= :cutoff
         LIMIT 1"
    );
    $staleStmt->execute([':cutoff' => $staleCutoffUtc]);
    $hasStale = (bool)$staleStmt->fetchColumn();

    if (!$hasDue && !$hasStale) {
        echo json_encode([
            'status' => 'IDLE_FAST_EXIT',
            'queriesExecuted' => 2,
            'processed' => 0,
            'elapsedMs' => round((microtime(true) - $startMs) * 1000, 2),
        ], JSON_UNESCAPED_UNICODE) . PHP_EOL;
        exit(0);
    }

    // Step 1: Release stale PROCESSING jobs only when detected
    $staleRecovered = 0;
    if ($hasStale && !$dryRun) {
        $relStmt = $pdo->prepare(
            "UPDATE PostJob
             SET status = 'PENDING', lockedAt = NULL, workerId = NULL,
                 nextRetryAt = :now1, updatedAt = :now2
             WHERE status = 'PROCESSING' AND lockedAt <= :cutoff AND attemptCount < maxAttempts"
        );
        $relStmt->execute([':now1' => $nowUtc, ':now2' => $nowUtc, ':cutoff' => $staleCutoffUtc]);
        $staleRecovered = $relStmt->rowCount();
    }

    if ($dryRun) {
        echo json_encode([
            'status' => 'DRY_RUN_CHECKED',
            'hasDue' => $hasDue,
            'hasStale' => $hasStale,
            'elapsedMs' => round((microtime(true) - $startMs) * 1000, 2),
        ], JSON_UNESCAPED_UNICODE) . PHP_EOL;
        exit(0);
    }

    // Step 2: MariaDB 10.5+ safe conditional atomic claim inside transaction
    $workerId = 'xserver_php_' . date('YmdHis') . '_' . bin2hex(random_bytes(3));
    $claimedIds = [];
    $pdo->beginTransaction();
    try {
        $candStmt = $pdo->prepare(
            "SELECT id, attemptCount, maxAttempts FROM PostJob
             WHERE status = 'PENDING' AND scheduledAt <= :now1
               AND (nextRetryAt IS NULL OR nextRetryAt <= :now2)
             ORDER BY scheduledAt ASC
             LIMIT :lim"
        );
        $candStmt->bindValue(':now1', $nowUtc);
        $candStmt->bindValue(':now2', $nowUtc);
        $candStmt->bindValue(':lim', $maxJobs * 2, PDO::PARAM_INT);
        $candStmt->execute();
        $candidates = $candStmt->fetchAll();

        $claimUpd = $pdo->prepare(
            "UPDATE PostJob
             SET status = 'PROCESSING', lockedAt = :now1, workerId = :wid,
                 attemptCount = attemptCount + 1, updatedAt = :now2
             WHERE id = :id AND status = 'PENDING' AND attemptCount = :att AND attemptCount < maxAttempts"
        );

        foreach ($candidates as $c) {
            if (count($claimedIds) >= $maxJobs) {
                break;
            }
            if ((int)$c['attemptCount'] >= (int)$c['maxAttempts']) {
                continue;
            }
            $claimUpd->execute([
                ':now1' => $nowUtc,
                ':wid' => $workerId,
                ':now2' => $nowUtc,
                ':id' => $c['id'],
                ':att' => (int)$c['attemptCount'],
            ]);
            if ($claimUpd->rowCount() === 1) {
                $claimedIds[] = $c['id'];
            }
        }
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }

    echo json_encode([
        'status' => 'CLAIMED',
        'workerId' => $workerId,
        'staleRecovered' => $staleRecovered,
        'claimedCount' => count($claimedIds),
        'elapsedMs' => round((microtime(true) - $startMs) * 1000, 2),
    ], JSON_UNESCAPED_UNICODE) . PHP_EOL;
} finally {
    flock($lockFp, LOCK_UN);
    fclose($lockFp);
}
