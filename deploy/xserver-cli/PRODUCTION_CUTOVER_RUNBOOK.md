# X-Driver 本番切替計画（Xserverスタンダード / MySQL 5.7.29 / Node.js v22.24.0）

> 重要：本番切替および自動投稿再開はユーザー本人の明示承認後にのみ実施します。

## 1. 現行 Cloudflare DNS 設定（切替前・控）
- レコード：`x-driver.toolking.jp`
- 種別：`CNAME` → `cname.vercel-dns.com.`（解決IP：`66.33.60.129` / `76.76.21.22`）
- 既存 Vercel 安全停止デプロイ：`dpl_7xmodHuPQKkwVHUQep9H3595hLoY`（Cron 0本・全5送信スイッチ `false`）

## 2. Xserver 向け変更内容
1. **Xserver サーバーパネル** →「ドメイン」→「サブドメイン設定」→ `toolking.jp` → `x-driver` を追加。
   - 作成ディレクトリ：`/home/tkdzap/toolking.jp/public_html/x-driver.toolking.jp/`
2. **Xserver へ本番ファイル配置**（Basic認証なし・`.htaccess` 統合・`lib/` 遮断・PHP 8.3検証）：
   ```bash
   /bin/bash /home/tkdzap/apps/x-driver/cli/deploy-production-web.sh
   ```
3. **Cloudflare DNS 切替**（他レコードは一切変更しない）：
   - `x-driver` レコードを **`CNAME cname.vercel-dns.com.`** から **`A 183.181.81.13`（プロキシ：DNSのみ／グレー雲）** へ変更。
4. **本番無料独自SSL発行**：
   - DNS反映確認後、Xserverサーバーパネル →「SSL設定」→「独自SSL設定追加」で `x-driver.toolking.jp` をON。
   - 必要に応じて `https://x-driver.toolking.jp/api/auth/callback/google` が Google Cloud Console OAuth リダイレクトURIに登録済みか確認。

## 3. 旧環境へのロールバック手順（所要約2分）
1. `/home/tkdzap/apps/x-driver/.env` の `X_API_DISPATCH_ENABLED="false"` を確認し、Xserver Cron を停止（コメントアウト）。
2. Cloudflare DNS の `x-driver` レコードを `CNAME cname.vercel-dns.com.` へ戻す。
   - 旧 Vercel 環境（`dpl_7xmodHuPQKkwVHUQep9H3595hLoY`）と Supabase は切替直後も安全停止状態で保持されるため即復帰可能。

## 4. Xserver Cron 登録予定内容（承認後のみ有効化）
- テンプレート：[crontab.xserver-cli.example](crontab.xserver-cli.example)
  - `* * * * *` `worker --limit=5`（1,440回/日・アイドル時 O(1) 4クエリ高速終了）
  - `*/5 * * * *` `auto-reply`（288回/日・O(1) 高速終了）
  - `5 0 * * *` `daily-schedule --days=2 --recovery=60`（1回/日）
  - `10 * * * *` `auto-cleanup`（24回/日）
  - 合計：**1,753回/日**（旧 Vercel 5,761回/日 から **-69.6%**）
  - 廃止済み `scoped-stock-worker` / `scoped-quote-worker` は復活させない。

## 5. 自動投稿の段階的再開手順
1. **停止期間中の期限切れJob防止**：切替直前時点で `PENDING = 0` / `PROCESSING = 0` のため、再開時の過去Job一括暴発は構造的に発生しない（Worker側も60分超過Jobは自動スキップ）。
2. まず全8アカウント `normalPostEnabled=false` のまま Cron を登録し、ログ（`/home/tkdzap/logs/x-driver/*.log`）でアイドル終了とエラー0件を確認。
3. `/home/tkdzap/apps/x-driver/.env` の `X_API_DISPATCH_ENABLED="true"` に変更（他4つのテスト/スコープ系スイッチは `false` のまま維持）。
4. **検証用1アカウントのみ** `normalPostEnabled=true` にして次回1件の実投稿・PostLog・ストック消費を確認。
5. 問題なければ必要アカウントを段階的にONへ戻す。

## 6. 稼働開始後の負荷・API消費確認方法
- Cronログ：`/home/tkdzap/logs/x-driver/{worker,auto-reply,daily-schedule,auto-cleanup}.log`
- READ-ONLY健全性確認：`/bin/bash /home/tkdzap/apps/x-driver/cli/xdriver-cli.sh health-check`
- 確認指標：アイドル時 `idle: true` / `processedCount: 0`、1日あたりの実投稿件数が `dailyApiLimit`（45件/アカウント）以内、X API 429/401/403 エラー0件、`fkOrphansTotal: 0`。
