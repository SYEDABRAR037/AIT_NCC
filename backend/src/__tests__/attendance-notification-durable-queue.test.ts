import './test-isolation-guard';
import assert from 'node:assert/strict';
import {
  ClaimedNotificationJob,
  computeRetryBackoffMs,
  confirmNotificationDelivery,
  notificationQueueWorker,
  recoverAttendanceNotificationJobs,
} from '../services/attendanceNotification.service';

interface MockRow {
  id: string;
  sessionId: string;
  cadetId: string;
  eventType: string;
  channel: string;
  recipientPhone: string;
  messageContent: string;
  templateId: string | null;
  status: string;
  retryCount: number;
  leaseToken: string | null;
  leaseExpiresAt: Date | null;
  nextAttemptAt: Date;
  lastAttemptAt: Date | null;
  sentAt: Date | null;
  deliveredAt: Date | null;
  failedAt: Date | null;
  failureReason: string | null;
  providerMessageId: string | null;
}

const makeRow = (overrides: Partial<MockRow> = {}): MockRow => ({
  id: 'notif-1',
  sessionId: 'session-1',
  cadetId: 'cadet-1',
  eventType: 'ATTENDANCE_MARKED_PRESENT',
  channel: 'SMS',
  recipientPhone: '+919876543210',
  messageContent: 'NCC Attendance',
  templateId: 'TPL-1',
  status: 'PROCESSING',
  retryCount: 0,
  leaseToken: '11111111-1111-4111-8111-111111111111',
  leaseExpiresAt: new Date('2026-12-01T12:05:00Z'),
  nextAttemptAt: new Date('2026-12-01T12:00:00Z'),
  lastAttemptAt: new Date('2026-12-01T12:00:00Z'),
  sentAt: null,
  deliveredAt: null,
  failedAt: null,
  failureReason: null,
  providerMessageId: null,
  ...overrides,
});

const toClaimedJob = (row: MockRow): ClaimedNotificationJob => ({
  id: row.id,
  sessionId: row.sessionId,
  cadetId: row.cadetId,
  eventType: row.eventType,
  channel: row.channel,
  recipientPhone: row.recipientPhone,
  messageContent: row.messageContent,
  templateId: row.templateId,
  retryCount: row.retryCount,
  leaseToken: row.leaseToken!,
  nextAttemptAt: row.nextAttemptAt,
  leaseExpiresAt: row.leaseExpiresAt,
  lastAttemptAt: row.lastAttemptAt,
});

const createMockQueueDb = (rows: MockRow[]) => ({
  attendanceNotification: {
    updateMany: async ({ where, data }: any) => {
      let count = 0;
      for (const row of rows) {
        if (where.id && row.id !== where.id) continue;
        if (where.status && row.status !== where.status) continue;
        if (where.leaseToken && row.leaseToken !== where.leaseToken) continue;
        if (where.providerMessageId && row.providerMessageId !== where.providerMessageId) continue;
        Object.assign(row, data);
        count += 1;
      }
      return { count };
    },
  },
  $executeRaw: async () => 1,
});

const runTests = async () => {
  const now = new Date('2026-12-01T12:00:00Z');

  // 1. Exponential backoff + bounded jitter
  assert.strictEqual(computeRetryBackoffMs(1, 10_000, 60_000, () => 0), 10_000);
  assert.strictEqual(computeRetryBackoffMs(2, 10_000, 60_000, () => 0), 20_000);
  assert.strictEqual(computeRetryBackoffMs(4, 10_000, 60_000, () => 1), 60_000);
  console.log('[PASS] Test 1: Exponential backoff with bounded jitter');

  // 2. Provider accepted transitions to SENT (never faking DELIVERED on dispatch)
  {
    const row = makeRow();
    const db = createMockQueueDb([row]);
    const res = await notificationQueueWorker.processClaimedJob(toClaimedJob(row), {
      db,
      now,
      dispatcher: async () => ({ success: true, providerMessageId: 'F2S_123' }),
    });
    assert.strictEqual(res.applied, true);
    assert.strictEqual(row.status, 'SENT');
    assert.strictEqual(row.providerMessageId, 'F2S_123');
    assert.strictEqual(row.deliveredAt, null);
    assert.strictEqual(row.leaseToken, null);
    console.log('[PASS] Test 2: Accepted dispatch sets SENT without faking DELIVERED');

    // Only SENT -> DELIVERED via delivery confirmation hook
    const deliveryRes = await confirmNotificationDelivery({ db, providerMessageId: 'F2S_123', deliveredAt: now });
    assert.strictEqual(deliveryRes.updated, 1);
    assert.strictEqual(row.status, 'DELIVERED');
    assert.deepStrictEqual(row.deliveredAt, now);
    console.log('[PASS] Test 3: Delivery callback transitions SENT -> DELIVERED');
  }

  // 3. Stale lease fencing prevents clobbering reclaimed job
  {
    const row = makeRow({ leaseToken: '22222222-2222-4222-8222-222222222222' });
    const staleJob = toClaimedJob(makeRow({ leaseToken: '11111111-1111-4111-8111-111111111111' }));
    const db = createMockQueueDb([row]);
    const res = await notificationQueueWorker.processClaimedJob(staleJob, {
      db,
      now,
      dispatcher: async () => ({ success: true, providerMessageId: 'STALE_MSG' }),
    });
    assert.strictEqual(res.applied, false);
    assert.strictEqual(row.status, 'PROCESSING');
    assert.strictEqual(row.leaseToken, '22222222-2222-4222-8222-222222222222');
    console.log('[PASS] Test 4: Stale worker lease token is fenced and rejected');
  }

  // 4. Provider not configured -> PROVIDER_UNAVAILABLE without burning retryCount
  {
    const row = makeRow({ retryCount: 0 });
    const db = createMockQueueDb([row]);
    const res = await notificationQueueWorker.processClaimedJob(toClaimedJob(row), {
      db,
      now,
      providerUnavailableDelayMs: 120_000,
      dispatcher: async () => ({ success: false, notConfigured: true, error: 'PROVIDER_NOT_CONFIGURED' }),
    });
    assert.strictEqual(res.applied, true);
    assert.strictEqual(row.status, 'PROVIDER_UNAVAILABLE');
    assert.strictEqual(row.retryCount, 0);
    assert.strictEqual(row.nextAttemptAt.getTime(), now.getTime() + 120_000);
    console.log('[PASS] Test 5: Unconfigured provider marks PROVIDER_UNAVAILABLE and delays nextAttemptAt');
  }

  // 5. Transient exception schedules RETRY_SCHEDULED until maxRetries exhausted -> FAILED
  {
    const row = makeRow({ retryCount: 0 });
    const db = createMockQueueDb([row]);
    const r1 = await notificationQueueWorker.processClaimedJob(toClaimedJob(row), {
      db,
      now,
      maxRetries: 2,
      baseRetryDelayMs: 5_000,
      jitterRandom: () => 0,
      dispatcher: async () => { throw new Error('502 upstream'); },
    });
    assert.strictEqual(r1.status, 'RETRY_SCHEDULED');
    assert.strictEqual(row.retryCount, 1);
    assert.strictEqual(row.nextAttemptAt.getTime(), now.getTime() + 5_000);

    // Exhaust retries
    row.status = 'PROCESSING';
    row.retryCount = 2;
    row.leaseToken = '33333333-3333-4333-8333-333333333333';
    const r3 = await notificationQueueWorker.processClaimedJob(toClaimedJob(row), {
      db,
      now,
      maxRetries: 2,
      dispatcher: async () => ({ success: false, error: '503 still down' }),
    });
    assert.strictEqual(r3.status, 'FAILED');
    assert.strictEqual(row.retryCount, 3);
    assert(row.failedAt instanceof Date);
    console.log('[PASS] Test 6: Transient failures backoff via RETRY_SCHEDULED and terminate as FAILED');
  }

  // 6. Invalid recipient at dispatch time -> INVALID_RECIPIENT
  {
    const row = makeRow({ recipientPhone: '12345' });
    const db = createMockQueueDb([row]);
    const res = await notificationQueueWorker.processClaimedJob(toClaimedJob(row), {
      db,
      now,
      dispatcher: async () => { throw new Error('must not dispatch invalid phone'); },
    });
    assert.strictEqual(res.applied, true);
    assert.strictEqual(row.status, 'INVALID_RECIPIENT');
    console.log('[PASS] Test 7: Invalid recipient transitions to INVALID_RECIPIENT without provider call');
  }

  // 7. Recovery helper executes cleanly
  {
    const rec = await recoverAttendanceNotificationJobs({ db: createMockQueueDb([]), sessionId: 'session-1', now });
    assert.strictEqual(rec.recoveredCount, 1);
    console.log('[PASS] Test 8: Manual notification recovery helper verified');
  }
};

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
