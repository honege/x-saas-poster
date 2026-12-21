#!/usr/bin/env bash
# X-Driver Production Web Deploy Script for Xserver Standard (sv10332.xserver.jp)
# Precondition: User has created subdomain `x-driver.toolking.jp` in Xserver Server Panel.
# - Deploys verified web-release/ into /home/tkdzap/toolking.jp/public_html/x-driver.toolking.jp/
# - Preserves ACME challenge path (/.well-known/acme-challenge/) for Free SSL issuance/renewal
# - Locks down /lib/ and dotfiles (.env, .ht*, .git, .user.ini, *.sql, *.log, *.bak)
# - Does NOT touch DNS, Cron, dispatch switches, staging, Auto-Threads, or AutoWP.

set -euo pipefail

APP_DIR="/home/tkdzap/apps/x-driver"
WEB_SRC="${APP_DIR}/web-release"
PROD_DIR="/home/tkdzap/toolking.jp/public_html/x-driver.toolking.jp"

if [ ! -d "$PROD_DIR" ]; then
  echo "[ABORT] Production directory not found: $PROD_DIR" >&2
  echo "Create subdomain 'x-driver.toolking.jp' in Xserver Server Panel first." >&2
  exit 1
fi

if [ ! -d "$WEB_SRC" ]; then
  echo "[ABORT] Source release directory not found: $WEB_SRC" >&2
  exit 1
fi

# Remove Xserver default placeholder files only if present
rm -f "${PROD_DIR}/default_page.png" "${PROD_DIR}/index.html"

# Copy verified static frontend + PHP 8.3 API + .htaccess (preserving Xserver .user.ini)
cp -a "${WEB_SRC}/." "${PROD_DIR}/"
printf "Require all denied\n" > "${PROD_DIR}/lib/.htaccess"

# Ensure production .htaccess has NO Basic Auth, ACME exception intact, and strict dotfile/lib protection
cat > "${PROD_DIR}/.htaccess" <<'HTACCESS'
# X-Driver Production Apache Routing (.htaccess)
Options -Indexes
DirectoryIndex index.html index.php

<IfModule mod_headers.c>
  Header always set X-Content-Type-Options "nosniff"
  Header always set X-Frame-Options "SAMEORIGIN"
  Header always set Referrer-Policy "strict-origin-when-cross-origin"
</IfModule>

<FilesMatch "^(\.ht|\.env|\.git|\.user\.ini)|(\.sql|\.log|\.bak)$">
  Require all denied
</FilesMatch>

<IfModule mod_rewrite.c>
  RewriteEngine On

  # Allow Let's Encrypt HTTP-01 challenge files over HTTP without redirect
  RewriteRule ^\.well-known/acme-challenge/ - [L]

  # Force HTTP -> HTTPS (301 Permanent) for all non-ACME requests
  RewriteCond %{THE_REQUEST} !\s/\.well-known/acme-challenge/
  RewriteCond %{HTTPS} !=on
  RewriteCond %{HTTP:X-Forwarded-Proto} !https [NC]
  RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [L,R=301]

  # 1. API routes -> PHP 8.3 Management API
  RewriteRule ^api(/.*)?$ api/index.php [L,QSA]

  # 2. Next.js RSC payload (.txt) rewrites for dynamic account routes
  RewriteRule ^dashboard/accounts/[^/]+/(stock|timeline|logs|queue|settings)/index\.txt$ dashboard/accounts/_/$1/index.txt [L]
  RewriteRule ^dashboard/settings/[^/]+/comments/index\.txt$ dashboard/settings/_/comments/index.txt [L]
  RewriteRule ^dashboard/settings/[^/]+/index\.txt$ dashboard/settings/_/index.txt [L]
  RewriteRule ^dashboard/targets/[^/]+/index\.txt$ dashboard/targets/_/index.txt [L]
  RewriteRule ^dashboard/logs/[^/]+/index\.txt$ dashboard/logs/_/index.txt [L]
  RewriteRule ^dashboard/normal-posts/[^/]+/index\.txt$ dashboard/normal-posts/_/index.txt [L]

  # 3. HTML page rewrites for dynamic account routes (supports arbitrary future account UUIDs)
  RewriteRule ^dashboard/accounts/[^/]+/(stock|timeline|logs|queue|settings)/?$ dashboard/accounts/_/$1/index.html [L]
  RewriteRule ^dashboard/settings/[^/]+/comments/?$ dashboard/settings/_/comments/index.html [L]
  RewriteRule ^dashboard/settings/[^/]+/?$ dashboard/settings/_/index.html [L]
  RewriteRule ^dashboard/targets/[^/]+/?$ dashboard/targets/_/index.html [L]
  RewriteRule ^dashboard/logs/[^/]+/?$ dashboard/logs/_/index.html [L]
  RewriteRule ^dashboard/normal-posts/[^/]+/?$ dashboard/normal-posts/_/index.html [L]

  # 4. Serve existing static files or directory index.html directly
  RewriteCond %{REQUEST_FILENAME} -f [OR]
  RewriteCond %{REQUEST_FILENAME} -d
  RewriteRule ^ - [L]

  # 5. Clean trailing-slash fallback for static Next.js pages
  RewriteCond %{REQUEST_FILENAME}/index.html -f
  RewriteRule ^(.*)$ $1/index.html [L]

  ErrorDocument 404 /404.html
</IfModule>
HTACCESS

# PHP 8.3 syntax check on deployed files
find "${PROD_DIR}/api" "${PROD_DIR}/lib" -name "*.php" -print0 | xargs -0 -n1 php8.3 -l

echo "=== LOCAL APACHE SMOKE CHECK (x-driver.toolking.jp) ==="
echo -n "GET /api/health => "
curl -s --resolve x-driver.toolking.jp:80:127.0.0.1 "http://x-driver.toolking.jp/api/health"
echo ""
for p in "/login/" "/dashboard/global-settings/" "/api/accounts" "/api/cron/worker" "/.htaccess"; do
  CODE=$(curl -s -o /dev/null -w "%{http_code}" --resolve x-driver.toolking.jp:80:127.0.0.1 "http://x-driver.toolking.jp${p}")
  echo "GET ${p} => HTTP ${CODE}"
done
ACME_CODE=$(curl -s -o /dev/null -w "%{http_code}" --resolve x-driver.toolking.jp:80:127.0.0.1 "http://x-driver.toolking.jp/.well-known/acme-challenge/ping-test")
echo "GET /.well-known/acme-challenge/ping-test => HTTP ${ACME_CODE} (expect 404)"
echo "DEPLOY_PRODUCTION_WEB_OK (DNS, Cron, and dispatch switches remain UNCHANGED)"
