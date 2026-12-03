export interface SessionCheckResult {
  isOpen: boolean;
  reason: 'OPEN' | 'WEEKEND' | 'HOLIDAY' | 'OUTSIDE_HOURS';
  minutesSinceOpen: number;
}

function getLocalParts(utcMs: number, timezone: string): {
  year: number;
  month: number;
  day: number;
  weekday: number;
  minutesOfDay: number;
  dateKey: string;
} {
  const dtf = getCachedDateTimeFormatter('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = dtf.formatToParts(new Date(utcMs));
  const map = new Map(parts.map((p) => [p.type, p.value]));
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  const year = Number(map.get('year'));
  const month = Number(map.get('month'));
  const day = Number(map.get('day'));
  const hour = Number(map.get('hour')) % 24;
  const minute = Number(map.get('minute'));
  const weekday = weekdayMap[map.get('weekday') ?? 'Mon'] ?? 1;
  const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, weekday, minutesOfDay: hour * 60 + minute, dateKey };
}

export function checkExchangeSession(
  utcMs: number,
  exchangeCode: string,
  holidays: string[] = [],
): SessionCheckResult {
  if (exchangeCode === 'BINANCE' || exchangeCode === 'CRYPTO') {
    return { isOpen: true, reason: 'OPEN', minutesSinceOpen: 999 };
  }

  const timezone = exchangeCode === 'NSE' || exchangeCode === 'BSE' || exchangeCode === 'NFO' ? 'Asia/Kolkata' : 'UTC';
  const local = getLocalParts(utcMs, timezone);

  if (local.weekday === 0 || local.weekday === 6) {
    return { isOpen: false, reason: 'WEEKEND', minutesSinceOpen: -1 };
  }
  if (holidays.includes(local.dateKey)) {
    return { isOpen: false, reason: 'HOLIDAY', minutesSinceOpen: -1 };
  }

  const openMinutes = exchangeCode === 'NSE' || exchangeCode === 'BSE' || exchangeCode === 'NFO' ? 9 * 60 + 15 : 0;
  const closeMinutes = exchangeCode === 'NSE' || exchangeCode === 'BSE' || exchangeCode === 'NFO' ? 15 * 60 + 30 : 23 * 60 + 59;

  if (local.minutesOfDay < openMinutes || local.minutesOfDay >= closeMinutes) {
    return { isOpen: false, reason: 'OUTSIDE_HOURS', minutesSinceOpen: -1 };
  }

  return {
    isOpen: true,
    reason: 'OPEN',
    minutesSinceOpen: local.minutesOfDay - openMinutes,
  };
}


// Reuse timezone formatters without caching candle data.
const dateTimeFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getCachedDateTimeFormatter(
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  if (!options.timeZone) {
    return new Intl.DateTimeFormat(locale, options);
  }

  const key = JSON.stringify([locale, options]);
  const cached = dateTimeFormatterCache.get(key);

  if (cached) return cached;

  const formatter = new Intl.DateTimeFormat(locale, options);

  if (dateTimeFormatterCache.size >= 32) {
    dateTimeFormatterCache.clear();
  }

  dateTimeFormatterCache.set(key, formatter);
  return formatter;
}
