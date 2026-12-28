#!/usr/bin/env node

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  extractStoreScheduleFromAlko,
  parseOsmOpeningHours,
} from '../hours.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STORES_PATH = path.resolve(__dirname, '../data/stores.json');
const MIN_EXPECTED_STORES = 250;

const FINLAND_BOUNDS = {
  minLat: 59.0,
  maxLat: 71.0,
  minLng: 19.0,
  maxLng: 32.5,
};

function roundCoord(value) {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function isValidFinlandStore(store) {
  return (
    store &&
    typeof store.name === 'string' &&
    store.name.trim().length > 0 &&
    typeof store.lat === 'number' &&
    typeof store.lng === 'number' &&
    Number.isFinite(store.lat) &&
    Number.isFinite(store.lng) &&
    store.lat >= FINLAND_BOUNDS.minLat &&
    store.lat <= FINLAND_BOUNDS.maxLat &&
    store.lng >= FINLAND_BOUNDS.minLng &&
    store.lng <= FINLAND_BOUNDS.maxLng
  );
}

async function fetchFromAlkoApi() {
  const pageSize = 500;
  let skip = 0;
  const rawItems = [];

  while (true) {
    const url = `https://www.alko.fi/api/stores?limit=${pageSize}&skip=${skip}`;
    const response = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0',
        Accept: 'application/json',
      },
    });

    if (!response.ok) {
      throw new Error(`Alko API responded with HTTP ${response.status}`);
    }

    const payload = await response.json();
    const batch = Array.isArray(payload?.data) ? payload.data : [];
    rawItems.push(...batch);

    const total = Number(payload?.totalAmount || 0);
    if (batch.length < pageSize || (total > 0 && rawItems.length >= total)) {
      break;
    }
    skip += pageSize;
  }

  return rawItems
    .filter((item) => !item.outletType || String(item.outletType) === '1')
    .map((item) => {
      const schedule = extractStoreScheduleFromAlko(item);
      const store = {
        id: String(item.id),
        name: String(item.name || '').trim(),
        lat: roundCoord(Number(item.latitude)),
        lng: roundCoord(Number(item.longitude)),
      };
      if (schedule) {
        store.hours = schedule.hours;
        if (schedule.exceptions) {
          store.exceptions = schedule.exceptions;
        }
      }
      return store;
    })
    .filter(isValidFinlandStore)
    .sort((a, b) => a.id.localeCompare(b.id));
}

async function fetchFromOverpassApi() {
  const query =
    '[out:json][timeout:30];area["ISO3166-1"="FI"]->.fi;(node["shop"="alcohol"]["name"~"Alko",i](area.fi);way["shop"="alcohol"]["name"~"Alko",i](area.fi););out center tags;';
  const response = await fetch('https://overpass-api.de/api/interpreter', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: `data=${encodeURIComponent(query)}`,
  });

  if (!response.ok) {
    throw new Error(`Overpass API responded with HTTP ${response.status}`);
  }

  const payload = await response.json();
  const elements = Array.isArray(payload?.elements) ? payload.elements : [];

  return elements
    .map((el) => {
      const lat = typeof el.lat === 'number' ? el.lat : el.center?.lat;
      const lng = typeof el.lon === 'number' ? el.lon : el.center?.lon;
      const rawName = String(el.tags?.name || '').trim();
      const name = rawName.replace(/^Alko\s+/i, '') || el.tags?.['addr:city'] || 'Alko';
      const hours = parseOsmOpeningHours(el.tags?.opening_hours);
      const store = {
        id: `osm-${el.id}`,
        name,
        lat: roundCoord(Number(lat)),
        lng: roundCoord(Number(lng)),
      };
      if (hours) {
        store.hours = hours;
      }
      return store;
    })
    .filter(isValidFinlandStore)
    .sort((a, b) => a.id.localeCompare(b.id));
}

async function readExistingStores() {
  try {
    const raw = await readFile(STORES_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.stores) ? parsed.stores : [];
  } catch {
    return [];
  }
}

async function main() {
  const sourceArg = process.argv.find((arg) => arg.startsWith('--source='));
  const source = sourceArg ? sourceArg.split('=')[1] : 'alko';

  let stores;
  if (source === 'osm') {
    stores = await fetchFromOverpassApi();
  } else {
    try {
      stores = await fetchFromAlkoApi();
    } catch (error) {
      console.warn(`Alko API failed (${error.message}), falling back to OpenStreetMap Overpass API…`);
      stores = await fetchFromOverpassApi();
    }
  }

  if (stores.length < MIN_EXPECTED_STORES) {
    throw new Error(
      `Refusing to overwrite stores.json: received only ${stores.length} valid stores (minimum ${MIN_EXPECTED_STORES}).`
    );
  }

  const existing = await readExistingStores();
  if (JSON.stringify(existing) === JSON.stringify(stores)) {
    console.log(`No store changes detected (${stores.length} stores).`);
    return;
  }

  const output = {
    updatedAt: new Date().toISOString(),
    count: stores.length,
    stores,
  };

  await writeFile(STORES_PATH, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
  console.log(`Updated data/stores.json with ${stores.length} Alko stores.`);
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
