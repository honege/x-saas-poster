<?php
declare(strict_types=1);

/**
 * X-Driver Dedicated MariaDB 10.5+ PDO Connector for Xserver Standard.
 * Uses dedicated DB & DB user strictly isolated from AutoWP / Auto-Threads / other tools.
 */
final class XDriverDb
{
    public static function connectFromEnv(): PDO
    {
        $url = getenv('DATABASE_URL') ?: '';
        if ($url !== '') {
            $parsed = parse_url($url);
            if ($parsed === false || empty($parsed['host']) || empty($parsed['path'])) {
                throw new RuntimeException('Invalid DATABASE_URL format.');
            }
            $host = $parsed['host'];
            $port = (int)($parsed['port'] ?? 3306);
            $dbName = ltrim($parsed['path'], '/');
            $user = isset($parsed['user']) ? urldecode($parsed['user']) : '';
            $pass = isset($parsed['pass']) ? urldecode($parsed['pass']) : '';
        } else {
            $host = getenv('XDRIVER_DB_HOST') ?: '127.0.0.1';
            $port = (int)(getenv('XDRIVER_DB_PORT') ?: 3306);
            $dbName = getenv('XDRIVER_DB_NAME') ?: '';
            $user = getenv('XDRIVER_DB_USER') ?: '';
            $pass = getenv('XDRIVER_DB_PASS') ?: '';
        }

        if ($dbName === '' || $user === '') {
            throw new RuntimeException('MariaDB connection credentials missing.');
        }

        $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $host, $port, $dbName);
        $pdo = new PDO($dsn, $user, $pass, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ]);
        $pdo->exec("SET time_zone = '+00:00'");
        return $pdo;
    }

    public static function isXDispatchEnabled(): bool
    {
        return strtolower(trim((string)(getenv('X_API_DISPATCH_ENABLED') ?: ''))) === 'true';
    }
}
