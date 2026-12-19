<?php
declare(strict_types=1);

/**
 * NextAuth v4 wire-compatible Authentication Handler for X-Driver PHP 8.3 API.
 * Preserves existing User.id (never breaks XAccount / Stock / PostJob / PostLog links).
 * Supports Email+Password (bcrypt compatible with bcryptjs) and Google OAuth 2.0.
 */
final class XDriverAuthHandler
{
    public static function handle(PDO $pdo, string $method, string $subPath): void
    {
        // GET /api/auth/providers
        if ($method === 'GET' && $subPath === '/providers') {
            $baseUrl = rtrim(XDriverEnv::get('NEXTAUTH_URL', self::currentOrigin()), '/');
            $providers = [
                'credentials' => [
                    'id' => 'credentials',
                    'name' => 'メールアドレス',
                    'type' => 'credentials',
                    'signinUrl' => $baseUrl . '/api/auth/signin/credentials',
                    'callbackUrl' => $baseUrl . '/api/auth/callback/credentials',
                ],
            ];
            if (self::hasGoogleOAuth()) {
                $providers['google'] = [
                    'id' => 'google',
                    'name' => 'Google',
                    'type' => 'oauth',
                    'signinUrl' => $baseUrl . '/api/auth/signin/google',
                    'callbackUrl' => $baseUrl . '/api/auth/callback/google',
                ];
            }
            XDriverHttp::json($providers);
        }

        // GET /api/auth/csrf
        if ($method === 'GET' && $subPath === '/csrf') {
            $token = XDriverSecurity::ensureCsrfToken();
            XDriverHttp::json(['csrfToken' => $token]);
        }

        // GET /api/auth/session
        if ($method === 'GET' && $subPath === '/session') {
            $auth = XDriverSecurity::getAuthenticatedUser($pdo);
            if ($auth === null) {
                XDriverHttp::json(new stdClass());
            }
            if (!empty($auth['invalidUser']) || empty($auth['user'])) {
                XDriverHttp::json([
                    'user' => ['id' => ''],
                    'invalidUser' => true,
                    'expires' => gmdate('Y-m-d\TH:i:s.000\Z', time()),
                ]);
            }
            $u = $auth['user'];
            XDriverHttp::json([
                'user' => [
                    'id' => (string)$u['id'],
                    'name' => $u['name'] ?? null,
                    'email' => $u['email'] ?? null,
                    'subscriptionTier' => (string)($u['subscriptionTier'] ?? 'FREE'),
                ],
                'expires' => gmdate('Y-m-d\TH:i:s.000\Z', (int)($auth['exp'] ?? (time() + 3600))),
            ]);
        }

        // POST /api/auth/callback/credentials
        if ($method === 'POST' && ($subPath === '/callback/credentials' || $subPath === '/signin/credentials')) {
            XDriverSecurity::enforceRateLimit('auth_login', 20, 60);
            $body = XDriverHttp::readFormOrJsonBody();
            $csrf = isset($body['csrfToken']) ? (string)$body['csrfToken'] : (string)($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '');
            if ($csrf !== '' && !XDriverSecurity::verifyCsrfTokenValue($csrf)) {
                XDriverHttp::json(['error' => 'CSRF token mismatch', 'url' => '/login?error=CSRF'], 403);
            }

            $email = strtolower(trim((string)($body['email'] ?? '')));
            $password = (string)($body['password'] ?? '');
            if ($email === '' || $password === '') {
                XDriverHttp::json([
                    'error' => 'メールアドレスとパスワードを入力してください',
                    'url' => '/login?error=CredentialsSignin',
                ], 401);
            }

            $stmt = $pdo->prepare('SELECT `id`, `name`, `email`, `password`, `subscriptionTier` FROM `User` WHERE `email` = ? LIMIT 1');
            $stmt->execute([$email]);
            $user = $stmt->fetch();

            if (!$user || empty($user['password']) || !password_verify($password, (string)$user['password'])) {
                XDriverHttp::json([
                    'error' => 'CredentialsSignin',
                    'url' => '/login?error=CredentialsSignin',
                ], 401);
            }

            XDriverSecurity::issueSessionCookie($user);
            $callbackUrl = self::sanitizeCallbackUrl((string)($body['callbackUrl'] ?? '/dashboard'));
            XDriverHttp::json([
                'ok' => true,
                'status' => 200,
                'url' => $callbackUrl,
            ]);
        }

        // POST /api/auth/signout
        if ($method === 'POST' && $subPath === '/signout') {
            $body = XDriverHttp::readFormOrJsonBody();
            $csrf = isset($body['csrfToken']) ? (string)$body['csrfToken'] : (string)($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '');
            if ($csrf !== '' && !XDriverSecurity::verifyCsrfTokenValue($csrf)) {
                XDriverHttp::json(['error' => 'CSRF token mismatch'], 403);
            }
            XDriverSecurity::clearSessionCookie();
            $callbackUrl = self::sanitizeCallbackUrl((string)($body['callbackUrl'] ?? '/login'));
            XDriverHttp::json(['url' => $callbackUrl]);
        }

        // POST /api/auth/register
        if ($method === 'POST' && $subPath === '/register') {
            XDriverSecurity::enforceRateLimit('auth_register', 10, 60);
            $body = XDriverHttp::readJsonBody();
            $email = strtolower(trim((string)($body['email'] ?? '')));
            $password = (string)($body['password'] ?? '');
            $name = trim((string)($body['name'] ?? ''));

            if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
                XDriverHttp::json(['error' => '有効なメールアドレスを入力してください。'], 400);
            }
            if (strlen($password) < 8) {
                XDriverHttp::json(['error' => 'パスワードは8文字以上にしてください。'], 400);
            }

            $check = $pdo->prepare('SELECT `id` FROM `User` WHERE `email` = ? LIMIT 1');
            $check->execute([$email]);
            if ($check->fetch()) {
                XDriverHttp::json(['error' => 'このメールアドレスは既に登録されています。'], 409);
            }

            $userId = XDriverHttp::uuidv4();
            $hash = password_hash($password, PASSWORD_BCRYPT, ['cost' => 10]);
            $now = XDriverHttp::nowUtcDb();
            $ins = $pdo->prepare(
                'INSERT INTO `User` (`id`, `name`, `email`, `password`, `subscriptionTier`, `createdAt`, `updatedAt`)
                 VALUES (?, ?, ?, ?, ?, ?, ?)'
            );
            $ins->execute([$userId, $name !== '' ? $name : null, $email, $hash, 'FREE', $now, $now]);

            XDriverHttp::json(['success' => true, 'userId' => $userId], 201);
        }

        // GET/POST /api/auth/signin/google
        if (($method === 'GET' || $method === 'POST') && $subPath === '/signin/google') {
            if (!self::hasGoogleOAuth()) {
                XDriverHttp::json(['error' => 'Google OAuth is not configured on this server.'], 503);
            }
            $state = bin2hex(random_bytes(24));
            $signedState = XDriverSecurity::signToken(['state' => $state, 'exp' => time() + 600]);
            setcookie('xdriver_oauth_state', $signedState, [
                'expires' => time() + 600,
                'path' => '/',
                'secure' => XDriverSecurity::isHttps(),
                'httponly' => true,
                'samesite' => 'Lax',
            ]);
            $redirectUri = rtrim(self::currentOrigin(), '/') . '/api/auth/callback/google';
            $authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' . http_build_query([
                'client_id' => XDriverEnv::get('GOOGLE_CLIENT_ID'),
                'redirect_uri' => $redirectUri,
                'response_type' => 'code',
                'scope' => 'openid email profile',
                'state' => $state,
                'prompt' => 'select_account',
            ]);
            if ($method === 'POST') {
                XDriverHttp::json(['url' => $authUrl]);
            }
            header('Location: ' . $authUrl, true, 302);
            exit;
        }

        // GET /api/auth/callback/google
        if ($method === 'GET' && $subPath === '/callback/google') {
            if (!self::hasGoogleOAuth()) {
                header('Location: /login?error=OAuthConfig', true, 302);
                exit;
            }
            $code = trim((string)($_GET['code'] ?? ''));
            $state = trim((string)($_GET['state'] ?? ''));
            $stateCookie = (string)($_COOKIE['xdriver_oauth_state'] ?? '');
            $verified = $stateCookie !== '' ? XDriverSecurity::verifyToken($stateCookie) : null;
            if ($code === '' || $state === '' || $verified === null || !hash_equals((string)($verified['state'] ?? ''), $state)) {
                header('Location: /login?error=OAuthState', true, 302);
                exit;
            }

            $redirectUri = rtrim(self::currentOrigin(), '/') . '/api/auth/callback/google';
            $tokenRes = self::postForm('https://oauth2.googleapis.com/token', [
                'code' => $code,
                'client_id' => XDriverEnv::get('GOOGLE_CLIENT_ID'),
                'client_secret' => XDriverEnv::get('GOOGLE_CLIENT_SECRET'),
                'redirect_uri' => $redirectUri,
                'grant_type' => 'authorization_code',
            ]);
            $accessToken = (string)($tokenRes['access_token'] ?? '');
            if ($accessToken === '') {
                header('Location: /login?error=OAuthToken', true, 302);
                exit;
            }

            $userInfo = self::getJsonWithBearer('https://www.googleapis.com/oauth2/v3/userinfo', $accessToken);
            $email = strtolower(trim((string)($userInfo['email'] ?? '')));
            $name = trim((string)($userInfo['name'] ?? ''));
            if ($email === '' || empty($userInfo['email_verified'])) {
                header('Location: /login?error=OAuthEmailUnverified', true, 302);
                exit;
            }

            // Preserve existing User.id by matching normalized email!
            $stmt = $pdo->prepare('SELECT `id`, `name`, `email`, `subscriptionTier` FROM `User` WHERE `email` = ? LIMIT 1');
            $stmt->execute([$email]);
            $user = $stmt->fetch();

            if (!$user) {
                $userId = XDriverHttp::uuidv4();
                $now = XDriverHttp::nowUtcDb();
                $ins = $pdo->prepare(
                    'INSERT INTO `User` (`id`, `name`, `email`, `subscriptionTier`, `createdAt`, `updatedAt`)
                     VALUES (?, ?, ?, ?, ?, ?)'
                );
                $ins->execute([$userId, $name !== '' ? $name : null, $email, 'FREE', $now, $now]);
                $user = ['id' => $userId, 'name' => $name, 'email' => $email, 'subscriptionTier' => 'FREE'];
            }

            XDriverSecurity::issueSessionCookie($user);
            header('Location: /dashboard', true, 302);
            exit;
        }

        // GET /api/auth/log or /api/auth/_log (next-auth client telemetry no-op)
        if ($subPath === '/_log') {
            XDriverHttp::json(['ok' => true]);
        }

        XDriverHttp::json(['error' => 'Auth endpoint not found'], 404);
    }

    private static function hasGoogleOAuth(): bool
    {
        $cid = trim(XDriverEnv::get('GOOGLE_CLIENT_ID', ''));
        $csec = trim(XDriverEnv::get('GOOGLE_CLIENT_SECRET', ''));
        return $cid !== '' && $csec !== '' && $cid !== 'mock_client_id';
    }

    private static function currentOrigin(): string
    {
        $scheme = XDriverSecurity::isHttps() ? 'https' : 'http';
        $host = $_SERVER['HTTP_HOST'] ?? 'localhost';
        return $scheme . '://' . $host;
    }

    private static function sanitizeCallbackUrl(string $url): string
    {
        $trimmed = trim($url);
        if ($trimmed === '') {
            return '/dashboard';
        }
        if (str_starts_with($trimmed, '/') && !str_starts_with($trimmed, '//')) {
            return $trimmed;
        }
        $parsed = parse_url($trimmed);
        $host = strtolower((string)($parsed['host'] ?? ''));
        $currHost = strtolower((string)($_SERVER['HTTP_HOST'] ?? ''));
        $currHostNoPort = explode(':', $currHost)[0];
        if ($host !== '' && ($host === $currHost || $host === $currHostNoPort)) {
            $path = (string)($parsed['path'] ?? '/dashboard');
            $q = isset($parsed['query']) ? ('?' . $parsed['query']) : '';
            return $path . $q;
        }
        return '/dashboard';
    }

    private static function postForm(string $url, array $fields): array
    {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => http_build_query($fields),
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 15,
            CURLOPT_HTTPHEADER => ['Content-Type: application/x-www-form-urlencoded'],
        ]);
        $raw = curl_exec($ch);
        curl_close($ch);
        $dec = is_string($raw) ? json_decode($raw, true) : null;
        return is_array($dec) ? $dec : [];
    }

    private static function getJsonWithBearer(string $url, string $token): array
    {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 15,
            CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $token],
        ]);
        $raw = curl_exec($ch);
        curl_close($ch);
        $dec = is_string($raw) ? json_decode($raw, true) : null;
        return is_array($dec) ? $dec : [];
    }
}
