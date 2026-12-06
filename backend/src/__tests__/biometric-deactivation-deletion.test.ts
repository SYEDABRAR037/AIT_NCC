import './test-isolation-guard';
import assert from 'node:assert/strict';
import { prisma } from '../db';
import { changeCadetLifecycle } from '../controllers/cadetLifecycle.controller';

async function main() {
  const calls: string[] = [];
  const tx = {
    platoonSeniorAssignment: { findMany: async () => [{ platoon: { name: 'Synthetic Platoon' } }] },
    user: {
      findUnique: async () => ({ id: 'synthetic-cadet', fullName: 'Synthetic Cadet', regimentalNumber: 'TEST-001', role: 'CADET', status: 'ACTIVE', platoonName: 'Synthetic Platoon' }),
      updateMany: async () => ({ count: 1 }),
    },
    biometricConsent: { updateMany: async () => { calls.push('consent-revoked'); return { count: 1 }; } },
    biometricEnrollment: { updateMany: async (args: any) => { calls.push(`enrollment-${args.data.status}-${args.data.encryptedTemplate}`); return { count: 1 }; } },
    biometricTemplate: { deleteMany: async () => { calls.push('legacy-template-deleted'); return { count: 1 }; } },
    auditLog: { create: async (args: any) => { calls.push(args.data.action); return {}; } },
  };
  const originalTransaction = prisma.$transaction;
  const originalHistory = prisma.auditLog.findMany;
  (prisma as any).$transaction = async (callback: any) => callback(tx);
  (prisma.auditLog as any).findMany = async () => [];
  try {
    let result: any;
    const req: any = {
      user: { id: 'synthetic-ano', fullName: 'Synthetic ANO', role: 'ADMIN_ANO' },
      params: { cadetId: 'synthetic-cadet' },
      body: { action: 'DEACTIVATE', reasonCode: 'WITHDRAWN', effectiveDate: '2026-12-05' },
    };
    const res: any = { status(code: number) { this.statusCode = code; return this; }, json(body: unknown) { result = body; } };
    await changeCadetLifecycle(req, res);
    assert.equal(res.statusCode, undefined);
    assert.equal(result.success, true);
    assert.ok(calls.includes('consent-revoked'));
    assert.ok(calls.includes('enrollment-REVOKED-null'));
    assert.ok(calls.includes('legacy-template-deleted'));
    assert.ok(calls.includes('BIOMETRIC_DATA_REMOVED_ON_CADET_DEACTIVATION'));
    assert.ok(calls.includes('CADET_STATUS_CHANGED'));
    console.log('[PASS] MOCK: deactivation revokes consent, clears encrypted enrollment, deletes legacy templates, and audits within the lifecycle transaction.');
  } finally {
    (prisma as any).$transaction = originalTransaction;
    (prisma.auditLog as any).findMany = originalHistory;
  }
}

void main();
