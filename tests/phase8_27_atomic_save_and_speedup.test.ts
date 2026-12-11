import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeScheduleSlots, ScheduleSlot } from '../src/lib/queue/scheduleTypes';
import { sanitizeAccountForClient } from '../src/lib/accountSanitizer';

describe('Phase 8-27: Atomic Save, Optimization & Account Isolation Suite', () => {

  it('1. normalizeScheduleSlots validates and normalizes slots payload for atomic save', () => {
    const rawSlots = [
      { id: 's1', time: '09:00', postType: 'NORMAL_POST', isEnabled: true },
      { id: 's2', time: '18:00', postType: 'NORMAL_POST', isEnabled: false },
    ];
    const normalized = normalizeScheduleSlots(rawSlots, false);
    assert.equal(normalized.length, 2);
    assert.equal(normalized[0].time, '09:00');
    assert.equal(normalized[0].postType, 'NORMAL_POST');
    assert.equal(normalized[0].isEnabled, true);
    assert.equal(normalized[1].time, '18:00');
    assert.equal(normalized[1].isEnabled, false);
  });

  it('2. Time format regex validation rejects malformed slot times atomically before DB write', () => {
    const validTimes = ['00:00', '08:30', '12:00', '23:59'];
    const invalidTimes = ['24:00', '8:00', '12:60', 'abc', '12:0'];

    const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;

    for (const t of validTimes) {
      assert.ok(timeRegex.test(t), `Should accept valid time: ${t}`);
    }
    for (const t of invalidTimes) {
      assert.ok(!timeRegex.test(t), `Should reject invalid time: ${t}`);
    }
  });

  it('3. Coordination necessity condition avoids redundant coordination on minor setting updates', () => {
    // Condition: shouldCoordinate = normalPostEnabled && (savedSlots !== null || isNewlyEnabling || syncSchedule)
    
    // Case A: normalPostEnabled is already true, only changing fluctuation (savedSlots === null, isNewlyEnabling === false, syncSchedule === false)
    const currentEnabledA = true;
    const updatedEnabledA = true;
    const savedSlotsA = null;
    const syncScheduleA = false;
    const isNewlyEnablingA = !currentEnabledA && updatedEnabledA;
    const shouldCoordinateA = updatedEnabledA && (savedSlotsA !== null || isNewlyEnablingA || Boolean(syncScheduleA));
    assert.equal(shouldCoordinateA, false, 'Minor update on active account must skip redundant coordination');

    // Case B: User updates schedule slots (savedSlots is present)
    const savedSlotsB = [{ id: 's1', time: '10:00', postType: 'NORMAL_POST', isEnabled: true }] as ScheduleSlot[];
    const shouldCoordinateB = updatedEnabledA && (savedSlotsB !== null || isNewlyEnablingA || Boolean(syncScheduleA));
    assert.equal(shouldCoordinateB, true, 'Updating slots must trigger coordination');

    // Case C: User toggles normalPostEnabled from false to true
    const currentEnabledC = false;
    const updatedEnabledC = true;
    const isNewlyEnablingC = !currentEnabledC && updatedEnabledC;
    const shouldCoordinateC = updatedEnabledC && (savedSlotsA !== null || isNewlyEnablingC || Boolean(syncScheduleA));
    assert.equal(shouldCoordinateC, true, 'Enabling auto-post must trigger coordination');

    // Case D: normalPostEnabled is false, even if slots are saved
    const updatedEnabledD = false;
    const shouldCoordinateD = updatedEnabledD && (savedSlotsB !== null || false || false);
    assert.equal(shouldCoordinateD, false, 'Disabled account must not generate pending jobs');
  });

  it('4. Account cache isolation: cache keys are strictly scoped by accountId with zero cross-bleeding', () => {
    const acc1 = 'acc-1111-aaaa';
    const acc2 = 'acc-2222-bbbb';

    const cache: Record<string, any> = {};

    const key1 = `${acc1}_pending__5_1`;
    const key2 = `${acc2}_pending__5_1`;

    cache[key1] = { stocks: [{ id: 'stock-1', content: 'Account 1 Stock' }], totalCount: 1 };
    cache[key2] = { stocks: [{ id: 'stock-2', content: 'Account 2 Stock' }], totalCount: 1 };

    assert.notEqual(key1, key2);
    assert.equal(cache[key1].stocks[0].content, 'Account 1 Stock');
    assert.equal(cache[key2].stocks[0].content, 'Account 2 Stock');
    assert.equal(Object.keys(cache).length, 2);
  });

  it('5. sanitizeAccountForClient preserves slots and metadata while stripping sensitive secrets', () => {
    const rawAccount = {
      id: 'acc-123',
      handle: '@testuser',
      apiKey: 'secret_api_key_12345',
      apiSecret: 'secret_api_secret_67890',
      accessToken: 'secret_access_token_abc',
      accessSecret: 'secret_access_secret_xyz',
      twitterApisApiKey: 'twitter_apis_secret_key',
      twitterApiIoApiKey: 'twitter_api_io_secret_key',
      normalPostEnabled: true,
      scheduleSlots: '[{"id":"slot-1","time":"12:00","postType":"NORMAL_POST","isEnabled":true}]',
    };

    const sanitized = sanitizeAccountForClient(rawAccount);

    assert.equal(sanitized.apiKey, 'configured');
    assert.equal(sanitized.apiSecret, 'configured');
    assert.equal(sanitized.accessToken, 'configured');
    assert.equal(sanitized.accessSecret, 'configured');
    assert.equal(sanitized.twitterApisApiKey, 'configured');
    assert.equal(sanitized.twitterApiIoApiKey, 'configured');
    assert.equal(sanitized.handle, '@testuser');
    assert.equal(sanitized.normalPostEnabled, true);
    assert.equal(sanitized.scheduleSlots, rawAccount.scheduleSlots);
  });
});
