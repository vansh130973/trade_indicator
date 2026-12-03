/** Historical transport only. Never include broker response bodies, headers or credentials in errors. */
export type HistoricalErrorCode = 'NETWORK' | 'HTTP' | 'INVALID_JSON' | 'INVALID_SCHEMA' | 'BROKER_REJECTED';

export class HistoricalRequestError extends Error {
  readonly code: HistoricalErrorCode;
  readonly httpStatus: number | undefined;
  readonly retryable: boolean;
  constructor(code: HistoricalErrorCode, httpStatus?: number, retryable = false) {
    super(`Angel One historical request: ${code}${httpStatus === undefined ? '' : ` (HTTP ${httpStatus})`}`);
    this.name = 'HistoricalRequestError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryable = retryable;
  }
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** Serialize request starts per adapter, including retries. Not a distributed/account-wide limiter. */
export class HistoricalRequestGate {
  private tail: Promise<void> = Promise.resolve();
  private nextStart = 0;
  private readonly spacingMs: number;
  constructor(spacingMs = 1600) { this.spacingMs = spacingMs; }
  async acquire(): Promise<void> {
    const turn = this.tail.then(async () => {
      const wait = this.nextStart - Date.now();
      if (wait > 0) await sleep(wait);
      this.nextStart = Date.now() + this.spacingMs;
    });
    this.tail = turn.catch(() => undefined);
    await turn;
  }
}

function retryAfterMs(value: string | null): number {
  if (value === null) return 0;
  if (/^\d+(\.\d+)?$/.test(value.trim())) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
}

/** Retry a read-only request at most twice; never retry authorization failures or schema errors. */
export async function fetchHistoricalJson(
  request: () => Promise<Response>,
  acquire: () => Promise<void>,
  delay: (ms: number) => Promise<void> = sleep,
): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    await acquire();
    let error: HistoricalRequestError;
    let retryAfter = 0;
    let response: Response | undefined;
    try {
      response = await request();
    } catch {
      // No response was received; classify below.
    }
    if (response === undefined) {
      error = new HistoricalRequestError('NETWORK', undefined, true);
    } else if (!response.ok) {
      const status = response.status;
      retryAfter = retryAfterMs(response.headers.get('retry-after'));
      // Release the response stream without displaying its contents.
      if (response.body) await response.body.cancel().catch(() => undefined);
      error = new HistoricalRequestError('HTTP', status, status === 408 || status === 429 || status >= 500);
    } else {
      try {
        return await response.json();
      } catch {
        error = new HistoricalRequestError('INVALID_JSON', response.status, true);
      }
    }
    if (!error.retryable || attempt >= 2 || retryAfter > 30_000) throw error;
    await delay(Math.max(retryAfter, 1000 * 2 ** attempt));
  }
}
