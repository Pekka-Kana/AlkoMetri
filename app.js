import { findNearestStore, formatDistance, formatStoreName } from './geo.js';

const STORAGE_LANG_KEY = 'alkometri.lang';
const STORAGE_OSM_CACHE_KEY = 'alkometri.osm_stores_v1';
const OSM_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const COPY = {
  fi: {
    title: 'AlkoMetri — Matka lähimpään Alkoon',
    locating: 'Paikannetaan…',
    retry: 'Yritä uudelleen',
    install: 'Asenna sovellus',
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
}

function showError(errorKey) {
  state.lastErrorKey = errorKey;
  els.errorMessage.textContent = COPY[state.lang].errors[errorKey];
  showView('error');
}

function renderResult(lat, lng) {
  const nearest = findNearestStore(lat, lng, state.stores);
  if (!nearest) {
    showError('noStores');
    return;
  }

  state.lastErrorKey = null;
  const formatted = formatDistance(nearest.distanceMeters, state.lang);
  els.distanceValue.textContent = formatted.value;
  els.distanceUnit.textContent = formatted.unit;
  els.storeName.textContent = formatStoreName(nearest.store.name);
  showView('result');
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
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {
        // Service worker registration may fail on insecure contexts; app still works.
      });
    });
  }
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
    } else if (!state.lastErrorKey) {
      startTracking();
    }
  });

  setupInstallPrompt();
  registerServiceWorker();
  startTracking();
}

init();
