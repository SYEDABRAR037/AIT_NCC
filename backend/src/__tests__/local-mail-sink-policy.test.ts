import assert from 'node:assert/strict';
import { isLocalMailSinkRecipient, resolveLocalMailSinkConfig } from '../localMailSinkPolicy';

const validEnv = () => ({
  NODE_ENV: 'development',
  NCC_LOCAL_MAIL_SINK_ENABLED: 'true',
  NCC_LOCAL_MAIL_SINK_SMTP_HOST: '127.0.0.1',
  NCC_LOCAL_MAIL_SINK_SMTP_PORT: '1025',
  DATABASE_URL: 'postgresql://local:test@127.0.0.1:55432/ncc_attendance_test_0123456789abcdef0123456789abcdef',
});

assert.deepEqual(resolveLocalMailSinkConfig(validEnv()), {
  host: '127.0.0.1', port: 1025, from: 'AIT NCC Local Test <no-reply@ncc.local.test>',
});
assert.equal(resolveLocalMailSinkConfig({ ...validEnv(), NCC_LOCAL_MAIL_SINK_ENABLED: 'false' }), null);
assert.throws(() => resolveLocalMailSinkConfig({ ...validEnv(), NODE_ENV: 'production' }), /NODE_ENV=development/);
assert.throws(() => resolveLocalMailSinkConfig({ ...validEnv(), DATABASE_URL: 'postgresql://u:p@db.example.test/test' }), /loopback/);
assert.throws(() => resolveLocalMailSinkConfig({ ...validEnv(), RENDER: 'true' }), /hosted runtimes/);
assert.throws(() => resolveLocalMailSinkConfig({ ...validEnv(), NCC_LOCAL_MAIL_SINK_SMTP_HOST: 'mailpit' }), /127.0.0.1:1025/);
assert.throws(() => resolveLocalMailSinkConfig({ ...validEnv(), SMTP_HOST: 'smtp.example.test' }), /general SMTP/);
assert.throws(() => resolveLocalMailSinkConfig({ ...validEnv(), BREVO_API_KEY: 'configured' }), /external email provider/);
assert.throws(() => resolveLocalMailSinkConfig({ ...validEnv(), NCC_LOCAL_MAIL_SINK_ENABLED: 'yes' }), /exactly true or false/);
assert.equal(isLocalMailSinkRecipient('cadet@ncc.local.test'), true);
assert.equal(isLocalMailSinkRecipient('cadet@example.com'), false);
assert.equal(isLocalMailSinkRecipient('cadet@ncc.local.test.evil.example'), false);

console.log('Local mail sink policy tests passed (including hosted, non-loopback, provider, and recipient fail-closed cases).');
