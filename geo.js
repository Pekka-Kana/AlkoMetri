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
 * Formats distance in meters into a crisp localized value + unit pair.
 * @param {number} meters
 * @param {'fi' | 'en'} lang
 * @returns {{ value: string, unit: 'm' | 'km' }}
 */
export function formatDistance(meters, lang = 'fi') {
  const safeMeters = Math.max(0, Number.isFinite(meters) ? meters : 0);
  const locale = lang === 'fi' ? 'fi-FI' : 'en-US';

  if (safeMeters < 1000) {
    return {
      value: Math.round(safeMeters).toLocaleString(locale),
      unit: 'm',
    };
  }

  const km = safeMeters / 1000;
  if (km < 100) {
    return {
      value: km.toLocaleString(locale, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }),
      unit: 'km',
    };
  }

  return {
    value: Math.round(km).toLocaleString(locale),
    unit: 'km',
  };
}
