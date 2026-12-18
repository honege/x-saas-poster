# X-Driver 安全停止記録・復旧手順書（Phase 2 最終確定版）

- **停止実施日時**: 2026-12-19 08:45:02 JST（`2026-12-18T23:45:02Z`）
- **停止用本番VercelデプロイID**: `dpl_7xmodHuPQKkwVHUQep9H3595hLoY`（`https://x-driver.toolking.jp`・`READY`）
- **対象プロジェクト**: X-Driver (`C:\kaihatu2026.3\x-saas-poster` / Vercel `x-saas-poster` / Supabase `hjnbtmcpukysgzdpqedj` `public`スキーマのみ)
- **他ツール保護確認**: AutoWP（`autowp`スキーマ）・Auto-Threads・Cloudflare R2既存設定・有料契約すべて一切未変更。

---

## 1. 停止前後のCron構成

### 停止前（`dpl_FmFRMaV1bEutGvDBpZR3sbRC5G6U`・合計 5,761回/日）
| Cronパス | スケジュール | 起動回数/日 |
|---|---|---:|
| `/api/cron/worker` | `* * * * *` | 1,440 |
| `/api/cron/auto-reply` | `* * * * *` | 1,440 |
| `/api/cron/scoped-stock-worker` | `* * * * *` | 1,440 |
| `/api/cron/scoped-quote-worker` | `* * * * *` | 1,440 |
| `/api/cron/daily-schedule` | `0 18 * * *` | 1 |

### 停止後（`dpl_7xmodHuPQKkwVHUQep9H3595hLoY`・合計 0回/日）
- `vercel.json`: `{"crons": []}`（**登録本数 5本 → 0本**）
- 元のPhase 2-A 3本Cron構成は `deploy/xserver-cron/vercel.phase2a.3crons.json` およびGitHub履歴に保全済み。
- 全9本のCronエンドポイントに `src/lib/cronAuth.ts`（`CRON_SECRET` 必須・固定フォールバック廃止・本番 `?key=` 遮断）＋ `isXDispatchEnabled()` fail-closed ガードを適用済み。

---

## 2. 停止前後の送信ガード設定（Vercel Production）

| 環境変数名 | 停止後設定 | 遮断対象 |
|---|---|---|
| `X_API_DISPATCH_ENABLED` | `false` | 通常自動投稿・引用投稿・バズ監視・自動リプ・自動削除・新規Job生成・Worker Claim・X Read |
| `LINE_DISPATCH_ENABLED` | `false` | LINE自動通知 |
| `X_TEST_POST_ENABLED` | `false` | 単発テスト投稿・TwitterAPIs単発テスト投稿 |
| `X_SCOPED_STOCK_DISPATCH_ENABLED` | `false` | 限定ストック自動投稿 |
| `X_SCOPED_QUOTE_DISPATCH_ENABLED` | `false` | 限定引用自動投稿 |

- 個別8アカウントの `isActive` / `normalPostEnabled` / `postingApiProvider` / スケジュール設定は一切書き換えていない。

---

## 3. 環境変数・BYOK暗号鍵・R2接続の復旧手順

### A. BYOK_ENCRYPTION_KEY（保全・復号検証済み）
- 正規保管元 `C:\kaihatu2026.3\supabase-backups\byok_production.key`（64桁hex・256-bit）を確保し、暗号化バックアップ `encrypted/xdriver_envs_and_byok_key_20261219_final.json.enc.json` 内へ AES-256-GCM 暗号化保存済み。
- 隔離復元DB内の全37暗号化カラム（8アカウントのX BYOK OAuth 4項目×8＋個別外部APIキー3件＋User共通外部APIキー2件）が復号成功（37/37 PASS・平文非出力）することを確認済み。
- **Xserver復旧時**: 暗号化アーカイブを復号鍵で復号し、`BYOK_ENCRYPTION_KEY` をXserverの `.env`（`chmod 600`）へ設定するだけで全8アカウントの認証情報がそのまま復旧する（再登録不要）。
- **万一の鍵紛失時フォールバック手順（データ保持）**: DB内の既存 `XAccount.id`・`NormalPostStock`・`PostJob`・`PostLog` はそのまま維持した状態で、管理画面「アカウント設定」および「一括設定」から8アカウント分のX公式APIキー（API Key/Secret/Access Token/Secret）と共通・個別外部APIキーを上書き再登録する（既存暗号化レコードを削除する必要なし）。

### B. Cloudflare R2接続復旧手順
- バケット `autothreadz-media`、公開URL `https://media.toolking.jp`、CORS設定（`https://x-driver.toolking.jp`＋Auto-Threads）、保存パス `x-driver/{userId}/{xAccountId}/{UUID}.{ext}` は現状維持。
- Xserver新環境の `.env` に以下5点を設定する：
  - `R2_BUCKET_NAME=autothreadz-media`
  - `R2_ENDPOINT=https://5bc1eaabdcfc40b771167b684db069e6.r2.cloudflarestorage.com`
  - `R2_PUBLIC_URL=https://media.toolking.jp`
  - `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY`（発行済み「X-Driver-R2」トークン控えを使用、またはCloudflare R2管理画面で Object Read & Write・対象 `autothreadz-media` 限定で再発行）

### C. その他環境変数の復旧
- `DATABASE_URL`: Xserver専用MariaDB接続URL（専用DBユーザー・`chmod 600`）
- `NEXTAUTH_URL`: `https://x-driver.toolking.jp`
- `NEXTAUTH_SECRET` / `CRON_SECRET`: 新規ランダム文字列を再発行して `.env` および Xserver Cron用 `.xdriver-cron.env`（`chmod 600`）へ設定
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`: 暗号化バックアップ内 `.env.supabase.backup` または Google Cloud Console から設定

---

## 4. DB復元手順

1. ローカル復号鍵（`BACKUP_DECRYPTION_KEY_LOCAL_ONLY.key` または別フォルダ `C:\Users\Owner\.xdriver_migration_keys\20261219\BACKUP_DECRYPTION_KEY_LOCAL_ONLY.key`）を用意する。
2. **PostgreSQLへ復元する場合**: `encrypted/xdriver_pg_dump_20261219_final.sql.enc.json` をAES-256-GCM復号し、SHA-256一致を確認後、空のPostgreSQL DBへ適用する（12テーブル・ENUM 2種・制約106件が完全復元される）。
3. **Xserver MariaDBへ移行復元する場合**: `mariadb_prep/schema.mariadb.prisma` でテーブル作成後、`encrypted/xdriver_mariadb_ready_20261219_final.json.enc.json` を復号してFK順（`User` → `XAccount` → 子テーブル群）で投入し、12テーブル件数・`idempotencyKey` 一意性・暗号化カラムSHA-256一致を検証する。

---

## 5. Worker復旧・期限経過Job対策・二重投稿防止手順

1. **移行・復旧直後は必ず全送信ガード `false` のまま起動**し、ログイン・アカウント一覧・ストック・タイムライン・BYOK復号疎通（非投稿）を確認する。
2. **期限経過Jobの安全な取り扱い**:
   - 停止期間中に `scheduledAt < 再開時刻` となった `PENDING` Jobが存在する場合は、Worker起動前に一括で `status = 'SKIPPED'`, `errorCode = 'SKIPPED_MAINTENANCE_WINDOW'` へ更新し、無条件の一括バースト送信・ストック一括消費・過去投稿再送を完全防止する。
   - `PROCESSING` または `INDETERMINATE_OUTCOME` / `TIMEOUT_AFTER_SEND` のJobがある場合は自動再送対象から除外し、X上の実投稿有無を手動確認する。
3. **二重投稿防止の維持**:
   - 既存 `PostJob.idempotencyKey`（UNIQUE制約）および `PostLog` を一切削除しない。
   - MariaDB移行後も Atomic Claim（`FOR UPDATE SKIP LOCKED`）＋ Xserver Cronランナーの `flock` 排他ロックを維持する。
4. **Xserver移行後の再開条件**:
   - ① Xserver専用DB・専用ユーザー・専用アプリ稼働確認済み
   - ② 全12テーブル件数一致＋BYOK復号確認済み
   - ③ `X_API_DISPATCH_ENABLED=true` 切替と同時（または直後）に Xserver crontab（`xdriver-cron-runner.sh`）を登録し、Vercel側Cronが0本であることを確認済み
   - ④ ユーザー承認取得済み
