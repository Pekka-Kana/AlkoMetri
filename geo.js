const EARTH_RADIUS_METERS = 6371000;

/**
 * Calculates great-circle distance between two WGS84 coordinates in meters.
 * @param {number} lat1
 * @param {number} lng1
 * @param {number} lat2
 * @param {number} lng2
 * @returns {number}
 */
export function calculateDistanceMeters(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);

  const a =
    sinLat * sinLat +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * sinLng * sinLng;

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_METERS * c;
}

/**
 * Finds the nearest store to the given latitude and longitude.
 * @param {number} lat
 * @param {number} lng
 * @param {Array<{ id?: string, name: string, lat: number, lng: number }>} stores
 * @returns {{ store: { id?: string, name: string, lat: number, lng: number }, distanceMeters: number } | null}
 */
export function findNearestStore(lat, lng, stores) {
  if (!Array.isArray(stores) || stores.length === 0) {
    return null;
  }

  let nearestStore = null;
  let minDistance = Infinity;

  for (const store of stores) {
    if (
      !store ||
      typeof store.lat !== 'number' ||
      typeof store.lng !== 'number' ||
      !Number.isFinite(store.lat) ||
      !Number.isFinite(store.lng)
    ) {
      continue;
    }

    const distance = calculateDistanceMeters(lat, lng, store.lat, store.lng);
    if (distance < minDistance) {
      minDistance = distance;
      nearestStore = store;
    }
  }

  if (!nearestStore) {
    return null;
  }

  return {
    store: nearestStore,
    distanceMeters: minDistance,
  };
}

/**
 * Formats an Alko store name with a single "Alko " prefix.
 * @param {string} rawName
 * @returns {string}
 */
export function formatStoreName(rawName) {
  const trimmed = String(rawName || '').trim();
  if (!trimmed) {
    return 'Alko';
  }
  return /^alko\b/i.test(trimmed) ? trimmed : `Alko ${trimmed}`;
}

/**
 * Formats distance in meters into a crisp localized value + 'm' unit pair.
 * @param {number} meters
 * @param {'fi' | 'en'} lang
 * @returns {{ value: string, unit: 'm' }}
 */
export function formatDistance(meters, lang = 'fi') {
  const safeMeters = Math.max(0, Number.isFinite(meters) ? meters : 0);
  const locale = lang === 'fi' ? 'fi-FI' : 'en-US';

  return {
    value: Math.round(safeMeters).toLocaleString(locale),
    unit: 'm',
  };
}

/**
 * Normalizes any angle in degrees to [0, 360).
 * @param {number} degrees
 * @returns {number}
 */
export function normalizeAngle360(degrees) {
  return ((degrees % 360) + 360) % 360;
}

/**
 * Normalizes any angle in degrees to (-180, 180].
 * @param {number} degrees
 * @returns {number}
 */
export function normalizeSignedAngle(degrees) {
  const mod = normalizeAngle360(degrees);
  return mod > 180 ? mod - 360 : mod;
}

/**
 * Calculates initial great-circle bearing from point 1 to point 2 in degrees
 * clockwise from true North [0, 360).
 * @param {number} lat1
 * @param {number} lng1
 * @param {number} lat2
 * @param {number} lng2
 * @returns {number}
 */
export function calculateBearingDegrees(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const toDeg = (rad) => (rad * 180) / Math.PI;

  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dLambda = toRad(lng2 - lng1);

  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);

  return normalizeAngle360(toDeg(Math.atan2(y, x)));
}

/**
 * Calculates signed relative bearing from user heading to target bearing in (-180, 180].
 * Negative means target is to the left, positive means to the right, 0 is straight ahead.
 * @param {number} targetBearing
 * @param {number} userHeading
 * @returns {number}
 */
export function calculateRelativeBearing(targetBearing, userHeading) {
  return normalizeSignedAngle(targetBearing - userHeading);
}

/**
 * Extracts a compass heading in degrees clockwise from North [0, 360) from a
 * DeviceOrientationEvent, returning null when the event does not contain
 * absolute north-referenced orientation.
 * @param {{ webkitCompassHeading?: number | null, alpha?: number | null, beta?: number | null, gamma?: number | null, absolute?: boolean, type?: string } | null} event
 * @param {number} [screenAngle=0]
 * @returns {number | null}
 */
export function extractCompassHeading(event, screenAngle = 0) {
  if (!event || typeof event !== 'object') {
    return null;
  }

  const safeScreenAngle = Number.isFinite(screenAngle) ? screenAngle : 0;

  if (
    typeof event.webkitCompassHeading === 'number' &&
    Number.isFinite(event.webkitCompassHeading) &&
    event.webkitCompassHeading >= 0
  ) {
    return normalizeAngle360(event.webkitCompassHeading + safeScreenAngle);
  }

  const isAbsolute =
    event.type === 'deviceorientationabsolute' || event.absolute === true;
  if (!isAbsolute || typeof event.alpha !== 'number' || !Number.isFinite(event.alpha)) {
    return null;
  }

  const alpha = event.alpha;
  const beta = typeof event.beta === 'number' && Number.isFinite(event.beta) ? event.beta : 0;
  const gamma = typeof event.gamma === 'number' && Number.isFinite(event.gamma) ? event.gamma : 0;

  // When the device is held upright (|beta| > 65°), project the device's -Z
  // (back/camera) vector onto the horizontal plane so tilt doesn't flip heading.
  if (Math.abs(beta) > 65) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const toDeg = (rad) => (rad * 180) / Math.PI;

    const a = toRad(alpha);
    const b = toRad(beta);
    const g = toRad(gamma);

    const cA = Math.cos(a);
    const sA = Math.sin(a);
    const cB = Math.cos(b);
    const sB = Math.sin(b);
    const cG = Math.cos(g);
    const sG = Math.sin(g);

    const vx = -cA * sG - sA * sB * cG;
    const vy = -sA * sG + cA * sB * cG;

    if (Math.hypot(vx, vy) > 1e-4) {
      return normalizeAngle360(toDeg(Math.atan2(vx, vy)) + safeScreenAngle);
    }
  }

  return normalizeAngle360(360 - alpha + safeScreenAngle);
}

/**
 * Maps a signed relative bearing (-180, 180] onto the upper semicircle compass
 * arc [-90, 90], with gentle hysteresis around ±180° so targets directly behind
 * the user don't flicker between the left and right edges.
 * @param {number} relativeBearing
 * @param {'left' | 'right' | null} [previousBehindSide=null]
 * @returns {{ arcAngle: number, isBehind: boolean, isAligned: boolean, behindSide: 'left' | 'right' | null }}
 */
export function mapRelativeBearingToArc(relativeBearing, previousBehindSide = null) {
  const rel = normalizeSignedAngle(relativeBearing);
  const absRel = Math.abs(rel);

  if (absRel <= 90) {
    return {
      arcAngle: rel,
      isBehind: false,
      isAligned: absRel <= 10,
      behindSide: null,
    };
  }

  const HYSTERESIS_DEG = 12;
  let side = rel < 0 ? 'left' : 'right';

  if (previousBehindSide === 'right' && rel < -(180 - HYSTERESIS_DEG)) {
    side = 'right';
  } else if (previousBehindSide === 'left' && rel > 180 - HYSTERESIS_DEG) {
    side = 'left';
  }

  return {
    arcAngle: side === 'left' ? -90 : 90,
    isBehind: true,
    isAligned: false,
    behindSide: side,
  };
}

/**
 * Projects an arc angle in [-90, 90] onto a tilted 3D elliptical horizon,
 * returning screen coordinates, perspective scale factors, and cast-shadow offset.
 * @param {number} arcAngleDeg
 * @param {{ cx: number, cy: number, rx: number, ry: number, isBehind?: boolean }} config
 * @returns {{ x: number, y: number, depth: number, scaleX: number, scaleY: number, shadowDx: number, shadowDy: number }}
 */
export function projectCompassArcPoint(
  arcAngleDeg,
  { cx, cy, rx, ry, isBehind = false }
) {
  const clamped = Math.max(-90, Math.min(90, arcAngleDeg));
  const rad = (clamped * Math.PI) / 180;
  const sinA = Math.sin(rad);
  const cosA = Math.cos(rad);
  const depth = Math.max(0, cosA);

  const x = cx + rx * sinA;
  const y = cy - ry * cosA;

  const baseScale = isBehind ? 0.84 : 0.9 + 0.14 * depth;
  const scaleX = baseScale * (0.88 + 0.12 * depth);
  const scaleY = baseScale;

  const shadowDx = -sinA * 4.5;
  const shadowDy = 7 + depth * 3.5;

  return { x, y, depth, scaleX, scaleY, shadowDx, shadowDy };
}

/**
 * Computes the visible front-hemisphere maritime compass tick marks for a given
 * user heading [0, 360), returning each tick's relative angle, visual tier, and
 * 3D horizon depth weight.
 * @param {number} userHeading
 * @param {number} [stepDeg=5]
 * @param {number} [maxAngleDeg=88]
 * @returns {Array<{ headingDeg: number, relativeAngle: number, tier: 'major' | 'medium' | 'minor', depth: number }>}
 */
export function computeMaritimeTicks(userHeading, stepDeg = 5, maxAngleDeg = 88) {
  const normalizedHeading = normalizeAngle360(userHeading);
  const ticks = [];

  for (let deg = 0; deg < 360; deg += stepDeg) {
    const rel = normalizeSignedAngle(deg - normalizedHeading);
    if (Math.abs(rel) > maxAngleDeg) {
      continue;
    }

    const tier =
      deg % 45 === 0 ? 'major' : deg % 15 === 0 ? 'medium' : 'minor';
    const depth = Math.max(0, Math.cos((rel * Math.PI) / 180));

    ticks.push({
      headingDeg: deg,
      relativeAngle: rel,
      tier,
      depth,
    });
  }

  return ticks;
}

const ARRIVAL_ENTER_MIN_METERS = 25;
const ARRIVAL_EXIT_MIN_METERS = 38;
const ARRIVAL_MAX_ACCURACY_METERS = 65;

/**
 * Determines whether the user is close enough (or inside the GPS uncertainty
 * circle) that directional bearing is unreliable and the compass should settle
 * into a calm centered "arrived / right here" state. Uses hysteresis to avoid
 * flickering on the boundary.
 * @param {number} distanceMeters
 * @param {number | null | undefined} accuracyMeters
 * @param {boolean} [wasArrived=false]
 * @returns {boolean}
 */
export function isWithinArrivalZone(
  distanceMeters,
  accuracyMeters = null,
  wasArrived = false
) {
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0) {
    return false;
  }

  const safeAcc =
    typeof accuracyMeters === 'number' &&
    Number.isFinite(accuracyMeters) &&
    accuracyMeters > 0
      ? Math.min(accuracyMeters, ARRIVAL_MAX_ACCURACY_METERS)
      : 0;

  if (wasArrived) {
    const exitRadius = Math.max(ARRIVAL_EXIT_MIN_METERS, safeAcc * 1.15);
    return distanceMeters <= exitRadius;
  }

  const enterRadius = Math.max(ARRIVAL_ENTER_MIN_METERS, safeAcc * 0.8);
  return distanceMeters <= enterRadius;
}

/**
 * Circular exponential smoothing on [0, 360) with optional deadband and per-step clamp.
 * @param {number | null} currentDeg
 * @param {number} targetDeg
 * @param {number} alpha
 * @param {{ deadbandDeg?: number, maxStepDeg?: number }} [options]
 * @returns {number}
 */
export function smoothCircularAngle(
  currentDeg,
  targetDeg,
  alpha,
  { deadbandDeg = 0, maxStepDeg = Infinity } = {}
) {
  const normalizedTarget = normalizeAngle360(targetDeg);
  if (currentDeg === null || !Number.isFinite(currentDeg)) {
    return normalizedTarget;
  }

  const normalizedCurrent = normalizeAngle360(currentDeg);
  const delta = normalizeSignedAngle(normalizedTarget - normalizedCurrent);
  if (Math.abs(delta) < deadbandDeg) {
    return normalizedCurrent;
  }

  const rawStep = delta * alpha;
  const clampedStep =
    Number.isFinite(maxStepDeg) && maxStepDeg > 0
      ? Math.max(-maxStepDeg, Math.min(maxStepDeg, rawStep))
      : rawStep;

  return normalizeAngle360(normalizedCurrent + clampedStep);
}

/**
 * Computes an accuracy-aware smoothing factor for target bearing so noisy
 * indoor GPS fixes near the store don't whip the compass pin across the arc.
 * @param {number} distanceMeters
 * @param {number | null | undefined} accuracyMeters
 * @returns {number}
 */
export function computeBearingSmoothingAlpha(distanceMeters, accuracyMeters = null) {
  if (
    typeof accuracyMeters !== 'number' ||
    !Number.isFinite(accuracyMeters) ||
    accuracyMeters <= 0 ||
    !Number.isFinite(distanceMeters)
  ) {
    return 0.85;
  }

  const ratio = distanceMeters / Math.max(accuracyMeters, 1);
  if (ratio >= 2.5) {
    return 0.85;
  }
  if (ratio <= 1.0) {
    return 0.18;
  }
  const t = (ratio - 1.0) / 1.5;
  return 0.18 + t * (0.85 - 0.18);
}

/**
 * Minimum displacement required before deriving walking heading from consecutive
 * GPS positions, scaled by reported GPS accuracy to ignore stationary indoor drift.
 * @param {number | null | undefined} accuracyMeters
 * @returns {number}
 */
export function getWalkingDisplacementThreshold(accuracyMeters = null) {
  const safeAcc =
    typeof accuracyMeters === 'number' &&
    Number.isFinite(accuracyMeters) &&
    accuracyMeters > 0
      ? accuracyMeters
      : 0;
  return Math.max(10, safeAcc * 0.75);
}

/**
 * Evaluates magnetometer confidence from a DeviceOrientationEvent and returns
 * a base smoothing factor (0 = ignore uncalibrated reading).
 * @param {{ webkitCompassAccuracy?: number | null } | null | undefined} event
 * @returns {number}
 */
export function getCompassConfidence(event) {
  if (
    event &&
    typeof event.webkitCompassAccuracy === 'number' &&
    Number.isFinite(event.webkitCompassAccuracy)
  ) {
    if (event.webkitCompassAccuracy < 0) {
      return 0;
    }
    if (event.webkitCompassAccuracy > 35) {
      return 0.06;
    }
    if (event.webkitCompassAccuracy > 20) {
      return 0.14;
    }
  }
  return 0.25;
}
