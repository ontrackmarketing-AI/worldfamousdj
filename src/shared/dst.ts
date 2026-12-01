/**
 * Exact IANA DST-safe local-wall-clock boundary calculations using pure
 * `Intl.DateTimeFormat` (WFDJ-PRD.md §10.2 & §10.5).
 *
 * Nightly boundary B for a local calendar date in `America/Chicago` (default 02:00):
 * - Normal night: 02:00 CST (UTC-6) or 02:00 CDT (UTC-5)
 * - Spring-forward night (e.g. 2026-03-08): 02:00 does not exist → 03:00 CDT (instant after 01:59:59 CST)
 * - Fall-back night (e.g. 2026-11-01): 01:00–01:59 occurs twice, 02:00 once → single 02:00 CST
 */

export interface LocalWallClockParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  hour: number; // 0..23
  minute: number; // 0..59
  second: number; // 0..59
  weekday: number; // 0=Sun..6=Sat
}

export interface NightlyDrainStatus {
  boundaryUtc: Date;
  drainStartUtc: Date;
  inDrainWindow: boolean;
  minutesRemaining: number;
}

const WEEKDAY_MAP: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(tz: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(tz, fmt);
  }
  return fmt;
}

export function getLocalParts(utcDate: Date, tz = 'America/Chicago'): LocalWallClockParts {
  const parts = getFormatter(tz).formatToParts(utcDate);
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let weekday = 0;

  for (const part of parts) {
    switch (part.type) {
      case 'year':
        year = Number(part.value);
        break;
      case 'month':
        month = Number(part.value);
        break;
      case 'day':
        day = Number(part.value);
        break;
      case 'hour':
        hour = Number(part.value);
        break;
      case 'minute':
        minute = Number(part.value);
        break;
      case 'second':
        second = Number(part.value);
        break;
      case 'weekday':
        weekday = WEEKDAY_MAP[part.value] ?? 0;
        break;
      default:
        break;
    }
  }
  if (hour === 24) hour = 0;
  return { year, month, day, hour, minute, second, weekday };
}

function parseLocalTime(localTime: string): { hour: number; minute: number } {
  const m = /^(\d{1,2}):(\d{2})$/.exec(localTime.trim());
  if (!m) {
    throw new Error(`Invalid localTime '${localTime}': expected HH:MM`);
  }
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new Error(`Invalid localTime '${localTime}': out of range`);
  }
  return { hour, minute };
}

function compareDateTuple(
  aYear: number,
  aMonth: number,
  aDay: number,
  bYear: number,
  bMonth: number,
  bDay: number,
): number {
  if (aYear !== bYear) return aYear < bYear ? -1 : 1;
  if (aMonth !== bMonth) return aMonth < bMonth ? -1 : 1;
  if (aDay !== bDay) return aDay < bDay ? -1 : 1;
  return 0;
}

/**
 * Returns the first UTC instant on local calendar date `(year, month, day)` in `tz`
 * whose wall-clock time is `>= localTime` (exact to the second, ms = 0).
 *
 * Handles spring-forward gaps (lands on first instant after gap, e.g. 03:00 CDT)
 * and fall-back overlaps (lands on first occurrence of the target wall-clock time).
 */
export function computeLocalDateInstant(
  year: number,
  month: number,
  day: number,
  localTime = '02:00',
  tz = 'America/Chicago',
): Date {
  const { hour, minute } = parseLocalTime(localTime);
  const targetSecOfDay = hour * 3600 + minute * 60;

  const isAtOrAfter = (ms: number): boolean => {
    const p = getLocalParts(new Date(ms), tz);
    const cmp = compareDateTuple(p.year, p.month, p.day, year, month, day);
    if (cmp < 0) return false;
    if (cmp > 0) return true;
    const secOfDay = p.hour * 3600 + p.minute * 60 + p.second;
    return secOfDay >= targetSecOfDay;
  };

  // Any valid IANA timezone offset is within [-14h, +14h]. Search [-15h, +15h] around
  // the naive UTC timestamp in 15-minute steps to find the FIRST crossing, then binary search.
  const anchorMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const windowStart = anchorMs - 15 * 3600_000;
  const windowEnd = anchorMs + 15 * 3600_000;
  const stepMs = 15 * 60_000;

  let prevMs = windowStart;
  let firstTrueMs = -1;

  for (let ms = windowStart; ms <= windowEnd; ms += stepMs) {
    if (isAtOrAfter(ms)) {
      firstTrueMs = ms;
      break;
    }
    prevMs = ms;
  }

  if (firstTrueMs === -1) {
    throw new Error(
      `Could not resolve local instant ${year}-${month}-${day} ${localTime} in ${tz}`,
    );
  }

  // Binary search at 1-second granularity within [prevMs, firstTrueMs]
  let lo = Math.floor(prevMs / 1000);
  let hi = Math.floor(firstTrueMs / 1000);
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (isAtOrAfter(mid * 1000)) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }

  return new Date(lo * 1000);
}

/**
 * Computes the next nightly boundary B strictly after `fromUtc` (`B > fromUtc`),
 * per WFDJ-PRD.md §10.5.
 */
export function computeNightlyBoundary(
  fromUtc: Date,
  localTime = '02:00',
  tz = 'America/Chicago',
): Date {
  const local = getLocalParts(fromUtc, tz);
  const todayBoundary = computeLocalDateInstant(
    local.year,
    local.month,
    local.day,
    localTime,
    tz,
  );
  if (todayBoundary.getTime() > fromUtc.getTime()) {
    return todayBoundary;
  }

  const nextCalendar = new Date(Date.UTC(local.year, local.month - 1, local.day + 1));
  return computeLocalDateInstant(
    nextCalendar.getUTCFullYear(),
    nextCalendar.getUTCMonth() + 1,
    nextCalendar.getUTCDate(),
    localTime,
    tz,
  );
}

/**
 * Returns true iff `nowUtc` is inside `[boundaryUtc - drainMinutes, boundaryUtc)`.
 * After `boundaryUtc` (inclusive), a new session may start.
 */
export function isInNightlyDrainWindow(
  nowUtc: Date,
  boundaryUtc: Date,
  drainMinutes = 15,
): boolean {
  const nowMs = nowUtc.getTime();
  const boundaryMs = boundaryUtc.getTime();
  const drainStartMs = boundaryMs - drainMinutes * 60_000;
  return nowMs >= drainStartMs && nowMs < boundaryMs;
}

/**
 * Convenience helper returning the active nightly boundary, drain start,
 * whether `nowUtc` is currently inside the drain window, and rounded-up minutes remaining.
 */
export function getNightlyDrainStatus(
  nowUtc: Date,
  localTime = '02:00',
  tz = 'America/Chicago',
  drainMinutes = 15,
): NightlyDrainStatus {
  const boundaryUtc = computeNightlyBoundary(nowUtc, localTime, tz);
  const drainStartUtc = new Date(boundaryUtc.getTime() - drainMinutes * 60_000);
  const inDrainWindow = isInNightlyDrainWindow(nowUtc, boundaryUtc, drainMinutes);
  const remainingMs = Math.max(0, boundaryUtc.getTime() - nowUtc.getTime());
  const minutesRemaining = Math.ceil(remainingMs / 60_000);
  return {
    boundaryUtc,
    drainStartUtc,
    inDrainWindow,
    minutesRemaining,
  };
}
