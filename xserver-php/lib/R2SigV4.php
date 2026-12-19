<?php
declare(strict_types=1);

/**
 * Native PHP 8.3 AWS SigV4 client for Cloudflare R2 Direct Uploads & Verification.
 * - Preserves exact X-Driver key prefix: x-driver/{userId}/{xAccountId}/{UUID}.{ext}
 * - Direct browser -> R2 PUT (never proxies large videos through PHP!)
 * - Gracefully reports unconfigured when R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY are empty.
 */
final class XDriverR2SigV4
{
    public const IMAGE_MAX_BYTES = 5242880;        // 5 MB
    public const VIDEO_MAX_BYTES = 536870912;      // 512 MB
    public const VIDEO_MAX_DURATION_SEC = 140;
    public const MAX_IMAGES_PER_POST = 4;

    private const ALLOWED_MIMES = [
        'image/jpeg' => ['ext' => 'jpg', 'kind' => 'IMAGE'],
        'image/jpg'  => ['ext' => 'jpg', 'kind' => 'IMAGE'],
        'image/png'  => ['ext' => 'png', 'kind' => 'IMAGE'],
        'image/webp' => ['ext' => 'webp', 'kind' => 'IMAGE'],
        'image/gif'  => ['ext' => 'gif', 'kind' => 'IMAGE'],
        'video/mp4'  => ['ext' => 'mp4', 'kind' => 'VIDEO'],
    ];

    public static function getConfig(): ?array
    {
        $ak = trim(XDriverEnv::get('R2_ACCESS_KEY_ID', ''));
        $sk = trim(XDriverEnv::get('R2_SECRET_ACCESS_KEY', ''));
        $bucket = trim(XDriverEnv::get('R2_BUCKET_NAME', ''));
        $endpoint = rtrim(trim(XDriverEnv::get('R2_ENDPOINT', '')), '/');
        $publicUrl = rtrim(trim(XDriverEnv::get('R2_PUBLIC_URL', '')), '/');

        if ($ak === '' || $sk === '' || $bucket === '' || $endpoint === '' || $publicUrl === '') {
            return null;
        }
        return [
            'accessKeyId' => $ak,
            'secretAccessKey' => $sk,
            'bucket' => $bucket,
            'endpoint' => $endpoint,
            'publicUrl' => $publicUrl,
        ];
    }

    public static function validateMetadata(
        string $mimeType,
        int $fileSize,
        ?float $durationSeconds,
        array $existingMediaUrls
    ): array {
        $norm = strtolower(trim($mimeType));
        if (!isset(self::ALLOWED_MIMES[$norm])) {
            return [
                'valid' => false,
                'errorCode' => 'UNSUPPORTED_MEDIA_TYPE',
                'errorMessage' => '対応しているファイル形式は JPEG / PNG / WebP / GIF / MP4 のみです。',
            ];
        }
        $meta = self::ALLOWED_MIMES[$norm];
        $kind = $meta['kind'];
        $maxBytes = $kind === 'VIDEO' ? self::VIDEO_MAX_BYTES : self::IMAGE_MAX_BYTES;

        if ($fileSize <= 0 || $fileSize > $maxBytes) {
            return [
                'valid' => false,
                'errorCode' => 'FILE_TOO_LARGE',
                'errorMessage' => $kind === 'VIDEO'
                    ? '動画ファイルサイズは512MB以下にしてください。'
                    : '画像ファイルサイズは5MB以下にしてください。',
            ];
        }

        if ($kind === 'VIDEO' && $durationSeconds !== null && $durationSeconds > self::VIDEO_MAX_DURATION_SEC) {
            return [
                'valid' => false,
                'errorCode' => 'VIDEO_DURATION_EXCEEDED',
                'errorMessage' => '動画の長さは140秒以下にしてください。',
            ];
        }

        $hasExistingVideo = false;
        foreach ($existingMediaUrls as $u) {
            if (preg_match('/\.mp4(\?|$)/i', (string)$u)) {
                $hasExistingVideo = true;
            }
        }
        if ($kind === 'VIDEO' && count($existingMediaUrls) > 0) {
            return [
                'valid' => false,
                'errorCode' => 'MEDIA_MIX_NOT_ALLOWED',
                'errorMessage' => '動画と画像・複数動画の同時添付はできません。',
            ];
        }
        if ($kind === 'IMAGE' && $hasExistingVideo) {
            return [
                'valid' => false,
                'errorCode' => 'MEDIA_MIX_NOT_ALLOWED',
                'errorMessage' => '動画添付時に画像を追加することはできません。',
            ];
        }
        if ($kind === 'IMAGE' && count($existingMediaUrls) >= self::MAX_IMAGES_PER_POST) {
            return [
                'valid' => false,
                'errorCode' => 'TOO_MANY_IMAGES',
                'errorMessage' => '画像は最大4枚まで添付できます。',
            ];
        }

        return [
            'valid' => true,
            'normalizedMime' => $norm === 'image/jpg' ? 'image/jpeg' : $norm,
            'ext' => $meta['ext'],
            'kind' => $kind,
        ];
    }

    public static function createPresignedPut(
        string $userId,
        string $accountId,
        string $normalizedMime,
        string $ext,
        int $expiresSeconds = 600
    ): array {
        $cfg = self::getConfig();
        if ($cfg === null) {
            throw new RuntimeException('R2_NOT_CONFIGURED');
        }

        $objectKey = sprintf('x-driver/%s/%s/%s.%s', $userId, $accountId, XDriverHttp::uuidv4(), $ext);
        $parsed = parse_url($cfg['endpoint']);
        $host = (string)($parsed['host'] ?? '');
        $scheme = (string)($parsed['scheme'] ?? 'https');

        $now = new DateTimeImmutable('now', new DateTimeZone('UTC'));
        $amzDate = $now->format('Ymd\THis\Z');
        $dateStamp = $now->format('Ymd');
        $region = 'auto';
        $service = 's3';
        $credentialScope = "{$dateStamp}/{$region}/{$service}/aws4_request";

        $canonicalUri = '/' . rawurlencode($cfg['bucket']) . '/' . implode('/', array_map('rawurlencode', explode('/', $objectKey)));
        $queryParams = [
            'X-Amz-Algorithm' => 'AWS4-HMAC-SHA256',
            'X-Amz-Credential' => $cfg['accessKeyId'] . '/' . $credentialScope,
            'X-Amz-Date' => $amzDate,
            'X-Amz-Expires' => (string)$expiresSeconds,
            'X-Amz-SignedHeaders' => 'content-type;host',
        ];
        ksort($queryParams);
        $canonicalQuery = http_build_query($queryParams, '', '&', PHP_QUERY_RFC3986);

        $canonicalHeaders = "content-type:{$normalizedMime}\nhost:{$host}\n";
        $signedHeaders = 'content-type;host';
        $canonicalRequest = implode("\n", [
            'PUT',
            $canonicalUri,
            $canonicalQuery,
            $canonicalHeaders,
            $signedHeaders,
            'UNSIGNED-PAYLOAD',
        ]);

        $stringToSign = implode("\n", [
            'AWS4-HMAC-SHA256',
            $amzDate,
            $credentialScope,
            hash('sha256', $canonicalRequest),
        ]);

        $kDate = hash_hmac('sha256', $dateStamp, 'AWS4' . $cfg['secretAccessKey'], true);
        $kRegion = hash_hmac('sha256', $region, $kDate, true);
        $kService = hash_hmac('sha256', $service, $kRegion, true);
        $kSigning = hash_hmac('sha256', 'aws4_request', $kService, true);
        $signature = hash_hmac('sha256', $stringToSign, $kSigning);

        $uploadUrl = "{$scheme}://{$host}{$canonicalUri}?{$canonicalQuery}&X-Amz-Signature={$signature}";
        $publicUrl = $cfg['publicUrl'] . '/' . $objectKey;

        return [
            'uploadUrl' => $uploadUrl,
            'publicUrl' => $publicUrl,
            'objectKey' => $objectKey,
            'contentType' => $normalizedMime,
            'expiresIn' => $expiresSeconds,
        ];
    }

    public static function verifyOwnedPublicUrl(string $publicUrl, string $userId, string $accountId): ?string
    {
        $cfg = self::getConfig();
        $base = $cfg ? $cfg['publicUrl'] : rtrim(trim(XDriverEnv::get('R2_PUBLIC_URL', 'https://media.toolking.jp')), '/');
        $prefix = $base . "/x-driver/{$userId}/{$accountId}/";
        if (!str_starts_with($publicUrl, $prefix)) {
            return null;
        }
        $rel = substr($publicUrl, strlen($base) + 1);
        if (str_contains($rel, '..')) {
            return null;
        }
        return $rel;
    }

    public static function headPublicObject(string $publicUrl): array
    {
        $ch = curl_init($publicUrl);
        curl_setopt_array($ch, [
            CURLOPT_NOBODY => true,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_TIMEOUT => 10,
            CURLOPT_CONNECTTIMEOUT => 5,
        ]);
        curl_exec($ch);
        $httpCode = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $contentType = (string)(curl_getinfo($ch, CURLINFO_CONTENT_TYPE) ?: '');
        $contentLength = (int)curl_getinfo($ch, CURLINFO_CONTENT_LENGTH_DOWNLOAD);
        $err = curl_error($ch);
        curl_close($ch);

        return [
            'exists' => $httpCode >= 200 && $httpCode < 300,
            'httpCode' => $httpCode,
            'contentType' => $contentType,
            'contentLength' => $contentLength,
            'error' => $err,
        ];
    }
}
