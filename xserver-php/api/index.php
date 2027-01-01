<?php
declare(strict_types=1);
ini_set('display_errors', '0');

/**
 * X-Driver PHP 8.3 Management API Front Controller for Xserver Standard.
 *
 * Routes all `/api/*` management endpoints matching existing Next.js Route Handlers.
 * - Blocks `/api/cron/*` over public HTTP (403) — Crons run strictly via local Xserver CLI + flock.
 * - Enforces Same-Origin CSRF check, rate limiting, authenticated session + DB user check,
 *   strict User/Account ownership, PDO prepared statements, and zero secret leakage.
 */

$libDir = dirname(__DIR__) . '/lib';
$handlerDir = __DIR__ . '/handlers';

require_once $libDir . '/Env.php';
require_once $libDir . '/Db.php';
require_once $libDir . '/Crypto.php';
require_once $libDir . '/Http.php';
require_once $libDir . '/Security.php';
require_once $libDir . '/R2SigV4.php';
require_once $libDir . '/NodeCliBridge.php';

require_once $handlerDir . '/AuthHandler.php';
require_once $handlerDir . '/AccountsHandler.php';
require_once $handlerDir . '/ContentHandler.php';
require_once $handlerDir . '/MediaAndImportHandler.php';

XDriverEnv::load();

try {
    $method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
    if ($method === 'OPTIONS') {
        http_response_code(204);
        exit;
    }

    $rawUri = (string)($_SERVER['REQUEST_URI'] ?? '/');
    $path = (string)(parse_url($rawUri, PHP_URL_PATH) ?? '/');

    // Normalize optional staging subdirectory prefix (e.g. /x-driver-staging/api/... -> /api/...)
    $apiPos = strpos($path, '/api/');
    if ($apiPos === false) {
        if (str_ends_with($path, '/api')) {
            XDriverHttp::json(['status' => 'ok', 'service' => 'x-driver-php-api']);
        }
        XDriverHttp::json(['error' => 'Not found'], 404);
    }
    $apiPath = rtrim(substr($path, $apiPos), '/');

    // 1. Public health check (no secrets, no DB writes)
    if ($method === 'GET' && $apiPath === '/api/health') {
        XDriverHttp::json([
            'ok' => true,
            'runtime' => 'php-' . PHP_VERSION,
            'dispatchEnabled' => XDriverDb::isXDispatchEnabled(),
        ]);
    }

    // 2. Strictly block /api/cron/* from public web requests (local CLI + flock ONLY)
    if (str_starts_with($apiPath, '/api/cron')) {
        XDriverHttp::json([
            'error' => 'Cron endpoints are disabled on public HTTP. Use local Xserver CLI.',
        ], 403);
    }

    // 3. Enforce Same-Origin CSRF & global API rate limit
    XDriverSecurity::enforceSameOriginCsrf();
    XDriverSecurity::enforceRateLimit('api_general', 180, 60);

    // 4. Connect to isolated X-Driver MariaDB via PDO
    $pdo = XDriverDb::connectFromEnv();

    // 5. Public/Auth routes (/api/auth/*)
    if (str_starts_with($apiPath, '/api/auth/')) {
        $subPath = substr($apiPath, strlen('/api/auth'));
        XDriverAuthHandler::handle($pdo, $method, $subPath);
    }

    // 6. All remaining management API routes require authenticated user session!
    $user = XDriverSecurity::requireUser($pdo);

    // --- Global Settings ---
    if ($apiPath === '/api/global-settings') {
        XDriverAccountsHandler::globalSettings($pdo, $user, $method);
    }
    if ($apiPath === '/api/global-settings/apply' && $method === 'POST') {
        XDriverAccountsHandler::applyGlobalSettings($pdo, $user);
    }

    // --- Accounts Collection & Overview ---
    if ($apiPath === '/api/accounts') {
        if ($method === 'GET') {
            XDriverAccountsHandler::listAccounts($pdo, $user);
        }
        if ($method === 'POST') {
            XDriverAccountsHandler::createAccount($pdo, $user);
        }
        XDriverHttp::json(['error' => 'Method not allowed'], 405);
    }
    if ($apiPath === '/api/accounts/overview' && $method === 'GET') {
        XDriverAccountsHandler::overview($pdo, $user);
    }
    if ($apiPath === '/api/accounts/verify' && $method === 'POST') {
        XDriverMediaAndImportHandler::verifyCredentials($pdo, $user);
    }
    if ($apiPath === '/api/accounts/developer-app') {
        XDriverHttp::json(['configured' => false, 'message' => 'BYOK個別キー設定をご利用ください。']);
    }

    // --- Media Upload & Usage & Post Copy/Import ---
    if ($apiPath === '/api/upload/presigned' && $method === 'POST') {
        XDriverMediaAndImportHandler::uploadPresigned($pdo, $user);
    }
    if ($apiPath === '/api/upload/verify' && $method === 'POST') {
        XDriverMediaAndImportHandler::uploadVerify($pdo, $user);
    }
    if ($apiPath === '/api/media/usage' && $method === 'GET') {
        XDriverMediaAndImportHandler::mediaUsage($pdo, $user);
    }
    if ($apiPath === '/api/x/fetch-url' && $method === 'POST') {
        XDriverMediaAndImportHandler::xFetchUrl($pdo, $user);
    }
    if ($apiPath === '/api/threads/fetch-url' && $method === 'POST') {
        XDriverMediaAndImportHandler::threadsFetchUrl($pdo, $user);
    }

    // --- Top-level /api/targets (user-scoped) ---
    if ($apiPath === '/api/targets' && $method === 'GET') {
        $stmt = $pdo->prepare(
            'SELECT t.* FROM `TargetAccount` t
             INNER JOIN `XAccount` xa ON xa.`id` = t.`xAccountId`
             WHERE xa.`userId` = ? ORDER BY t.`createdAt` DESC'
        );
        $stmt->execute([(string)$user['id']]);
        XDriverHttp::json($stmt->fetchAll());
    }

    // --- Legacy /api/normal-posts/{accountId} ---
    if (preg_match('#^/api/normal-posts/([^/]+)$#', $apiPath, $m)) {
        XDriverContentHandler::normalPosts($pdo, $user, urldecode($m[1]), $method);
    }

    // --- Scoped Account Routes: /api/accounts/{accountId}[/sub...] ---
    if (preg_match('#^/api/accounts/([^/]+)(/.*)?$#', $apiPath, $m)) {
        $accountId = urldecode($m[1]);
        $sub = $m[2] ?? '';

        if ($sub === '') {
            if ($method === 'GET') {
                XDriverAccountsHandler::getAccount($pdo, $user, $accountId);
            }
            if ($method === 'PUT' || $method === 'PATCH' || $method === 'POST') {
                XDriverAccountsHandler::updateAccount($pdo, $user, $accountId);
            }
            if ($method === 'DELETE') {
                XDriverAccountsHandler::deleteAccount($pdo, $user, $accountId);
            }
            XDriverHttp::json(['error' => 'Method not allowed'], 405);
        }

        if ($sub === '/summary' && $method === 'GET') {
            XDriverAccountsHandler::summary($pdo, $user, $accountId);
        }
        if ($sub === '/schedule') {
            XDriverAccountsHandler::schedule($pdo, $user, $accountId, $method);
        }
        if ($sub === '/reply-settings') {
            XDriverAccountsHandler::replySettings($pdo, $user, $accountId, $method);
        }
        if ($sub === '/stock') {
            XDriverContentHandler::stock($pdo, $user, $accountId, $method);
        }
        if ($sub === '/stock/clear' && ($method === 'GET' || $method === 'POST' || $method === 'DELETE')) {
            XDriverContentHandler::stockClear($pdo, $user, $accountId, $method);
        }
        if ($sub === '/stock/bulk' && $method === 'POST') {
            XDriverContentHandler::stockBulk($pdo, $user, $accountId);
        }
        if ($sub === '/stock/settings') {
            if ($method === 'GET') {
                XDriverAccountsHandler::getAccount($pdo, $user, $accountId);
            }
            XDriverAccountsHandler::updateAccount($pdo, $user, $accountId);
        }
        if ($sub === '/queue') {
            XDriverContentHandler::queue($pdo, $user, $accountId, $method);
        }
        if ($sub === '/logs' && $method === 'GET') {
            XDriverContentHandler::logs($pdo, $user, $accountId);
        }
        if ($sub === '/timeline' && $method === 'GET') {
            XDriverContentHandler::timeline($pdo, $user, $accountId);
        }
        if ($sub === '/comments') {
            XDriverContentHandler::comments($pdo, $user, $accountId, $method);
        }
        if (preg_match('#^/comments/([^/]+)$#', $sub, $cm)) {
            XDriverContentHandler::comments($pdo, $user, $accountId, $method, urldecode($cm[1]));
        }
        if ($sub === '/targets') {
            XDriverContentHandler::targets($pdo, $user, $accountId, $method);
        }
        if (preg_match('#^/targets/([^/]+)$#', $sub, $tm)) {
            if ($tm[1] === 'fetch' && $method === 'POST') {
                XDriverHttp::json([
                    'success' => false,
                    'error' => '全体送信停止中のため外部ターゲット取得は一時停止しています。',
                ], 403);
            }
            XDriverContentHandler::targets($pdo, $user, $accountId, $method, urldecode($tm[1]));
        }
        if ($sub === '/target-tweet-stocks' && $method === 'GET') {
            XDriverContentHandler::targetTweetStocks($pdo, $user, $accountId);
        }
        if ($sub === '/import-post' && $method === 'POST') {
            XDriverMediaAndImportHandler::importPost($pdo, $user, $accountId);
        }
        if ($sub === '/test-post' || $sub === '/twitterapis-test-post') {
            XDriverMediaAndImportHandler::testPostBlocked($pdo, $user, $accountId);
        }
    }

    // --- Stripe checkout (non-destructive informational fallback when Stripe key not staged) ---
    if ($apiPath === '/api/stripe/checkout' && $method === 'POST') {
        XDriverHttp::json([
            'error' => '課金決済は現在移行メンテナンス中です。本番切替後に利用可能になります。',
        ], 503);
    }

    XDriverHttp::json(['error' => 'API endpoint not found'], 404);
} catch (PDOException $e) {
    error_log('[XDRIVER_PHP_API_DB_ERROR] ' . $e->getCode());
    XDriverHttp::json(['error' => 'Database error occurred'], 500);
} catch (Throwable $e) {
    error_log('[XDRIVER_PHP_API_ERROR] ' . $e->getMessage());
    XDriverHttp::json(['error' => 'Internal server error'], 500);
}
