import nodemailer, { Transporter } from 'nodemailer';
import { escapeHtml } from '../utils/html';

interface SendOtpEmailParams {
  recipientEmail: string;
  cadetName: string;
  otp: string;
  purpose?: 'recovery' | 'registration' | 'login';
}

let transporter: Transporter | null = null;

export const getEmailProviderReadiness = () => {
  const hasValue = (value?: string) => Boolean(value?.trim() && !/^your_.*$/i.test(value.trim()));
  const brevoConfigured = hasValue(process.env.BREVO_API_KEY)
    && hasValue(process.env.BREVO_SENDER_EMAIL);
  const relayConfigured = hasValue(process.env.EMAIL_RELAY_URL || 'https://ncc-aitpune.netlify.app/.netlify/functions/email-relay')
    && hasValue(process.env.RECOVERY_RELAY_SECRET);
  const smtpConfigured = hasValue(process.env.SMTP_HOST)
    && hasValue(process.env.SMTP_USER || process.env.SMTP_FROM_EMAIL)
    && hasValue(process.env.SMTP_PASSWORD || process.env.GMAIL_APP_PASSWORD || process.env.MAIL_PASSWORD)
    && hasValue(process.env.SMTP_FROM_EMAIL || process.env.SMTP_USER);
  return { ready: brevoConfigured || relayConfigured || smtpConfigured, brevoConfigured, relayConfigured, smtpConfigured };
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
  try {
    const client = getTransporter();
    await client.verify();
    console.log('[MAIL SERVICE] EMAIL_PROVIDER_AUTHENTICATED: Connected to mail provider successfully.');
    return { connected: true, message: 'Mail provider authenticated.' };
  } catch (err: any) {
    console.error('[MAIL SERVICE] EMAIL_PROVIDER_AUTH_ERROR:', err?.message || err);
    return { connected: false, message: err?.message || 'Authentication failed' };
  }
};

export const resolveMailSender = (): { email: string; name: string } => {
  const fromEmail = process.env.BREVO_SENDER_EMAIL?.trim() || process.env.SMTP_FROM_EMAIL?.trim();
  const smtpUser = process.env.SMTP_USER?.trim();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  let resolvedEmail = '';
  if (fromEmail && emailRegex.test(fromEmail)) {
    resolvedEmail = fromEmail;
  } else if (smtpUser && emailRegex.test(smtpUser)) {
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
}: SendOtpEmailParams): Promise<{ success: boolean; messageId?: string; error?: string }> => {
  // Fail-closed test isolation: prevent any external HTTP relay or SMTP call during tests
  if (process.env.NODE_ENV === 'test' || process.env.PURE_MOCK_TEST === 'true') {
    return { success: true, messageId: `mock-email-${Date.now()}` };
  }

  const { email: mailFrom, name: mailFromName } = resolveMailSender();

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

  // Brevo HTTPS API avoids SMTP port restrictions on some hosting plans.
  // If configured, do not fall through to another provider on failure: that could
  // deliver duplicate OTPs after an ambiguous provider timeout.
  if (process.env.BREVO_API_KEY?.trim()) {
    const senderEmail = process.env.BREVO_SENDER_EMAIL?.trim();
    if (!senderEmail) return { success: false, error: 'Brevo sender email is not configured.' };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': process.env.BREVO_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          sender: { email: senderEmail, name: process.env.BREVO_SENDER_NAME?.trim() || mailFromName },
          to: [{ email: recipientEmail }], subject, textContent, htmlContent,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        console.error(`[MAIL SERVICE] BREVO_API_FAILED: HTTP ${response.status}`);
        return { success: false, error: 'Email provider could not accept the message.' };
      }
      const result = await response.json() as { messageId?: string };
      console.log('[MAIL SERVICE] EMAIL_SEND_ACCEPTED: Brevo API accepted the message.');
      return { success: true, messageId: result.messageId };
    } catch (error: any) {
      console.error('[MAIL SERVICE] BREVO_API_FAILED:', error?.name || 'provider error');
      return { success: false, error: 'Email provider could not accept the message.' };
    } finally {
      clearTimeout(timeout);
    }
  }

  // Strategy 1: Dispatch via HTTPS over port 443 to the Netlify Relay
  // This bypasses cloud hosting provider SMTP port blocks (e.g. Render free tier blocks ports 25, 465, 587)
  const relayUrl =
    process.env.EMAIL_RELAY_URL || 'https://ncc-aitpune.netlify.app/.netlify/functions/email-relay';
  const relaySecret = process.env.RECOVERY_RELAY_SECRET;

  if (relaySecret) {
    try {
      console.log('[MAIL SERVICE] Dispatching recovery OTP via HTTPS relay.');
      const smtpPass = (process.env.SMTP_PASSWORD || process.env.GMAIL_APP_PASSWORD || process.env.MAIL_PASSWORD || '').replace(/\s+/g, '');

      const controller = new AbortController();
      const relayTimeout = setTimeout(() => controller.abort(), 7000);

      const resp = await fetch(relayUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-relay-secret': relaySecret,
        },
        body: JSON.stringify({
          recipientEmail,
          cadetName,
          otp,
          subject,
          textContent,
          htmlContent,
          smtpUser: process.env.SMTP_USER || mailFrom,
          smtpPass,
        }),
        signal: controller.signal,
      });

      clearTimeout(relayTimeout);

      if (resp.ok) {
        const data = (await resp.json()) as any;
        if (data.success) {
          console.log(`[MAIL SERVICE] EMAIL_SEND_ACCEPTED: Accepted via HTTPS Relay (ID: ${data.messageId})`);
          return { success: true, messageId: data.messageId };
        }
      } else {
        console.warn(`[MAIL SERVICE] Relay returned status ${resp.status}. Falling back to direct SMTP...`);
      }
    } catch (relayErr: any) {
      console.warn('[MAIL SERVICE] HTTPS relay unavailable:', relayErr?.name || 'provider error');
    }
  } else {
    console.warn('[MAIL SERVICE] HTTPS relay skipped: RECOVERY_RELAY_SECRET is not configured.');
  }

  // Strategy 2: Direct Nodemailer SMTP (works on local machine, non-restricted VPS, or paid tiers)
  try {
    const client = getTransporter();
    console.log('[MAIL SERVICE] Direct SMTP recovery dispatch started.');

    const sendPromise = client.sendMail({
      from: `"${mailFromName}" <${mailFrom}>`,
      to: recipientEmail,
      subject,
      text: textContent,
      html: htmlContent,
    });

    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('Direct SMTP dispatch timed out after 10 seconds.')), 10000);
    });

    const info = (await Promise.race([sendPromise, timeoutPromise])) as any;

    console.log(`[MAIL SERVICE] EMAIL_SEND_ACCEPTED: Message accepted by mail provider (ID: ${info.messageId})`);
    return { success: true, messageId: info.messageId };
  } catch (smtpErr: any) {
    const code = typeof smtpErr?.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(smtpErr.code) ? smtpErr.code : 'SMTP_DELIVERY_FAILED';
    const responseCode = Number.isInteger(smtpErr?.responseCode) ? smtpErr.responseCode : undefined;
    console.error('[MAIL SERVICE] DIRECT_SMTP_FAILED:', JSON.stringify({ code, responseCode }));

    return { success: false, error: 'Email provider could not accept the message.' };
  }
};


export type TransactionalEmailFailureCode =
  | 'EMAIL_PROVIDER_CONFIG_INVALID'
  | 'EMAIL_PROVIDER_CONFIG_MISSING'
  | 'EMAIL_PROVIDER_REJECTED'
  | 'EMAIL_PROVIDER_UNAVAILABLE';

export interface TransactionalEmailMessage {
  recipientEmail: string;
  subject: string;
  textContent: string;
  htmlContent: string;
  idempotencyKey?: string;
}

/** Send approval and other non-OTP messages through the configured mail provider. */
export const sendTransactionalEmail = async ({
  recipientEmail,
  subject,
  textContent,
  htmlContent,
  idempotencyKey,
}: TransactionalEmailMessage): Promise<{ success: boolean; messageId?: string; failureCode?: TransactionalEmailFailureCode }> => {
  if (process.env.NODE_ENV === 'test' || process.env.PURE_MOCK_TEST === 'true') {
    return { success: true, messageId: 'mock-transactional-email-' + Date.now() };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail) || !subject.trim() || !textContent.trim()) {
    return { success: false, failureCode: 'EMAIL_PROVIDER_CONFIG_INVALID' };
  }
  if (idempotencyKey && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
    return { success: false, failureCode: 'EMAIL_PROVIDER_CONFIG_INVALID' };
  }

  const readiness = getEmailProviderReadiness();
  // The OTP recovery relay is not a transactional-email fallback.
  if (!readiness.brevoConfigured && !readiness.smtpConfigured) {
    return { success: false, failureCode: 'EMAIL_PROVIDER_CONFIG_MISSING' };
  }

  const sender = (() => {
    try { return resolveMailSender(); }
    catch { return null; }
  })();
  if (!sender) return { success: false, failureCode: 'EMAIL_PROVIDER_CONFIG_INVALID' };

  if (readiness.brevoConfigured) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': process.env.BREVO_API_KEY!,
          'Content-Type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          sender,
          to: [{ email: recipientEmail }],
          subject,
          textContent,
          htmlContent,
          ...(idempotencyKey ? { headers: { IdempotencyKey: idempotencyKey } } : {}),
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        console.error('[MAIL SERVICE] TRANSACTIONAL_BREVO_REJECTED: HTTP ' + response.status + '.');
        return { success: false, failureCode: 'EMAIL_PROVIDER_REJECTED' };
      }
      const result = await response.json() as { messageId?: string };
      console.info('[MAIL SERVICE] TRANSACTIONAL_BREVO_ACCEPTED: provider accepted a message.');
      return { success: true, messageId: result.messageId };
    } catch (error: any) {
      const errorName = typeof error?.name === 'string' && /^[A-Za-z]{1,40}$/.test(error.name) ? error.name : 'ProviderError';
      console.error('[MAIL SERVICE] TRANSACTIONAL_BREVO_UNAVAILABLE: ' + errorName + '.');
      return { success: false, failureCode: 'EMAIL_PROVIDER_UNAVAILABLE' };
    } finally {
      clearTimeout(timeout);
    }
  }

  if (!readiness.smtpConfigured) return { success: false, failureCode: 'EMAIL_PROVIDER_CONFIG_MISSING' };
  try {
    const client = getTransporter();
    const info = await client.sendMail({
      from: '"' + sender.name + '" <' + sender.email + '>',
      to: recipientEmail,
      subject,
      text: textContent,
      html: htmlContent,
      ...(idempotencyKey ? {
        messageId: '<' + idempotencyKey + '@ncc.aitpune.edu.in>',
        headers: { 'X-NCC-Idempotency-Key': idempotencyKey },
      } : {}),
    });
    return { success: true, messageId: info.messageId };
  } catch (error: any) {
    const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(error.code) ? error.code : 'SMTP_ERROR';
    const responseCode = Number.isInteger(error?.responseCode) ? error.responseCode : undefined;
    console.error('[MAIL SERVICE] TRANSACTIONAL_EMAIL_FAILED:', JSON.stringify({ code, responseCode }));
    return { success: false, failureCode: 'EMAIL_PROVIDER_UNAVAILABLE' };
  }
};
