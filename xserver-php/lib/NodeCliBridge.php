<?php
declare(strict_types=1);

/**
 * Strict Fixed-Allowlist Node.js CLI Bridge for X-Driver PHP 8.3 Management API.
 *
 * Security guarantees:
 * - Hardcoded allowlist of fixed `--action` values ONLY (no arbitrary command execution).
 * - Uses proc_open() with argv array (NO shell interpolation).
 * - Passes JSON payload strictly via STDIN pipe (never on argv / ps aux).
 * - Enforces bounded concurrency (max 4 concurrent bridge slots via flock) and 25s timeout.
 */
final class XDriverNodeCliBridge
{
    private const ALLOWED_ACTIONS = [
        'sync-schedule' => true,
        'x-fetch-url' => true,
        'threads-fetch-url' => true,
        'import-post' => true,
        'verify-provider' => true,
        'verify-credentials' => true,
        'media-usage' => true,
        'test-post' => true,
    ];

    public static function invoke(string $action, array $payload, int $timeoutSeconds = 25): array
    {
        if (!isset(self::ALLOWED_ACTIONS[$action])) {
            return ['status' => 400, 'body' => ['error' => 'Disallowed CLI bridge action']];
        }

        $nodeBin = XDriverEnv::get('XDRIVER_NODE_BIN', '/home/tkdzap/apps/x-driver/runtime/node/bin/node');
        $runnerJs = XDriverEnv::get('XDRIVER_CLI_RUNNER', '/home/tkdzap/apps/x-driver/cli/xserver-cli-runner.cjs');

        if (!is_file($nodeBin) || !is_file($runnerJs)) {
            return [
                'status' => 503,
                'body' => ['error' => 'CLI runtime is not available on this host'],
            ];
        }

        // Acquire one of 4 bounded concurrency slots to prevent unbounded process spawning
        $slotHandle = null;
        for ($i = 0; $i < 4; $i++) {
            $lockPath = sys_get_temp_dir() . DIRECTORY_SEPARATOR . "xdriver-cli-bridge-slot-{$i}.lock";
            $fh = @fopen($lockPath, 'c');
            if ($fh !== false && flock($fh, LOCK_EX | LOCK_NB)) {
                $slotHandle = $fh;
                break;
            }
            if ($fh !== false) {
                fclose($fh);
            }
        }
        if ($slotHandle === null) {
            return ['status' => 429, 'body' => ['error' => 'Server busy. Please retry in a moment.']];
        }

        try {
            $cmd = [$nodeBin, $runnerJs, '--mode=api-action', '--action=' . $action];
            $descriptors = [
                0 => ['pipe', 'r'],
                1 => ['pipe', 'w'],
                2 => ['pipe', 'w'],
            ];

            $proc = @proc_open($cmd, $descriptors, $pipes, dirname($runnerJs));
            if (!is_resource($proc)) {
                return ['status' => 500, 'body' => ['error' => 'Failed to start fixed CLI bridge']];
            }

            fwrite($pipes[0], json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
            fclose($pipes[0]);

            stream_set_blocking($pipes[1], false);
            stream_set_blocking($pipes[2], false);

            $stdout = '';
            $stderr = '';
            $deadline = microtime(true) + $timeoutSeconds;

            while (true) {
                $status = proc_get_status($proc);
                $stdout .= (string)stream_get_contents($pipes[1]);
                $stderr .= (string)stream_get_contents($pipes[2]);

                if (!$status['running']) {
                    break;
                }
                if (microtime(true) > $deadline) {
                    proc_terminate($proc, 9);
                    fclose($pipes[1]);
                    fclose($pipes[2]);
                    proc_close($proc);
                    return ['status' => 504, 'body' => ['error' => 'CLI action timed out']];
                }
                usleep(15000); // 15ms
            }

            $stdout .= (string)stream_get_contents($pipes[1]);
            $stderr .= (string)stream_get_contents($pipes[2]);
            fclose($pipes[1]);
            fclose($pipes[2]);
            proc_close($proc);

            // Parse last JSON line emitted by xserver-cli-runner.cjs
            $lines = array_values(array_filter(array_map('trim', explode("\n", trim($stdout)))));
            $lastLine = end($lines);
            $decoded = is_string($lastLine) ? json_decode($lastLine, true) : null;

            if (is_array($decoded) && isset($decoded['status'], $decoded['body']) && is_array($decoded['body'])) {
                return [
                    'status' => (int)$decoded['status'],
                    'body' => $decoded['body'],
                ];
            }

            return [
                'status' => 500,
                'body' => [
                    'error' => 'Invalid CLI bridge response',
                ],
            ];
        } finally {
            flock($slotHandle, LOCK_UN);
            fclose($slotHandle);
        }
    }
}
