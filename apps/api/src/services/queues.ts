import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { createLogger, loadEnvConfig, type Timeframe } from '@tradepulse/shared';

export const SCANNER_QUEUE_NAME = 'tradepulse-scanner';
export const NOTIFICATION_QUEUE_NAME = 'tradepulse-notifications';
export const BACKTEST_QUEUE_NAME = 'tradepulse-backtests';

export interface ScanQueueJobData {
  mode: 'DEMO' | 'LIVE';
  symbol: string;
  timeframe: Timeframe;
}

export interface BacktestQueueJobData {
  backtestId: string;
  userId: string;
  instrumentId: string;
  symbol: string;
  endpoint: '/backtests/run' | '/backtests/walk-forward';
  useWalkForward: boolean;
  backtestDataSource: string;
  name: string;
  payload: Record<string, unknown>;
}

export interface NotificationQueueJobData {
  userId: string;
  signalId?: string;
  channel: 'IN_APP' | 'EMAIL' | 'TELEGRAM' | 'FCM';
  dedupeKey: string;
  symbolKey: string;
  strategySlug: string;
  cooldownMinutes: number;
  title: string;
  body: string;
  recipient?: string;
}

export class QueueManager {
  private readonly logger = createLogger('queue-manager');
  private redis: Redis | null = null;
  private scannerQueue: Queue<ScanQueueJobData> | null = null;
  private notificationQueue: Queue<NotificationQueueJobData> | null = null;
  private backtestQueue: Queue<BacktestQueueJobData> | null = null;

  constructor(private readonly redisUrl = loadEnvConfig().REDIS_URL) {}

  async init(): Promise<boolean> {
    try {
      this.redis = new Redis(this.redisUrl, {
        maxRetriesPerRequest: null,
        lazyConnect: true,
        connectTimeout: 2000,
      });
      await this.redis.connect();
      await this.redis.ping();
      this.scannerQueue = new Queue<ScanQueueJobData>(SCANNER_QUEUE_NAME, { connection: this.redis });
      this.notificationQueue = new Queue<NotificationQueueJobData>(NOTIFICATION_QUEUE_NAME, {
        connection: this.redis,
      });
      this.backtestQueue = new Queue<BacktestQueueJobData>(BACKTEST_QUEUE_NAME, {
        connection: this.redis,
      });
      return true;
    } catch (err) {
      this.logger.warn({ err: (err as Error).message }, 'Redis/BullMQ unavailable; queue features degraded');
      await this.close();
      return false;
    }
  }

  async ping(): Promise<boolean> {
    if (!this.redis) return false;
    try {
      const pong = await this.redis.ping();
      return pong === 'PONG';
    } catch {
      return false;
    }
  }

  async enqueueScanJob(data: ScanQueueJobData): Promise<string | null> {
    if (!this.scannerQueue) return null;
    const job = await this.scannerQueue.add(`scan:${data.mode}:${data.symbol}:${data.timeframe}`, data, {
      attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
      removeOnComplete: 100,
      removeOnFail: 200,
    });
    return job.id ?? null;
  }

  async enqueueNotificationJob(data: NotificationQueueJobData): Promise<string | null> {
    if (!this.notificationQueue) return null;
    const job = await this.notificationQueue.add(`notif:${data.channel}`, data, {
      jobId: data.dedupeKey.replace(/[^a-zA-Z0-9_-]/g, '_'),
      attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
      removeOnComplete: 200,
      removeOnFail: 200,
    });
    return job.id ?? null;
  }

  async enqueueBacktestJob(data: BacktestQueueJobData): Promise<string | null> {
    if (!this.backtestQueue) return null;
    const job = await this.backtestQueue.add(`backtest:${data.backtestId}`, data, {
      jobId: `bt_${data.backtestId}`,
      attempts: 1,
      removeOnComplete: 50,
      removeOnFail: 100,
    });
    return job.id ?? null;
  }

  async close(): Promise<void> {
    try {
      await this.scannerQueue?.close();
      await this.notificationQueue?.close();
      await this.backtestQueue?.close();
      await this.redis?.quit();
    } catch {
      // ignore close errors
    } finally {
      this.scannerQueue = null;
      this.notificationQueue = null;
      this.backtestQueue = null;
      this.redis = null;
    }
  }
}
