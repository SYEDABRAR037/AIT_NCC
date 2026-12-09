import nodemailer, { Transporter } from 'nodemailer';
import { escapeHtml } from '../utils/html';

interface SendOtpEmailParams {
  recipientEmail: string;
  cadetName: string;
  otp: string;
  purpose?: 'recovery' | 'registration' | 'login';
}

export type EmailDeliveryFailureCode =
  | 'EMAIL_PROVIDER_CONFIG_MISSING'
  | 'EMAIL_PROVIDER_CONFIG_INVALID'
  | 'LOCAL_MAIL_SINK_NOT_ALLOWED'
  | 'EMAIL_PROVIDER_REJECTED'
  | 'EMAIL_PROVIDER_UNAVAILABLE';

const hostedRuntimeKeys = [
  'RENDER', 'RENDER_SERVICE_ID', 'VERCEL', 'VERCEL_ENV', 'NETLIFY', 'CONTEXT',
  'AWS_LAMBDA_FUNCTION_NAME', 'FLY_APP_NAME', 'DYNO', 'K_SERVICE', 'WEBSITE_INSTANCE_ID',
] as const;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const hasValue = (value?: string) => Boolean(value?.trim() && !/^your_.*$/i.test(value.trim()));

function isLoopbackHost(raw?: string): boolean {
  const host = raw?.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '') || '';
  const firstOctet = /^127(?:\.\d{1,3}){3}$/.test(host);
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1'
    || host.startsWith('::ffff:127.') || firstOctet;
}

function isLoopbackDatabaseUrl(raw?: string): boolean {
  if (!raw) return false;
  try {
    const url = new URL(raw);
    return ['postgres:', 'postgresql:'].includes(url.protocol) && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isLocalMailSinkAllowed(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const hosted = hostedRuntimeKeys.some((key) => Boolean(env[key] && env[key] !== 'false'));
  const smtpHost = env.SMTP_HOST?.trim().toLowerCase() || '';
  return env.LOCAL_MAIL_SINK_ENABLED === 'true'
    && env.NODE_ENV === 'development'
    && !hosted
    && isLoopbackDatabaseUrl(env.DATABASE_URL)
    && (isLoopbackHost(smtpHost) || smtpHost === 'mailpit');
}

let transporter: Transporter | null = null;

export const getEmailProviderReadiness = () => {
  const hasBrevoSettings = hasValue(process.env.BREVO_API_KEY) || hasValue(process.env.BREVO_SENDER_EMAIL);
  const brevoConfigured = hasValue(process.env.BREVO_API_KEY)
    && Boolean(process.env.BREVO_SENDER_EMAIL?.trim() && emailPattern.test(process.env.BREVO_SENDER_EMAIL.trim()));
  const smtpHost = process.env.SMTP_HOST?.trim().toLowerCase() || '';
  const smtpConfigured = hasValue(process.env.SMTP_HOST)
    && hasValue(process.env.SMTP_USER || process.env.SMTP_FROM_EMAIL)
    && hasValue(process.env.SMTP_PASSWORD || process.env.GMAIL_APP_PASSWORD || process.env.MAIL_PASSWORD)
    && hasValue(process.env.SMTP_FROM_EMAIL || process.env.SMTP_USER)
    && !isLoopbackHost(smtpHost)
    && smtpHost !== 'mailpit';
  const localMailSinkRequested = process.env.LOCAL_MAIL_SINK_ENABLED === 'true';
  const localMailSinkAllowed = localMailSinkRequested && isLocalMailSinkAllowed();

  if (localMailSinkRequested) {
    return { ready: localMailSinkAllowed, provider: localMailSinkAllowed ? 'local-mailpit' : null, brevoConfigured, smtpConfigured, localMailSinkAllowed };
  }
  if (hasBrevoSettings) {
    return { ready: brevoConfigured, provider: brevoConfigured ? 'brevo' : null, brevoConfigured, smtpConfigured, localMailSinkAllowed: false };
  }
  if (isLoopbackHost(smtpHost) || smtpHost === 'mailpit') {
    return { ready: false, provider: null, brevoConfigured, smtpConfigured: false, localMailSinkAllowed: false };
  }
  return { ready: smtpConfigured, provider: smtpConfigured ? 'smtp' : null, brevoConfigured, smtpConfigured, localMailSinkAllowed: false };
};

export const getTransporter = (): Transporter => {
  if (transporter) return transporter;

  const host = process.env.SMTP_HOST;
  const port = parseInt(process.env.SMTP_PORT || '465', 10);
  const user = process.env.SMTP_USER || process.env.SMTP_FROM_EMAIL;
  const rawPass = process.env.SMTP_PASSWORD || process.env.GMAIL_APP_PASSWORD || process.env.MAIL_PASSWORD;
  if (!host || !user || !rawPass) throw new Error('SMTP host, user, and password must be configured.');
  const pass = rawPass.replace(/\s+/g, '');
  const isGmail = host.includes('gmail.com') || user.endsWith('@gmail.com');

  if (isGmail) {
    // Port 465 direct SSL with connection pooling
    transporter = nodemailer.createTransport({
      pool: true,
      maxConnections: 3,
      maxMessages: 100,
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: {
        user,
        pass,
      },
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 10000,
    });
  } else {
    transporter = nodemailer.createTransport({
      pool: true,
      maxConnections: 3,
      maxMessages: 100,
      host,
      port,
      secure: port === 465 || process.env.SMTP_SECURE === 'true',
      auth: {
        user,
        pass,
      },
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 10000,
    });
  }

  return transporter;
};

export const verifyEmailService = async (): Promise<{ connected: boolean; message: string }> => {
  if (process.env.LOCAL_MAIL_SINK_ENABLED === 'true' || !getEmailProviderReadiness().ready) {
    return { connected: false, message: 'Configured email provider is unavailable or not ready.' };
  }
  try {
    const client = getTransporter();
    await client.verify();
    console.log('[MAIL SERVICE] EMAIL_PROVIDER_AUTHENTICATED: Connected to mail provider successfully.');
    return { connected: true, message: 'Mail provider authenticated.' };
  } catch (err: any) {
    logSmtpFailure('EMAIL_PROVIDER_AUTH_ERROR', err);
    return { connected: false, message: 'Email provider authentication failed.' };
  }
};

export const resolveMailSender = (): { email: string; name: string } => {
  const fromEmail = process.env.BREVO_SENDER_EMAIL?.trim() || process.env.SMTP_FROM_EMAIL?.trim();
  const smtpUser = process.env.SMTP_USER?.trim();
  let resolvedEmail = '';
  if (fromEmail && emailPattern.test(fromEmail)) {
    resolvedEmail = fromEmail;
  } else if (smtpUser && emailPattern.test(smtpUser)) {
    resolvedEmail = smtpUser;
  } else {
    throw new Error('Valid sender email (BREVO_SENDER_EMAIL, SMTP_FROM_EMAIL, or SMTP_USER) must be configured.');
  }

  const name = process.env.BREVO_SENDER_NAME?.trim() || process.env.SMTP_FROM_NAME?.trim() || 'Army Institute of Technology NCC';
  return { email: resolvedEmail, name };
};

export const sendOtpEmail = async ({
  recipientEmail,
  cadetName,
  otp,
  purpose = 'recovery',
}: SendOtpEmailParams): Promise<{ success: boolean; messageId?: string; error?: string; failureCode?: EmailDeliveryFailureCode }> => {
  // Fail-closed test isolation: prevent any external HTTP relay or SMTP call during tests
  if (process.env.NODE_ENV === 'test' || process.env.PURE_MOCK_TEST === 'true') {
    return { success: true, messageId: `mock-email-${Date.now()}` };
  }

  const readiness = getEmailProviderReadiness();
  if (!readiness.ready || !readiness.provider) {
    const missingOrInvalid = (hasValue(process.env.BREVO_API_KEY) || hasValue(process.env.BREVO_SENDER_EMAIL))
      ? 'EMAIL_PROVIDER_CONFIG_INVALID'
      : process.env.LOCAL_MAIL_SINK_ENABLED === 'true'
        ? 'LOCAL_MAIL_SINK_NOT_ALLOWED'
        : 'EMAIL_PROVIDER_CONFIG_MISSING';
    console.error(`[MAIL SERVICE] ${missingOrInvalid}: no eligible email transport is available for this runtime.`);
    return { success: false, error: 'Email delivery is temporarily unavailable. Please try again later.', failureCode: missingOrInvalid };
  }

  const localMailSink = readiness.provider === 'local-mailpit';
  let mailFrom: string;
  let mailFromName: string;
  try {
    if (readiness.provider === 'brevo') {
      mailFrom = process.env.BREVO_SENDER_EMAIL!.trim();
      mailFromName = process.env.BREVO_SENDER_NAME?.trim() || 'Army Institute of Technology NCC';
    } else if (localMailSink) {
      mailFrom = process.env.SMTP_FROM_EMAIL?.trim() || process.env.SMTP_USER?.trim() || 'ncc-local@localhost';
      mailFromName = process.env.SMTP_FROM_NAME?.trim() || 'Army Institute of Technology NCC';
    } else {
      const sender = resolveMailSender();
      mailFrom = sender.email;
      mailFromName = sender.name;
    }
  } catch {
    console.error('[MAIL SERVICE] EMAIL_PROVIDER_CONFIG_INVALID: sender identity is not configured.');
    return { success: false, error: 'Email delivery is temporarily unavailable. Please try again later.', failureCode: 'EMAIL_PROVIDER_CONFIG_INVALID' };
  }

  // Exact Subject required by Phase 12
  const action = purpose === 'registration' ? 'email verification' : purpose === 'login' ? 'login verification' : 'account recovery';
  const subject = `NCC AIT Pune — ${purpose === 'registration' ? 'Verify your email' : purpose === 'login' ? 'Login verification code' : 'Account Recovery — One-Time Password (OTP)'}`;

  // Exact Body required by Phase 12
  const textContent = `Dear ${cadetName || 'Cadet'},

Your NCC ${action} OTP is:

${otp}

This OTP is valid for 60 seconds only.

Please do not share this OTP with anyone.

If you did not request this code, please ignore this email.

Regards,
NCC AIT Pune
NCC Digital Command & Cadet Management System`;

  const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; background-color: #F8FAFC; margin: 0; padding: 20px; color: #0F172A; }
    .card { max-width: 520px; margin: 0 auto; background: #FFFFFF; border-radius: 8px; border: 1px solid #E2E8F0; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05); }
    .header { background: #031B4E; color: #FFFFFF; padding: 24px; text-align: center; border-bottom: 3px solid #C59A27; }
    .header h2 { margin: 0; font-size: 20px; letter-spacing: 0.05em; font-weight: 700; color: #FFFFFF; }
    .header p { margin: 4px 0 0 0; font-size: 13px; color: #94A3B8; text-transform: uppercase; letter-spacing: 0.08em; }
    .body { padding: 30px 24px; }
    .salutation { font-size: 15px; font-weight: 600; color: #1E293B; margin-bottom: 12px; }
    .intro { font-size: 14px; color: #475569; line-height: 1.6; margin-bottom: 24px; }
    .otp-box { background: #F1F5F9; border: 2px dashed #031B4E; border-radius: 6px; padding: 18px; text-align: center; margin: 24px 0; }
    .otp-label { font-size: 12px; text-transform: uppercase; font-weight: 700; color: #64748B; letter-spacing: 0.1em; margin-bottom: 6px; }
    .otp-code { font-size: 32px; font-weight: 800; color: #031B4E; letter-spacing: 0.25em; font-family: monospace; }
    .validity { font-size: 12px; color: #D97706; font-weight: 600; margin-top: 6px; }
    .notice { font-size: 13px; color: #64748B; line-height: 1.5; margin-top: 20px; border-left: 3px solid #CBD5E1; padding-left: 12px; }
    .footer { background: #F8FAFC; padding: 20px 24px; border-top: 1px solid #E2E8F0; font-size: 12px; color: #64748B; line-height: 1.5; text-align: center; }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <h2>NCC AIT PUNE</h2>
      <p>NCC AIT Pune Verification</p>
    </div>
    <div class="body">
      <div class="salutation">Dear ${escapeHtml(cadetName || 'Cadet')},</div>
      <div class="intro">
        Your NCC ${escapeHtml(action)} OTP is:
      </div>
      <div class="otp-box">
        <div class="otp-label">One-Time Password</div>
        <div class="otp-code">${escapeHtml(otp)}</div>
        <div class="validity">Valid for 60 seconds only</div>
      </div>
      <div class="notice">
        Please do not share this OTP with anyone.<br><br>
        If you did not request this code, please ignore this email.
      </div>
    </div>
    <div class="footer">
      <strong>NCC AIT Pune</strong><br>
      NCC Digital Command & Cadet Management System<br>
      Army Institute of Technology (AIT), Dighi Hills, Pune 411015
    </div>
  </div>
</body>
</html>
`;

  if (localMailSink) {
    try {
      const client = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 1025),
        secure: false,
        ignoreTLS: true,
        connectionTimeout: 3000,
        greetingTimeout: 3000,
        socketTimeout: 5000,
      });
      const info = await client.sendMail({ from: `"${mailFromName}" <${mailFrom}>`, to: recipientEmail, subject, text: textContent, html: htmlContent });
      return { success: true, messageId: info.messageId };
    } catch (error: any) {
      logSmtpFailure('LOCAL_MAIL_SINK_FAILED', error);
      return { success: false, error: 'Email provider could not accept the message.', failureCode: 'EMAIL_PROVIDER_UNAVAILABLE' };
    }
  }

  // Use a single explicitly configured public provider. A failed API request is
  // not retried through SMTP, avoiding duplicate OTPs after ambiguous timeouts.
  if (readiness.provider === 'brevo') {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': process.env.BREVO_API_KEY!, 'Content-Type': 'application/json', accept: 'application/json' },
        // Brevo accepts one content representation per request. Keep the plain
        // text body for SMTP and Mailpit, but send only the HTML body to Brevo.
        body: JSON.stringify({ sender: { email: mailFrom, name: mailFromName }, to: [{ email: recipientEmail }], subject, htmlContent }),
        signal: controller.signal,
      });
      if (!response.ok) {
        console.error(`[MAIL SERVICE] BREVO_API_REJECTED: HTTP ${response.status}.`);
        return { success: false, error: 'Email provider could not accept the message.', failureCode: 'EMAIL_PROVIDER_REJECTED' };
      }
      const result = await response.json() as { messageId?: string };
      console.info('[MAIL SERVICE] BREVO_API_ACCEPTED: provider accepted an email message.');
      return { success: true, messageId: result.messageId };
    } catch (error: any) {
      const errorName = typeof error?.name === 'string' && /^[A-Za-z]{1,40}$/.test(error.name) ? error.name : 'ProviderError';
      console.error(`[MAIL SERVICE] BREVO_API_UNAVAILABLE: ${errorName}.`);
      return { success: false, error: 'Email provider could not accept the message.', failureCode: 'EMAIL_PROVIDER_UNAVAILABLE' };
    } finally {
      clearTimeout(timeout);
    }
  }

  // SMTP remains available for configured public SMTP providers and paid hosts.
  let smtpTimeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const client = getTransporter();
    const sendPromise = client.sendMail({
      from: `"${mailFromName}" <${mailFrom}>`,
      to: recipientEmail,
      subject,
      text: textContent,
      html: htmlContent,
    });

    const timeoutPromise = new Promise<never>((_, reject) => {
      smtpTimeout = setTimeout(() => reject(Object.assign(new Error('SMTP dispatch timed out.'), { code: 'ETIMEDOUT' })), 10000);
    });

    const info = (await Promise.race([sendPromise, timeoutPromise])) as any;

    console.info('[MAIL SERVICE] SMTP_ACCEPTED: provider accepted an email message.');
    return { success: true, messageId: info.messageId };
  } catch (smtpErr: any) {
    logSmtpFailure('SMTP_FAILED', smtpErr);
    return { success: false, error: 'Email provider could not accept the message.', failureCode: 'EMAIL_PROVIDER_UNAVAILABLE' };
  } finally {
    if (smtpTimeout) clearTimeout(smtpTimeout);
  }
};

function logSmtpFailure(label: string, error: any): void {
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]{2,40}$/i.test(error.code) ? error.code : 'SMTP_ERROR';
  const responseCode = Number.isInteger(error?.responseCode) ? error.responseCode : undefined;
  console.error(`[MAIL SERVICE] ${label}: ${JSON.stringify({ code, responseCode })}`);
}
