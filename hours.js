export const ALKO_TIME_ZONE = 'Europe/Helsinki';
export const CLOSING_SOON_THRESHOLD_MS = 30 * 60 * 1000;

const FORMATTER_CACHE = new Map();

function getZonedFormatter(timeZone) {
  let formatter = FORMATTER_CACHE.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    FORMATTER_CACHE.set(timeZone, formatter);
  }
  return formatter;
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function formatMinutesAsHHMM(totalMinutes) {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${pad2(hours)}:${pad2(minutes)}`;
}

/**
 * Parses an Alko opening hours string (e.g. "9–20", "10:30-18:00", "Kiinni")
 * into a normalized "HH:MM-HH:MM" interval string, or null if closed/invalid.
 * @param {string | null | undefined} raw
 * @returns {string | null}
 */
export function parseAlkoHoursString(raw) {
  if (typeof raw !== 'string') {
    return null;
  }

  const trimmed = raw.trim();
  if (!trimmed || /^(kiinni|closed|suljettu|stängd|off)$/i.test(trimmed)) {
    return null;
  }

  const match = trimmed.match(
    /^(\d{1,2})(?:[:.](\d{2}))?\s*[–—-]\s*(\d{1,2})(?:[:.](\d{2}))?$/
  );
  if (!match) {
    return null;
  }

  const openH = Number(match[1]);
  const openM = match[2] ? Number(match[2]) : 0;
  const closeH = Number(match[3]);
  const closeM = match[4] ? Number(match[4]) : 0;

  if (
    openH < 0 ||
    openH > 23 ||
    openM < 0 ||
    openM > 59 ||
    closeH < 0 ||
    closeH > 24 ||
    closeM < 0 ||
    closeM > 59 ||
    (closeH === 24 && closeM > 0)
  ) {
    return null;
  }

  const openMin = openH * 60 + openM;
  const closeMin = closeH * 60 + closeM;
  if (closeMin <= openMin) {
    return null;
  }

  return `${formatMinutesAsHHMM(openMin)}-${formatMinutesAsHHMM(closeMin)}`;
}

/**
 * Parses a normalized "HH:MM-HH:MM" (or Alko-formatted) interval into minutes
 * since midnight.
 * @param {string | null | undefined} raw
 * @returns {{ openMin: number, closeMin: number } | null}
 */
export function parseHoursInterval(raw) {
  const normalized = parseAlkoHoursString(raw);
  if (!normalized) {
    return null;
  }
  const [openPart, closePart] = normalized.split('-');
  const [openH, openM] = openPart.split(':').map(Number);
  const [closeH, closeM] = closePart.split(':').map(Number);
  return {
    openMin: openH * 60 + openM,
    closeMin: closeH * 60 + closeM,
  };
}

/**
 * Returns ISO weekday index (0 = Monday ... 6 = Sunday) for a "YYYY-MM-DD" date string.
 * @param {string} dateStr
 * @returns {number | null}
 */
export function getIsoWeekdayFromDateStr(dateStr) {
  if (typeof dateStr !== 'string') {
    return null;
  }
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return null;
  }
  const utcDay = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  ).getUTCDay();
  return (utcDay + 6) % 7;
}

/**
 * Extracts a compact weekly normal schedule (`hours`, Mon..Sun) and date-specific
 * overrides (`exceptions`) from a raw Alko API store object.
 * @param {{ openHours?: Array<{ date: string, hours: string }>, openHoursNormal?: Array<{ date: string, hours: string }>, openHoursException?: Array<{ date: string, hours: string }> }} item
 * @returns {{ hours: Array<string | null>, exceptions?: Record<string, string | null> } | null}
 */
export function extractStoreScheduleFromAlko(item) {
  if (!item || typeof item !== 'object') {
    return null;
  }

  const normalEntries = Array.isArray(item.openHoursNormal) && item.openHoursNormal.length > 0
    ? [...item.openHoursNormal]
    : Array.isArray(item.openHours)
      ? [...item.openHours]
      : [];

  if (normalEntries.length === 0) {
    return null;
  }

  normalEntries.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

  const hours = [null, null, null, null, null, null, null];
  for (const entry of normalEntries) {
    const weekday = getIsoWeekdayFromDateStr(entry?.date);
    if (weekday === null) continue;
    hours[weekday] = parseAlkoHoursString(entry.hours);
  }

  const exceptions = {};
  const actualEntries = Array.isArray(item.openHours) ? [...item.openHours] : [];
  actualEntries.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

  for (const entry of actualEntries) {
    const weekday = getIsoWeekdayFromDateStr(entry?.date);
    if (weekday === null) continue;
    const actual = parseAlkoHoursString(entry.hours);
    if (actual !== hours[weekday]) {
      exceptions[entry.date] = actual;
    }
  }

  const explicitExceptions = Array.isArray(item.openHoursException)
    ? item.openHoursException
    : [];
  for (const entry of explicitExceptions) {
    const weekday = getIsoWeekdayFromDateStr(entry?.date);
    if (weekday === null || Object.prototype.hasOwnProperty.call(exceptions, entry.date)) {
      continue;
    }
    const parsed = parseAlkoHoursString(entry.hours);
    if (parsed !== hours[weekday]) {
      exceptions[entry.date] = parsed;
    }
  }

  const result = { hours };
  if (Object.keys(exceptions).length > 0) {
    result.exceptions = exceptions;
  }
  return result;
}

const OSM_DAY_MAP = {
  mo: 0,
  tu: 1,
  we: 2,
  th: 3,
  fr: 4,
  sa: 5,
  su: 6,
};

/**
 * Lightweight parser for common OpenStreetMap `opening_hours` tag values
 * (e.g. "Mo-Fr 09:00-21:00; Sa 09:00-18:00; Su off").
 * @param {string | null | undefined} raw
 * @returns {Array<string | null> | null}
 */
export function parseOsmOpeningHours(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return null;
  }

  const hours = [null, null, null, null, null, null, null];
  let matchedAny = false;

  const rules = raw.split(';');
  for (const rule of rules) {
    const trimmed = rule.trim();
    if (!trimmed) continue;

    // Ignore public holiday rules (e.g. "PH off") since they aren't weekday rules.
    const match = trimmed.match(/^([A-Za-z,\-\s]+?)\s+(off|\d{1,2}[:.]\d{2}\s*-\s*\d{1,2}[:.]\d{2})$/i);
    if (!match) continue;

    const daysSpec = match[1].trim();
    const timeSpec = match[2].trim();
    const interval = /^off$/i.test(timeSpec) ? null : parseAlkoHoursString(timeSpec);
    if (!/^off$/i.test(timeSpec) && !interval) continue;

    const dayTokens = daysSpec.split(',');
    for (const token of dayTokens) {
      const part = token.trim().toLowerCase();
      if (part.includes('-')) {
        const [startKey, endKey] = part.split('-').map((s) => s.trim());
        const start = OSM_DAY_MAP[startKey];
        const end = OSM_DAY_MAP[endKey];
        if (start === undefined || end === undefined) continue;
        let idx = start;
        for (let guard = 0; guard < 7; guard += 1) {
          hours[idx] = interval;
          matchedAny = true;
          if (idx === end) break;
          idx = (idx + 1) % 7;
        }
      } else {
        const dayIdx = OSM_DAY_MAP[part];
        if (dayIdx === undefined) continue;
        hours[dayIdx] = interval;
        matchedAny = true;
      }
    }
  }

  return matchedAny && hours.some((h) => h !== null) ? hours : null;
}

/**
 * Extracts calendar & clock parts for a UTC timestamp in the given IANA time zone.
 * @param {number} timestampMs
 * @param {string} [timeZone='Europe/Helsinki']
 */
export function getZonedDateParts(timestampMs, timeZone = ALKO_TIME_ZONE) {
  const parts = getZonedFormatter(timeZone).formatToParts(new Date(timestampMs));
  const map = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = Number(part.value);
    }
  }

  const year = map.year;
  const month = map.month;
  const day = map.day;
  const hour = map.hour === 24 ? 0 : map.hour;
  const minute = map.minute;
  const second = map.second;
  const utcDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const weekday = (utcDay + 6) % 7;
  const dateStr = `${year}-${pad2(month)}-${pad2(day)}`;

  return { year, month, day, hour, minute, second, weekday, dateStr };
}

/**
 * Converts a wall-clock date & time in the given IANA time zone to exact UTC
 * epoch milliseconds (DST-safe via two-pass offset resolution).
 * @param {number} year
 * @param {number} month 1-12
 * @param {number} day 1-31
 * @param {number} hour 0-24
 * @param {number} minute 0-59
 * @param {number} [second=0]
 * @param {string} [timeZone='Europe/Helsinki']
 * @returns {number}
 */
export function zonedWallTimeToUtcMs(
  year,
  month,
  day,
  hour,
  minute,
  second = 0,
  timeZone = ALKO_TIME_ZONE
) {
  const wallAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, second, 0);

  const offsetAt = (utcMs) => {
    const p = getZonedDateParts(utcMs, timeZone);
    return (
      Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0) - utcMs
    );
  };

  const firstPass = wallAsUtcMs - offsetAt(wallAsUtcMs);
  return wallAsUtcMs - offsetAt(firstPass);
}

/**
 * Adds a number of calendar days to a civil date.
 * @param {number} year
 * @param {number} month 1-12
 * @param {number} day 1-31
 * @param {number} offsetDays
 */
export function addCalendarDays(year, month, day, offsetDays) {
  const dt = new Date(Date.UTC(year, month - 1, day + offsetDays));
  const nextYear = dt.getUTCFullYear();
  const nextMonth = dt.getUTCMonth() + 1;
  const nextDay = dt.getUTCDate();
  const weekday = (dt.getUTCDay() + 6) % 7;
  const dateStr = `${nextYear}-${pad2(nextMonth)}-${pad2(nextDay)}`;
  return {
    year: nextYear,
    month: nextMonth,
    day: nextDay,
    weekday,
    dateStr,
  };
}

/**
 * Resolves a store's opening interval for a specific civil date, preferring
 * date-specific exceptions over the regular weekday schedule.
 * @param {{ hours?: Array<string | null>, exceptions?: Record<string, string | null> }} store
 * @param {string} dateStr
 * @param {number} weekday 0=Mon..6=Sun
 */
export function getStoreDayInterval(store, dateStr, weekday) {
  if (!store || typeof store !== 'object') {
    return null;
  }

  if (
    store.exceptions &&
    typeof store.exceptions === 'object' &&
    Object.prototype.hasOwnProperty.call(store.exceptions, dateStr)
  ) {
    return parseHoursInterval(store.exceptions[dateStr]);
  }

  if (Array.isArray(store.hours) && store.hours.length === 7) {
    return parseHoursInterval(store.hours[weekday]);
  }

  return null;
}

/**
 * Computes whether a store is currently open or closed and the exact countdown
 * until it closes (if open) or next opens (if closed).
 * @param {{ hours?: Array<string | null>, exceptions?: Record<string, string | null> } | null} store
 * @param {number} [nowMs=Date.now()]
 * @param {string} [timeZone='Europe/Helsinki']
 * @returns {{ isOpen: boolean, targetMs: number, remainingMs: number, isClosingSoon: boolean } | null}
 */
export function getStoreOpeningStatus(
  store,
  nowMs = Date.now(),
  timeZone = ALKO_TIME_ZONE
) {
  if (
    !store ||
    typeof store !== 'object' ||
    (!Array.isArray(store.hours) && !store.exceptions)
  ) {
    return null;
  }

  const now = getZonedDateParts(nowMs, timeZone);
  const todayInterval = getStoreDayInterval(store, now.dateStr, now.weekday);

  if (todayInterval) {
    const openMs = zonedWallTimeToUtcMs(
      now.year,
      now.month,
      now.day,
      Math.floor(todayInterval.openMin / 60),
      todayInterval.openMin % 60,
      0,
      timeZone
    );
    const closeMs = zonedWallTimeToUtcMs(
      now.year,
      now.month,
      now.day,
      Math.floor(todayInterval.closeMin / 60),
      todayInterval.closeMin % 60,
      0,
      timeZone
    );

    if (nowMs >= openMs && nowMs < closeMs) {
      const remainingMs = closeMs - nowMs;
      return {
        isOpen: true,
        targetMs: closeMs,
        remainingMs,
        isClosingSoon: remainingMs <= CLOSING_SOON_THRESHOLD_MS,
      };
    }

    if (nowMs < openMs) {
      return {
        isOpen: false,
        targetMs: openMs,
        remainingMs: openMs - nowMs,
        isClosingSoon: false,
      };
    }
  }

  // Closed for the rest of today (or closed all day) — find next opening day.
  for (let offset = 1; offset <= 21; offset += 1) {
    const nextDay = addCalendarDays(now.year, now.month, now.day, offset);
    const interval = getStoreDayInterval(store, nextDay.dateStr, nextDay.weekday);
    if (!interval) {
      continue;
    }

    const nextOpenMs = zonedWallTimeToUtcMs(
      nextDay.year,
      nextDay.month,
      nextDay.day,
      Math.floor(interval.openMin / 60),
      interval.openMin % 60,
      0,
      timeZone
    );

    return {
      isOpen: false,
      targetMs: nextOpenMs,
      remainingMs: nextOpenMs - nowMs,
      isClosingSoon: false,
    };
  }

  return null;
}

/**
 * Formats a remaining duration in milliseconds into a crisp live countdown string.
 * Uses HH:MM:SS for durations under 24 hours, and prefixes localized days
 * ("1 pv 14:05:12" in Finnish, "1d 14:05:12" in English) for 24+ hours.
 * @param {number} remainingMs
 * @param {'fi' | 'en'} [lang='fi']
 * @returns {string}
 */
export function formatCountdown(remainingMs, lang = 'fi') {
  const safeMs = Number.isFinite(remainingMs) ? Math.max(0, remainingMs) : 0;
  const totalSeconds = Math.ceil(safeMs / 1000);

  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const hms = `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
  if (days > 0) {
    return lang === 'fi' ? `${days} pv ${hms}` : `${days}d ${hms}`;
  }
  return hms;
}
