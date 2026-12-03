import { z } from 'zod';
import pino from 'pino';

const INSECURE_DEFAULTS = new Set([
  'dev-only-jwt-secret-change-in-production-32chars',
  'dev-only-enc-key-change-in-production-32ch',
  'dev-webhook-secret',
  'ChangeMeStrong!2026',
  'replace-with-secure-random-64-char-hex-string-in-production',
  'replace-with-32-byte-base64-or-64-hex-encryption-key',
  'replace-with-webhook-hmac-or-shared-secret',
  'mysql://tradepulse:tradepulse@localhost:3306/tradepulse_x',
]);

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  WEB_URL: z.string().url().default('http://localhost:5173'),
  TRUST_PROXY: z.string().default('1'),
  MARKET_DATA_MODE: z.enum(['DEMO', 'LIVE']).default('DEMO'),
  STORAGE_MODE: z.enum(['mysql', 'memory']).optional(),
  DATABASE_URL: z.string().min(1).default('mysql://tradepulse:tradepulse@localhost:3306/tradepulse_x'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
  JWT_SECRET: z.string().min(16).default('dev-only-jwt-secret-change-in-production-32chars'),
  SESSION_COOKIE_NAME: z.string().min(1).default('tradepulse_session'),
  CSRF_COOKIE_NAME: z.string().min(1).default('tradepulse_csrf'),
  SESSION_TTL_HOURS: z.coerce.number().int().positive().default(24),
  CREDENTIAL_ENCRYPTION_KEY: z.string().min(16).default('dev-only-enc-key-change-in-production-32ch'),
  TRADINGVIEW_WEBHOOK_SECRET: z.string().default('dev-webhook-secret'),
  ADMIN_EMAIL: z.string().email().default('admin@tradepulse.local'),
  ADMIN_PASSWORD: z.string().min(8).default('ChangeMeStrong!2026'),
  BACKTEST_SERVICE_URL: z.string().url().default('http://localhost:8000'),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().optional(),
  SMTP_SECURE: z.preprocess((value) => {
    if (typeof value !== 'string') return value;

    const normalized = value.trim().toLowerCase();

    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0') return false;

    return value;
  }, z.boolean().optional()),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().optional(),
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_CHAT_ID: z.string().optional(),
  FIREBASE_PROJECT_ID: z.string().optional(),
  FIREBASE_CLIENT_EMAIL: z.string().optional(),
  FIREBASE_PRIVATE_KEY: z.string().optional(),
});

export type AppEnv = z.infer<typeof EnvSchema>;

export function loadEnvConfig(rawEnv: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = EnvSchema.parse(rawEnv);

  if (parsed.NODE_ENV === 'production') {
    const errors: string[] = [];

    if (!rawEnv.JWT_SECRET || parsed.JWT_SECRET.length < 32 || INSECURE_DEFAULTS.has(parsed.JWT_SECRET)) {
      errors.push('JWT_SECRET must be explicitly configured (>= 32 chars, non-default) in production.');
    }
    if (
      !rawEnv.CREDENTIAL_ENCRYPTION_KEY ||
      parsed.CREDENTIAL_ENCRYPTION_KEY.length < 32 ||
      INSECURE_DEFAULTS.has(parsed.CREDENTIAL_ENCRYPTION_KEY)
    ) {
      errors.push('CREDENTIAL_ENCRYPTION_KEY must be explicitly configured (>= 32 chars, non-default) in production.');
    }
    if (
      !rawEnv.TRADINGVIEW_WEBHOOK_SECRET ||
      parsed.TRADINGVIEW_WEBHOOK_SECRET.length < 16 ||
      INSECURE_DEFAULTS.has(parsed.TRADINGVIEW_WEBHOOK_SECRET)
    ) {
      errors.push('TRADINGVIEW_WEBHOOK_SECRET must be explicitly configured (>= 16 chars, non-default) in production.');
    }
    if (!rawEnv.ADMIN_EMAIL || !rawEnv.ADMIN_PASSWORD || INSECURE_DEFAULTS.has(parsed.ADMIN_PASSWORD) || parsed.ADMIN_PASSWORD.length < 12) {
      errors.push('ADMIN_EMAIL and a strong non-default ADMIN_PASSWORD (>= 12 chars) are required in production.');
    }
    if (!rawEnv.DATABASE_URL || INSECURE_DEFAULTS.has(parsed.DATABASE_URL)) {
      errors.push('DATABASE_URL must be explicitly configured (non-default) in production.');
    }
    if (parsed.STORAGE_MODE === 'memory') {
      errors.push('STORAGE_MODE=memory is forbidden in production.');
    }

    if (errors.length > 0) {
      throw new Error(`PRODUCTION_SECURITY_CONFIG_ERROR: ${errors.join(' ')}`);
    }
  }

  return parsed;
}

export function createLogger(service: string, level = process.env.LOG_LEVEL ?? 'info') {
  return pino({
    name: service,
    level,
    redact: {
      paths: [
        'password',
        'passwordHash',
        'mpin',
        'totpSecret',
        'apiKey',
        'apiSecret',
        'jwtToken',
        'refreshToken',
        'feedToken',
        'authorization',
        'cookie',
        '*.password',
        '*.mpin',
        '*.totpSecret',
        '*.apiKey',
        '*.jwtToken',
        '*.refreshToken',
        '*.feedToken',
        'headers.authorization',
        'headers.cookie',
      ],
      censor: '[REDACTED]',
    },
  });
}
