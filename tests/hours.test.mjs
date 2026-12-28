import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  extractStoreScheduleFromAlko,
  formatCountdown,
  getStoreOpeningStatus,
  parseAlkoHoursString,
  parseOsmOpeningHours,
  zonedWallTimeToUtcMs,
} from '../hours.js';

const SAMPLE_STORE = {
  id: '2440',
  name: 'Akaa Toijala',
  hours: [
    '09:00-20:00', // Mon
    '09:00-20:00', // Tue
    '09:00-20:00', // Wed
    '09:00-20:00', // Thu
    '09:00-21:00', // Fri
    '09:00-18:00', // Sat
    null, // Sun
  ],
  exceptions: {
    '2026-12-31': '09:00-18:00', // New Year's Eve early close
    '2027-01-01': null, // New Year's Day closed
  },
};

test('parseAlkoHoursString normalizes Alko and standard intervals and rejects closed/invalid strings', () => {
  assert.equal(parseAlkoHoursString('9–20'), '09:00-20:00');
  assert.equal(parseAlkoHoursString('10-21'), '10:00-21:00');
  assert.equal(parseAlkoHoursString('9:30–18:15'), '09:30-18:15');
  assert.equal(parseAlkoHoursString('9.00-18.00'), '09:00-18:00');
  assert.equal(parseAlkoHoursString('Kiinni'), null);
  assert.equal(parseAlkoHoursString('Closed'), null);
  assert.equal(parseAlkoHoursString('20–9'), null);
  assert.equal(parseAlkoHoursString(''), null);
  assert.equal(parseAlkoHoursString(null), null);
});

test('extractStoreScheduleFromAlko builds weekly hours and captures holiday and seasonal exceptions', () => {
  const schedule = extractStoreScheduleFromAlko({
    openHoursNormal: [
      { date: '2026-12-28', hours: '9–18' }, // Mon week 1 (holiday week)
      { date: '2026-12-29', hours: '9–18' },
      { date: '2026-12-30', hours: '9–18' },
      { date: '2026-12-31', hours: '9–18' },
      { date: '2027-01-01', hours: '9–20' },
      { date: '2027-01-02', hours: '9–18' },
      { date: '2027-01-03', hours: 'Kiinni' },
      { date: '2027-01-04', hours: '10–18' }, // Mon week 2 (normal winter)
      { date: '2027-01-05', hours: '10–18' },
      { date: '2027-01-06', hours: '10–18' },
      { date: '2027-01-07', hours: '10–18' },
      { date: '2027-01-08', hours: '9–20' },
      { date: '2027-01-09', hours: '9–18' },
      { date: '2027-01-10', hours: 'Kiinni' },
    ],
    openHours: [
      { date: '2026-12-28', hours: '9–18' },
      { date: '2026-12-29', hours: '9–18' },
      { date: '2026-12-30', hours: '9–18' },
      { date: '2026-12-31', hours: '9–18' },
      { date: '2027-01-01', hours: 'Kiinni' },
      { date: '2027-01-02', hours: '9–18' },
      { date: '2027-01-03', hours: 'Kiinni' },
      { date: '2027-01-04', hours: '10–18' },
      { date: '2027-01-05', hours: '10–18' },
      { date: '2027-01-06', hours: 'Kiinni' },
      { date: '2027-01-07', hours: '10–18' },
      { date: '2027-01-08', hours: '9–20' },
      { date: '2027-01-09', hours: '9–18' },
      { date: '2027-01-10', hours: 'Kiinni' },
    ],
  });

  assert.deepEqual(schedule.hours, [
    '10:00-18:00',
    '10:00-18:00',
    '10:00-18:00',
    '10:00-18:00',
    '09:00-20:00',
    '09:00-18:00',
    null,
  ]);
  assert.equal(schedule.exceptions['2026-12-28'], '09:00-18:00');
  assert.equal(schedule.exceptions['2027-01-01'], null);
  assert.equal(schedule.exceptions['2027-01-06'], null);
  assert.equal('2027-01-04' in schedule.exceptions, false);
});

test('parseOsmOpeningHours parses standard OSM weekday rules', () => {
  assert.deepEqual(
    parseOsmOpeningHours('Mo-Fr 09:00-21:00; Sa 09:00-18:00; Su off; PH off'),
    [
      '09:00-21:00',
      '09:00-21:00',
      '09:00-21:00',
      '09:00-21:00',
      '09:00-21:00',
      '09:00-18:00',
      null,
    ]
  );
  assert.equal(parseOsmOpeningHours('invalid'), null);
});

test('getStoreOpeningStatus computes open, closing-soon, and exact boundary transitions in Helsinki time', () => {
  // Monday 2026-12-28 17:45:25 EET -> closes at 20:00:00 EET (2h 14m 35s left)
  const midAfternoon = zonedWallTimeToUtcMs(2026, 12, 28, 17, 45, 25);
  const openStatus = getStoreOpeningStatus(SAMPLE_STORE, midAfternoon);
  assert.equal(openStatus.isOpen, true);
  assert.equal(openStatus.isClosingSoon, false);
  assert.equal(formatCountdown(openStatus.remainingMs, 'en'), '02:14:35');

  // 20 minutes before close -> closingSoon = true
  const soon = zonedWallTimeToUtcMs(2026, 12, 28, 19, 40, 0);
  const soonStatus = getStoreOpeningStatus(SAMPLE_STORE, soon);
  assert.equal(soonStatus.isOpen, true);
  assert.equal(soonStatus.isClosingSoon, true);
  assert.equal(formatCountdown(soonStatus.remainingMs, 'fi'), '00:20:00');

  // Exact closing moment 20:00:00 -> immediately closed, opens Tuesday 09:00:00 (13h)
  const atClose = zonedWallTimeToUtcMs(2026, 12, 28, 20, 0, 0);
  const closedStatus = getStoreOpeningStatus(SAMPLE_STORE, atClose);
  assert.equal(closedStatus.isOpen, false);
  assert.equal(formatCountdown(closedStatus.remainingMs, 'en'), '13:00:00');

  // Before opening Tuesday 07:30:00 -> opens same day at 09:00:00 (1h 30m)
  const earlyMorning = zonedWallTimeToUtcMs(2026, 12, 29, 7, 30, 0);
  const preOpenStatus = getStoreOpeningStatus(SAMPLE_STORE, earlyMorning);
  assert.equal(preOpenStatus.isOpen, false);
  assert.equal(formatCountdown(preOpenStatus.remainingMs, 'en'), '01:30:00');
});

test('getStoreOpeningStatus respects holiday exceptions and skips closed Sundays', () => {
  // New Year's Eve 2026-12-31 17:00 EET -> exception closes at 18:00 (1h left, not 3h)
  const nye = zonedWallTimeToUtcMs(2026, 12, 31, 17, 0, 0);
  const nyeStatus = getStoreOpeningStatus(SAMPLE_STORE, nye);
  assert.equal(nyeStatus.isOpen, true);
  assert.equal(formatCountdown(nyeStatus.remainingMs, 'fi'), '01:00:00');

  // New Year's Eve 18:00 EET -> Jan 1 is closed (exception: null), opens Sat Jan 2 09:00 (39h = 1d 15:00:00)
  const nyeAfterClose = zonedWallTimeToUtcMs(2026, 12, 31, 18, 0, 0);
  const holidayStatus = getStoreOpeningStatus(SAMPLE_STORE, nyeAfterClose);
  assert.equal(holidayStatus.isOpen, false);
  assert.equal(formatCountdown(holidayStatus.remainingMs, 'en'), '1d 15:00:00');
  assert.equal(formatCountdown(holidayStatus.remainingMs, 'fi'), '1 pv 15:00:00');

  // Saturday 2027-01-02 18:00 EET -> skips Sunday, opens Monday 09:00 (39h)
  const satEvening = zonedWallTimeToUtcMs(2027, 1, 2, 18, 0, 0);
  const weekendStatus = getStoreOpeningStatus(SAMPLE_STORE, satEvening);
  assert.equal(weekendStatus.isOpen, false);
  assert.equal(formatCountdown(weekendStatus.remainingMs, 'en'), '1d 15:00:00');
});

test('getStoreOpeningStatus calculates exact real-world hours across Finland DST transitions', () => {
  // Spring forward: Sun 2026-03-29 clocks move 03:00 -> 04:00 (23-hour day)
  // Sat 2026-03-28 19:00 EET -> Mon 2026-03-30 09:00 EEST = 37 hours (1d 13:00:00)
  const springSat = zonedWallTimeToUtcMs(2026, 3, 28, 19, 0, 0);
  const springStatus = getStoreOpeningStatus(SAMPLE_STORE, springSat);
  assert.equal(springStatus.isOpen, false);
  assert.equal(springStatus.remainingMs, 37 * 3600 * 1000);
  assert.equal(formatCountdown(springStatus.remainingMs, 'en'), '1d 13:00:00');

  // Fall back: Sun 2026-10-25 clocks move 04:00 -> 03:00 (25-hour day)
  // Sat 2026-10-24 19:00 EEST -> Mon 2026-10-26 09:00 EET = 39 hours (1d 15:00:00)
  const fallSat = zonedWallTimeToUtcMs(2026, 10, 24, 19, 0, 0);
  const fallStatus = getStoreOpeningStatus(SAMPLE_STORE, fallSat);
  assert.equal(fallStatus.isOpen, false);
  assert.equal(fallStatus.remainingMs, 39 * 3600 * 1000);
  assert.equal(formatCountdown(fallStatus.remainingMs, 'en'), '1d 15:00:00');
});

test('formatCountdown rounds partial seconds up cleanly and supports FI and EN day units', () => {
  assert.equal(formatCountdown(1, 'fi'), '00:00:01');
  assert.equal(formatCountdown(1000, 'fi'), '00:00:01');
  assert.equal(formatCountdown(1001, 'fi'), '00:00:02');
  assert.equal(formatCountdown(0, 'en'), '00:00:00');
  assert.equal(formatCountdown(25 * 3600 * 1000 + 61 * 1000, 'fi'), '1 pv 01:01:01');
  assert.equal(formatCountdown(25 * 3600 * 1000 + 61 * 1000, 'en'), '1d 01:01:01');
});

test('bundled data/stores.json provides valid opening hours for all Alko stores', async () => {
  const raw = await readFile(new URL('../data/stores.json', import.meta.url), 'utf8');
  const data = JSON.parse(raw);

  assert.ok(Array.isArray(data.stores) && data.stores.length >= 300);
  const sampleTime = zonedWallTimeToUtcMs(2026, 12, 28, 13, 0, 0);

  for (const store of data.stores) {
    assert.ok(Array.isArray(store.hours) && store.hours.length === 7, `missing hours for ${store.id}`);
    const status = getStoreOpeningStatus(store, sampleTime);
    assert.ok(status !== null, `no opening status for ${store.id}`);
    assert.ok(status.remainingMs > 0, `invalid remainingMs for ${store.id}`);
  }
});
