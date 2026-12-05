import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import publicRoutes from './routes/public.routes';
import authRoutes from './routes/auth.routes';
import adminRoutes from './routes/admin.routes';
import hierarchyRoutes from './routes/hierarchy.routes';
import reviewRoutes from './routes/review.routes';
import leaveRoutes from './routes/leave.routes';
import attendanceRoutes from './routes/attendance.routes';
import biometricRoutes from './routes/biometric.routes';
import certificateRoutes from './routes/certificate.routes';
import notificationRoutes from './routes/notification.routes';
import assistantRoutes from './routes/assistant.routes';
import requestRoutes from './routes/request.routes';
import timelineRoutes from './routes/timeline.routes';
import calendarRoutes from './routes/calendar.routes';
import dutyRoutes from './routes/duty.routes';
import campRoutes from './routes/camp.routes';
import dashboardRoutes from './routes/dashboard.routes';
import serviceRecordRoutes from './routes/serviceRecord.routes';
import performanceRoutes from './routes/performance.routes';
import rankRoutes from './routes/rank.routes';
import mediaRoutes from './routes/media.routes';
import searchRoutes from './routes/search.routes';
import digitalIdRoutes from './routes/digitalId.routes';
import digitalIdPublicRoutes from './routes/digitalIdPublic.routes';
import { processNotificationDeliveries } from './services/notificationDelivery.service';
import { prisma } from './db';
import { validateRuntimeConfig } from './runtimeConfig';
import { checkReadiness } from './health';
import { getEmailProviderReadiness } from './services/mail.service';
import {
  getOtpSmsProviderReadiness,
  startAttendanceNotificationWorker,
  stopAttendanceNotificationWorker,
} from './services/attendanceNotification.service';
import { validateBiometricProviderStartup } from './biometrics/providerStartupPolicy';

// Run before app.listen: invalid provider settings must stop startup. An absent
// provider configuration preserves the existing disabled biometric behavior.
validateBiometricProviderStartup(process.env);

const app = express();
const { port: PORT } = validateRuntimeConfig(process.env);

const emailReadiness = getEmailProviderReadiness();
console.info(`[OTP DELIVERY] Email provider configuration: ${emailReadiness.ready ? 'configured' : 'missing required settings'} (localSink=${emailReadiness.localSinkConfigured}, brevo=${emailReadiness.brevoConfigured}, relay=${emailReadiness.relayConfigured}, smtp=${emailReadiness.smtpConfigured}).`);
const smsReadiness = getOtpSmsProviderReadiness();
console.info(`[OTP DELIVERY] SMS providers configured: ${[
  smsReadiness.fast2smsConfigured ? 'Fast2SMS' : '',
  smsReadiness.twilioConfigured ? 'Twilio' : '',
].filter(Boolean).join(' → ') || 'none'}.`);

// Security & Middleware
app.use(helmet());

const configuredOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map((o) => o.trim())
  : [
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      'https://ncc-aitpune.netlify.app',
    ];

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (e.g. mobile apps, curl, server-to-server)
      if (!origin) return callback(null, true);
      if (configuredOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error(`CORS blocked for origin: ${origin}`));
    },
    credentials: true,
  })
);
app.use(cookieParser());
app.use(express.json());

// Health check
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    status: 'online',
    system: 'NCC Digital Command & Cadet Management System',
    unit: 'Army Institute of Technology, Pune',
    version: '2.1.0-audit-fixes',
    phase: 14,
    ...(process.env.NODE_ENV === 'test' && process.env.NCC_TEST_DATABASE_ISOLATED === 'true'
      ? { isolatedTestEnvironment: true }
      : {}),
    timestamp: new Date().toISOString(),
  });
});

// Readiness check for preview hosts: unlike liveness, this verifies the DB path.
// Errors are intentionally generic so infrastructure details are not exposed.
app.get('/api/health/ready', async (_req: Request, res: Response) => {
  const result = await checkReadiness(() => prisma.$queryRaw`SELECT 1`);
  res.status(result.statusCode).json(result.body);
});

// API Routes
app.use('/api/public', publicRoutes);
app.use('/api/public/digital-id', digitalIdPublicRoutes);
app.use('/api/search', searchRoutes);
app.use('/api/digital-id', digitalIdRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/hierarchy', hierarchyRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/leave', leaveRoutes);
app.use('/api/attendance', attendanceRoutes);
app.use('/api/biometric', biometricRoutes);
app.use('/api/certificates', certificateRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/assistant', assistantRoutes);
app.use('/api/requests', requestRoutes);
app.use('/api/timeline', timelineRoutes);
app.use('/api/calendar', calendarRoutes);
app.use('/api/duties', dutyRoutes);
app.use('/api/camps', campRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/service-record', serviceRecordRoutes);
app.use('/api/performance', performanceRoutes);
app.use('/api/ranks', rankRoutes);
app.use('/api', mediaRoutes);


// 404 JSON Handler for all API routes (Phases 2 & 4: API endpoints must never return HTML)
app.all('/api/*', (_req: Request, res: Response) => {
  res.status(404).json({
    success: false,
    message: 'Institutional command endpoint not found or inactive.',
  });
});

// Error Handling Middleware
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error('Server Unhandled Error:', err);
  res.status(500).json({
    success: false,
    message: 'Internal Institutional Server Error',
  });
});

const onListening = () => {
  console.log(`[NCC COMMAND SERVER] Running on port ${PORT}`);
  void processNotificationDeliveries();
  const notificationTimer = setInterval(() => { void processNotificationDeliveries(); }, 15_000);
  notificationTimer.unref();
  startAttendanceNotificationWorker();
};
// Local single-PC installations may explicitly bind backend APIs to loopback;
// production defaults retain the existing listener behavior.
const server = process.env.NCC_LOCAL_BIND_LOOPBACK === 'true'
  ? app.listen(PORT, '127.0.0.1', onListening)
  : app.listen(PORT, onListening);

// Graceful shutdown handling for container and process managers (Render, Koyeb, Docker)
const handleShutdown = (signal: string) => {
  console.log(`[NCC COMMAND SERVER] Received ${signal}. Closing server gracefully...`);
  server.close(async () => {
    console.log('[NCC COMMAND SERVER] HTTP server closed.');
    try {
      await stopAttendanceNotificationWorker();
      await prisma.$disconnect();
      console.log('[NCC COMMAND SERVER] Database connections closed.');
      process.exit(0);
    } catch (err) {
      console.error('[NCC COMMAND SERVER] Error during database disconnect:', err);
      process.exit(1);
    }
  });

  // Force shutdown if cleanup exceeds 10 seconds
  setTimeout(() => {
    console.error('[NCC COMMAND SERVER] Forced shutdown after timeout.');
    process.exit(1);
  }, 10_000).unref();
};

process.on('SIGTERM', () => handleShutdown('SIGTERM'));
process.on('SIGINT', () => handleShutdown('SIGINT'));

export default app;
