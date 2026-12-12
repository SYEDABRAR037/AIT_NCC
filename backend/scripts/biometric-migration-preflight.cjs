#!/usr/bin/env node
'use strict';

const { Client } = require('pg');

const TABLES = [
  'BiometricConsent',
  'BiometricEnrollment',
  'BiometricVerificationAttempt',
  'AttendanceCorrectionLog',
];
const EXISTING_TABLES = ['User', 'TrainingSession', 'TrainingAttendance'];
const REQUIRED_PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
const RUNTIME_ROLE = 'ncc_app_runtime';
const LIFECYCLE_MIGRATION = '20261201123000_face_attendance_and_consent_lifecycle';
const REQUIRED_PRIOR_MIGRATIONS = [
  '20261107000000_init_baseline',
  '20261116000000_cadet_performance_analytics',
  '20261116010000_auth_session_hardening',
  '20261128120000_staging_trusted_devices',
];
const LATER_MIGRATIONS = [
  '20261201140000_registration_requested_platoon',
  '20261202100000_authoritative_cadet_category',
];

function fail(message) {
  throw new Error(message);
}

function readConfig() {
  const connectionString = process.env.DIRECT_URL || process.env.DATABASE_URL;
  const expectedDatabase = process.env.BIOMETRIC_MIGRATION_EXPECTED_DATABASE;
  const expectedHost = process.env.BIOMETRIC_MIGRATION_EXPECTED_HOST;
  const expectedOwner = process.env.BIOMETRIC_MIGRATION_EXPECTED_OWNER;
  if (!connectionString) fail('DIRECT_URL or DATABASE_URL is required (connection details are redacted).');
  if (!expectedDatabase) fail('BIOMETRIC_MIGRATION_EXPECTED_DATABASE is required.');
  if (!expectedHost) fail('BIOMETRIC_MIGRATION_EXPECTED_HOST is required.');
  if (!expectedOwner) fail('BIOMETRIC_MIGRATION_EXPECTED_OWNER is required.');
  let connectionHost;
  try {
    connectionHost = new URL(connectionString).hostname;
  } catch {
    fail('Database connection URL is malformed; details are redacted.');
  }
  if (!connectionHost || connectionHost.toLowerCase() !== expectedHost.toLowerCase()) {
    fail('Connection endpoint hostname does not match the explicitly expected database host.');
  }
  return { connectionString, expectedDatabase, expectedHost, expectedOwner };
}

async function inspectIdentity(client, expectedDatabase, expectedOwner) {
  const { rows } = await client.query(`
    SELECT current_database() AS database_name,
           current_user AS database_user,
           current_setting('server_version') AS server_version,
           (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_superuser,
           has_database_privilege(current_user, current_database(), 'CONNECT') AS can_connect,
           has_schema_privilege(current_user, 'public', 'USAGE') AS schema_usage,
           has_schema_privilege(current_user, 'public', 'CREATE') AS schema_create
  `);
  const identity = rows[0];
  if (identity.database_name !== expectedDatabase) fail('Connected database does not match the explicitly expected database.');
  if (identity.database_user !== expectedOwner) fail('Connected database principal does not match the explicitly expected migration owner.');
  if (!identity.can_connect || !identity.schema_usage) fail('Migration principal lacks CONNECT or public schema USAGE.');
  if (!identity.schema_create && !identity.is_superuser) fail('Migration principal lacks public schema CREATE.');
  return identity;
}

async function inspectRoles(client) {
  const { rows } = await client.query('SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls FROM pg_roles WHERE rolname = $1', [RUNTIME_ROLE]);
  if (rows.length !== 1) fail('Required runtime role ncc_app_runtime is absent. No role was created.');
  const role = rows[0];
  if (role.rolsuper || role.rolcreatedb || role.rolcreaterole || role.rolreplication || role.rolbypassrls) {
    fail('Runtime role has prohibited elevated PostgreSQL attributes.');
  }
}

async function inspectExistingOwners(client, expectedOwner, isSuperuser) {
  const { rows } = await client.query(`
    SELECT c.relname, pg_get_userbyid(c.relowner) AS owner
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = ANY($1::text[]) AND c.relkind IN ('r', 'p')
  `, [EXISTING_TABLES]);
  const owners = new Map(rows.map((row) => [row.relname, row.owner]));
  for (const table of EXISTING_TABLES) {
    if (!owners.has(table)) fail(`Required existing table public.${table} is absent.`);
    if (!isSuperuser && owners.get(table) !== expectedOwner) fail(`Migration principal does not own public.${table}; use the reviewed owner role.`);
  }
}

async function preMigration(client, config, identity) {
  await inspectRoles(client);
  await inspectExistingOwners(client, config.expectedOwner, identity.is_superuser);
  const { rows: ledgerTable } = await client.query("SELECT to_regclass(format('%I.%I', 'public', '_prisma_migrations')) IS NOT NULL AS exists");
  if (!ledgerTable[0].exists) fail('Prisma migration ledger is absent; verify and restore the reviewed migration history before proceeding.');
  const { rows: ledgerRows } = await client.query(`
    SELECT migration_name, finished_at, rolled_back_at
      FROM public."_prisma_migrations"
     WHERE migration_name = ANY($1::text[])
  `, [[...REQUIRED_PRIOR_MIGRATIONS, LIFECYCLE_MIGRATION, ...LATER_MIGRATIONS]]);
  if (ledgerRows.some((row) => !row.finished_at && !row.rolled_back_at)) fail('Migration ledger contains an unresolved failed migration; database-owner review is required.');
  const applied = new Set(ledgerRows.filter((row) => row.finished_at && !row.rolled_back_at).map((row) => row.migration_name));
  if (REQUIRED_PRIOR_MIGRATIONS.some((name) => !applied.has(name))) fail('One or more required earlier Prisma migrations are not recorded as successfully applied.');
  const lifecycleApplied = applied.has(LIFECYCLE_MIGRATION);
  if (lifecycleApplied) {
    await postMigration(client, config, identity);
    console.log(`Lifecycle migration ${LIFECYCLE_MIGRATION} is already recorded as applied; postconditions verified.`);
    return;
  }
  if (LATER_MIGRATIONS.some((name) => applied.has(name))) fail('A later migration is recorded without the lifecycle migration; migration history requires owner review.');
  const { rows } = await client.query(`
    SELECT c.relname, c.relrowsecurity
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = ANY($1::text[]) AND c.relkind IN ('r', 'p')
  `, [TABLES]);
  if (rows.length !== 0) fail('Biometric tables already exist or the migration is partially applied; inspect the migration ledger and use after mode only after owner review.');
  console.log(`Pre-migration checks passed: database=${identity.database_name}, migrationOwner=${identity.database_user}, runtimeRole=${RUNTIME_ROLE} exists and is non-privileged.`);
}

async function postMigration(client, config, identity) {
  await inspectRoles(client);
  const { rows: ledgerTable } = await client.query("SELECT to_regclass(format('%I.%I', 'public', '_prisma_migrations')) IS NOT NULL AS exists");
  if (!ledgerTable[0].exists) fail('Prisma migration ledger is absent.');
  const { rows: lifecycleRows } = await client.query('SELECT finished_at, rolled_back_at FROM public."_prisma_migrations" WHERE migration_name = $1', [LIFECYCLE_MIGRATION]);
  if (!lifecycleRows.some((row) => row.finished_at && !row.rolled_back_at)) fail('Lifecycle migration is not recorded as successfully applied.');
  const { rows: tableRows } = await client.query(`
    SELECT c.relname, c.relrowsecurity, pg_get_userbyid(c.relowner) AS owner
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = ANY($1::text[]) AND c.relkind IN ('r', 'p')
  `, [TABLES]);
  if (tableRows.length !== TABLES.length) fail('One or more required biometric tables are missing.');
  for (const row of tableRows) {
    if (!row.relrowsecurity) fail(`Row-level security is not enabled on public.${row.relname}.`);
    if (!identity.is_superuser && row.owner !== config.expectedOwner) fail(`Unexpected table owner for public.${row.relname}.`);
  }

  const { rows: policyRows } = await client.query(`
    SELECT tablename, policyname, permissive, roles, cmd, qual, with_check
      FROM pg_policies
     WHERE schemaname = 'public' AND tablename = ANY($1::text[])
  `, [TABLES]);
  if (policyRows.length !== TABLES.length) fail('Expected exactly one RLS policy per biometric table.');
  for (const table of TABLES) {
    const policy = policyRows.find((item) => item.tablename === table);
    if (!policy || policy.policyname !== 'ncc_app_runtime_all' || policy.permissive !== 'PERMISSIVE'
      || policy.cmd !== 'ALL' || !policy.roles.includes(RUNTIME_ROLE)
      || policy.qual !== 'true' || policy.with_check !== 'true') {
      fail(`Expected ncc_app_runtime_all RLS policy is missing or differs on public.${table}.`);
    }
  }

  const { rows: privilegeRows } = await client.query(`
    SELECT table_name, privilege_type,
           has_table_privilege($1, format('%I.%I', table_schema, table_name)::regclass, privilege_type) AS effective
      FROM information_schema.role_table_grants
     WHERE grantee = $1 AND table_schema = 'public' AND table_name = ANY($2::text[])
  `, [RUNTIME_ROLE, TABLES]);
  const expected = new Set(TABLES.flatMap((table) => REQUIRED_PRIVILEGES.map((privilege) => `${table}:${privilege}`)));
  const actual = new Set(privilegeRows.filter((row) => row.effective).map((row) => `${row.table_name}:${row.privilege_type}`));
  if (actual.size !== expected.size || [...expected].some((permission) => !actual.has(permission))) {
    fail('Runtime role is missing one or more required effective CRUD privileges.');
  }

  const { rows: elevatedRows } = await client.query(`
    SELECT has_schema_privilege($1, 'public', 'CREATE') AS can_create_schema,
           EXISTS (
             SELECT 1 FROM unnest($2::text[]) AS tables(table_name)
             CROSS JOIN unnest($3::text[]) AS privileges(privilege_type)
              WHERE has_table_privilege($1, format('%I.%I', 'public', table_name)::regclass, privilege_type)
           ) AS has_extra_table_privilege
  `, [RUNTIME_ROLE, TABLES, ['TRUNCATE', 'REFERENCES', 'TRIGGER']]);
  if (elevatedRows[0].can_create_schema || elevatedRows[0].has_extra_table_privilege) {
    fail('Runtime role has privileges beyond the intended CRUD access.');
  }

  const { rows: publicRoles } = await client.query("SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[])", [['anon', 'authenticated']]);
  for (const { rolname } of publicRoles) {
    const { rows } = await client.query(`
      SELECT count(*)::int AS count
        FROM unnest($1::text[]) AS tables(table_name)
        CROSS JOIN unnest($2::text[]) AS privileges(privilege_type)
       WHERE has_table_privilege($3, format('%I.%I', 'public', table_name)::regclass, privilege_type)
    `, [TABLES, [...REQUIRED_PRIVILEGES, 'TRUNCATE', 'REFERENCES', 'TRIGGER'], rolname]);
    if (rows[0].count !== 0) fail(`Browser-facing database role ${rolname} retains table privileges.`);
  }

  console.log(`Post-migration checks passed: database=${identity.database_name}, owner=${identity.database_user}, RLS/policies/grants verified for ${TABLES.length} biometric tables.`);
}

async function main() {
  const mode = process.argv[2];
  let client;
  try {
    if (!['before', 'after'].includes(mode)) fail('Usage: npm run preflight:biometric-migrations -- <before|after>');
    const config = readConfig();
    client = new Client({ connectionString: config.connectionString, connectionTimeoutMillis: 10_000, application_name: 'ncc-biometric-migration-preflight' });
    await client.connect();
    const identity = await inspectIdentity(client, config.expectedDatabase, config.expectedOwner);
    if (mode === 'before') await preMigration(client, config, identity);
    else await postMigration(client, config, identity);
  } catch (error) {
    const message = error instanceof Error && error.message && !/password|connection string|postgres(?:ql)?:\/\//i.test(error.message)
      ? error.message
      : 'Database preflight failed; connection details and server error text are redacted.';
    console.error(`Biometric migration preflight failed: ${message}`);
    process.exitCode = 1;
  } finally {
    if (client) await client.end().catch(() => {});
  }
}

main();
