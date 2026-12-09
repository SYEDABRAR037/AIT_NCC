import assert from 'node:assert/strict';
import { sendOtpEmail, sendTransactionalEmail } from '../services/mail.service';

const envKeys = ['NODE_ENV', 'PURE_MOCK_TEST', 'BREVO_API_KEY', 'BREVO_SENDER_EMAIL', 'BREVO_SENDER_NAME', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM_EMAIL'];
const previousEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
const originalFetch = globalThis.fetch;
const originalError = console.error;

async function run(): Promise<void> {
  let calls = 0;
  let body: any;
  let logs = '';
  try {
    for (const key of envKeys) delete process.env[key];
    process.env.NODE_ENV = 'production';
    process.env.PURE_MOCK_TEST = 'false';
    process.env.BREVO_API_KEY = 'synthetic-test-api-key';
    process.env.BREVO_SENDER_EMAIL = 'ncc-sender@example.test';
    process.env.BREVO_SENDER_NAME = 'TEST NCC';
    globalThis.fetch = (async (input: any, init: any) => {
      calls++;
      assert.equal(String(input), 'https://api.brevo.com/v3/smtp/email');
      assert.equal(init.method, 'POST');
      body = JSON.parse(String(init.body));
      return { ok: true, status: 201, json: async () => ({ messageId: 'mock-approval-message-id' }) } as Response;
    }) as typeof fetch;

    const success = await sendTransactionalEmail({
      recipientEmail: 'synthetic-cadet@example.test',
      subject: 'Your AIT NCC Cadet Registration Has Been Approved',
      textContent: 'Your account is active. Sign in through the NCC portal.',
      htmlContent: '<h1>NCC Registration Approved</h1>',
      idempotencyKey: '11111111-1111-8111-8111-111111111111',
    });
    assert.equal(success.success, true);
    assert.equal(success.messageId, 'mock-approval-message-id');
    assert.equal(body.to[0].email, 'synthetic-cadet@example.test');
    assert.equal(body.headers.IdempotencyKey, '11111111-1111-8111-8111-111111111111');
    assert.equal(typeof body.htmlContent, 'string');
    assert.equal('textContent' in body, false);
    assert.equal(['textContent', 'htmlContent'].filter((key) => key in body).length, 1);
    assert.equal(calls, 1);

    body = undefined;
    globalThis.fetch = (async (input: any, init: any) => {
      calls++;
      assert.equal(String(input), 'https://api.brevo.com/v3/smtp/email');
      body = JSON.parse(String(init.body));
      return { ok: true, status: 201, json: async () => ({ messageId: 'mock-otp-message-id' }) } as Response;
    }) as typeof fetch;
    const otpResult = await sendOtpEmail({
      recipientEmail: 'synthetic-cadet@example.test',
      cadetName: 'TEST Cadet',
      otp: '000000',
      purpose: 'login',
    });
    assert.equal(otpResult.success, true);
    assert.equal(typeof body.htmlContent, 'string');
    assert.equal('textContent' in body, false);
    assert.equal(['textContent', 'htmlContent'].filter((key) => key in body).length, 1);
    assert.equal(calls, 2);

    globalThis.fetch = (async () => { calls++; return { ok: false, status: 503 } as Response; }) as typeof fetch;
    console.error = (...args: unknown[]) => { logs += args.map(String).join(' '); };
    const rejected = await sendTransactionalEmail({
      recipientEmail: 'synthetic-cadet@example.test',
      subject: 'Approval',
      textContent: 'Account activated.',
      htmlContent: '<p>Account activated.</p>',
      idempotencyKey: '11111111-1111-8111-8111-111111111111',
    });
    assert.equal(rejected.success, false);
    assert.equal(rejected.failureCode, 'EMAIL_PROVIDER_REJECTED');
    assert.doesNotMatch(logs, /synthetic-test-api-key|password|otp/i);
    assert.equal(calls, 3);

    for (const key of ['BREVO_API_KEY', 'BREVO_SENDER_EMAIL', 'BREVO_SENDER_NAME']) delete process.env[key];
    const missing = await sendTransactionalEmail({
      recipientEmail: 'synthetic-cadet@example.test',
      subject: 'Approval',
      textContent: 'Account activated.',
      htmlContent: '<p>Account activated.</p>',
    });
    assert.equal(missing.success, false);
    assert.equal(missing.failureCode, 'EMAIL_PROVIDER_CONFIG_MISSING');

    const invalid = await sendTransactionalEmail({
      recipientEmail: 'not-an-email',
      subject: 'Approval',
      textContent: 'Account activated.',
      htmlContent: '<p>Account activated.</p>',
    });
    assert.equal(invalid.failureCode, 'EMAIL_PROVIDER_CONFIG_INVALID');

    console.log('PASS: approval transactional email uses Brevo, retries are idempotency-keyed, and failures are sanitized.');
  } finally {
    console.error = originalError;
    globalThis.fetch = originalFetch;
    for (const [key, value] of previousEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

run().catch((error) => {
  console.error('[FAIL] Email provider tests:', error instanceof Error ? error.message : 'unknown assertion');
  process.exitCode = 1;
});
