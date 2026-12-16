import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOTAL_BUDGET_ROWS, UPDATE_BUDGET_ROWS, WriteBudget, isMaterialChange } from '../src/write-policy.ts';
import type { EarthquakeReport } from '../src/types.ts';

const base: EarthquakeReport = {
  id: 'A_1', source: 'A', time: '2026-12-16T00:00:00.000Z', timeMs: Date.parse('2026-12-16T00:00:00Z'),
  lat: 35.1, lng: 139.2, mag: 4.0, depth: 10, rawIntensity: null, place: 'Tokyo', collectedAt: 'x'
};

test('a reworded place, float noise and one-second time jitter are not worth a write', () => {
  assert.equal(isMaterialChange(base, { ...base, place: 'TOKYO REGION', collectedAt: 'y' }), false);
  assert.equal(isMaterialChange(base, { ...base, mag: 4.01, depth: 10.4, lat: 35.101, timeMs: base.timeMs + 1000 }), false);
});

test('a real revision is written', () => {
  assert.equal(isMaterialChange(base, { ...base, mag: 4.2 }), true);
  assert.equal(isMaterialChange(base, { ...base, mag: null }), true);
  assert.equal(isMaterialChange(base, { ...base, depth: 25 }), true);
  assert.equal(isMaterialChange(base, { ...base, lat: 35.3 }), true);
  assert.equal(isMaterialChange(base, { ...base, timeMs: base.timeMs + 60_000 }), true);
  assert.equal(isMaterialChange(base, { ...base, rawIntensity: 3 }), true);
});

test('the daily write budget stops updates first, then inserts, and resets at UTC midnight', () => {
  let now = Date.parse('2026-12-16T10:00:00Z');
  const budget = new WriteBudget(() => now);
  assert.equal(budget.allowsUpdate(), true);
  budget.add(UPDATE_BUDGET_ROWS);
  assert.equal(budget.allowsUpdate(), false);
  assert.equal(budget.allowsInsert(), true);
  budget.add(TOTAL_BUDGET_ROWS - UPDATE_BUDGET_ROWS);
  assert.equal(budget.allowsInsert(), false);
  now = Date.parse('2026-12-17T00:00:01Z');
  assert.equal(budget.allowsInsert(), true);
  assert.equal(budget.snapshot().rows, 0);
});
