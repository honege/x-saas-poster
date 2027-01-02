<?php
declare(strict_types=1);

/**
 * HTTP helpers, UUID v4, ISO-8601 dates, and Account secret sanitization
 * matching src/lib/accountSanitizer.ts 1:1 (never returns raw secrets/keys/tokens).
 */
final class XDriverHttp
{
    public static function json(array|object $payload, int $status = 200): never
    {
        if (!headers_sent()) {
            http_response_code($status);
            header('Content-Type: application/json; charset=utf-8');
            header('X-Content-Type-Options: nosniff');
            header('Cache-Control: no-store, no-cache, must-revalidate');
        }
        echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        exit;
    }

    public static function readJsonBody(): array
    {
        $raw = file_get_contents('php://input');
        if ($raw === false || trim($raw) === '') {
            return [];
        }
        $decoded = json_decode($raw, true);
        return is_array($decoded) ? $decoded : [];
    }

    public static function readFormOrJsonBody(): array
    {
        $ct = strtolower($_SERVER['CONTENT_TYPE'] ?? '');
        if (str_contains($ct, 'application/json')) {
            return self::readJsonBody();
        }
        if (!empty($_POST)) {
            return $_POST;
        }
        $raw = file_get_contents('php://input');
        if ($raw === false || trim($raw) === '') {
            return [];
        }
        $json = json_decode($raw, true);
        if (is_array($json)) {
            return $json;
        }
        parse_str($raw, $parsed);
        return is_array($parsed) ? $parsed : [];
    }

    public static function uuidv4(): string
    {
        $data = random_bytes(16);
        $data[6] = chr((ord($data[6]) & 0x0f) | 0x40);
        $data[8] = chr((ord($data[8]) & 0x3f) | 0x80);
        return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($data), 4));
    }

    public static function toIsoUtc(?string $dbDatetime): ?string
    {
        if ($dbDatetime === null || trim($dbDatetime) === '') {
            return null;
        }
        try {
            $dt = new DateTimeImmutable($dbDatetime, new DateTimeZone('UTC'));
            return $dt->format('Y-m-d\TH:i:s.v\Z');
        } catch (Throwable) {
            return $dbDatetime;
        }
    }

    public static function nowUtcDb(): string
    {
        return (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('Y-m-d H:i:s.v');
    }

    public static function todayJst(): string
    {
        return (new DateTimeImmutable('now', new DateTimeZone('Asia/Tokyo')))->format('Y-m-d');
    }

    /**
     * Exact parity with src/lib/accountSanitizer.ts: strips all raw credentials/tokens,
     * exposes only boolean presence flags.
     */
    public static function sanitizeAccount(array $row, ?array $userGlobal = null): array
    {
        $hasApiKey = !empty(trim((string)($row['apiKey'] ?? '')));
        $hasApiSecret = !empty(trim((string)($row['apiSecret'] ?? '')));
        $hasAccessToken = !empty(trim((string)($row['accessToken'] ?? '')));
        $hasAccessSecret = !empty(trim((string)($row['accessSecret'] ?? '')));
        $hasLineNotifyToken = !empty(trim((string)($row['lineNotifyToken'] ?? '')));
        $hasTwitterApisKey = !empty(trim((string)($row['twitterApisApiKey'] ?? '')));
        $hasTwitterApiIoKey = !empty(trim((string)($row['twitterApiIoApiKey'] ?? '')));

        $todayJst = self::todayJst();
        $dailyPostCount = (($row['lastPostDate'] ?? null) === $todayJst)
            ? (int)($row['dailyPostCount'] ?? 0)
            : 0;

        $out = [
            'id' => (string)$row['id'],
            'userId' => (string)$row['userId'],
            'handle' => (string)$row['handle'],
            'displayName' => isset($row['displayName']) && trim((string)$row['displayName']) !== '' ? trim((string)$row['displayName']) : null,
            'isActive' => (bool)($row['isActive'] ?? false),
            'normalPostEnabled' => (bool)($row['normalPostEnabled'] ?? false),
            'normalPostOrder' => (string)($row['normalPostOrder'] ?? 'SEQUENTIAL'),
            'normalPostInterval' => (int)($row['normalPostInterval'] ?? 60),
            'normalPostFluctuation' => (int)($row['normalPostFluctuation'] ?? 15),
            'autoAiRewriteEnabled' => (bool)($row['autoAiRewriteEnabled'] ?? false),
            'normalPostReplyDelay' => (int)($row['normalPostReplyDelay'] ?? 5),
            'postIntervalMin' => (int)($row['postIntervalMin'] ?? 60),
            'postIntervalMax' => (int)($row['postIntervalMax'] ?? 120),
            'postStartHour' => (int)($row['postStartHour'] ?? 9),
            'postEndHour' => (int)($row['postEndHour'] ?? 23),
            'qrtCommentMode' => (string)($row['qrtCommentMode'] ?? 'AI'),
            'qrtPostOrder' => (string)($row['qrtPostOrder'] ?? 'RANDOM'),
            'autoReplyEnabled' => (bool)($row['autoReplyEnabled'] ?? false),
            'replyThreshold' => (int)($row['replyThreshold'] ?? 1000),
            'selfReplyMode' => (string)($row['selfReplyMode'] ?? 'NOTIFY_ONLY'),
            'replyTemplate' => $row['replyTemplate'] ?? null,
            'replyMediaUrl' => $row['replyMediaUrl'] ?? null,
            'autoCleanupHours' => (int)($row['autoCleanupHours'] ?? 0),
            'scheduleSlots' => $row['scheduleSlots'] ?? null,
            'postingApiProvider' => (string)($row['postingApiProvider'] ?? 'OFFICIAL'),
            'dailyPostCount' => $dailyPostCount,
            'lastPostDate' => $row['lastPostDate'] ?? null,
            'dailyApiLimit' => (int)($row['dailyApiLimit'] ?? 45),
            'createdAt' => self::toIsoUtc($row['createdAt'] ?? null),
            'updatedAt' => self::toIsoUtc($row['updatedAt'] ?? null),
            // Strictly boolean flags — NEVER raw secrets!
            'hasApiKey' => $hasApiKey,
            'hasApiSecret' => $hasApiSecret,
            'hasAccessToken' => $hasAccessToken,
            'hasAccessSecret' => $hasAccessSecret,
            'hasCredentials' => $hasApiKey && $hasAccessToken,
            'hasLineNotifyToken' => $hasLineNotifyToken,
            'hasTwitterApisApiKey' => $hasTwitterApisKey,
            'hasTwitterApiIoApiKey' => $hasTwitterApiIoKey,
            'hasIndividualTwitterApisKey' => $hasTwitterApisKey,
            'hasIndividualTwitterApiIoKey' => $hasTwitterApiIoKey,
        ];

        if ($userGlobal !== null) {
            $out['hasGlobalTwitterApisKey'] = !empty(trim((string)($userGlobal['globalTwitterApisApiKey'] ?? '')));
            $out['hasGlobalTwitterApiIoKey'] = !empty(trim((string)($userGlobal['globalTwitterApiIoApiKey'] ?? '')));
            $out['hasGeminiApiKey'] = !empty(trim((string)($userGlobal['geminiApiKey'] ?? '')));
        }

        return $out;
    }
}
