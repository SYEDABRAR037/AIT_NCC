import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import { isLocalMailSinkAllowed, sendOtpEmail } from '../services/mail.service';

const envKeys = [
  'NODE_ENV', 'PURE_MOCK_TEST', 'BREVO_API_KEY', 'BREVO_SENDER_EMAIL', 'BREVO_SENDER_NAME',
  'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM_EMAIL', 'SMTP_FROM_NAME',
  'SMTP_SECURE', 'GMAIL_APP_PASSWORD', 'MAIL_PASSWORD', 'LOCAL_MAIL_SINK_ENABLED', 'DATABASE_URL',
  'RENDER', 'RENDER_SERVICE_ID', 'VERCEL', 'VERCEL_ENV', 'NETLIFY', 'CONTEXT',
  'AWS_LAMBDA_FUNCTION_NAME', 'FLY_APP_NAME', 'DYNO', 'K_SERVICE', 'WEBSITE_INSTANCE_ID',
];
const originalEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
const originalFetch = globalThis.fetch;
const nodemailerExport = require('nodemailer') as typeof nodemailer;
const originalCreateTransport = nodemailerExport.createTransport;
const originalConsoleError = console.error;
const syntheticOtp = '654321';

function clearMailEnv(): void {
  for (const key of envKeys) delete process.env[key];
  process.env.PURE_MOCK_TEST = 'false';
}

async function run(): Promise<void> {
  let calls = 0;
  let logs = '';
  try {
    process.env.PURE_MOCK_TEST = 'false';
    process.env.NODE_ENV = 'production';
    process.env.RENDER = 'true';
    process.env.BREVO_API_KEY = 'synthetic-test-key';
    process.env.BREVO_SENDER_EMAIL = 'ncc-sender@example.test';
    nodemailerExport.createTransport = (() => { throw new Error('SMTP transport must not be used for the Brevo API test.'); }) as typeof nodemailer.createTransport;
    globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
      const [input, init] = args;
      calls++;
      assert.equal(String(input), 'https://api.brevo.com/v3/smtp/email');
      assert.equal((init?.method || 'GET'), 'POST');
      const body = JSON.parse(String(init?.body));
      assert.equal(body.to[0].email, 'synthetic-cadet@example.test');
      assert.equal(typeof body.htmlContent, 'string');
      assert.equal(body.htmlContent.includes(syntheticOtp), true);
      assert.equal(Object.hasOwn(body, 'textContent'), false, 'Brevo receives exactly one body representation.');
      return { ok: true, status: 201, json: async () => ({ messageId: 'mock-message-id' }) } as Response;
    }) as typeof fetch;
    const success = await sendOtpEmail({ recipientEmail: 'synthetic-cadet@example.test', cadetName: 'Synthetic Cadet', otp: syntheticOtp, purpose: 'registration' });
    assert.equal(success.success, true);
    assert.equal(success.messageId, 'mock-message-id');
    assert.equal(calls, 1);
    console.log('[PASS] MOCK Brevo HTTPS OTP send succeeds with a mocked transport.');

    calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return { ok: false, status: 503 } as Response;
    }) as typeof fetch;
    console.error = (...args: unknown[]) => { logs += args.map(String).join(' '); };
    const failure = await sendOtpEmail({ recipientEmail: 'synthetic-cadet@example.test', cadetName: 'Synthetic Cadet', otp: syntheticOtp, purpose: 'registration' });
    assert.equal(failure.success, false);
    assert.equal(failure.failureCode, 'EMAIL_PROVIDER_REJECTED');
    assert.equal(calls, 1, 'A Brevo failure must not fall through to SMTP or a relay.');
    assert.equal(logs.includes(syntheticOtp), false, 'Provider logs never include an OTP.');
    assert.doesNotMatch(logs, /synthetic-test-key|synthetic-cadet@example\.test/);
    console.log('[PASS] MOCK Brevo rejection is reported safely and does not fall through to another provider.');

    clearMailEnv();
    process.env.NODE_ENV = 'production';
    process.env.RENDER = 'true';
    process.env.SMTP_HOST = 'smtp.example.test';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'ncc-sender@example.test';
    process.env.SMTP_PASSWORD = 'synthetic-test-password';
    let smtpShouldFail = false;
    nodemailerExport.createTransport = (() => ({
      sendMail: async () => {
        if (smtpShouldFail) throw Object.assign(new Error('synthetic private SMTP detail'), { code: 'ECONNECTION', responseCode: 451 });
        return { messageId: 'mock-smtp-message-id' };
      },
    })) as unknown as typeof nodemailer.createTransport;
    const smtpSuccess = await sendOtpEmail({ recipientEmail: 'synthetic-cadet@example.test', cadetName: 'Synthetic Cadet', otp: syntheticOtp, purpose: 'registration' });
    assert.equal(smtpSuccess.success, true);
    assert.equal(smtpSuccess.messageId, 'mock-smtp-message-id');
    console.log('[PASS] MOCK configured SMTP delivery remains supported.');

    smtpShouldFail = true;
    logs = '';
    console.error = (...args: unknown[]) => { logs += args.map(String).join(' '); };
    const smtpFailure = await sendOtpEmail({ recipientEmail: 'synthetic-cadet@example.test', cadetName: 'Synthetic Cadet', otp: syntheticOtp, purpose: 'registration' });
    assert.equal(smtpFailure.success, false);
    assert.equal(smtpFailure.failureCode, 'EMAIL_PROVIDER_UNAVAILABLE');
    assert.doesNotMatch(logs, /synthetic private SMTP detail|synthetic-test-password|654321/);
    console.log('[PASS] MOCK SMTP failure returns safely and logs only sanitized transport fields.');

    clearMailEnv();
    process.env.NODE_ENV = 'production';
    process.env.RENDER = 'true';
    calls = 0;
    globalThis.fetch = (async () => { calls++; throw new Error('network should not be called'); }) as typeof fetch;
    const missing = await sendOtpEmail({ recipientEmail: 'synthetic-cadet@example.test', cadetName: 'Synthetic Cadet', otp: syntheticOtp, purpose: 'registration' });
    assert.equal(missing.success, false);
    assert.equal(missing.failureCode, 'EMAIL_PROVIDER_CONFIG_MISSING');
    assert.equal(calls, 0);
    console.log('[PASS] Hosted runtime with missing provider configuration fails closed with a safe result.');

    clearMailEnv();
    const localDevEnv = {
      NODE_ENV: 'development', LOCAL_MAIL_SINK_ENABLED: 'true',
      DATABASE_URL: 'postgresql://local:local@127.0.0.1:55432/ncc_attendance_test_synthetic',
      SMTP_HOST: '127.0.0.1',
    };
    assert.equal(isLocalMailSinkAllowed(localDevEnv), true);
    assert.equal(isLocalMailSinkAllowed({ ...localDevEnv, RENDER: 'true' }), false);
    assert.equal(isLocalMailSinkAllowed({ ...localDevEnv, DATABASE_URL: 'postgresql://remote/db' }), false);
    assert.equal(isLocalMailSinkAllowed({ ...localDevEnv, SMTP_HOST: '127.0.0.2' }), true);
    assert.equal(isLocalMailSinkAllowed({ ...localDevEnv, SMTP_HOST: 'mailpit.localhost' }), true);
    assert.equal(isLocalMailSinkAllowed({ ...localDevEnv, LOCAL_MAIL_SINK_ENABLED: 'false' }), false);
    console.log('[PASS] Local Mailpit requires its explicit flag, development runtime, loopback database, and a local SMTP host.');
  } finally {
    console.error = originalConsoleError;
    globalThis.fetch = originalFetch;
    nodemailerExport.createTransport = originalCreateTransport;
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

run().catch((error) => {
  console.error('[FAIL] Email provider tests failed:', error instanceof Error ? error.message : 'unknown assertion error');
  process.exitCode = 1;
});
