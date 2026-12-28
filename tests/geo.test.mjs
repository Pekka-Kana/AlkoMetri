import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  calculateBearingDegrees,
  calculateDistanceMeters,
  calculateRelativeBearing,
  computeBearingSmoothingAlpha,
  computeMaritimeTicks,
  extractCompassHeading,
  findNearestStore,
  formatDistance,
  formatStoreName,
  getCompassConfidence,
  getWalkingDisplacementThreshold,
  isWithinArrivalZone,
  mapRelativeBearingToArc,
  normalizeAngle360,
  normalizeSignedAngle,
  projectCompassArcPoint,
  smoothCircularAngle,
} from '../geo.js';

test('calculateDistanceMeters computes accurate Haversine distance', () => {
  // Helsinki Central Station -> Alko Helsinki keskusta Arkadia (~390m)
  const d = calculateDistanceMeters(60.1719, 24.9414, 60.170814, 24.934792);
  assert.ok(d > 350 && d < 420, `expected ~385m, got ${d}`);

  // Zero distance for identical points
  assert.equal(calculateDistanceMeters(60.17, 24.94, 60.17, 24.94), 0);
});

test('findNearestStore finds the closest Alko across real bundled dataset', async () => {
  const raw = await readFile(new URL('../data/stores.json', import.meta.url), 'utf8');
  const data = JSON.parse(raw);

  assert.ok(Array.isArray(data.stores));
  assert.ok(data.stores.length >= 300, `expected >=300 stores, got ${data.stores.length}`);

  // Helsinki Kamppi / Arkadia
  const helsinki = findNearestStore(60.1708, 24.9348, data.stores);
  assert.ok(helsinki);
  assert.match(helsinki.store.name, /Arkadia/i);
  assert.ok(helsinki.distanceMeters < 50);

  // Rovaniemi center
  const rovaniemi = findNearestStore(66.5039, 25.7294, data.stores);
  assert.ok(rovaniemi);
  assert.match(rovaniemi.store.name, /Rovaniemi/i);
  assert.ok(rovaniemi.distanceMeters < 2000);
});

test('formatDistance always formats distances in meters per locale', () => {
  assert.deepEqual(formatDistance(0, 'en'), { value: '0', unit: 'm' });
  assert.deepEqual(formatDistance(342.6, 'fi'), { value: '343', unit: 'm' });
  assert.deepEqual(formatDistance(1450, 'en'), { value: '1,450', unit: 'm' });
  assert.deepEqual(formatDistance(1450, 'fi'), {
    value: (1450).toLocaleString('fi-FI'),
    unit: 'm',
  });
  assert.deepEqual(formatDistance(142600, 'en'), { value: '142,600', unit: 'm' });
  assert.deepEqual(formatDistance(142600, 'fi'), {
    value: (142600).toLocaleString('fi-FI'),
    unit: 'm',
  });
});

test('formatStoreName ensures a single Alko prefix', () => {
  assert.equal(formatStoreName('Helsinki keskusta Arkadia'), 'Alko Helsinki keskusta Arkadia');
  assert.equal(formatStoreName('Alko Turku Keskusta'), 'Alko Turku Keskusta');
  assert.equal(formatStoreName(''), 'Alko');
});

test('calculateBearingDegrees computes cardinal and real store bearings', () => {
  const north = calculateBearingDegrees(60.17, 24.94, 60.18, 24.94);
  const east = calculateBearingDegrees(60.17, 24.94, 60.17, 24.96);
  const south = calculateBearingDegrees(60.17, 24.94, 60.16, 24.94);
  const west = calculateBearingDegrees(60.17, 24.94, 60.17, 24.92);

  assert.ok(north < 1 || north > 359, `expected ~0, got ${north}`);
  assert.ok(Math.abs(east - 90) < 1, `expected ~90, got ${east}`);
  assert.ok(Math.abs(south - 180) < 1, `expected ~180, got ${south}`);
  assert.ok(Math.abs(west - 270) < 1, `expected ~270, got ${west}`);

  // Helsinki Central Station -> Alko Arkadia (west-southwest, ~252°)
  const arkadia = calculateBearingDegrees(60.1719, 24.9414, 60.170814, 24.934792);
  assert.ok(arkadia > 240 && arkadia < 265, `expected ~252, got ${arkadia}`);
});

test('angle normalization and relative bearing wrap cleanly around 0/360', () => {
  assert.equal(normalizeAngle360(-90), 270);
  assert.equal(normalizeAngle360(450), 90);
  assert.equal(normalizeSignedAngle(350), -10);
  assert.equal(normalizeSignedAngle(-190), 170);

  // Facing 350°, target at 10° -> 20° to the right
  assert.equal(calculateRelativeBearing(10, 350), 20);
  // Facing 10°, target at 350° -> 20° to the left
  assert.equal(calculateRelativeBearing(350, 10), -20);
});

test('extractCompassHeading handles iOS, Android absolute, tilt, and ignores non-absolute events', () => {
  // iOS webkitCompassHeading
  assert.equal(extractCompassHeading({ webkitCompassHeading: 125 }), 125);
  assert.equal(extractCompassHeading({ webkitCompassHeading: 350 }, 90), 80);

  // Android deviceorientationabsolute flat (alpha is CCW from North)
  assert.equal(
    extractCompassHeading({ type: 'deviceorientationabsolute', absolute: true, alpha: 90, beta: 10, gamma: 0 }),
    270
  );
  assert.equal(
    extractCompassHeading({ type: 'deviceorientationabsolute', absolute: true, alpha: 270, beta: 0, gamma: 0 }),
    90
  );

  // Upright tilt-compensated (beta = 90°, alpha = 270° -> facing East = 90°)
  const uprightEast = extractCompassHeading({
    type: 'deviceorientationabsolute',
    absolute: true,
    alpha: 270,
    beta: 90,
    gamma: 0,
  });
  assert.ok(Math.abs(uprightEast - 90) < 0.01, `expected 90, got ${uprightEast}`);

  // Non-absolute orientation should be ignored
  assert.equal(extractCompassHeading({ type: 'deviceorientation', absolute: false, alpha: 45 }), null);
});

test('mapRelativeBearingToArc clamps rear targets with hysteresis and marks aligned targets', () => {
  assert.deepEqual(mapRelativeBearingToArc(0), {
    arcAngle: 0,
    isBehind: false,
    isAligned: true,
    behindSide: null,
  });

  assert.deepEqual(mapRelativeBearingToArc(-42), {
    arcAngle: -42,
    isBehind: false,
    isAligned: false,
    behindSide: null,
  });

  // Behind to the right
  assert.deepEqual(mapRelativeBearingToArc(135), {
    arcAngle: 90,
    isBehind: true,
    isAligned: false,
    behindSide: 'right',
  });

  // Rear hysteresis: previously behind-right, small noise to -175° stays on right
  assert.deepEqual(mapRelativeBearingToArc(-175, 'right'), {
    arcAngle: 90,
    isBehind: true,
    isAligned: false,
    behindSide: 'right',
  });

  // Turning further past hysteresis zone flips cleanly to left
  assert.deepEqual(mapRelativeBearingToArc(-160, 'right'), {
    arcAngle: -90,
    isBehind: true,
    isAligned: false,
    behindSide: 'left',
  });
});

test('projectCompassArcPoint projects elliptical coordinates and 3D depth scaling', () => {
  const cfg = { cx: 170, cy: 162, rx: 127, ry: 111.5 };
  const ahead = projectCompassArcPoint(0, cfg);
  const right = projectCompassArcPoint(90, cfg);
  const behind = projectCompassArcPoint(90, { ...cfg, isBehind: true });

  assert.equal(ahead.x, 170);
  assert.equal(ahead.y, 162 - 111.5);
  assert.ok(ahead.scaleX > right.scaleX);
  assert.ok(ahead.scaleY > right.scaleY);
  assert.ok(right.scaleX < right.scaleY, 'side view should foreshorten horizontally');
  assert.ok(behind.scaleY < right.scaleY, 'behind state should recess slightly in depth');
});

test('computeMaritimeTicks produces rotating front-hemisphere ticks with hierarchy', () => {
  const ticks = computeMaritimeTicks(10, 5, 88);
  assert.ok(ticks.length >= 34 && ticks.length <= 37);

  // Heading 10° => true North (0°) sits at -10° relative angle as a major tick
  const northTick = ticks.find((t) => t.headingDeg === 0);
  assert.ok(northTick);
  assert.equal(northTick.relativeAngle, -10);
  assert.equal(northTick.tier, 'major');
  assert.ok(northTick.depth > 0.98);

  // Every returned tick is within the front horizon window
  for (const t of ticks) {
    assert.ok(Math.abs(t.relativeAngle) <= 88);
    assert.ok(t.depth >= 0 && t.depth <= 1);
  }
});

test('isWithinArrivalZone enters and exits with GPS-accuracy-aware hysteresis', () => {
  // Crisp outdoor GPS (10m accuracy): enter <= 25m, stay until > 38m
  assert.equal(isWithinArrivalZone(20, 10, false), true);
  assert.equal(isWithinArrivalZone(30, 10, false), false);
  assert.equal(isWithinArrivalZone(30, 10, true), true);
  assert.equal(isWithinArrivalZone(40, 10, true), false);

  // Indoor noisy GPS (45m accuracy): enter <= 36m, stay until > 51.75m
  assert.equal(isWithinArrivalZone(35, 45, false), true);
  assert.equal(isWithinArrivalZone(45, 45, false), false);
  assert.equal(isWithinArrivalZone(45, 45, true), true);
  assert.equal(isWithinArrivalZone(55, 45, true), false);

  // Very coarse IP/cell fix (500m accuracy) is capped so distant stores don't falsely lock
  assert.equal(isWithinArrivalZone(150, 500, false), false);
  assert.equal(isWithinArrivalZone(45, 500, false), true);
});

test('smoothCircularAngle wraps cleanly across 0/360 with deadband and maxStep clamp', () => {
  assert.equal(smoothCircularAngle(null, 370, 0.25), 10);
  // Within deadband -> unchanged
  assert.equal(smoothCircularAngle(10, 11.5, 0.25, { deadbandDeg: 2.2 }), 10);
  // Across 355 -> 5 is +10° * 0.5 = +5° -> 0°
  assert.equal(smoothCircularAngle(355, 5, 0.5), 0);
  // Huge 180° magnetic spike is clamped to maxStepDeg
  assert.equal(smoothCircularAngle(10, 190, 0.5, { maxStepDeg: 16 }), 26);
  assert.equal(smoothCircularAngle(10, 250, 0.5, { maxStepDeg: 16 }), 354);
});

test('computeBearingSmoothingAlpha damps bearing near GPS noise floor and stays responsive far away', () => {
  assert.equal(computeBearingSmoothingAlpha(200, 15), 0.85);
  assert.equal(computeBearingSmoothingAlpha(20, 30), 0.18);
  const mid = computeBearingSmoothingAlpha(50, 30);
  assert.ok(mid > 0.18 && mid < 0.85);
});

test('getWalkingDisplacementThreshold scales above indoor GPS accuracy noise floor', () => {
  assert.equal(getWalkingDisplacementThreshold(8), 10);
  assert.equal(getWalkingDisplacementThreshold(30), 22.5);
  assert.equal(getWalkingDisplacementThreshold(null), 10);
});

test('getCompassConfidence ignores uncalibrated readings and damps noisy indoor magnetometers', () => {
  assert.equal(getCompassConfidence({ webkitCompassAccuracy: -1 }), 0);
  assert.equal(getCompassConfidence({ webkitCompassAccuracy: 45 }), 0.06);
  assert.equal(getCompassConfidence({ webkitCompassAccuracy: 28 }), 0.14);
  assert.equal(getCompassConfidence({ webkitCompassAccuracy: 10 }), 0.25);
  assert.equal(getCompassConfidence({}), 0.25);
});
