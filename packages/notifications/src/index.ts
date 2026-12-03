import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { createLogger, RISK_DISCLAIMER, type EvaluatedSignal } from '@tradepulse/shared';

export interface NotificationDeliveryRequest {
  dedupeKey: string;
  channel: 'IN_APP' | 'EMAIL' | 'TELEGRAM' | 'FCM';
  title: string;
  body: string;
  recipient?: string;
}

export interface NotificationChannelConfig {
  smtp?: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
    pass: string;
    from: string;
  };
  telegram?: {
    botToken: string;
  };
  fcm?: {
    projectId: string;
    clientEmail: string;
    privateKey: string;
  };
}

export function formatSignalNotification(params: {
  symbol: string;
  signal: EvaluatedSignal;
  currencySymbol?: string;
}): { title: string; body: string; dedupeKey: string } {
  const { symbol, signal } = params;
  const cur = params.currencySymbol ?? '₹';
  const title = `TradePulse X – ${signal.displayLabel} Setup (${symbol})`;
  const lines = [
    `Instrument: ${symbol}`,
    `Timeframe: ${signal.timeframe} (HTF: ${signal.higherTimeframe})`,
    `Signal: ${signal.displayLabel} (${signal.signalType})`,
    `Entry Reference: ${cur}${signal.entryPrice.toFixed(2)}`,
    signal.stopLoss !== null ? `Stop-loss: ${cur}${signal.stopLoss.toFixed(2)}` : null,
    signal.target1 !== null ? `Target 1: ${cur}${signal.target1.toFixed(2)}` : null,
    signal.target2 !== null ? `Target 2: ${cur}${signal.target2.toFixed(2)}` : null,
    signal.target3 !== null ? `Target 3: ${cur}${signal.target3.toFixed(2)}` : null,
    signal.riskRewardRatio !== null ? `Risk-reward: 1:${signal.riskRewardRatio} at Target 2` : null,
    `Confirmation score: ${signal.selectedScore}/100 (${signal.scoreClassification})`,
    `Market condition: ${signal.marketCondition}`,
    `Strategy version: ${signal.strategyVersion}`,
    `Data source: ${signal.dataSource}`,
    `Timestamp (UTC): ${new Date(signal.detectedAt).toISOString()}`,
    `Disclaimer: ${RISK_DISCLAIMER}`,
  ].filter(Boolean);

  const dedupeKey = `${symbol}:${signal.strategyVersion}:${signal.timeframe}:${signal.candleTimestamp}:${signal.signalType}`;
  return { title, body: lines.join('\n'), dedupeKey };
}

async function fetchGoogleFcmAccessToken(clientEmail: string, privateKey: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claim = Buffer.from(
    JSON.stringify({
      iss: clientEmail,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    }),
  ).toString('base64url');

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const signature = signer.sign(privateKey.replace(/\\n/g, '\n'), 'base64url');
  const assertion = `${header}.${claim}.${signature}`;

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  if (!tokenRes.ok) {
    throw new Error(`Firebase OAuth2 token exchange failed: HTTP ${tokenRes.status}`);
  }
  const tokenJson = (await tokenRes.json()) as { access_token?: string };
  if (!tokenJson.access_token) {
    throw new Error('Firebase OAuth2 response missing access_token');
  }
  return tokenJson.access_token;
}

export class NotificationDispatcher {
  private readonly logger = createLogger('notifications');
  private readonly sentKeys = new Set<string>();
  private readonly cooldownByKey = new Map<string, number>();

  constructor(private readonly config: NotificationChannelConfig = {}) {}

  getChannelAvailability() {
    return {
      IN_APP: true,
      EMAIL: Boolean(this.config.smtp?.host && this.config.smtp?.user && this.config.smtp?.pass),
      TELEGRAM: Boolean(this.config.telegram?.botToken),
      FCM: Boolean(
        this.config.fcm?.projectId && this.config.fcm?.clientEmail && this.config.fcm?.privateKey,
      ),
    };
  }

  checkDedupeAndCooldown(
    dedupeKey: string,
    cooldownKey: string,
    cooldownMinutes = 15,
    nowMs = Date.now(),
  ): { allowed: boolean; reason?: string } {
    if (this.sentKeys.has(dedupeKey)) {
      return { allowed: false, reason: 'Duplicate notification suppressed' };
    }
    const lastSent = this.cooldownByKey.get(cooldownKey);
    if (lastSent !== undefined && cooldownMinutes > 0 && nowMs - lastSent < cooldownMinutes * 60_000) {
      return { allowed: false, reason: `Cooldown active (${cooldownMinutes}m)` };
    }
    return { allowed: true };
  }

  markDelivered(dedupeKey: string, cooldownKey: string, nowMs = Date.now()): void {
    this.sentKeys.add(dedupeKey);
    this.cooldownByKey.set(cooldownKey, nowMs);
  }

  async sendWithRetry(
    req: NotificationDeliveryRequest,
    cooldownKey: string,
    cooldownMinutes = 15,
    maxAttempts = 3,
    skipMemoryGate = false,
  ): Promise<{ status: 'SENT' | 'SKIPPED_DUPLICATE' | 'FAILED'; attempts: number; error?: string }> {
    if (!skipMemoryGate) {
      const gate = this.checkDedupeAndCooldown(req.dedupeKey, cooldownKey, cooldownMinutes);
      if (!gate.allowed) {
        return { status: 'SKIPPED_DUPLICATE', attempts: 0, error: gate.reason };
      }
    }

    let lastErr = '';
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await this.deliverOnce(req);
        this.markDelivered(req.dedupeKey, cooldownKey);
        return { status: 'SENT', attempts: attempt };
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
        this.logger.warn({ channel: req.channel, attempt, error: lastErr }, 'Notification attempt failed');
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 250 * 2 ** (attempt - 1)));
        }
      }
    }
    return { status: 'FAILED', attempts: maxAttempts, error: lastErr };
  }

  private async deliverOnce(req: NotificationDeliveryRequest): Promise<void> {
    if (req.channel === 'IN_APP') {
      return;
    }

    if (req.channel === 'EMAIL') {
      if (!this.config.smtp || !req.recipient) {
        throw new Error('EMAIL_NOT_CONFIGURED: SMTP configuration or recipient email is missing.');
      }
      const transporter = nodemailer.createTransport({
        host: this.config.smtp.host,
        port: this.config.smtp.port,
        secure: this.config.smtp.secure,
        auth: { user: this.config.smtp.user, pass: this.config.smtp.pass },
      });
      await transporter.sendMail({
        from: this.config.smtp.from,
        to: req.recipient,
        subject: req.title,
        text: req.body,
      });
      return;
    }

    if (req.channel === 'TELEGRAM') {
      if (!this.config.telegram?.botToken || !req.recipient) {
        throw new Error('TELEGRAM_NOT_CONFIGURED: Telegram bot token or chat ID is missing.');
      }
      const res = await fetch(
        `https://api.telegram.org/bot${this.config.telegram.botToken}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: req.recipient,
            text: `${req.title}\n\n${req.body}`,
          }),
        },
      );
      if (!res.ok) {
        throw new Error(`Telegram API HTTP ${res.status}`);
      }
      return;
    }

    if (req.channel === 'FCM') {
      if (
        !this.config.fcm?.projectId ||
        !this.config.fcm?.clientEmail ||
        !this.config.fcm?.privateKey ||
        !req.recipient
      ) {
        throw new Error(
          'FCM_UNAVAILABLE: Firebase Cloud Messaging service account credentials or device token missing.',
        );
      }
      const accessToken = await fetchGoogleFcmAccessToken(
        this.config.fcm.clientEmail,
        this.config.fcm.privateKey,
      );
      const res = await fetch(
        `https://fcm.googleapis.com/v1/projects/${this.config.fcm.projectId}/messages:send`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            message: {
              token: req.recipient,
              notification: { title: req.title, body: req.body },
            },
          }),
        },
      );
      if (!res.ok) {
        throw new Error(`FCM HTTP ${res.status}`);
      }
    }
  }
}
