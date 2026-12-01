import { prisma } from '../db';

export type NotificationEventType = 'ATTENDANCE_MARKED_PRESENT' | 'ATTENDANCE_MARKED_ABSENT';
export type NotificationChannel = 'SMS' | 'WHATSAPP';
export type DeliveryStatus =
  | 'QUEUED'
  | 'PROCESSING'
  | 'RETRY_SCHEDULED'
  | 'PROVIDER_UNAVAILABLE'
  | 'SENT'
  | 'DELIVERED'
  | 'INVALID_RECIPIENT'
  | 'FAILED';

export interface CadetNotificationTarget {
  id: string;
  fullName: string;
  phone?: string | null;
  regimentalNumber: string;
}

export interface SessionNotificationContext {
  id: string;
  title: string;
  activity: string;
  date: Date | string;
  timeStr?: string;
}

export interface EnqueueNotificationParams {
  attendanceId?: string;
  sessionId: string;
  cadetId: string;
  eventType: NotificationEventType;
  cadetName: string;
  rawPhone?: string | null;
  activityName: string;
  dateStr: string;
  timeStr: string;
}

/**
 * Designated Test Mobile Number for Attendance Notifications
 * All test SMS & WhatsApp notifications MUST be routed strictly to this number during test mode.
 */
export const DESIGNATED_ATTENDANCE_TEST_RECIPIENT = '+917893732737';

/**
 * Returns whether system is in Attendance Notification Test Mode or Production Mode.
 * Defaults to TEST mode so test notifications are guaranteed to route only to 7893732737.
 */
export const isAttendanceNotificationTestMode = (): boolean => {
  return process.env.ATTENDANCE_NOTIF_MODE !== 'PRODUCTION';
};

/**
 * Resolves dispatch destination phone according to test/production mode safety policy.
 * Preserves cadet's real profile number in database records while routing transport to 7893732737.
 */
export const resolveDispatchRecipient = (
  cadetRegisteredPhone: string
): { finalRecipient: string; isTestMode: boolean } => {
  if (isAttendanceNotificationTestMode()) {
    return {
      finalRecipient: DESIGNATED_ATTENDANCE_TEST_RECIPIENT,
      isTestMode: true,
    };
  }
  return {
    finalRecipient: cadetRegisteredPhone,
    isTestMode: false,
  };
};

/**
 * Normalizes Indian and International phone numbers to standard E.164 format (+91XXXXXXXXXX)
 */
export const normalizePhoneNumber = (rawPhone?: string | null): { isValid: boolean; normalized: string; error?: string } => {
  if (!rawPhone) {
    return { isValid: false, normalized: '', error: 'No phone number registered on cadet profile' };
  }

  // Remove spaces, hyphens, parentheses
  const cleaned = rawPhone.replace(/[\s\-\(\)\.]/g, '');

  // 10-digit standard Indian mobile (e.g., 9876543210)
  if (/^[6-9]\d{9}$/.test(cleaned)) {
    return { isValid: true, normalized: `+91${cleaned}` };
  }

  // 12-digit Indian number with 91 prefix without plus (e.g., 919876543210)
  if (/^91[6-9]\d{9}$/.test(cleaned)) {
    return { isValid: true, normalized: `+${cleaned}` };
  }

  // Already standard E.164 with +91 (e.g., +919876543210)
  if (/^\+91[6-9]\d{9}$/.test(cleaned)) {
    return { isValid: true, normalized: cleaned };
  }

  // Generic international E.164 format (+ followed by 10 to 15 digits)
  if (/^\+[1-9]\d{9,14}$/.test(cleaned)) {
    return { isValid: true, normalized: cleaned };
  }

  return { isValid: false, normalized: cleaned, error: 'Invalid phone format (must be standard mobile number)' };
};

/**
 * Mask phone number for privacy display (e.g. +91 ••••• •1234)
 */
export const maskPhoneNumber = (phone: string): string => {
  if (!phone || phone.length < 6) return '••••••••••';
  const last4 = phone.slice(-4);
  const prefix = phone.startsWith('+91') ? '+91 ' : (phone.startsWith('+') ? phone.slice(0, 3) + ' ' : '');
  return `${prefix}••••• •${last4}`;
};

/**
 * Format SMS message content compliant with DLT registration requirements
 */
export const formatSmsMessage = (
  eventType: NotificationEventType,
  cadetName: string,
  activityName: string,
  dateStr: string,
  timeStr: string
): { message: string; templateId: string } => {
  if (eventType === 'ATTENDANCE_MARKED_PRESENT') {
    return {
      templateId: process.env.SMS_DLT_TE_ID_PRESENT || 'DLT_TE_NCC_ATT_PRESENT_1001',
      message: `NCC Attendance: Dear ${cadetName}, your attendance for ${activityName} on ${dateStr} at ${timeStr} has been marked PRESENT. — NCC`,
    };
  } else {
    return {
      templateId: process.env.SMS_DLT_TE_ID_ABSENT || 'DLT_TE_NCC_ATT_ABSENT_1002',
      message: `NCC Attendance: Dear ${cadetName}, you were marked ABSENT for ${activityName} on ${dateStr} at ${timeStr}. If this absence was due to a valid reason, please submit a leave/request through the NCC portal. — NCC`,
    };
  }
};

/**
 * Format WhatsApp Business template message
 */
export const formatWhatsAppMessage = (
  eventType: NotificationEventType,
  cadetName: string,
  activityName: string,
  dateStr: string,
  timeStr: string
): { message: string; templateName: string } => {
  if (eventType === 'ATTENDANCE_MARKED_PRESENT') {
    return {
      templateName: process.env.WHATSAPP_TEMPLATE_PRESENT || 'ncc_attendance_present_confirmation',
      message: `NCC Attendance Confirmation\n\nDear ${cadetName},\n\nYour attendance has been successfully marked PRESENT.\n\nActivity: ${activityName}\nDate: ${dateStr}\nTime: ${timeStr}\n\nRegards,\nNCC`,
    };
  } else {
    return {
      templateName: process.env.WHATSAPP_TEMPLATE_ABSENT || 'ncc_attendance_absent_notification',
      message: `NCC Attendance — Absence Notification\n\nDear ${cadetName},\n\nYou were marked ABSENT for the following NCC attendance session:\n\nActivity: ${activityName}\nDate: ${dateStr}\nTime: ${timeStr}\n\nIf this absence was due to a valid reason, please submit a leave/request through the NCC portal.\n\nRegards,\nNCC`,
    };
  }
};

// =========================================================================
// DURABLE POSTGRESQL WORKER QUEUE & DISPATCHER
// =========================================================================

export interface NotificationDispatchResult {
  success: boolean;
  notConfigured?: boolean;
  invalidRecipient?: boolean;
  providerMessageId?: string;
  error?: string;
}

export interface ClaimedNotificationJob {
  id: string;
  sessionId: string;
  cadetId: string;
  eventType: string;
  channel: string;
  recipientPhone: string;
  messageContent: string;
  templateId: string | null;
  retryCount: number;
  leaseToken: string;
  nextAttemptAt: Date;
  leaseExpiresAt: Date | null;
  lastAttemptAt: Date | null;
}

export type NotificationProviderDispatcher = (job: {
  id: string;
  channel: NotificationChannel;
  recipientPhone: string;
  messageContent: string;
  templateId?: string | null;
}) => Promise<NotificationDispatchResult>;

export interface DurableWorkerConfig {
  pollIntervalMs?: number;
  batchSize?: number;
  leaseDurationMs?: number;
  maxRetries?: number;
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  providerUnavailableDelayMs?: number;
  jitterRandom?: () => number;
}

export const computeRetryBackoffMs = (
  attemptNumber: number,
  baseDelayMs = 15_000,
  maxDelayMs = 15 * 60_000,
  jitterRandom: () => number = Math.random
): number => {
  const safeAttempt = Math.max(1, attemptNumber);
  const exponential = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, safeAttempt - 1));
  const boundedJitter = Math.floor(exponential * 0.25 * Math.min(1, Math.max(0, jitterRandom())));
  return Math.min(maxDelayMs, exponential + boundedJitter);
};

export const claimDueNotificationJobs = async (
  db: any = prisma,
  options: { limit?: number; leaseDurationMs?: number; now?: Date; sessionId?: string } = {}
): Promise<ClaimedNotificationJob[]> => {
  const now = options.now ?? new Date();
  const limit = Math.max(1, Math.min(100, options.limit ?? 10));
  const leaseDurationMs = Math.max(1_000, options.leaseDurationMs ?? 60_000);
  const leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);
  const sessionFilter = options.sessionId ?? null;

  const rows = await db.$queryRaw<ClaimedNotificationJob[]>`
    WITH due AS (
      SELECT "id"
      FROM "public"."AttendanceNotification"
      WHERE (
        (${sessionFilter}::text IS NULL OR "sessionId" = ${sessionFilter}::text)
        AND (
          ("status" IN ('QUEUED', 'RETRY_SCHEDULED', 'PROVIDER_UNAVAILABLE') AND "nextAttemptAt" <= ${now})
          OR (
            "status" = 'PROCESSING'
            AND "leaseExpiresAt" IS NOT NULL
            AND "leaseExpiresAt" <= ${now}
          )
        )
      )
      ORDER BY "nextAttemptAt" ASC, "queuedAt" ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE "public"."AttendanceNotification" AS n
    SET
      "status" = 'PROCESSING',
      "leaseToken" = gen_random_uuid(),
      "leaseExpiresAt" = ${leaseExpiresAt},
      "lastAttemptAt" = ${now},
      "updatedAt" = ${now}
    FROM due
    WHERE n."id" = due."id"
    RETURNING
      n."id",
      n."sessionId",
      n."cadetId",
      n."eventType",
      n."channel",
      n."recipientPhone",
      n."messageContent",
      n."templateId",
      n."retryCount",
      n."leaseToken"::text AS "leaseToken",
      n."nextAttemptAt",
      n."leaseExpiresAt",
      n."lastAttemptAt"
  `;

  return Array.isArray(rows) ? rows : [];
};

class NotificationWorkerQueue {
  private timer: NodeJS.Timeout | null = null;
  private isStarted = false;
  private activeDrain: Promise<number> | null = null;
  private pendingWake = false;
  private maxRetries = 3;
  private pollIntervalMs = 5_000;
  private batchSize = 10;
  private leaseDurationMs = 60_000;
  private baseRetryDelayMs = 15_000;
  private maxRetryDelayMs = 15 * 60_000;
  private providerUnavailableDelayMs = 5 * 60_000;

  public start(config: DurableWorkerConfig = {}): void {
    this.pollIntervalMs = config.pollIntervalMs ?? this.pollIntervalMs;
    this.batchSize = config.batchSize ?? this.batchSize;
    this.leaseDurationMs = config.leaseDurationMs ?? this.leaseDurationMs;
    this.maxRetries = config.maxRetries ?? this.maxRetries;
    this.baseRetryDelayMs = config.baseRetryDelayMs ?? this.baseRetryDelayMs;
    this.maxRetryDelayMs = config.maxRetryDelayMs ?? this.maxRetryDelayMs;
    this.providerUnavailableDelayMs = config.providerUnavailableDelayMs ?? this.providerUnavailableDelayMs;

    if (this.isStarted) return;
    this.isStarted = true;

    this.timer = setInterval(() => {
      void this.triggerPoll();
    }, this.pollIntervalMs);
    this.timer.unref();

    // Recover any due or expired-lease persisted jobs left over from restart/crash.
    void this.triggerPoll();
  }

  public async stop(): Promise<void> {
    this.isStarted = false;
    this.pendingWake = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.activeDrain) {
      await this.activeDrain.catch(() => undefined);
    }
  }

  public enqueue(_notificationId?: string): void {
    // PostgreSQL is already the source of truth; wake active polling worker cleanly.
    if (!this.isStarted) return;
    setImmediate(() => {
      if (this.isStarted) {
        void this.triggerPoll();
      }
    });
  }

  private triggerPoll(): Promise<number> {
    if (!this.isStarted) return Promise.resolve(0);
    if (this.activeDrain) {
      this.pendingWake = true;
      return this.activeDrain;
    }
    const run = (async () => {
      let processedTotal = 0;
      do {
        this.pendingWake = false;
        processedTotal += await this.drainDueJobs({
          batchSize: this.batchSize,
          leaseDurationMs: this.leaseDurationMs,
          maxRetries: this.maxRetries,
          baseRetryDelayMs: this.baseRetryDelayMs,
          maxRetryDelayMs: this.maxRetryDelayMs,
          providerUnavailableDelayMs: this.providerUnavailableDelayMs,
        });
      } while (this.isStarted && this.pendingWake);
      return processedTotal;
    })().finally(() => {
      this.activeDrain = null;
    });

    this.activeDrain = run;
    return run;
  }

  public async drainDueJobs(
    options: DurableWorkerConfig & { db?: any; dispatcher?: NotificationProviderDispatcher; now?: Date } = {}
  ): Promise<number> {
    const db = options.db || prisma;
    const batchSize = options.batchSize ?? this.batchSize;
    const claimed = await claimDueNotificationJobs(db, {
      limit: batchSize,
      leaseDurationMs: options.leaseDurationMs ?? this.leaseDurationMs,
      now: options.now,
    });

    for (const job of claimed) {
      try {
        await this.processClaimedJob(job, options);
      } catch (err) {
        console.error(`[WORKER ERROR] Job ${job.id} crashed:`, err);
      }
    }
    return claimed.length;
  }

  private async updateJobWithLeaseFence(
    db: any,
    job: ClaimedNotificationJob,
    data: Record<string, any>
  ): Promise<boolean> {
    const updated = await db.attendanceNotification.updateMany({
      where: {
        id: job.id,
        leaseToken: job.leaseToken,
        status: 'PROCESSING',
      },
      data,
    });
    if (updated.count === 0) {
      console.warn(`[NOTIFICATION LEASE STALE] Skipping update for job ${job.id}; leaseToken ${job.leaseToken} lost.`);
      return false;
    }
    return true;
  }

  public async processClaimedJob(
    job: ClaimedNotificationJob,
    options: DurableWorkerConfig & { db?: any; dispatcher?: NotificationProviderDispatcher; now?: Date } = {}
  ): Promise<{ applied: boolean; status: DeliveryStatus }> {
    const db = options.db || prisma;
    const now = options.now ?? new Date();
    const maxRetries = options.maxRetries ?? this.maxRetries;
    const baseRetryDelayMs = options.baseRetryDelayMs ?? this.baseRetryDelayMs;
    const maxRetryDelayMs = options.maxRetryDelayMs ?? this.maxRetryDelayMs;
    const providerUnavailableDelayMs = options.providerUnavailableDelayMs ?? this.providerUnavailableDelayMs;
    const jitterRandom = options.jitterRandom ?? Math.random;

    const phoneCheck = normalizePhoneNumber(job.recipientPhone);
    if (!phoneCheck.isValid) {
      const applied = await this.updateJobWithLeaseFence(db, job, {
        status: 'INVALID_RECIPIENT',
        failedAt: now,
        failureReason: phoneCheck.error || 'Invalid or missing recipient phone number',
        leaseToken: null,
        leaseExpiresAt: null,
      });
      return { applied, status: 'INVALID_RECIPIENT' };
    }

    let dispatchResult: NotificationDispatchResult;
    try {
      const dispatcher = options.dispatcher;
      if (dispatcher) {
        dispatchResult = await dispatcher({
          id: job.id,
          channel: job.channel === 'SMS' ? 'SMS' : 'WHATSAPP',
          recipientPhone: phoneCheck.normalized,
          messageContent: job.messageContent,
          templateId: job.templateId,
        });
      } else if (job.channel === 'SMS') {
        dispatchResult = await this.dispatchSmsProvider(phoneCheck.normalized, job.messageContent, job.templateId);
      } else {
        dispatchResult = await this.dispatchWhatsAppProvider(phoneCheck.normalized, job.messageContent, job.templateId);
      }
    } catch (err: any) {
      dispatchResult = {
        success: false,
        error: err?.message || 'Unexpected dispatch exception',
      };
    }

    if (dispatchResult.invalidRecipient) {
      const applied = await this.updateJobWithLeaseFence(db, job, {
        status: 'INVALID_RECIPIENT',
        failedAt: now,
        failureReason: dispatchResult.error || 'Invalid recipient phone number',
        leaseToken: null,
        leaseExpiresAt: null,
      });
      return { applied, status: 'INVALID_RECIPIENT' };
    }

    if (dispatchResult.success) {
      const applied = await this.updateJobWithLeaseFence(db, job, {
        status: 'SENT',
        sentAt: now,
        providerMessageId: dispatchResult.providerMessageId || `CARRIER_ACK_${now.getTime()}`,
        failureReason: null,
        leaseToken: null,
        leaseExpiresAt: null,
      });
      if (applied) {
        console.log(
          `[ATTENDANCE NOTIFICATION SENT] Channel: ${job.channel} | Recipient: ${maskPhoneNumber(phoneCheck.normalized)} | Event: ${job.eventType}`
        );
      }
      return { applied, status: 'SENT' };
    }

    if (dispatchResult.notConfigured) {
      const nextAttemptAt = new Date(now.getTime() + providerUnavailableDelayMs);
      const applied = await this.updateJobWithLeaseFence(db, job, {
        status: 'PROVIDER_UNAVAILABLE',
        failureReason: dispatchResult.error || 'PROVIDER_NOT_CONFIGURED',
        nextAttemptAt,
        leaseToken: null,
        leaseExpiresAt: null,
      });
      console.warn(
        `[ATTENDANCE NOTIFICATION PROVIDER_UNAVAILABLE] Job ${job.id} | Channel: ${job.channel} | Next check: ${nextAttemptAt.toISOString()}`
      );
      return { applied, status: 'PROVIDER_UNAVAILABLE' };
    }

    const nextRetryCount = job.retryCount + 1;
    if (nextRetryCount <= maxRetries) {
      const backoffMs = computeRetryBackoffMs(nextRetryCount, baseRetryDelayMs, maxRetryDelayMs, jitterRandom);
      const nextAttemptAt = new Date(now.getTime() + backoffMs);
      const applied = await this.updateJobWithLeaseFence(db, job, {
        status: 'RETRY_SCHEDULED',
        retryCount: nextRetryCount,
        nextAttemptAt,
        failureReason: dispatchResult.error || 'Provider transient failure',
        leaseToken: null,
        leaseExpiresAt: null,
      });
      console.warn(
        `[NOTIFICATION RETRY_SCHEDULED] Job ${job.id} attempt ${nextRetryCount}/${maxRetries} next at ${nextAttemptAt.toISOString()}`
      );
      return { applied, status: 'RETRY_SCHEDULED' };
    }

    const applied = await this.updateJobWithLeaseFence(db, job, {
      status: 'FAILED',
      retryCount: nextRetryCount,
      failedAt: now,
      failureReason: `Max retries exceeded (${maxRetries}): ${dispatchResult.error || 'Provider unreachable'}`,
      leaseToken: null,
      leaseExpiresAt: null,
    });
    console.error(`[NOTIFICATION PERMANENT FAILURE] Job ${job.id} marked FAILED after ${nextRetryCount} attempts.`);
    return { applied, status: 'FAILED' };
  }

  /**
   * SMS Dispatch — Tries Fast2SMS first (India, free with ₹100 recharge),
   * then falls back to Twilio (global, $15.50 free trial, no recharge needed).
   *
   * Fast2SMS: https://www.fast2sms.com/dashboard/dev-api
   * Twilio:   https://console.twilio.com (Sign up → Get free trial number → SID + Token)
   */
  private async dispatchSmsProvider(
    phone: string,
    message: string,
    templateId?: string | null
  ): Promise<{ success: boolean; notConfigured?: boolean; providerMessageId?: string; error?: string }> {
    const { finalRecipient, isTestMode } = resolveDispatchRecipient(phone);

    if (isTestMode) {
      console.log(`[ATTENDANCE NOTIFICATION TEST MODE]`);
      console.log(`  Target Policy: TEST MODE → Routing to: ${finalRecipient}`);
      console.log(`  Cadet Profile Phone: ${maskPhoneNumber(phone)}`);
    }

    if (process.env.NODE_ENV === 'test' || process.env.PURE_MOCK_TEST === 'true') {
      return { success: true, providerMessageId: `MOCK_SMS_${Date.now()}` };
    }

    const fast2smsApiKey = process.env.FAST2SMS_API_KEY;
    const twilioAccountSid = process.env.TWILIO_ACCOUNT_SID;
    const twilioAuthToken = process.env.TWILIO_AUTH_TOKEN;
    const twilioFromNumber = process.env.TWILIO_FROM_NUMBER;

    // ─── FAST2SMS (India — requires ₹100 recharge to activate API) ───────────
    if (fast2smsApiKey && fast2smsApiKey !== 'your_fast2sms_api_key') {
      try {
        const axios = await import('axios');
        const mobileNumber = finalRecipient.replace(/^\+91/, '').replace(/^91/, '');

        const response = await axios.default.post(
          'https://www.fast2sms.com/dev/bulkV2',
          {
            route: 'q',
            message: message,
            language: 'english',
            flash: 0,
            numbers: mobileNumber,
          },
          {
            headers: { authorization: fast2smsApiKey, 'Content-Type': 'application/json' },
            timeout: 10000,
          }
        );

        if (response.data?.return === true) {
          const msgId = response.data?.request_id || `F2S_${Date.now()}`;
          console.log(`[FAST2SMS DELIVERED] → ${isTestMode ? finalRecipient + ' (TEST)' : maskPhoneNumber(phone)} | Request ID: ${msgId}`);
          return { success: true, providerMessageId: msgId };
        } else {
          const errMsg = Array.isArray(response.data?.message) ? response.data.message[0] : (response.data?.message || 'Fast2SMS failed');
          console.error(`[FAST2SMS ERROR] ${errMsg} — falling back to Twilio`);
          // Fall through to Twilio
        }
      } catch (err: any) {
        const errMsg = err?.response?.data?.message?.[0] || err?.message || 'Fast2SMS error';
        console.error(`[FAST2SMS EXCEPTION] ${errMsg} — falling back to Twilio`);
        // Fall through to Twilio
      }
    }

    // ─── TWILIO (Global — free $15.50 trial, works immediately) ─────────────
    if (twilioAccountSid && twilioAccountSid !== 'your_twilio_account_sid' && twilioAuthToken && twilioFromNumber) {
      try {
        const twilio = await import('twilio');
        const client = twilio.default(twilioAccountSid, twilioAuthToken);

        const msg = await client.messages.create({
          body: message,
          from: twilioFromNumber,
          to: finalRecipient,
        });

        console.log(`[TWILIO SMS DELIVERED] → ${isTestMode ? finalRecipient + ' (TEST)' : maskPhoneNumber(phone)} | SID: ${msg.sid}`);
        return { success: true, providerMessageId: msg.sid };
      } catch (err: any) {
        const errMsg = err?.message || 'Twilio error';
        console.error(`[TWILIO SMS EXCEPTION] ${errMsg}`);
        return { success: false, error: errMsg };
      }
    }

    // ─── NO PROVIDER CONFIGURED — STAY QUEUED (NEVER FAKE DELIVERED) ────────
    console.warn(`[SMS PROVIDER NOT CONFIGURED] Keeping notification QUEUED for ${maskPhoneNumber(finalRecipient)}.`);
    return {
      success: false,
      notConfigured: true,
      error: 'PROVIDER_NOT_CONFIGURED: Configure FAST2SMS_API_KEY or TWILIO_* credentials for live SMS delivery.',
    };
  }

  /**
   * MSG91 WhatsApp — Real WhatsApp Business API Dispatch (India)
   * Docs: https://docs.msg91.com/whatsapp/send-message
   * Get credentials from: https://control.msg91.com/app/whatsapp
   * Free trial: 3 months WhatsApp access + credits on signup
   */
  private async dispatchWhatsAppProvider(
    phone: string,
    message: string,
    templateName?: string | null
  ): Promise<{ success: boolean; notConfigured?: boolean; providerMessageId?: string; error?: string }> {
    const { finalRecipient, isTestMode } = resolveDispatchRecipient(phone);

    if (isTestMode) {
      console.log(`[ATTENDANCE NOTIFICATION TEST MODE]`);
      console.log(`  Target Policy: TEST MODE → Routing to: ${finalRecipient}`);
      console.log(`  Cadet Profile Phone: ${maskPhoneNumber(phone)}`);
    }

    if (process.env.NODE_ENV === 'test' || process.env.PURE_MOCK_TEST === 'true') {
      return { success: true, providerMessageId: `MOCK_WA_${Date.now()}` };
    }

    const msg91AuthKey = process.env.MSG91_AUTH_KEY;
    const msg91WhatsAppSrc = process.env.MSG91_WHATSAPP_SRC;       // Your registered WhatsApp sender number
    const msg91TemplateId = process.env.MSG91_WHATSAPP_TEMPLATE_ID; // Template ID from MSG91 dashboard

    // ─── REAL MSG91 WHATSAPP DELIVERY ────────────────────────────────────────
    if (msg91AuthKey && msg91AuthKey !== 'your_msg91_auth_key' && msg91WhatsAppSrc) {
      try {
        const axios = await import('axios');

        // MSG91 expects number with country code, no + prefix
        const toNumber = finalRecipient.replace('+', '');

        const payload: any = {
          integrated_number: msg91WhatsAppSrc,
          content_type: 'template',
          payload: {
            to: toNumber,
            type: 'template',
            template: {
              name: msg91TemplateId || templateName || 'ncc_attendance_notification',
              language: { code: 'en' },
              components: [
                {
                  type: 'body',
                  parameters: [
                    { type: 'text', text: message },
                  ],
                },
              ],
            },
          },
        };

        const response = await axios.default.post(
          'https://api.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/bulk/',
          payload,
          {
            headers: {
              authkey: msg91AuthKey,
              'Content-Type': 'application/json',
            },
            timeout: 10000,
          }
        );

        if (response.data?.type === 'success' || response.status === 200) {
          const msgId = response.data?.data?.msgId || response.data?.request_id || `MSG91_WA_${Date.now()}`;
          console.log(`[MSG91 WHATSAPP DELIVERED] → ${isTestMode ? finalRecipient + ' (TEST)' : maskPhoneNumber(phone)} | MsgID: ${msgId}`);
          return { success: true, providerMessageId: String(msgId) };
        } else {
          const errMsg = response.data?.message || 'MSG91 returned non-success';
          console.error(`[MSG91 WHATSAPP ERROR] ${errMsg}`);
          return { success: false, error: errMsg };
        }
      } catch (err: any) {
        const errMsg = err?.response?.data?.message || err?.message || 'MSG91 network error';
        console.error(`[MSG91 WHATSAPP EXCEPTION] ${errMsg}`);
        return { success: false, error: errMsg };
      }
    }

    // ─── NO PROVIDER CONFIGURED — STAY QUEUED (NEVER FAKE DELIVERED) ────────
    console.warn(`[WHATSAPP PROVIDER NOT CONFIGURED] Keeping notification QUEUED for ${maskPhoneNumber(finalRecipient)}.`);
    return {
      success: false,
      notConfigured: true,
      error: 'PROVIDER_NOT_CONFIGURED: Configure MSG91_AUTH_KEY and MSG91_WHATSAPP_SRC for live WhatsApp delivery.',
    };
  }
}

export const notificationQueueWorker = new NotificationWorkerQueue();

export const startAttendanceNotificationWorker = (config: DurableWorkerConfig = {}): void => {
  notificationQueueWorker.start(config);
};

export const stopAttendanceNotificationWorker = async (): Promise<void> => {
  await notificationQueueWorker.stop();
};

export const confirmNotificationDelivery = async (params: {
  db?: any;
  notificationId?: string;
  providerMessageId?: string;
  deliveredAt?: Date;
}): Promise<{ updated: number }> => {
  const db = params.db || prisma;
  const deliveredAt = params.deliveredAt ?? new Date();
  if (!params.notificationId && !params.providerMessageId) {
    return { updated: 0 };
  }
  const where: Record<string, any> = {
    status: 'SENT',
  };
  if (params.notificationId) where.id = params.notificationId;
  if (params.providerMessageId) where.providerMessageId = params.providerMessageId;

  const res = await db.attendanceNotification.updateMany({
    where,
    data: {
      status: 'DELIVERED',
      deliveredAt,
    },
  });
  return { updated: res.count };
};

export const recoverAttendanceNotificationJobs = async (params: {
  db?: any;
  sessionId?: string;
  notificationId?: string;
  includeProviderUnavailable?: boolean;
  now?: Date;
} = {}): Promise<{ recoveredCount: number }> => {
  const db = params.db || prisma;
  const now = params.now ?? new Date();
  const recoverableStatuses = params.includeProviderUnavailable !== false
    ? ['FAILED', 'RETRY_SCHEDULED', 'PROVIDER_UNAVAILABLE']
    : ['FAILED', 'RETRY_SCHEDULED'];

  const updated = await db.$executeRaw`
    UPDATE "public"."AttendanceNotification"
    SET
      "status" = 'QUEUED',
      "retryCount" = 0,
      "nextAttemptAt" = ${now},
      "leaseToken" = NULL,
      "leaseExpiresAt" = NULL,
      "failedAt" = NULL,
      "failureReason" = NULL,
      "updatedAt" = ${now}
    WHERE (
      (${params.sessionId ?? null}::text IS NULL OR "sessionId" = ${params.sessionId ?? null}::text)
      AND (${params.notificationId ?? null}::text IS NULL OR "id" = ${params.notificationId ?? null}::text)
      AND "recipientPhone" <> 'UNREGISTERED'
      AND (
        "failureReason" IS NULL
        OR (
          "failureReason" NOT ILIKE '%No phone number%'
          AND "failureReason" NOT ILIKE '%Invalid phone%'
        )
      )
      AND (
        "status" = ANY(${recoverableStatuses}::text[])
        OR ("status" = 'PROCESSING' AND "leaseExpiresAt" IS NOT NULL AND "leaseExpiresAt" <= ${now})
      )
    )
  `;

  notificationQueueWorker.enqueue();
  return { recoveredCount: Number(updated || 0) };
};

// Authentication OTPs always go to the supplied verified number, never through
// attendance test-mode routing or its simulation fallback.
export type OtpSmsFailure = 'NOT_CONFIGURED' | 'INVALID_DESTINATION' | 'PROVIDER_REJECTED';
export type OtpSmsResult = { success: true; provider: 'FAST2SMS' | 'TWILIO' } | { success: false; failure: OtpSmsFailure };

const isConfiguredValue = (value?: string): boolean => Boolean(value?.trim() && !/^your_.*$/i.test(value.trim()));

export const getOtpSmsProviderReadiness = () => {
  const fast2smsConfigured = isConfiguredValue(process.env.FAST2SMS_API_KEY);
  const twilioConfigured = isConfiguredValue(process.env.TWILIO_ACCOUNT_SID)
    && isConfiguredValue(process.env.TWILIO_AUTH_TOKEN)
    && /^\+[1-9]\d{9,14}$/.test(process.env.TWILIO_FROM_NUMBER?.trim() || '');
  return {
    ready: fast2smsConfigured || twilioConfigured,
    fast2smsConfigured,
    twilioConfigured,
    priority: ['FAST2SMS', 'TWILIO'] as const,
  };
};

export const sendOtpSmsWithResult = async (phone: string, message: string): Promise<OtpSmsResult> => {
  if (process.env.NODE_ENV === 'test' || process.env.PURE_MOCK_TEST === 'true') {
    return { success: true, provider: 'FAST2SMS' };
  }

  const { isValid, normalized } = normalizePhoneNumber(phone);
  if (!isValid) return { success: false, failure: 'INVALID_DESTINATION' };
  const fast2smsApiKey = process.env.FAST2SMS_API_KEY;
  let providerAttempted = false;
  if (isConfiguredValue(fast2smsApiKey)) {
    providerAttempted = true;
    try {
      const axios = await import('axios');
      const result = await axios.default.post('https://www.fast2sms.com/dev/bulkV2', {
        route: 'q', message, language: 'english', flash: 0,
        numbers: normalized.replace(/^\+91/, '').replace(/^91/, ''),
      }, { headers: { authorization: fast2smsApiKey, 'Content-Type': 'application/json' }, timeout: 10000 });
      if (result.data?.return === true) return { success: true, provider: 'FAST2SMS' };
    } catch { /* Try configured Twilio provider. */ }
  }
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const auth = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM_NUMBER;
  const twilioConfigured = isConfiguredValue(sid) && isConfiguredValue(auth) && /^\+[1-9]\d{9,14}$/.test(from?.trim() || '');
  if (twilioConfigured) {
    providerAttempted = true;
    try {
      const twilio = await import('twilio');
      await twilio.default(sid, auth).messages.create({ body: message, from, to: normalized });
      return { success: true, provider: 'TWILIO' };
    } catch { /* Return a sanitized provider result. */ }
  }
  return providerAttempted
    ? { success: false, failure: 'PROVIDER_REJECTED' }
    : { success: false, failure: 'NOT_CONFIGURED' };
};

export const sendOtpSms = async (phone: string, message: string): Promise<boolean> => {
  const result = await sendOtpSmsWithResult(phone, message);
  return result.success;
};

// =========================================================================
// HIGH-LEVEL IDEMPOTENT NOTIFICATION DISPATCHERS
// =========================================================================

export const queueAttendanceNotification = async (
  params: EnqueueNotificationParams,
  channel: NotificationChannel,
  options: { db?: any; enqueue?: boolean } = {}
): Promise<{ success: boolean; recordId?: string; isDuplicate?: boolean; status: DeliveryStatus }> => {
  const db = options.db || prisma;
  const idempotencyKey = `${params.sessionId}_${params.cadetId}_${params.eventType}_${channel}`;

  const phoneCheck = normalizePhoneNumber(params.rawPhone);
  const formattedPhone = phoneCheck.isValid ? phoneCheck.normalized : (params.rawPhone || 'UNREGISTERED');

  let messageContent = '';
  let templateId: string | null = null;

  if (channel === 'SMS') {
    const formatted = formatSmsMessage(
      params.eventType,
      params.cadetName,
      params.activityName,
      params.dateStr,
      params.timeStr
    );
    messageContent = formatted.message;
    templateId = formatted.templateId;
  } else {
    const formatted = formatWhatsAppMessage(
      params.eventType,
      params.cadetName,
      params.activityName,
      params.dateStr,
      params.timeStr
    );
    messageContent = formatted.message;
    templateId = formatted.templateName;
  }

  const initialStatus: DeliveryStatus = phoneCheck.isValid ? 'QUEUED' : 'FAILED';
  const failureReason = phoneCheck.isValid ? null : phoneCheck.error;

  const inserted = await db.attendanceNotification.createMany({
    data: [{
      attendanceId: params.attendanceId,
      sessionId: params.sessionId,
      cadetId: params.cadetId,
      eventType: params.eventType,
      channel,
      recipientPhone: formattedPhone,
      messageContent,
      templateId,
      status: initialStatus,
      failureReason,
      idempotencyKey,
      nextAttemptAt: new Date(),
    }],
    skipDuplicates: true,
  });

  const persisted = await db.attendanceNotification.findUnique({ where: { idempotencyKey } });
  if (!persisted) throw new Error('Attendance notification intent was not persisted.');
  const wasCreated = inserted.count === 1;

  if (wasCreated && phoneCheck.isValid && options.enqueue !== false) {
    notificationQueueWorker.enqueue(persisted.id);
  }

  return {
    success: true,
    recordId: persisted.id,
    isDuplicate: !wasCreated,
    status: persisted.status as DeliveryStatus,
  };
};

/** Hand committed, newly persisted jobs to the active durable dispatcher worker. */
export const enqueuePersistedAttendanceNotifications = (notificationIds: string[]): void => {
  for (const id of new Set(notificationIds)) notificationQueueWorker.enqueue(id);
};

type AttendanceNotificationTriggerOptions = { db?: any; enqueue?: boolean };
type AttendanceNotificationTriggerResult = {
  smsQueued: boolean;
  whatsappQueued: boolean;
  notificationIds: string[];
};

const triggerAttendanceNotifications = async (
  commonParams: EnqueueNotificationParams,
  options: AttendanceNotificationTriggerOptions = {}
): Promise<AttendanceNotificationTriggerResult> => {
  const channels: NotificationChannel[] = ['SMS', 'WHATSAPP'];
  const persist = (channel: NotificationChannel) => queueAttendanceNotification(commonParams, channel, options);

  // Inside an attendance transaction, propagate persistence failures so attendance
  // and notification intents commit or roll back atomically.
  const results = options.db
    ? [await persist(channels[0]), await persist(channels[1])]
    : await Promise.all(channels.map((channel) => persist(channel).catch((error) => {
      console.error(`[${commonParams.eventType} ${channel} QUEUE ERROR]:`, error);
      return { success: false, status: 'FAILED' as DeliveryStatus, recordId: undefined, isDuplicate: false };
    })));

  return {
    smsQueued: results[0].success,
    whatsappQueued: results[1].success,
    notificationIds: results
      .filter((result) => !result.isDuplicate && result.status === 'QUEUED' && result.recordId)
      .map((result) => result.recordId!),
  };
};

export const triggerPresentAttendanceNotifications = async (params: {
  attendanceId: string;
  sessionId: string;
  cadet: CadetNotificationTarget;
  activityName: string;
  dateStr: string;
  timeStr: string;
}, options: AttendanceNotificationTriggerOptions = {}): Promise<AttendanceNotificationTriggerResult> => {
  const commonParams: EnqueueNotificationParams = {
    attendanceId: params.attendanceId,
    sessionId: params.sessionId,
    cadetId: params.cadet.id,
    eventType: 'ATTENDANCE_MARKED_PRESENT',
    cadetName: params.cadet.fullName,
    rawPhone: params.cadet.phone,
    activityName: params.activityName,
    dateStr: params.dateStr,
    timeStr: params.timeStr,
  };

  return triggerAttendanceNotifications(commonParams, options);
};

export const triggerAbsentAttendanceNotifications = async (params: {
  attendanceId?: string;
  sessionId: string;
  cadet: CadetNotificationTarget;
  activityName: string;
  dateStr: string;
  timeStr: string;
}, options: AttendanceNotificationTriggerOptions = {}): Promise<AttendanceNotificationTriggerResult> => {
  const commonParams: EnqueueNotificationParams = {
    attendanceId: params.attendanceId,
    sessionId: params.sessionId,
    cadetId: params.cadet.id,
    eventType: 'ATTENDANCE_MARKED_ABSENT',
    cadetName: params.cadet.fullName,
    rawPhone: params.cadet.phone,
    activityName: params.activityName,
    dateStr: params.dateStr,
    timeStr: params.timeStr,
  };

  return triggerAttendanceNotifications(commonParams, options);
};

export const getSessionNotificationAuditLedger = async (
  sessionId: string,
  authorizedCadetIds: string[] | null = null,
  targetPlatoon?: string | null
) => {
  const where: any = { sessionId };
  if (authorizedCadetIds !== null) where.cadetId = { in: authorizedCadetIds };
  if (targetPlatoon && !['All Cadets', 'Unit Contingent'].includes(targetPlatoon)) {
    where.cadet = { is: { platoonName: targetPlatoon } };
  }
  const records = await prisma.attendanceNotification.findMany({
    where,
    include: {
      cadet: {
        select: {
          id: true,
          fullName: true,
          regimentalNumber: true,
          platoonName: true,
        },
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  return records.map((r) => ({
    id: r.id,
    cadetId: r.cadetId,
    cadetName: r.cadet.fullName,
    regimentalNumber: r.cadet.regimentalNumber,
    platoonName: r.cadet.platoonName,
    eventType: r.eventType,
    channel: r.channel,
    maskedPhone: maskPhoneNumber(r.recipientPhone),
    status: r.status,
    retryCount: r.retryCount,
    nextAttemptAt: r.nextAttemptAt,
    providerMessageId: r.providerMessageId,
    failureReason: r.failureReason,
    queuedAt: r.queuedAt,
    sentAt: r.sentAt,
    deliveredAt: r.deliveredAt,
    failedAt: r.failedAt,
  }));
};
