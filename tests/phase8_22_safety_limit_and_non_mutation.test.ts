import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.supabase.backup', override: true });
import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { prisma } from '../src/lib/prisma';

async function runTests() {
  console.log('=== [Phase 8-22] Safety Limit & Non-Mutation Verification Tests ===\n');

  try {
    // 1. Invariant Check: Production account settings must NOT be mutated
    console.log('Test 1: Invariant verification of production accounts (normalPostEnabled)');
    const accounts = await prisma.xAccount.findMany({
      select: {
        id: true,
        handle: true,
        normalPostEnabled: true,
        dailyApiLimit: true,
        dailyPostCount: true,
        updatedAt: true,
      },
    });

    const iroiro = accounts.find((a) => a.handle === '@iroiro0029');
    const yamada = accounts.find((a) => a.handle === '@yamadam0001');

    assert(iroiro, '@iroiro0029 must exist in production database');
    assert(yamada, '@yamadam0001 must exist in production database');

    console.log(` - @iroiro0029: normalPostEnabled=${iroiro.normalPostEnabled}, dailyApiLimit=${iroiro.dailyApiLimit}, dailyPostCount=${iroiro.dailyPostCount}`);
    console.log(` - @yamadam0001: normalPostEnabled=${yamada.normalPostEnabled}, dailyApiLimit=${yamada.dailyApiLimit}, dailyPostCount=${yamada.dailyPostCount}`);

    assert.strictEqual(iroiro.normalPostEnabled, true, '@iroiro0029 MUST remain normalPostEnabled=true');
    assert.strictEqual(yamada.normalPostEnabled, false, '@yamadam0001 MUST remain normalPostEnabled=false');
    console.log('✅ PASS: Invariant preserved: @iroiro0029=true, @yamadam0001=false\n');

    // 2. Safety Circuit-Breaker Code Verification in workerService.ts
    console.log('Test 2: Verify worker safety circuit breaker logic');
    const workerFilePath = path.join(__dirname, '../src/lib/queue/workerService.ts');
    const workerContent = fs.readFileSync(workerFilePath, 'utf-8');

    assert(
      workerContent.includes('account.dailyApiLimit && account.dailyPostCount >= account.dailyApiLimit'),
      'workerService must contain dailyApiLimit circuit-breaker check'
    );
    assert(
      workerContent.includes('DAILY_LIMIT_EXCEEDED'),
      'workerService must record DAILY_LIMIT_EXCEEDED when safety limit is breached'
    );
    console.log('✅ PASS: workerService.ts retains active runaway safety circuit-breaker\n');

    // 3. UI Check: SettingsClientPage.tsx uses collapsible details and proper explanation
    console.log('Test 3: Verify SettingsClientPage.tsx UI structure');
    const settingsFilePath = path.join(__dirname, '../src/app/dashboard/settings/[accountId]/SettingsClientPage.tsx');
    const settingsContent = fs.readFileSync(settingsFilePath, 'utf-8');

    assert(
      settingsContent.includes('<details style={{ background: "rgba(0,0,0,0.15)"'),
      'SettingsClientPage must wrap safety limit inside collapsible details block'
    );
    assert(
      settingsContent.includes('【詳細設定】誤作動・連続送信防止リミット（安全上限）'),
      'SettingsClientPage must label the section clearly as safety/runaway limit'
    );
    assert(
      settingsContent.includes('※通常の投稿回数は上の「投稿時間設定」グリッドで決定されます'),
      'SettingsClientPage must clearly state that normal posting frequency is decided by ScheduleSettingsPanel'
    );
    console.log('✅ PASS: SettingsClientPage.tsx cleanly distinguishes safety ceiling from posting frequency\n');

    // 4. UI Check: QueueClientPage.tsx labeling
    console.log('Test 4: Verify QueueClientPage.tsx labeling');
    const queueFilePath = path.join(__dirname, '../src/app/dashboard/accounts/[id]/queue/QueueClientPage.tsx');
    const queueContent = fs.readFileSync(queueFilePath, 'utf-8');

    assert(
      queueContent.includes('安全上限:'),
      'QueueClientPage must label dailyApiLimit as 安全上限'
    );
    console.log('✅ PASS: QueueClientPage.tsx displays clear safety limit label\n');

    console.log('🎉 ALL PHASE 8-22 TESTS PASSED SUCCESSFULLY!');
  } catch (err: any) {
    console.error('❌ Phase 8-22 verification failed:', err);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

runTests();
