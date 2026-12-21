#!/usr/bin/env bash
# Securely updates ONLY R2_ACCESS_KEY_ID & R2_SECRET_ACCESS_KEY in /home/tkdzap/apps/x-driver/.env (chmod 600)
# and verifies isolated PUT -> HEAD -> GET -> DELETE strictly under x-driver/_staging_verify/ (zero impact on other files).

set -euo pipefail

APP="/home/tkdzap/apps/x-driver"
NODE_BIN="${APP}/runtime/node/bin/node"

echo "=== [1/2] Updating R2 credentials in ${APP}/.env (chmod 600) ==="
"$NODE_BIN" -e '
const fs = require("fs");
const b64 = fs.readFileSync(0, "utf8").trim();
if (!b64) { console.error("ABORT: Empty stdin"); process.exit(1); }
const cfg = JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
const ak = String(cfg.r2Ak || "").trim();
const sk = String(cfg.r2Sk || "").trim();
if (ak.length !== 32 || sk.length !== 64) {
  console.error(`ABORT: Invalid R2 key lengths (AK=${ak.length}, expected 32; SK=${sk.length}, expected 64). Existing .env untouched.`);
  process.exit(2);
}
const envPath = "/home/tkdzap/apps/x-driver/.env";
let text = fs.readFileSync(envPath, "utf8").replace(/\r\n?/g, "\n");
const upsert = (k, v) => {
  const line = `${k}="${String(v).replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
  const re = new RegExp(`^${k}=.*$`, "m");
  text = re.test(text) ? text.replace(re, line) : (text.trimEnd() + "\n" + line + "\n");
};
upsert("R2_ACCESS_KEY_ID", ak);
upsert("R2_SECRET_ACCESS_KEY", sk);
fs.writeFileSync(envPath, text, { mode: 0o600 });
fs.chmodSync(envPath, 0o600);
console.log(`R2_ENV_UPDATED_OK (chmod 600, AK_len=${ak.length}, SK_len=${sk.length})`);
'

echo "=== [2/2] Running isolated R2 SigV4 PUT -> HEAD -> DELETE check on x-driver/_staging_verify/ ==="
php8.3 <<'PHP'
<?php
declare(strict_types=1);
require '/home/tkdzap/apps/x-driver/web-release/lib/Env.php';
require '/home/tkdzap/apps/x-driver/web-release/lib/Http.php';
require '/home/tkdzap/apps/x-driver/web-release/lib/R2SigV4.php';

XDriverEnv::load();
$cfg = XDriverR2SigV4::getConfig();
if ($cfg === null) {
    fwrite(STDERR, "R2_CONFIG_INCOMPLETE\n");
    exit(1);
}

// 1. Issue presigned PUT under x-driver/_staging_verify/probe/
$target = XDriverR2SigV4::createPresignedPut('_staging_verify', 'probe', 'image/png', 'png', 300);

// Minimal 1x1 transparent PNG (67 bytes)
$pngBytes = base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==');

// 2. PUT directly to R2 via presigned URL
$ch = curl_init($target['uploadUrl']);
curl_setopt_array($ch, [
    CURLOPT_CUSTOMREQUEST => 'PUT',
    CURLOPT_POSTFIELDS => $pngBytes,
    CURLOPT_HTTPHEADER => ['Content-Type: image/png'],
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT => 15,
]);
curl_exec($ch);
$putCode = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
curl_close($ch);

// 3. HEAD & GET public URL
$head = XDriverR2SigV4::headPublicObject($target['publicUrl']);

$gch = curl_init($target['publicUrl']);
curl_setopt_array($gch, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_FOLLOWLOCATION => false,
    CURLOPT_TIMEOUT => 15,
]);
$getBody = (string)curl_exec($gch);
$getCode = (int)curl_getinfo($gch, CURLINFO_HTTP_CODE);
curl_close($gch);
$getMatch = ($getCode >= 200 && $getCode < 300 && hash_equals($pngBytes, $getBody));

// 4. DELETE test object via AWS SigV4 so zero test artifacts remain
$parsed = parse_url($cfg['endpoint']);
$host = (string)$parsed['host'];
$scheme = (string)$parsed['scheme'];
$now = new DateTimeImmutable('now', new DateTimeZone('UTC'));
$amzDate = $now->format('Ymd\THis\Z');
$dateStamp = $now->format('Ymd');
$scope = "{$dateStamp}/auto/s3/aws4_request";
$uri = '/' . rawurlencode($cfg['bucket']) . '/' . implode('/', array_map('rawurlencode', explode('/', $target['objectKey'])));
$payloadHash = hash('sha256', '');
$canonicalHeaders = "host:{$host}\nx-amz-content-sha256:{$payloadHash}\nx-amz-date:{$amzDate}\n";
$signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
$canonicalReq = "DELETE\n{$uri}\n\n{$canonicalHeaders}\n{$signedHeaders}\n{$payloadHash}";
$sts = "AWS4-HMAC-SHA256\n{$amzDate}\n{$scope}\n" . hash('sha256', $canonicalReq);
$kDate = hash_hmac('sha256', $dateStamp, 'AWS4' . $cfg['secretAccessKey'], true);
$kReg = hash_hmac('sha256', 'auto', $kDate, true);
$kSvc = hash_hmac('sha256', 's3', $kReg, true);
$kSign = hash_hmac('sha256', 'aws4_request', $kSvc, true);
$sig = hash_hmac('sha256', $sts, $kSign);
$auth = "AWS4-HMAC-SHA256 Credential={$cfg['accessKeyId']}/{$scope}, SignedHeaders={$signedHeaders}, Signature={$sig}";

$dch = curl_init("{$scheme}://{$host}{$uri}");
curl_setopt_array($dch, [
    CURLOPT_CUSTOMREQUEST => 'DELETE',
    CURLOPT_HTTPHEADER => [
        "x-amz-date: {$amzDate}",
        "x-amz-content-sha256: {$payloadHash}",
        "Authorization: {$auth}",
    ],
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT => 15,
]);
curl_exec($dch);
$delCode = (int)curl_getinfo($dch, CURLINFO_HTTP_CODE);
curl_close($dch);

echo json_encode([
    'objectKey' => $target['objectKey'],
    'putHttp' => $putCode,
    'headExists' => $head['exists'],
    'headHttp' => $head['httpCode'],
    'headBytes' => $head['contentLength'],
    'getHttp' => $getCode,
    'getBodyMatch' => $getMatch,
    'deleteHttp' => $delCode,
], JSON_UNESCAPED_SLASHES) . "\n";

if ($putCode < 200 || $putCode >= 300 || !$head['exists'] || !$getMatch || $delCode < 200 || $delCode >= 300) {
    exit(1);
}
PHP
