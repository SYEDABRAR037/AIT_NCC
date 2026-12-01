import assert from 'assert';
import fs from 'fs';
import path from 'path';
import {
  EnqueueNotificationParams,
  queueAttendanceNotification,
} from '../services/attendanceNotification.service';

type Row = Record<string, any>;
const baseParams: EnqueueNotificationParams = {
  attendanceId: 'attendance-1',
  sessionId: 'session-1',
  cadetId: 'cadet-1',
  eventType: 'ATTENDANCE_MARKED_PRESENT',
  cadetName: 'Synthetic Cadet',
  rawPhone: '9876543210',
  activityName: 'Synthetic Muster',
  dateStr: '1 December 2026',
  timeStr: '09:30',
};

const createDb = (rows: Row[], options: { failCreate?: boolean } = {}) => ({
  attendanceNotification: {
    async createMany({ data, skipDuplicates }: { data: Row[]; skipDuplicates: boolean }) {
      if (options.failCreate) throw new Error('synthetic notification persistence failure');
      let count = 0;
      for (const row of data) {
        const duplicate = rows.some((existing) => existing.idempotencyKey === row.idempotencyKey);
        if (duplicate && skipDuplicates) continue;
        if (duplicate) throw Object.assign(new Error('unique constraint'), { code: 'P2002' });
        rows.push({ id: `notification-${rows.length + 1}`, ...row });
        count += 1;
      }
      return { count };
    },
    async findUnique({ where }: { where: { idempotencyKey: string } }) {
      return rows.find((row) => row.idempotencyKey === where.idempotencyKey) || null;
    },
  },
});

const testIdempotentCreation = async () => {
  const rows: Row[] = [];
  const db = createDb(rows);
  const first = await queueAttendanceNotification(baseParams, 'SMS', { db, enqueue: false });
  const second = await queueAttendanceNotification({ ...baseParams, activityName: 'Changed copy' }, 'SMS', { db, enqueue: false });

  assert.strictEqual(rows.length, 1, 'same session/cadet/event/channel must create one persisted job');
  assert.strictEqual(first.status, 'QUEUED');
  assert.strictEqual(first.isDuplicate, false);
  assert.strictEqual(second.isDuplicate, true);
  assert.strictEqual(second.recordId, first.recordId);
  assert.strictEqual(rows[0].idempotencyKey, 'session-1_cadet-1_ATTENDANCE_MARKED_PRESENT_SMS');
  assert(rows[0].nextAttemptAt instanceof Date, 'new queued jobs are immediately scheduled as due');
};

const testInvalidRecipientRemainsPersistedAsFailed = async () => {
  const rows: Row[] = [];
  const result = await queueAttendanceNotification(
    { ...baseParams, rawPhone: null },
    'WHATSAPP',
    { db: createDb(rows), enqueue: false },
  );
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(result.status, 'FAILED');
  assert.strictEqual(rows[0].status, 'FAILED');
  assert.strictEqual(rows[0].recipientPhone, 'UNREGISTERED');
};

const testPersistenceFailureAbortsContainingTransaction = async () => {
  const committed = { attendance: [] as string[], audit: [] as string[], notifications: [] as Row[] };
  const transaction = async (callback: (tx: any) => Promise<void>, failNotification: boolean) => {
    const working = structuredClone(committed);
    const tx = createDb(working.notifications, { failCreate: failNotification });
    try {
      await callback({
        ...tx,
        attendance: { create: async () => working.attendance.push('attendance-1') },
        auditLog: { create: async () => working.audit.push('audit-1') },
      });
      Object.assign(committed, working);
    } catch (error) {
      throw error;
    }
  };

  await assert.rejects(() => transaction(async (tx) => {
    await tx.attendance.create();
    await tx.auditLog.create();
    await queueAttendanceNotification(baseParams, 'SMS', { db: tx, enqueue: false });
  }, true), /synthetic notification persistence failure/);
  assert.deepStrictEqual(committed, { attendance: [], audit: [], notifications: [] });
};

const testLegacyMigrationDoesNotReclassifyHistory = () => {
  const migrationPath = path.resolve(__dirname, '../../prisma/migrations/20261201120000_attendance_notification_queue_persistence/migration.sql');
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.match(sql, /"nextAttemptAt" TIMESTAMP\(3\) NOT NULL DEFAULT CURRENT_TIMESTAMP/);
  assert.match(sql, /"leaseToken" UUID/);
  assert.match(sql, /"leaseExpiresAt" TIMESTAMP\(3\)/);
  assert.match(sql, /"lastAttemptAt" TIMESTAMP\(3\)/);
  assert.match(sql, /"status", "nextAttemptAt", "queuedAt"/);
  assert.match(sql, /"status", "leaseExpiresAt"/);
  assert.doesNotMatch(sql, /UPDATE\s+"public"\."AttendanceNotification"\s+SET\s+"status"/i,
    'migration must not rewrite DELIVERED, FAILED, or ambiguous SENT statuses');
  assert.match(sql, /pre-existing QUEUED row immediately due/);
  assert.match(sql, /rows are not replayed/i);
  assert.match(sql, /ambiguous FAILED rows are not reclassified/);
};

const run = async () => {
  await testIdempotentCreation();
  await testInvalidRecipientRemainsPersistedAsFailed();
  await testPersistenceFailureAbortsContainingTransaction();
  testLegacyMigrationDoesNotReclassifyHistory();
  console.log('Attendance notification persistence tests passed (4 checks).');
};

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
