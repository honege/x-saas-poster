<?php
declare(strict_types=1);

/**
 * Loads X-Driver isolated .env file from outside web root (/home/tkdzap/apps/x-driver/.env).
 * Never exposes secret values in logs or responses.
 */
final class XDriverEnv
{
    private static bool $loaded = false;

    public static function load(?string $explicitPath = null): void
    {
        if (self::$loaded && $explicitPath === null) {
            return;
        }
        $path = $explicitPath
            ?? (getenv('XDRIVER_ENV_PATH') ?: '/home/tkdzap/apps/x-driver/.env');

        if (!is_file($path) || !is_readable($path)) {
            self::$loaded = true;
            return;
        }

        $lines = @file($path, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
        if (!is_array($lines)) {
            self::$loaded = true;
            return;
        }

        foreach ($lines as $rawLine) {
            $line = trim($rawLine);
            if ($line === '' || str_starts_with($line, '#')) {
                continue;
            }
            $eqPos = strpos($line, '=');
            if ($eqPos === false) {
                continue;
            }
            $key = trim(substr($line, 0, $eqPos));
            if ($key === '' || !preg_match('/^[A-Za-z_][A-Za-z0-9_]*$/', $key)) {
                continue;
            }
            $val = trim(substr($line, $eqPos + 1));
            if (
                (str_starts_with($val, '"') && str_ends_with($val, '"') && strlen($val) >= 2) ||
                (str_starts_with($val, "'") && str_ends_with($val, "'") && strlen($val) >= 2)
            ) {
                $val = substr($val, 1, -1);
                $val = str_replace(['\\"', '\\\\'], ['"', '\\'], $val);
            }
            // Do not clobber explicit process env overrides (useful in isolated tests)
            if (getenv($key) === false) {
                putenv($key . '=' . $val);
                $_ENV[$key] = $val;
            }
        }

        self::$loaded = true;
    }

    public static function get(string $key, string $default = ''): string
    {
        $val = getenv($key);
        if ($val === false) {
            return $default;
        }
        return (string)$val;
    }

    public static function getBool(string $key, bool $default = false): bool
    {
        $raw = strtolower(trim(self::get($key, $default ? 'true' : 'false')));
        return $raw === 'true' || $raw === '1';
    }
}
