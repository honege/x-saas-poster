<?php
declare(strict_types=1);

/**
 * Media Direct R2 Upload (SigV4), Media Usage, X/Threads Post Copy/Import (via free xEngine/threadsEngine CLI),
 * Credential Verify, and Fail-Closed Test Post Handler.
 */
final class XDriverMediaAndImportHandler
{
    public static function uploadPresigned(PDO $pdo, array $user): void
    {
        $userId = (string)$user['id'];
        $body = XDriverHttp::readJsonBody();
        $accountId = trim((string)($body['xAccountId'] ?? ''));
        $contentType = trim((string)($body['contentType'] ?? ''));
        $fileSize = (int)($body['fileSize'] ?? 0);
        $durationSeconds = isset($body['durationSeconds']) && $body['durationSeconds'] !== null
            ? (float)$body['durationSeconds']
            : null;
        $existingMediaUrls = is_array($body['existingMediaUrls'] ?? null) ? $body['existingMediaUrls'] : [];

        if ($accountId === '') {
            XDriverHttp::json(['error' => '対象XアカウントIDが必要です。'], 400);
        }
        XDriverSecurity::requireOwnedAccount($pdo, $accountId, $userId);

        $meta = XDriverR2SigV4::validateMetadata($contentType, $fileSize, $durationSeconds, $existingMediaUrls);
        if (empty($meta['valid'])) {
            XDriverHttp::json([
                'error' => $meta['errorMessage'] ?? 'ファイル制限に違反しています。',
                'errorCode' => $meta['errorCode'] ?? 'INVALID_MEDIA',
            ], 400);
        }

        if (XDriverR2SigV4::getConfig() === null) {
            XDriverHttp::json([
                'error' => 'Cloudflare R2のアクセスキーが未設定です（/home/tkdzap/apps/x-driver/.env の R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY を設定後に有効になります）。',
                'errorCode' => 'R2_NOT_CONFIGURED',
            ], 503);
        }

        $target = XDriverR2SigV4::createPresignedPut(
            $userId,
            $accountId,
            (string)$meta['normalizedMime'],
            (string)$meta['ext']
        );

        XDriverHttp::json([
            'success' => true,
            'kind' => $meta['kind'],
            ...$target,
        ]);
    }

    public static function uploadVerify(PDO $pdo, array $user): void
    {
        $userId = (string)$user['id'];
        $body = XDriverHttp::readJsonBody();
        $accountId = trim((string)($body['xAccountId'] ?? ''));
        $publicUrl = trim((string)($body['publicUrl'] ?? ''));
        if ($accountId === '' || $publicUrl === '') {
            XDriverHttp::json(['error' => 'xAccountId と publicUrl が必要です。'], 400);
        }
        XDriverSecurity::requireOwnedAccount($pdo, $accountId, $userId);

        $ownedKey = XDriverR2SigV4::verifyOwnedPublicUrl($publicUrl, $userId, $accountId);
        if ($ownedKey === null) {
            XDriverHttp::json(['error' => 'このメディアURLへのアクセス権限がありません。'], 403);
        }

        $head = XDriverR2SigV4::headPublicObject($publicUrl);
        if (empty($head['exists'])) {
            XDriverHttp::json([
                'success' => false,
                'error' => 'アップロードされたメディアの実体を確認できませんでした。',
                'httpCode' => $head['httpCode'],
            ], 404);
        }

        XDriverHttp::json([
            'success' => true,
            'verified' => true,
            'publicUrl' => $publicUrl,
            'objectKey' => $ownedKey,
            'contentType' => $head['contentType'],
            'contentLength' => $head['contentLength'],
        ]);
    }

    public static function mediaUsage(PDO $pdo, array $user): void
    {
        $userId = (string)$user['id'];
        if (XDriverR2SigV4::getConfig() === null) {
            XDriverHttp::json([
                'success' => true,
                'available' => false,
                'totalBytes' => 0,
                'imageCount' => 0,
                'videoCount' => 0,
                'totalFileCount' => 0,
                'errorMessage' => 'R2アクセスキー未設定のため容量集計は待機中です。',
            ]);
        }
        $res = XDriverNodeCliBridge::invoke('media-usage', ['userId' => $userId]);
        XDriverHttp::json($res['body'], $res['status']);
    }

    public static function xFetchUrl(PDO $pdo, array $user): void
    {
        XDriverSecurity::enforceRateLimit('import_fetch', 30, 60);
        $body = XDriverHttp::readJsonBody();
        $url = trim((string)($body['url'] ?? ''));
        if ($url === '') {
            XDriverHttp::json(['error' => 'URLが必要です。'], 400);
        }
        $res = XDriverNodeCliBridge::invoke('x-fetch-url', ['url' => $url]);
        XDriverHttp::json($res['body'], $res['status']);
    }

    public static function threadsFetchUrl(PDO $pdo, array $user): void
    {
        XDriverSecurity::enforceRateLimit('import_fetch', 30, 60);
        $body = XDriverHttp::readJsonBody();
        $url = trim((string)($body['url'] ?? ''));
        if ($url === '') {
            XDriverHttp::json(['error' => 'URLが必要です。'], 400);
        }
        $res = XDriverNodeCliBridge::invoke('threads-fetch-url', ['url' => $url]);
        XDriverHttp::json($res['body'], $res['status']);
    }

    public static function importPost(PDO $pdo, array $user, string $accountId): void
    {
        XDriverSecurity::enforceRateLimit('import_fetch', 30, 60);
        $userId = (string)$user['id'];
        XDriverSecurity::requireOwnedAccount($pdo, $accountId, $userId);
        $body = XDriverHttp::readJsonBody();
        $res = XDriverNodeCliBridge::invoke('import-post', [
            'userId' => $userId,
            'accountId' => $accountId,
            'action' => (string)($body['action'] ?? 'fetch'),
            'url' => (string)($body['url'] ?? ''),
            'platform' => (string)($body['platform'] ?? 'auto'),
            'mediaUrl' => (string)($body['mediaUrl'] ?? ''),
            'expectedKind' => (string)($body['expectedKind'] ?? 'IMAGE'),
        ]);
        XDriverHttp::json($res['body'], $res['status']);
    }

    public static function verifyCredentials(PDO $pdo, array $user): void
    {
        $body = XDriverHttp::readJsonBody();
        $res = XDriverNodeCliBridge::invoke('verify-credentials', [
            'apiKey' => (string)($body['apiKey'] ?? ''),
            'apiSecret' => (string)($body['apiSecret'] ?? ''),
            'accessToken' => (string)($body['accessToken'] ?? ''),
            'accessSecret' => (string)($body['accessSecret'] ?? ''),
        ]);
        XDriverHttp::json($res['body'], $res['status']);
    }

    public static function testPostBlocked(PDO $pdo, array $user, string $accountId): void
    {
        XDriverSecurity::requireOwnedAccount($pdo, $accountId, (string)$user['id']);
        XDriverHttp::json([
            'success' => false,
            'paused' => true,
            'error' => '安全スイッチ（X_TEST_POST_ENABLED=false）によりテスト投稿は遮断されています。',
        ], 403);
    }
}
