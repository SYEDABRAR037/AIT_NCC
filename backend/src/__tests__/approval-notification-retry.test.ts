import './test-isolation-guard';
import assert from 'node:assert/strict';
import { prisma } from '../db';
import * as mailService from '../services/mail.service';
import { processNotificationDeliveries } from '../services/notificationDelivery.service';

const notificationState: any = {
  id: 'approval-notification-1',
  userId: 'cadet-1',
  user: { id: 'cadet-1', email: 'verified-cadet@example.test', emailVerified: true },
  title: 'NCC Registration Approved',
  message: 'Your application is approved and your account is active.',
  referenceType: 'CADET_REGISTRATION_APPROVAL',
  referenceId: 'cadet-1',
  eventKey: 'cadet-registration-approved:cadet-1:review-1',
  securityMandatory: true,
  emailStatus: 'PENDING',
  emailAttempts: 0,
  pushStatus: 'PENDING',
  pushAttempts: 0,
  processingLeaseAt: null,
};

async function run(): Promise<void> {
  const original = {
    publicAppUrl: process.env.PUBLIC_APP_URL,
    findMany: (prisma.notification as any).findMany,
    findUnique: (prisma.notification as any).findUnique,
    updateMany: (prisma.notification as any).updateMany,
    update: (prisma.notification as any).update,
    preferencesFindUnique: (prisma.notificationPreferences as any).findUnique,
    pushFindMany: (prisma.webPushSubscription as any).findMany,
    sendTransactionalEmail: (mailService as any).sendTransactionalEmail,
  };
  const updates: any[] = [];
  let mailCalls = 0;
  try {
    process.env.PUBLIC_APP_URL = 'https://ncc-staging--ait-ncc-public-preview.netlify.app/';
    (prisma.notification as any).findMany = async ({ where }: any) =>
      where.userId === null ? [] : [{ id: notificationState.id }];
    (prisma.notification as any).findUnique = async ({ select }: any) =>
      select ? { emailStatus: notificationState.emailStatus, pushStatus: notificationState.pushStatus } : notificationState;
    (prisma.notification as any).updateMany = async () => ({ count: 1 });
    (prisma.notification as any).update = async ({ data }: any) => {
      updates.push(data);
      for (const [key, value] of Object.entries(data)) {
        if (value && typeof value === 'object' && 'increment' in value) {
          notificationState[key] += Number((value as any).increment);
        } else {
          notificationState[key] = value;
        }
      }
      return notificationState;
    };
    (prisma.notificationPreferences as any).findUnique = async () => null;
    (prisma.webPushSubscription as any).findMany = async () => [];
    (mailService as any).sendTransactionalEmail = async (input: any) => {
      mailCalls++;
      assert.equal(input.recipientEmail, 'verified-cadet@example.test');
      assert.equal(input.idempotencyKey?.length, 36);
      assert.match(input.textContent, /https:\/\/ncc-staging--ait-ncc-public-preview\.netlify\.app\//);
      assert.doesNotMatch(input.textContent, /ncc-aitpune\.netlify\.app/);
      return { success: false, reason: 'PROVIDER_REJECTED' };
    };

    await processNotificationDeliveries();

    assert.equal(mailCalls, 1);
    assert.equal(notificationState.emailStatus, 'RETRY');
    assert.equal(notificationState.emailAttempts, 1);
    assert.ok(['NOT_CONFIGURED', 'NO_SUBSCRIPTION'].includes(notificationState.pushStatus));
    assert.ok(notificationState.nextDeliveryAt instanceof Date);
    assert.equal(notificationState.deliveryLastError, 'Email delivery failed; retry scheduled.');
    assert.equal(updates.some((update) => update.status === 'ACTIVE'), false, 'notification retry does not mutate account state');
    console.log('[PASS] Approval email failure stays queued for retry and cannot change committed account status.');
  } finally {
    if (original.publicAppUrl === undefined) delete process.env.PUBLIC_APP_URL;
    else process.env.PUBLIC_APP_URL = original.publicAppUrl;
    (prisma.notification as any).findMany = original.findMany;
    (prisma.notification as any).findUnique = original.findUnique;
    (prisma.notification as any).updateMany = original.updateMany;
    (prisma.notification as any).update = original.update;
    (prisma.notificationPreferences as any).findUnique = original.preferencesFindUnique;
    (prisma.webPushSubscription as any).findMany = original.pushFindMany;
    (mailService as any).sendTransactionalEmail = original.sendTransactionalEmail;
  }
}

run().catch((error) => {
  console.error('[FAIL] Approval notification retry test:', error instanceof Error ? error.message : 'unknown assertion');
  process.exitCode = 1;
});
