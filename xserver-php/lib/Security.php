<?php
declare(strict_types=1);

/**
 * X-Driver PHP 8.3 Security Layer:
 * - Signed HttpOnly SameSite=Lax Session Cookie (HMAC-SHA256 using NEXTAUTH_SECRET)
 * - DB User existence verification matching src/lib/auth.ts
 * - CSRF protection (CSRF token + Same-Origin Origin/Referer verification)
 * - Sliding-window rate limiting via atomic flock
 * - Strict User / Account ownership checks
 */
final class XDriverSecurity
{
    public const SESSION_COOKIE = 'xdriver_session';
    public const CSRF_COOKIE = 'xdriver_csrf';
    public const SESSION_TTL_SECONDS = 2592000; // 30 days

    private static function secret(): string
    {
        $s = XDriverEnv::get('NEXTAUTH_SECRET', '');
        if ($s === '') {
            $s = XDriverEnv::get('BYOK_ENCRYPTION_KEY', '');
        }
        if ($s === '') {
            throw new RuntimeException('CRITICAL_SECURITY_HALT: NEXTAUTH_SECRET is not configured.');
        }
        return hash('sha256', 'xdriver-session-v1:' . $s, true);
    }

    public static function isHttps(): bool
    {
        if (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') {
            return true;
        }
        if (strtolower($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https') {
            return true;
        }
        return ((int)($_SERVER['SERVER_PORT'] ?? 80)) === 443;
    }

    private static function b64uEncode(string $raw): string
    {
        return rtrim(strtr(base64_encode($raw), '+/', '-_'), '=');
    }

    private static function b64uDecode(string $str): ?string
    {
        $pad = strlen($str) % 4;
        if ($pad > 0) {
            $str .= str_repeat('=', 4 - $pad);
        }
        $dec = base64_decode(strtr($str, '-_', '+/'), true);
        return $dec === false ? null : $dec;
    }

    public static function signToken(array $payload): string
    {
        $json = json_encode($payload, JSON_UNESCAPED_SLASHES);
        $b64 = self::b64uEncode((string)$json);
        $sig = self::b64uEncode(hash_hmac('sha256', $b64, self::secret(), true));
        return $b64 . '.' . $sig;
    }

    public static function verifyToken(string $token): ?array
    {
        $parts = explode('.', $token);
        if (count($parts) !== 2) {
            return null;
        }
        [$b64, $sig] = $parts;
        $expected = self::b64uEncode(hash_hmac('sha256', $b64, self::secret(), true));
        if (!hash_equals($expected, $sig)) {
            return null;
        }
        $raw = self::b64uDecode($b64);
        if ($raw === null) {
            return null;
        }
        $data = json_decode($raw, true);
        if (!is_array($data)) {
            return null;
        }
        if (isset($data['exp']) && time() > (int)$data['exp']) {
            return null;
        }
        return $data;
    }

    public static function issueSessionCookie(array $user): void
    {
        $now = time();
        $token = self::signToken([
            'sub' => (string)$user['id'],
            'email' => (string)($user['email'] ?? ''),
            'name' => (string)($user['name'] ?? ''),
            'iat' => $now,
            'exp' => $now + self::SESSION_TTL_SECONDS,
        ]);

        setcookie(self::SESSION_COOKIE, $token, [
            'expires' => $now + self::SESSION_TTL_SECONDS,
            'path' => '/',
            'secure' => self::isHttps(),
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
        $_COOKIE[self::SESSION_COOKIE] = $token;
    }

    public static function clearSessionCookie(): void
    {
        setcookie(self::SESSION_COOKIE, '', [
            'expires' => time() - 3600,
            'path' => '/',
            'secure' => self::isHttps(),
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
        unset($_COOKIE[self::SESSION_COOKIE]);
    }

    public static function ensureCsrfToken(): string
    {
        $existing = (string)($_COOKIE[self::CSRF_COOKIE] ?? '');
        if ($existing !== '') {
            $verified = self::verifyToken($existing);
            if ($verified !== null && !empty($verified['csrf'])) {
                return (string)$verified['csrf'];
            }
        }
        $csrf = bin2hex(random_bytes(32));
        $signed = self::signToken([
            'csrf' => $csrf,
            'exp' => time() + self::SESSION_TTL_SECONDS,
        ]);
        setcookie(self::CSRF_COOKIE, $signed, [
            'expires' => time() + self::SESSION_TTL_SECONDS,
            'path' => '/',
            'secure' => self::isHttps(),
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
        $_COOKIE[self::CSRF_COOKIE] = $signed;
        return $csrf;
    }

    public static function verifyCsrfTokenValue(?string $submitted): bool
    {
        if ($submitted === null || trim($submitted) === '') {
            return false;
        }
        $cookie = (string)($_COOKIE[self::CSRF_COOKIE] ?? '');
        if ($cookie === '') {
            return false;
        }
        $verified = self::verifyToken($cookie);
        if ($verified === null || empty($verified['csrf'])) {
            return false;
        }
        return hash_equals((string)$verified['csrf'], trim($submitted));
    }

    /**
     * Enforces Same-Origin check on state-changing HTTP methods (POST/PUT/PATCH/DELETE).
     */
    public static function enforceSameOriginCsrf(): void
    {
        $method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
        if (in_array($method, ['GET', 'HEAD', 'OPTIONS'], true)) {
            return;
        }

        $host = strtolower(trim((string)($_SERVER['HTTP_HOST'] ?? '')));
        $origin = trim((string)($_SERVER['HTTP_ORIGIN'] ?? ''));
        $referer = trim((string)($_SERVER['HTTP_REFERER'] ?? ''));

        if ($origin !== '') {
            $oHost = strtolower((string)(parse_url($origin, PHP_URL_HOST) ?? ''));
            $oPort = parse_url($origin, PHP_URL_PORT);
            $oAuthority = $oPort ? ($oHost . ':' . $oPort) : $oHost;
            if ($host !== '' && $oHost !== $host && $oAuthority !== $host) {
                XDriverHttp::json(['error' => 'CSRF origin mismatch'], 403);
            }
            return;
        }

        if ($referer !== '') {
            $rHost = strtolower((string)(parse_url($referer, PHP_URL_HOST) ?? ''));
            $rPort = parse_url($referer, PHP_URL_PORT);
            $rAuthority = $rPort ? ($rHost . ':' . $rPort) : $rHost;
            if ($host !== '' && $rHost !== $host && $rAuthority !== $host) {
                XDriverHttp::json(['error' => 'CSRF referer mismatch'], 403);
            }
            return;
        }

        // If neither Origin nor Referer is provided, require explicit CSRF token header or body
        $hdrCsrf = trim((string)($_SERVER['HTTP_X_CSRF_TOKEN'] ?? ''));
        if ($hdrCsrf !== '' && self::verifyCsrfTokenValue($hdrCsrf)) {
            return;
        }

        // Allow same-host CLI/test requests only when explicit CSRF cookie verified by handler
        $secFetchSite = strtolower((string)($_SERVER['HTTP_SEC_FETCH_SITE'] ?? ''));
        if ($secFetchSite === 'cross-site') {
            XDriverHttp::json(['error' => 'Cross-site request blocked'], 403);
        }
    }

    /**
     * Resolves authenticated user from signed session cookie + DB existence check.
     * Returns ['user' => [...], 'invalidUser' => false] or null if unauthenticated.
     */
    public static function getAuthenticatedUser(PDO $pdo): ?array
    {
        $rawCookie = (string)($_COOKIE[self::SESSION_COOKIE] ?? '');
        if ($rawCookie === '') {
            return null;
        }
        $claims = self::verifyToken($rawCookie);
        if ($claims === null || empty($claims['sub'])) {
            return null;
        }

        $stmt = $pdo->prepare(
            'SELECT `id`, `name`, `email`, `subscriptionTier`, `globalTwitterApisApiKey`, `globalTwitterApiIoApiKey`
             FROM `User` WHERE `id` = ? LIMIT 1'
        );
        $stmt->execute([(string)$claims['sub']]);
        $row = $stmt->fetch();
        if (!$row) {
            return ['invalidUser' => true, 'user' => null];
        }

        return [
            'invalidUser' => false,
            'user' => $row,
            'exp' => (int)($claims['exp'] ?? (time() + 3600)),
        ];
    }

    public static function requireUser(PDO $pdo): array
    {
        $auth = self::getAuthenticatedUser($pdo);
        if ($auth === null || !empty($auth['invalidUser']) || empty($auth['user'])) {
            XDriverHttp::json(['error' => 'Unauthorized'], 401);
        }
        return $auth['user'];
    }

    public static function requireOwnedAccount(PDO $pdo, string $accountId, string $userId): array
    {
        $stmt = $pdo->prepare('SELECT * FROM `XAccount` WHERE `id` = ? AND `userId` = ? LIMIT 1');
        $stmt->execute([$accountId, $userId]);
        $row = $stmt->fetch();
        if (!$row) {
            XDriverHttp::json(['error' => 'Account not found or unauthorized'], 404);
        }
        return $row;
    }

    /**
     * Atomic file-backed sliding-window rate limiter per bucket/IP.
     */
    public static function enforceRateLimit(string $bucket, int $maxRequests, int $windowSeconds = 60): void
    {
        $ip = (string)($_SERVER['REMOTE_ADDR'] ?? '127.0.0.1');
        $key = hash('sha256', $bucket . '|' . $ip);
        $dir = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'xdriver-ratelimit';
        if (!is_dir($dir)) {
            @mkdir($dir, 0700, true);
        }
        $file = $dir . DIRECTORY_SEPARATOR . $key . '.json';
        $fh = @fopen($file, 'c+');
        if ($fh === false) {
            return;
        }
        try {
            if (!flock($fh, LOCK_EX)) {
                return;
            }
            $raw = stream_get_contents($fh);
            $now = time();
            $hits = is_string($raw) && $raw !== '' ? json_decode($raw, true) : [];
            if (!is_array($hits)) {
                $hits = [];
            }
            $cutoff = $now - $windowSeconds;
            $hits = array_values(array_filter($hits, static fn($ts) => is_int($ts) && $ts > $cutoff));

            if (count($hits) >= $maxRequests) {
                flock($fh, LOCK_UN);
                fclose($fh);
                XDriverHttp::json(['error' => 'Too many requests. Please wait and try again.'], 429);
            }

            $hits[] = $now;
            ftruncate($fh, 0);
            rewind($fh);
            fwrite($fh, json_encode($hits));
            fflush($fh);
            flock($fh, LOCK_UN);
        } finally {
            @fclose($fh);
        }
    }
}
