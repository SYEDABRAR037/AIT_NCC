import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const repoRoot = resolve(__dirname, '../../../');
const read = (path: string) => readFileSync(resolve(repoRoot, path), 'utf8');
const registerModal = read('frontend/src/components/auth/RegisterModal.tsx');
const authContext = read('frontend/src/context/AuthContext.tsx');
const authController = read('backend/src/controllers/auth.controller.ts');
const authRoutes = read('backend/src/routes/auth.routes.ts');
const schema = read('backend/prisma/schema.prisma');
const migration = read('backend/prisma/migrations/20261201140000_registration_requested_platoon/migration.sql');

assert.match(registerModal, /fetch\(`\$\{getApiBaseUrl\(\)\}\/api\/public\/platoons`/);
assert.match(registerModal, /name="requestedPlatoonName"/);
assert.match(registerModal, /registerCadet\(payload\)/);
assert.match(authContext, /fetch\(`\$\{apiBase\}\/api\/auth\/register`/);
assert.match(authContext, /body:\s*JSON\.stringify\(formData\)/);
assert.match(authRoutes, /router\.post\('\/register', register\)/);
assert.match(authController, /requestedPlatoonName\s*\|\|\s*platoon/);
assert.match(authController, /requestedPlatoonName:\s*validPlatoon\.name/);
assert.match(schema, /requestedPlatoonName\s+String\?/);
assert.match(migration, /ADD COLUMN "requestedPlatoonName" TEXT/);
console.log('[PASS] Registration contract aligns from frontend fields through backend persistence and the additive schema field.');
