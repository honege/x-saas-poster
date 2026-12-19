<?php
declare(strict_types=1);

/**
 * X-Driver AES-256-GCM Encryption Compatibility Layer (PHP 8.2/8.3)
 * 100% byte-compatible with src/lib/crypto.ts (`enc:v1:<iv_hex>:<tag_hex>:<cipher_hex>`).
 * Key derivation: SHA-256(BYOK_ENCRYPTION_KEY || ENCRYPTION_KEY || NEXTAUTH_SECRET).
 */
final class XDriverCrypto
{
    private const PREFIX = 'enc:v1:';

    public static function deriveMasterKey(?string $secret = null): string
    {
        $raw = $secret
            ?? (getenv('BYOK_ENCRYPTION_KEY') ?: null)
            ?? (getenv('ENCRYPTION_KEY') ?: null)
            ?? (getenv('NEXTAUTH_SECRET') ?: null);

        if ($raw === null || trim($raw) === '') {
            throw new RuntimeException('CRITICAL_SECURITY_HALT: BYOK_ENCRYPTION_KEY is not configured.');
        }

        return hash('sha256', trim($raw), true); // 32 raw bytes
    }

    public static function encrypt(string $plainText, ?string $secret = null): string
    {
        if ($plainText === '' || str_starts_with($plainText, self::PREFIX)) {
            return $plainText;
        }
        $key = self::deriveMasterKey($secret);
        $iv = random_bytes(12); // 96-bit GCM IV
        $tag = '';
        $cipherRaw = openssl_encrypt(
            $plainText,
            'aes-256-gcm',
            $key,
            OPENSSL_RAW_DATA,
            $iv,
            $tag,
            '',
            16
        );
        if ($cipherRaw === false || strlen($tag) !== 16) {
            throw new RuntimeException('AES-256-GCM encryption failed.');
        }
        return self::PREFIX . bin2hex($iv) . ':' . bin2hex($tag) . ':' . bin2hex($cipherRaw);
    }

    public static function decrypt(?string $cipherText, ?string $secret = null): ?string
    {
        if ($cipherText === null || $cipherText === '') {
            return $cipherText;
        }
        if (!str_starts_with($cipherText, self::PREFIX)) {
            return $cipherText; // Plaintext fallback matching src/lib/crypto.ts
        }
        $payload = substr($cipherText, strlen(self::PREFIX));
        $parts = explode(':', $payload);
        if (count($parts) !== 3) {
            throw new RuntimeException('Invalid encrypted payload format.');
        }
        [$ivHex, $tagHex, $encHex] = $parts;
        $iv = hex2bin($ivHex);
        $tag = hex2bin($tagHex);
        $cipherRaw = hex2bin($encHex);
        if ($iv === false || $tag === false || $cipherRaw === false) {
            throw new RuntimeException('Invalid hex encoding in encrypted payload.');
        }
        $key = self::deriveMasterKey($secret);
        $plain = openssl_decrypt(
            $cipherRaw,
            'aes-256-gcm',
            $key,
            OPENSSL_RAW_DATA,
            $iv,
            $tag
        );
        if ($plain === false) {
            throw new RuntimeException('AES-256-GCM decryption failed (key mismatch or auth tag error).');
        }
        return $plain;
    }
}
