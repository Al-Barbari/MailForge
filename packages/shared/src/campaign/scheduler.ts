export interface RotatableMailbox {
  id: string;
  status: string;
  dailySendLimit: number;
  sentTodayCount: number;
}

export interface SendingWindowConfig {
  sendingDays: number[]; // 0=Sun .. 6=Sat
  sendingWindowStart: string; // "HH:MM"
  sendingWindowEnd: string; // "HH:MM"
  timezone: string;
  minJitterSeconds: number;
  maxJitterSeconds: number;
}

export function selectNextMailbox<T extends RotatableMailbox>(
  pool: T[],
  cursorIndex: number,
): { mailbox: T; nextCursor: number } | null {
  if (pool.length === 0) return null;

  for (let offset = 0; offset < pool.length; offset++) {
    const idx = (cursorIndex + offset) % pool.length;
    const candidate = pool[idx];
    if (
      candidate.status === 'ACTIVE' &&
      candidate.sentTodayCount < candidate.dailySendLimit
    ) {
      return {
        mailbox: candidate,
        nextCursor: (idx + 1) % pool.length,
      };
    }
  }

  return null;
}

function parseHm(hm: string): { hour: number; minute: number } {
  const [h, m] = hm.split(':').map(Number);
  return { hour: Number.isFinite(h) ? h : 9, minute: Number.isFinite(m) ? m : 0 };
}

function getTimeZoneParts(date: Date, timeZone: string) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '0';
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };

  return {
    weekday: weekdayMap[get('weekday')] ?? date.getUTCDay(),
    hour: Number(get('hour')) % 24,
    minute: Number(get('minute')),
  };
}

export function computeNextJitteredSendTime(
  baseDate: Date,
  config: SendingWindowConfig,
  randomFn: () => number = Math.random,
): Date {
  const minJ = Math.max(0, config.minJitterSeconds);
  const maxJ = Math.max(minJ, config.maxJitterSeconds);
  const jitterSec = Math.floor(minJ + randomFn() * (maxJ - minJ));
  let candidate = new Date(baseDate.getTime() + jitterSec * 1000);

  const start = parseHm(config.sendingWindowStart);
  const end = parseHm(config.sendingWindowEnd);
  const startMinutes = start.hour * 60 + start.minute;
  const endMinutes = end.hour * 60 + end.minute;

  const allowedDays =
    config.sendingDays.length > 0 ? config.sendingDays : [1, 2, 3, 4, 5];

  for (let guard = 0; guard < 14; guard++) {
    let tzParts;
    try {
      tzParts = getTimeZoneParts(candidate, config.timezone || 'UTC');
    } catch {
      tzParts = getTimeZoneParts(candidate, 'UTC');
    }

    const currentMinutes = tzParts.hour * 60 + tzParts.minute;
    const isAllowedDay = allowedDays.includes(tzParts.weekday);

    if (isAllowedDay && currentMinutes >= startMinutes && currentMinutes <= endMinutes) {
      return candidate;
    }

    if (isAllowedDay && currentMinutes < startMinutes) {
      const diffMinutes = startMinutes - currentMinutes;
      candidate = new Date(candidate.getTime() + diffMinutes * 60_000 + jitterSec * 1000);
      return candidate;
    }

    // Advance to next day's window start
    const minutesUntilMidnight = 24 * 60 - currentMinutes;
    candidate = new Date(
      candidate.getTime() + (minutesUntilMidnight + startMinutes) * 60_000,
    );
  }

  return candidate;
}
