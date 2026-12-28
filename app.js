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
} from './geo.js';
import {
  formatCountdown,
  getStoreOpeningStatus,
  parseOsmOpeningHours,
} from './hours.js';

const STORAGE_LANG_KEY = 'alkometri.lang';
const STORAGE_OSM_CACHE_KEY = 'alkometri.osm_stores_v2';
const OSM_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const COMPASS_CX = 170;
const COMPASS_CY = 162;
const COMPASS_RX = 127;
const COMPASS_RY = 111.5;
const COMPASS_TICK_RX = 115.5;
const COMPASS_TICK_RY = 101;
const COMPASS_TICK_POOL_SIZE = 37;
const COMPASS_FRESH_MS = 5000;
const COMPASS_DEADBAND_DEG = 2.2;
const COMPASS_MAX_STEP_DEG = 16;
const WALK_HEADING_MIN_SPEED_MPS = 0.4;
const WALK_HEADING_MAX_ACCURACY_METERS = 35;

const COPY = {
  fi: {
    title: 'AlkoMetri — Matka lähimpään Alkoon',
    locating: 'Paikannetaan…',
    retry: 'Yritä uudelleen',
    install: 'Asenna sovellus',
    enableCompass: 'Ota kompassi käyttöön',
    openUntil: 'Auki vielä',
    closedUntil: 'Kiinni · avautuu',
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
    openUntil: 'Closes in',
    closedUntil: 'Closed · opens in',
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
  compassTicks: document.getElementById('compass-ticks'),
  compassGlass: document.getElementById('compass-glass'),
  compassPinShadow: document.getElementById('compass-pin-shadow'),
  compassMarker: document.getElementById('compass-marker'),
  compassMaskCutout: document.getElementById('compass-mask-cutout'),
  compassSweep: document.getElementById('compass-sweep'),
  compassButton: document.getElementById('compass-button'),
  distanceReadout: document.getElementById('distance-readout'),
  distanceValue: document.getElementById('distance-value'),
  distanceUnit: document.getElementById('distance-unit'),
  hoursTimer: document.getElementById('hours-timer'),
  hoursLabel: document.getElementById('hours-label'),
  hoursCountdown: document.getElementById('hours-countdown'),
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
  nearestStore: null,
  hoursTimerId: null,
  lastCoords: null,
  lastErrorKey: null,
  watchId: null,
  deferredInstallPrompt: null,
  targetBearing: null,
  isArrived: false,
  compassHeading: null,
  compassUpdatedAt: 0,
  compassJitterDeg: 0,
  walkingHeading: null,
  walkAnchor: null,
  hasAbsoluteOrientationEvent: false,
  compassListening: false,
  compassNeedsPermission: false,
  displayedHeading: 0,
  targetHeading: null,
  displayedArcAngle: 0,
  targetArcAngle: 0,
  isBehind: false,
  behindSide: null,
  compassRafId: null,
  tickElements: [],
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
    renderResult(state.lastCoords.lat, state.lastCoords.lng, state.lastCoords.accuracy);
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
  stopHoursTimer();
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

function initMaritimeTickPool() {
  const svgNs = 'http://www.w3.org/2000/svg';
  const fragment = document.createDocumentFragment();
  state.tickElements = [];

  for (let i = 0; i < COMPASS_TICK_POOL_SIZE; i += 1) {
    const line = document.createElementNS(svgNs, 'line');
    line.setAttribute('class', 'compass-tick');
    line.setAttribute('opacity', '0');
    state.tickElements.push(line);
    fragment.appendChild(line);
  }

  els.compassTicks.replaceChildren(fragment);
}

function renderMaritimeTicks(headingDeg, pinAngleDeg, isLive) {
  const ticks = computeMaritimeTicks(headingDeg, 5, 88);

  for (let i = 0; i < state.tickElements.length; i += 1) {
    const line = state.tickElements[i];
    const tick = ticks[i];
    if (!tick) {
      line.setAttribute('opacity', '0');
      continue;
    }

    const rad = (tick.relativeAngle * Math.PI) / 180;
    const sinA = Math.sin(rad);
    const cosA = Math.cos(rad);

    const len =
      tick.tier === 'major' ? 11.5 : tick.tier === 'medium' ? 7.5 : 4.2;
    const x1 = COMPASS_CX + COMPASS_TICK_RX * sinA;
    const y1 = COMPASS_CY - COMPASS_TICK_RY * cosA;
    const x2 = COMPASS_CX + (COMPASS_TICK_RX - len) * sinA;
    const y2 = COMPASS_CY - (COMPASS_TICK_RY - len * (COMPASS_TICK_RY / COMPASS_TICK_RX)) * cosA;

    const baseOpacity =
      tick.tier === 'major' ? 0.68 : tick.tier === 'medium' ? 0.44 : 0.24;
    let opacity = Math.pow(tick.depth, 0.72) * baseOpacity;

    // Soften ticks directly beneath the floating pin for crisp visual breathing room.
    if (isLive && Math.abs(tick.relativeAngle - pinAngleDeg) < 9) {
      opacity *= 0.35;
    }

    line.setAttribute('class', `compass-tick compass-tick--${tick.tier}`);
    line.setAttribute('x1', x1.toFixed(2));
    line.setAttribute('y1', y1.toFixed(2));
    line.setAttribute('x2', x2.toFixed(2));
    line.setAttribute('y2', y2.toFixed(2));
    line.setAttribute('opacity', opacity.toFixed(3));
  }
}

function renderCompassFrame(angleDeg, headingDeg) {
  const isLive = els.compass.dataset.headingState === 'live';
  const clamped = Math.max(-90, Math.min(90, angleDeg));
  const proj = projectCompassArcPoint(clamped, {
    cx: COMPASS_CX,
    cy: COMPASS_CY,
    rx: COMPASS_RX,
    ry: COMPASS_RY,
    isBehind: isLive && state.isBehind,
  });

  const xStr = proj.x.toFixed(2);
  const yStr = proj.y.toFixed(2);

  els.compassMarker.setAttribute(
    'transform',
    `translate(${xStr}, ${yStr}) scale(${proj.scaleX.toFixed(3)}, ${proj.scaleY.toFixed(3)})`
  );
  els.compassMaskCutout.setAttribute('cx', xStr);
  els.compassMaskCutout.setAttribute('cy', yStr);
  els.compassMaskCutout.setAttribute('r', (24 * proj.scaleY).toFixed(2));

  els.compassPinShadow.setAttribute('cx', (proj.x + proj.shadowDx).toFixed(2));
  els.compassPinShadow.setAttribute(
    'cy',
    (proj.y + proj.shadowDy + 10 * proj.scaleY).toFixed(2)
  );
  els.compassPinShadow.setAttribute('rx', (14.5 * proj.scaleX).toFixed(2));
  els.compassPinShadow.setAttribute('ry', (5.4 * proj.scaleY).toFixed(2));

  if (!isLive || Math.abs(clamped) < 2) {
    els.compassSweep.setAttribute('d', '');
  } else {
    const sweepFlag = clamped > 0 ? 1 : 0;
    const apexY = (COMPASS_CY - COMPASS_RY).toFixed(2);
    els.compassSweep.setAttribute(
      'd',
      `M ${COMPASS_CX} ${apexY} A ${COMPASS_RX} ${COMPASS_RY} 0 0 ${sweepFlag} ${xStr} ${yStr}`
    );
  }

  renderMaritimeTicks(headingDeg, clamped, isLive);
}

function stepCompassAnimation() {
  const arcDelta = state.targetArcAngle - state.displayedArcAngle;
  const headingTarget = state.targetHeading === null ? 0 : state.targetHeading;
  const headingDelta = normalizeSignedAngle(headingTarget - state.displayedHeading);

  const arcDone = Math.abs(arcDelta) < 0.08;
  const headingDone = Math.abs(headingDelta) < 0.08;

  if (arcDone && headingDone) {
    state.displayedArcAngle = state.targetArcAngle;
    state.displayedHeading = headingTarget;
    renderCompassFrame(state.displayedArcAngle, state.displayedHeading);
    state.compassRafId = null;
    return;
  }

  state.displayedArcAngle = arcDone
    ? state.targetArcAngle
    : state.displayedArcAngle + arcDelta * 0.22;
  state.displayedHeading = headingDone
    ? headingTarget
    : normalizeAngle360(state.displayedHeading + headingDelta * 0.22);

  renderCompassFrame(state.displayedArcAngle, state.displayedHeading);
  state.compassRafId = window.requestAnimationFrame(stepCompassAnimation);
}

function startCompassAnimation() {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const headingTarget = state.targetHeading === null ? 0 : state.targetHeading;

  if (reducedMotion) {
    if (state.compassRafId !== null) {
      window.cancelAnimationFrame(state.compassRafId);
      state.compassRafId = null;
    }
    state.displayedArcAngle = state.targetArcAngle;
    state.displayedHeading = headingTarget;
    renderCompassFrame(state.displayedArcAngle, state.displayedHeading);
    return;
  }

  if (state.compassRafId === null) {
    state.compassRafId = window.requestAnimationFrame(stepCompassAnimation);
  }
}

function updateCompassTarget() {
  if (state.isArrived) {
    els.compass.dataset.headingState = 'arrived';
    els.compass.dataset.aligned = 'true';
    els.compass.dataset.behind = 'false';
    els.compass.dataset.behindSide = '';
    state.isBehind = false;
    state.behindSide = null;
    state.targetArcAngle = 0;
    state.targetHeading = state.displayedHeading;
    startCompassAnimation();
    return;
  }

  const userHeading = getActiveUserHeading();
  if (state.targetBearing === null || userHeading === null) {
    els.compass.dataset.headingState = 'waiting';
    els.compass.dataset.aligned = 'false';
    els.compass.dataset.behind = 'false';
    els.compass.dataset.behindSide = '';
    state.isBehind = false;
    state.behindSide = null;
    state.targetArcAngle = 0;
    state.targetHeading = null;
    startCompassAnimation();
    return;
  }

  const wasWaiting = els.compass.dataset.headingState !== 'live';
  const relativeBearing = calculateRelativeBearing(state.targetBearing, userHeading);
  const mapped = mapRelativeBearingToArc(relativeBearing, state.behindSide);
  state.isBehind = mapped.isBehind;
  state.behindSide = mapped.behindSide;
  state.targetArcAngle = mapped.arcAngle;
  state.targetHeading = userHeading;

  if (wasWaiting) {
    state.displayedHeading = userHeading;
  }

  els.compass.dataset.headingState = 'live';
  els.compass.dataset.aligned = String(mapped.isAligned);
  els.compass.dataset.behind = String(mapped.isBehind);
  els.compass.dataset.behindSide = mapped.behindSide || '';
  startCompassAnimation();
}

function updateGlassParallax(beta, gamma) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return;
  }
  const safeBeta = typeof beta === 'number' && Number.isFinite(beta) ? beta : 35;
  const safeGamma = typeof gamma === 'number' && Number.isFinite(gamma) ? gamma : 0;
  const tx = Math.max(-4.5, Math.min(4.5, safeGamma * 0.14));
  const ty = Math.max(-3.5, Math.min(3.5, (safeBeta - 35) * 0.09));
  els.compassGlass.setAttribute('transform', `translate(${tx.toFixed(2)}, ${ty.toFixed(2)})`);
}

function handleDeviceOrientation(event) {
  if (event.type === 'deviceorientationabsolute') {
    state.hasAbsoluteOrientationEvent = true;
  } else if (state.hasAbsoluteOrientationEvent && typeof event.webkitCompassHeading !== 'number') {
    return;
  }

  const confidence = getCompassConfidence(event);
  if (confidence <= 0) {
    return;
  }

  const heading = extractCompassHeading(event, getScreenOrientationAngle());
  if (heading === null) {
    return;
  }

  if (state.compassHeading === null) {
    state.compassHeading = heading;
    state.compassJitterDeg = 0;
  } else {
    const delta = normalizeSignedAngle(heading - state.compassHeading);
    state.compassJitterDeg = state.compassJitterDeg * 0.8 + Math.abs(delta) * 0.2;
    const jitterScale = state.compassJitterDeg > 25 ? 0.35 : 1;
    state.compassHeading = smoothCircularAngle(
      state.compassHeading,
      heading,
      confidence * jitterScale,
      {
        deadbandDeg: COMPASS_DEADBAND_DEG,
        maxStepDeg: COMPASS_MAX_STEP_DEG,
      }
    );
  }

  state.compassUpdatedAt = Date.now();
  updateGlassParallax(event.beta, event.gamma);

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
  initMaritimeTickPool();
  renderCompassFrame(0, 0);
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
    accuracy != null &&
    Number.isFinite(accuracy) &&
    accuracy > WALK_HEADING_MAX_ACCURACY_METERS
  ) {
    return;
  }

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

  if (moved >= getWalkingDisplacementThreshold(accuracy)) {
    state.walkingHeading = calculateBearingDegrees(
      state.walkAnchor.lat,
      state.walkAnchor.lng,
      latitude,
      longitude
    );
    state.walkAnchor = { lat: latitude, lng: longitude };
  }
}

function stopHoursTimer() {
  if (state.hoursTimerId !== null) {
    window.clearTimeout(state.hoursTimerId);
    state.hoursTimerId = null;
  }
}

function renderHoursTimer() {
  if (!state.nearestStore) {
    els.hoursTimer.hidden = true;
    return false;
  }

  const nowMs = Date.now();
  const status = getStoreOpeningStatus(state.nearestStore, nowMs);
  if (!status) {
    els.hoursTimer.hidden = true;
    return false;
  }

  els.hoursTimer.hidden = false;
  els.hoursTimer.dataset.status = status.isOpen ? 'open' : 'closed';
  els.hoursTimer.dataset.closingSoon = String(Boolean(status.isClosingSoon));
  els.hoursLabel.textContent = status.isOpen
    ? COPY[state.lang].openUntil
    : COPY[state.lang].closedUntil;
  els.hoursCountdown.textContent = formatCountdown(status.remainingMs, state.lang);
  return true;
}

function startHoursTimer() {
  stopHoursTimer();
  if (!renderHoursTimer() || document.hidden) {
    return;
  }

  const scheduleNextTick = () => {
    const delay = 1000 - (Date.now() % 1000) + 15;
    state.hoursTimerId = window.setTimeout(() => {
      state.hoursTimerId = null;
      if (document.hidden || els.viewResult.hidden) {
        return;
      }
      if (renderHoursTimer()) {
        scheduleNextTick();
      }
    }, delay);
  };

  scheduleNextTick();
}

function renderResult(lat, lng, accuracy = null) {
  const nearest = findNearestStore(lat, lng, state.stores);
  if (!nearest) {
    showError('noStores');
    return;
  }

  const switchedStore = state.nearestStore?.id !== nearest.store.id;
  state.lastErrorKey = null;
  state.nearestStore = nearest.store;

  const rawBearing = calculateBearingDegrees(
    lat,
    lng,
    nearest.store.lat,
    nearest.store.lng
  );
  if (switchedStore || state.targetBearing === null) {
    state.targetBearing = rawBearing;
  } else {
    const bearingAlpha = computeBearingSmoothingAlpha(
      nearest.distanceMeters,
      accuracy
    );
    state.targetBearing = smoothCircularAngle(
      state.targetBearing,
      rawBearing,
      bearingAlpha
    );
  }

  state.isArrived = isWithinArrivalZone(
    nearest.distanceMeters,
    accuracy,
    switchedStore ? false : state.isArrived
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
  startHoursTimer();
  updateCompassTarget();
}

async function loadBundledStores() {
  const fetchStores = async (url, cache) => {
    const response = await fetch(url, { cache });
    if (!response.ok) {
      throw new Error(`Bundled store load failed (${response.status})`);
    }
    const payload = await response.json();
    const stores = Array.isArray(payload) ? payload : payload?.stores;
    if (!Array.isArray(stores) || stores.length === 0) {
      throw new Error('Bundled stores dataset is empty');
    }
    return stores;
  };

  const stores = await fetchStores('./data/stores.json', 'no-cache');
  if (!stores.some((store) => Array.isArray(store?.hours))) {
    try {
      const freshStores = await fetchStores('./data/stores.json?v=hours', 'reload');
      if (freshStores.some((store) => Array.isArray(store?.hours))) {
        return freshStores;
      }
    } catch {
      // Offline with an older cache: keep the distance display working.
    }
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
      const hours = parseOsmOpeningHours(el.tags?.opening_hours);
      const store = {
        id: String(el.id),
        name: rawName,
        lat,
        lng,
      };
      if (hours) {
        store.hours = hours;
      }
      return store;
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
      const { latitude, longitude, accuracy } = position.coords;
      state.lastCoords = { lat: latitude, lng: longitude, accuracy };
      updateWalkingHeadingFromCoords(position.coords);

      if (state.stores.length === 0) {
        await storesLoadPromise;
      }

      if (state.stores.length === 0) {
        showError('noStores');
        return;
      }

      renderResult(latitude, longitude, accuracy);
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
    state.isArrived = false;
    state.targetBearing = null;
    state.walkAnchor = null;
    startTracking();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopWatchingLocation();
      stopCompassTracking();
      stopHoursTimer();
      if (state.compassRafId !== null) {
        window.cancelAnimationFrame(state.compassRafId);
        state.compassRafId = null;
      }
    } else {
      startCompassTracking();
      if (state.nearestStore && !els.viewResult.hidden) {
        startHoursTimer();
      }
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
