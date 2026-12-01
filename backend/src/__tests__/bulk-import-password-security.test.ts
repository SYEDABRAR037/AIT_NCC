import './test-isolation-guard';
import assert from 'assert';
import bcrypt from 'bcryptjs';
import { prisma } from '../db';
import { bulkImportCadets } from '../controllers/admin.controller';

async function run(): Promise<void> {
  const original = {
    findFirst: prisma.user.findFirst,
    create: prisma.user.create,
    auditCreate: prisma.auditLog.create,
  };
  const created: any[] = [];
  const response: any = {
    statusCode: 200,
    body: undefined,
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; },
  };

  try {
    (prisma.user as any).findFirst = async () => null;
    (prisma.user as any).create = async ({ data }: any) => {
      created.push(data);
      return { id: `synthetic-${created.length}` };
    };
    (prisma.auditLog as any).create = async () => ({ id: 'synthetic-audit' });

    await bulkImportCadets({
      user: { id: 'synthetic-admin', role: 'ADMIN_ANO', fullName: 'Synthetic Admin' },
      body: { cadets: [
        { regimentalNumber: 'TEST-001', collegeRollNumber: 'ROLL-001', email: 'one@example.test', fullName: 'Cadet One' },
        { regimentalNumber: 'TEST-002', collegeRollNumber: 'ROLL-002', email: 'two@example.test', fullName: 'Cadet Two' },
      ] },
    } as any, response);

    assert.strictEqual(response.statusCode, 200);
    assert.strictEqual(created.length, 2);
    assert.notStrictEqual(created[0].passwordHash, created[1].passwordHash, 'each imported account gets a unique random secret/hash');
    for (const user of created) {
      assert.strictEqual(await bcrypt.compare('CadetPass@2026', user.passwordHash), false, 'legacy shared starter password must not work');
      assert.strictEqual(Object.hasOwn(user, 'emailVerified'), false, 'import must not claim email verification');
      assert.strictEqual(user.role, 'CADET');
      assert.strictEqual(user.status, 'ACTIVE');
    }
  } finally {
    (prisma.user as any).findFirst = original.findFirst;
    (prisma.user as any).create = original.create;
    (prisma.auditLog as any).create = original.auditCreate;
  }
  console.log('Bulk cadet import uses per-account random initial secrets and preserves unverified email state.');
}

run().catch((error) => {
  console.error('Bulk import password security test failed:', error);
  process.exitCode = 1;
});
