import readline from 'readline';
import bcrypt from 'bcryptjs';
import { createExplicitUtilityPrismaClient } from '../scriptPrisma';

function fail(message: string): never { throw new Error(`[LOCAL ANO SETUP REFUSED] ${message}`); }

function ask(prompt: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(prompt, (answer) => { rl.close(); resolve(answer.trim()); }));
}

async function askSecret(prompt: string): Promise<string> {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') fail('Run this command from an interactive terminal so the password can be hidden.');
  process.stdout.write(prompt);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise((resolve) => {
    let value = '';
    const onData = (chunk: Buffer) => {
      for (const byte of chunk) {
        if (byte === 3) { process.stdin.setRawMode(false); process.exit(130); }
        if (byte === 13 || byte === 10) {
          process.stdin.off('data', onData);
          process.stdin.setRawMode(false);
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (byte === 127 || byte === 8) value = value.slice(0, -1);
        else value += String.fromCharCode(byte);
      }
    };
    process.stdin.on('data', onData);
  });
}

async function main() {
  if (process.env.NCC_LOCAL_FIRST_ADMIN !== 'true') fail('Set NCC_LOCAL_FIRST_ADMIN=true in the ignored local env file.');
  const rawUrl = process.env.NCC_UTILITY_DATABASE_URL || '';
  let url: URL;
  try { url = new URL(rawUrl); } catch { return fail('Provide the local database URL through NCC_UTILITY_DATABASE_URL.'); }
  const dbName = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!['localhost', '127.0.0.1', '::1'].includes(url.hostname) || !dbName.startsWith('ncc_local_test_')) {
    fail('Database must be loopback and use the ncc_local_test_ prefix.');
  }
  if (process.env.NCC_UTILITY_DATABASE_URL !== rawUrl) fail('Database identity changed during validation.');
  const prisma = createExplicitUtilityPrismaClient('seed');
  try {
    if (await prisma.user.count({ where: { role: 'ADMIN_ANO' } })) fail('An ANO/Admin already exists; refusing to add another initial administrator.');
    const fullName = await ask('Initial ANO display name: ');
    const email = (await ask('Synthetic local email (must end .test): ')).toLowerCase();
    const regimentalNumber = await ask('Local identifier: ');
    const collegeRollNumber = await ask('Local roll identifier: ');
    const platoonName = await ask('Unit/platoon label: ');
    const password = await askSecret('New password (hidden): ');
    const confirmation = await askSecret('Confirm password (hidden): ');
    if (!fullName || !regimentalNumber || !collegeRollNumber || !platoonName || !email.endsWith('.test')) fail('Required fields are missing or email is not a reserved .test address.');
    if (password.length < 14 || password !== confirmation) fail('Passwords must match and be at least 14 characters.');
    const passwordHash = await bcrypt.hash(password, await bcrypt.genSalt(12));
    const created = await prisma.$transaction(async (tx: any) => {
      const account = await tx.user.create({ data: {
        fullName, email, regimentalNumber, collegeRollNumber, platoonName,
        passwordHash, role: 'ADMIN_ANO', status: 'ACTIVE', emailVerified: false,
        year: 'LOCAL INSTALL', branch: 'LOCAL INSTALL', phone: null,
      } });
      await tx.auditLog.create({ data: {
        actorId: account.id, actorName: fullName, action: 'LOCAL_INITIAL_ADMIN_CREATED',
        targetType: 'User', targetId: account.id,
        details: JSON.stringify({ source: 'guarded_local_first_run', emailDomain: '.test' }),
      } });
      return account;
    });
    void created;
    console.log('Initial local ANO/Admin created. Password was not displayed or written to a file.');
  } finally { await prisma.$disconnect(); }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : '[LOCAL ANO SETUP REFUSED] Unknown error.'); process.exitCode = 1; });
