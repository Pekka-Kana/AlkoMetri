import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  calculateDistanceMeters,
  findNearestStore,
  formatDistance,
  formatStoreName,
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

test('formatDistance formats meters and kilometers per locale', () => {
  assert.deepEqual(formatDistance(0, 'en'), { value: '0', unit: 'm' });
  assert.deepEqual(formatDistance(342.6, 'fi'), { value: '343', unit: 'm' });
  assert.deepEqual(formatDistance(1450, 'en'), { value: '1.5', unit: 'km' });
  assert.deepEqual(formatDistance(1450, 'fi'), { value: '1,5', unit: 'km' });
  assert.deepEqual(formatDistance(142600, 'en'), { value: '143', unit: 'km' });
});

test('formatStoreName ensures a single Alko prefix', () => {
  assert.equal(formatStoreName('Helsinki keskusta Arkadia'), 'Alko Helsinki keskusta Arkadia');
  assert.equal(formatStoreName('Alko Turku Keskusta'), 'Alko Turku Keskusta');
  assert.equal(formatStoreName(''), 'Alko');
});
