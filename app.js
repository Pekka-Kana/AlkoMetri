import {
  calculateBearingDegrees,
  calculateDistanceMeters,
  calculateRelativeBearing,
  extractCompassHeading,
  findNearestStore,
  formatDistance,
  formatStoreName,
  mapRelativeBearingToArc,
  normalizeAngle360,
  normalizeSignedAngle,
} from './geo.js';

const STORAGE_LANG_KEY = 'alkometri.lang';
const STORAGE_OSM_CACHE_KEY = 'alkometri.osm_stores_v1';
const OSM_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const COMPASS_CX = 160;
const COMPASS_CY = 152;
const COMPASS_RADIUS = 114;
const COMPASS_FRESH_MS = 5000;
const WALK_HEADING_MIN_SPEED_MPS = 0.4;
const WALK_HEADING_MIN_DISPLACEMENT_METERS = 6;
const WALK_HEADING_MAX_ACCURACY_METERS = 50;

const COPY = {
  fi: {
    title: 'AlkoMetri — Matka lähimpään Alkoon',
    locating: 'Paikannetaan…',
    retry: 'Yritä uudelleen',
    install: 'Asenna sovellus',
    enableCompass: 'Ota kompassi käyttöön',
    errors: {
      unsupported: 'Selain ei tue paikannusta.',
      denied: 'Sijaintilupa tarvitaan lähimmän Alkon löytämiseksi.',
      unavailable: 'Sijaintia ei saatu haettua.',
      timeout: 'Paikannus aikakatkaistiin.',
      noStores: 'Alko-myymälöitä ei voitu ladata.',
    },
  },
  en: {
    title: 'AlkoMetri — Distance to the nearest Alko',
    locating: 'Locating…',
    retry: 'Try again',
    install: 'Install app',
    enableCompass: 'Enable compass',
    errors: {
      unsupported: 'Geolocation is not supported in this browser.',
      denied: 'Location access is needed to find the nearest Alko.',
      unavailable: 'Could not determine your location.',
      timeout: 'Location request timed out.',
      noStores: 'Could not load Alko store locations.',
    },
  },
};

const els = {
  stage: document.getElementById('stage'),
  viewLocating: document.getElementById('view-locating'),
  viewResult: document.getElementById('view-result'),
  viewError: document.getElementById('view-error'),
  locatingText: document.getElementById('locating-text'),
  compass: document.getElementById('compass'),
  compassMarker: document.getElementById('compass-marker'),
  compassMaskCutout: document.getElementById('compass-mask-cutout'),
  compassSweep: document.getElementById('compass-sweep'),
  compassButton: document.getElementById('compass-button'),
  distanceReadout: document.getElementById('distance-readout'),
  distanceValue: document.getElementById('distance-value'),
  distanceUnit: document.getElementById('distance-unit'),
  storeName: document.getElementById('store-name'),
  errorMessage: document.getElementById('error-message'),
  retryButton: document.getElementById('retry-button'),
  installButton: document.getElementById('install-button'),
  langFi: document.getElementById('lang-fi'),
  langEn: document.getElementById('lang-en'),
};

const state = {
  lang: detectInitialLanguage(),
  stores: [],
  storesPromise: null,
  lastCoords: null,
  lastErrorKey: null,
  watchId: null,
  deferredInstallPrompt: null,
  targetBearing: null,
  compassHeading: null,
  compassUpdatedAt: 0,
  walkingHeading: null,
  walkAnchor: null,
  hasAbsoluteOrientationEvent: false,
  compassListening: false,
  compassNeedsPermission: false,
  displayedArcAngle: 0,
  targetArcAngle: 0,
  behindSide: null,
  compassRafId: null,
};

function detectInitialLanguage() {
  try {
    const saved = localStorage.getItem(STORAGE_LANG_KEY);
    if (saved === 'fi' || saved === 'en') {
      return saved;
    }
  } catch {
    // Ignore storage errors in restricted contexts.
  }

  const langs = Array.isArray(navigator.languages) && navigator.languages.length > 0
    ? navigator.languages
    : [navigator.language || 'en'];

  for (const lang of langs) {
    const lower = String(lang).toLowerCase();
    if (lower.startsWith('fi')) {
      return 'fi';
    }
    if (lower.startsWith('en')) {
      return 'en';
    }
  }
  return 'en';
}

function setLanguage(lang, persist = true) {
  if (lang !== 'fi' && lang !== 'en') return;
  state.lang = lang;
  document.documentElement.lang = lang;
  document.title = COPY[lang].title;

  if (persist) {
    try {
      localStorage.setItem(STORAGE_LANG_KEY, lang);
    } catch {
      // Ignore storage errors.
    }
  }

  els.langFi.setAttribute('aria-pressed', String(lang === 'fi'));
  els.langEn.setAttribute('aria-pressed', String(lang === 'en'));
  els.locatingText.textContent = COPY[lang].locating;
  els.retryButton.textContent = COPY[lang].retry;
  els.installButton.textContent = COPY[lang].install;
  els.compassButton.textContent = COPY[lang].enableCompass;

  if (state.lastCoords && state.stores.length > 0) {
    renderResult(state.lastCoords.lat, state.lastCoords.lng);
  } else if (state.lastErrorKey) {
    els.errorMessage.textContent = COPY[lang].errors[state.lastErrorKey];
  }
}

function showView(viewName) {
  els.stage.dataset.state = viewName;
  els.viewLocating.hidden = viewName !== 'locating';
  els.viewResult.hidden = viewName !== 'result';
  els.viewError.hidden = viewName !== 'error';
  syncCompassPermissionButton();
}

function showError(errorKey) {
  state.lastErrorKey = errorKey;
  els.errorMessage.textContent = COPY[state.lang].errors[errorKey];
  showView('error');
}

function syncCompassPermissionButton() {
  const showPrompt =
    state.compassNeedsPermission &&
    state.compassHeading === null &&
    !els.viewResult.hidden;

  els.compassButton.hidden = !showPrompt;
  els.compass.dataset.needsPermission = String(showPrompt);
}

function getScreenOrientationAngle() {
  if (window.screen?.orientation && typeof window.screen.orientation.angle === 'number') {
    return window.screen.orientation.angle;
  }
  if (typeof window.orientation === 'number') {
    return window.orientation;
  }
  return 0;
}

function getActiveUserHeading() {
  if (
    state.compassHeading !== null &&
    Date.now() - state.compassUpdatedAt < COMPASS_FRESH_MS
  ) {
    return state.compassHeading;
  }
  if (state.walkingHeading !== null) {
    return state.walkingHeading;
  }
  if (state.compassHeading !== null) {
    return state.compassHeading;
  }
  return null;
}

function renderCompassAngle(angleDeg) {
  const clamped = Math.max(-90, Math.min(90, angleDeg));
  const rad = (clamped * Math.PI) / 180;
  const x = COMPASS_CX + COMPASS_RADIUS * Math.sin(rad);
  const y = COMPASS_CY - COMPASS_RADIUS * Math.cos(rad);
  const xStr = x.toFixed(2);
  const yStr = y.toFixed(2);

  els.compassMarker.setAttribute('transform', `translate(${xStr}, ${yStr})`);
  els.compassMaskCutout.setAttribute('cx', xStr);
  els.compassMaskCutout.setAttribute('cy', yStr);

  if (els.compass.dataset.headingState !== 'live' || Math.abs(clamped) < 2) {
    els.compassSweep.setAttribute('d', '');
  } else {
    const sweepFlag = clamped > 0 ? 1 : 0;
    const apexY = COMPASS_CY - COMPASS_RADIUS;
    els.compassSweep.setAttribute(
      'd',
      `M ${COMPASS_CX} ${apexY} A ${COMPASS_RADIUS} ${COMPASS_RADIUS} 0 0 ${sweepFlag} ${xStr} ${yStr}`
    );
  }
}

function stepCompassAnimation() {
  const delta = state.targetArcAngle - state.displayedArcAngle;
  if (Math.abs(delta) < 0.08) {
    state.displayedArcAngle = state.targetArcAngle;
    renderCompassAngle(state.displayedArcAngle);
    state.compassRafId = null;
    return;
  }

  state.displayedArcAngle += delta * 0.22;
  renderCompassAngle(state.displayedArcAngle);
  state.compassRafId = window.requestAnimationFrame(stepCompassAnimation);
}

function startCompassAnimation() {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reducedMotion) {
    if (state.compassRafId !== null) {
      window.cancelAnimationFrame(state.compassRafId);
      state.compassRafId = null;
    }
    state.displayedArcAngle = state.targetArcAngle;
    renderCompassAngle(state.displayedArcAngle);
    return;
  }

  if (state.compassRafId === null) {
    state.compassRafId = window.requestAnimationFrame(stepCompassAnimation);
  }
}

function updateCompassTarget() {
  const userHeading = getActiveUserHeading();
  if (state.targetBearing === null || userHeading === null) {
    els.compass.dataset.headingState = 'waiting';
    els.compass.dataset.aligned = 'false';
    els.compass.dataset.behind = 'false';
    els.compass.dataset.behindSide = '';
    state.behindSide = null;
    state.targetArcAngle = 0;
    startCompassAnimation();
    return;
  }

  const relativeBearing = calculateRelativeBearing(state.targetBearing, userHeading);
  const mapped = mapRelativeBearingToArc(relativeBearing, state.behindSide);
  state.behindSide = mapped.behindSide;
  state.targetArcAngle = mapped.arcAngle;

  els.compass.dataset.headingState = 'live';
  els.compass.dataset.aligned = String(mapped.isAligned);
  els.compass.dataset.behind = String(mapped.isBehind);
  els.compass.dataset.behindSide = mapped.behindSide || '';
  startCompassAnimation();
}

function handleDeviceOrientation(event) {
  if (event.type === 'deviceorientationabsolute') {
    state.hasAbsoluteOrientationEvent = true;
  } else if (state.hasAbsoluteOrientationEvent && typeof event.webkitCompassHeading !== 'number') {
    return;
  }

  const heading = extractCompassHeading(event, getScreenOrientationAngle());
  if (heading === null) {
    return;
  }

  if (state.compassHeading === null) {
    state.compassHeading = heading;
  } else {
    const delta = normalizeSignedAngle(heading - state.compassHeading);
    state.compassHeading = normalizeAngle360(state.compassHeading + delta * 0.25);
  }

  state.compassUpdatedAt = Date.now();

  if (state.compassNeedsPermission) {
    state.compassNeedsPermission = false;
    syncCompassPermissionButton();
  }

  updateCompassTarget();
}

function startCompassTracking() {
  if (state.compassListening) {
    return;
  }
  state.compassListening = true;
  window.addEventListener('deviceorientationabsolute', handleDeviceOrientation, true);
  window.addEventListener('deviceorientation', handleDeviceOrientation, true);
}

function stopCompassTracking() {
  if (!state.compassListening) {
    return;
  }
  state.compassListening = false;
  window.removeEventListener('deviceorientationabsolute', handleDeviceOrientation, true);
  window.removeEventListener('deviceorientation', handleDeviceOrientation, true);
}

async function requestCompassPermission() {
  if (
    typeof window.DeviceOrientationEvent === 'undefined' ||
    typeof window.DeviceOrientationEvent.requestPermission !== 'function'
  ) {
    startCompassTracking();
    return;
  }

  try {
    const result = await window.DeviceOrientationEvent.requestPermission();
    if (result === 'granted') {
      state.compassNeedsPermission = false;
      syncCompassPermissionButton();
      startCompassTracking();
    }
  } catch {
    // Permission denied or dismissed; GPS walking heading still works as fallback.
  }
}

function setupCompass() {
  renderCompassAngle(0);
  startCompassTracking();

  const hasPermissionApi =
    typeof window.DeviceOrientationEvent !== 'undefined' &&
    typeof window.DeviceOrientationEvent.requestPermission === 'function';
  const isTouchDevice =
    window.matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;

  if (hasPermissionApi && isTouchDevice) {
    els.compassButton.addEventListener('click', requestCompassPermission);
    els.compass.addEventListener('click', () => {
      if (state.compassNeedsPermission) {
        requestCompassPermission();
      }
    });

    // Give automatic orientation events (e.g. Android Chrome) a brief moment
    // before offering the one-tap iOS compass permission prompt.
    window.setTimeout(() => {
      if (state.compassHeading === null) {
        state.compassNeedsPermission = true;
        syncCompassPermissionButton();
      }
    }, 800);
  }
}

function updateWalkingHeadingFromCoords(coords) {
  const { latitude, longitude, heading, speed, accuracy } = coords;

  if (
    typeof heading === 'number' &&
    Number.isFinite(heading) &&
    heading >= 0 &&
    (speed == null || !Number.isFinite(speed) || speed >= WALK_HEADING_MIN_SPEED_MPS)
  ) {
    state.walkingHeading = normalizeAngle360(heading);
    state.walkAnchor = { lat: latitude, lng: longitude };
    return;
  }

  if (
    accuracy != null &&
    Number.isFinite(accuracy) &&
    accuracy > WALK_HEADING_MAX_ACCURACY_METERS
  ) {
    return;
  }

  if (!state.walkAnchor) {
    state.walkAnchor = { lat: latitude, lng: longitude };
    return;
  }

  const moved = calculateDistanceMeters(
    state.walkAnchor.lat,
    state.walkAnchor.lng,
    latitude,
    longitude
  );

  if (moved >= WALK_HEADING_MIN_DISPLACEMENT_METERS) {
    state.walkingHeading = calculateBearingDegrees(
      state.walkAnchor.lat,
      state.walkAnchor.lng,
      latitude,
      longitude
    );
    state.walkAnchor = { lat: latitude, lng: longitude };
  }
}

function renderResult(lat, lng) {
  const nearest = findNearestStore(lat, lng, state.stores);
  if (!nearest) {
    showError('noStores');
    return;
  }

  state.lastErrorKey = null;
  state.targetBearing = calculateBearingDegrees(
    lat,
    lng,
    nearest.store.lat,
    nearest.store.lng
  );
  const formatted = formatDistance(nearest.distanceMeters, state.lang);
  els.distanceReadout.dataset.size =
    formatted.value.length >= 8
      ? 'xl'
      : formatted.value.length >= 6
        ? 'lg'
        : 'normal';
  els.distanceValue.textContent = formatted.value;
  els.distanceUnit.textContent = formatted.unit;
  els.storeName.textContent = formatStoreName(nearest.store.name);
  showView('result');
  updateCompassTarget();
}

async function loadBundledStores() {
  const response = await fetch('./data/stores.json', { cache: 'default' });
  if (!response.ok) {
    throw new Error(`Bundled store load failed (${response.status})`);
  }
  const payload = await response.json();
  const stores = Array.isArray(payload) ? payload : payload?.stores;
  if (!Array.isArray(stores) || stores.length === 0) {
    throw new Error('Bundled stores dataset is empty');
  }
  return stores;
}

function readCachedOsmStores() {
  try {
    const raw = localStorage.getItem(STORAGE_OSM_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.timestamp === 'number' &&
      Date.now() - parsed.timestamp < OSM_CACHE_MAX_AGE_MS &&
      Array.isArray(parsed.stores) &&
      parsed.stores.length > 0
    ) {
      return parsed.stores;
    }
  } catch {
    // Ignore malformed cache.
  }
  return null;
}

async function loadOsmFallbackStores() {
  const cached = readCachedOsmStores();
  if (cached) {
    return cached;
  }

  const query = `[out:json][timeout:20];area["ISO3166-1"="FI"]->.fi;(node["shop"="alcohol"]["name"~"Alko",i](area.fi);way["shop"="alcohol"]["name"~"Alko",i](area.fi););out center tags;`;
  const response = await fetch('https://overpass-api.de/api/interpreter', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: `data=${encodeURIComponent(query)}`,
  });

  if (!response.ok) {
    throw new Error(`Overpass API failed (${response.status})`);
  }

  const data = await response.json();
  const elements = Array.isArray(data?.elements) ? data.elements : [];
  const stores = elements
    .map((el) => {
      const lat = typeof el.lat === 'number' ? el.lat : el.center?.lat;
      const lng = typeof el.lon === 'number' ? el.lon : el.center?.lon;
      const rawName = el.tags?.name || el.tags?.['addr:city'] || 'Alko';
      if (typeof lat !== 'number' || typeof lng !== 'number') {
        return null;
      }
      return {
        id: String(el.id),
        name: rawName,
        lat,
        lng,
      };
    })
    .filter(Boolean);

  if (stores.length === 0) {
    throw new Error('Overpass returned zero Alko stores');
  }

  try {
    localStorage.setItem(
      STORAGE_OSM_CACHE_KEY,
      JSON.stringify({ timestamp: Date.now(), stores })
    );
  } catch {
    // Ignore quota errors.
  }

  return stores;
}

async function ensureStoresLoaded() {
  if (state.stores.length > 0) {
    return state.stores;
  }

  if (!state.storesPromise) {
    state.storesPromise = loadBundledStores()
      .catch(() => loadOsmFallbackStores())
      .then((stores) => {
        state.stores = stores;
        return stores;
      })
      .finally(() => {
        state.storesPromise = null;
      });
  }

  return state.storesPromise;
}

function stopWatchingLocation() {
  if (state.watchId !== null && 'geolocation' in navigator) {
    navigator.geolocation.clearWatch(state.watchId);
    state.watchId = null;
  }
}

async function startTracking(highAccuracy = true) {
  stopWatchingLocation();

  if (!('geolocation' in navigator)) {
    showError('unsupported');
    return;
  }

  if (!state.lastCoords) {
    showView('locating');
  }

  const storesLoadPromise = ensureStoresLoaded().catch(() => null);

  state.watchId = navigator.geolocation.watchPosition(
    async (position) => {
      const { latitude, longitude } = position.coords;
      state.lastCoords = { lat: latitude, lng: longitude };
      updateWalkingHeadingFromCoords(position.coords);

      if (state.stores.length === 0) {
        await storesLoadPromise;
      }

      if (state.stores.length === 0) {
        showError('noStores');
        return;
      }

      renderResult(latitude, longitude);
    },
    (error) => {
      if (state.lastCoords && state.stores.length > 0) {
        // Keep last valid reading visible if a subsequent background tick fails.
        return;
      }

      if (
        highAccuracy &&
        (error.code === error.TIMEOUT || error.code === error.POSITION_UNAVAILABLE)
      ) {
        startTracking(false);
        return;
      }

      switch (error.code) {
        case error.PERMISSION_DENIED:
          showError('denied');
          break;
        case error.TIMEOUT:
          showError('timeout');
          break;
        default:
          showError('unavailable');
          break;
      }
    },
    {
      enableHighAccuracy: highAccuracy,
      maximumAge: highAccuracy ? 10000 : 60000,
      timeout: 15000,
    }
  );
}

function setupInstallPrompt() {
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;

  if (isStandalone) {
    return;
  }

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    state.deferredInstallPrompt = event;
    els.installButton.hidden = false;
  });

  window.addEventListener('appinstalled', () => {
    state.deferredInstallPrompt = null;
    els.installButton.hidden = true;
  });

  els.installButton.addEventListener('click', async () => {
    const promptEvent = state.deferredInstallPrompt;
    if (!promptEvent) return;

    promptEvent.prompt();
    try {
      await promptEvent.userChoice;
    } finally {
      state.deferredInstallPrompt = null;
      els.installButton.hidden = true;
    }
  });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) {
    return;
  }

  const hadController = Boolean(navigator.serviceWorker.controller);
  let refreshing = false;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || refreshing) {
      return;
    }
    refreshing = true;
    window.location.reload();
  });

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js', { scope: './', updateViaCache: 'none' })
      .then((registration) => {
        registration.update().catch(() => {});
      })
      .catch(() => {
        // Service worker registration may fail on insecure contexts; app still works.
      });
  });
}

function init() {
  setLanguage(state.lang, false);

  els.langFi.addEventListener('click', () => setLanguage('fi', true));
  els.langEn.addEventListener('click', () => setLanguage('en', true));
  els.retryButton.addEventListener('click', () => {
    state.lastCoords = null;
    state.lastErrorKey = null;
    startTracking();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopWatchingLocation();
      stopCompassTracking();
      if (state.compassRafId !== null) {
        window.cancelAnimationFrame(state.compassRafId);
        state.compassRafId = null;
      }
    } else {
      startCompassTracking();
      if (!state.lastErrorKey) {
        startTracking();
      }
    }
  });

  setupCompass();
  setupInstallPrompt();
  registerServiceWorker();
  startTracking();
}

init();
