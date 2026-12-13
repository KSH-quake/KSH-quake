import { test } from 'node:test';
import assert from 'node:assert/strict';
import { limitEventsAcrossSources, limitReportsPerSource, mergeReportsLikeBrowser } from '../src/sources.ts';
import type { EarthquakeReport } from '../src/types.ts';

const MIN = 60_000;
const base = Date.now() - 60 * MIN;

const report = (over: Partial<EarthquakeReport> & Pick<EarthquakeReport, 'id' | 'source'>): EarthquakeReport => ({
  time: new Date(base).toISOString(),
  timeMs: base,
  lat: 35,
  lng: 135,
  mag: 5,
  depth: 10,
  rawIntensity: null,
  place: 'Test place',
  collectedAt: new Date().toISOString(),
  ...over
});

test('reports within 3 minutes and 1.5 degrees merge into one event', () => {
  const events = mergeReportsLikeBrowser([
    report({ id: 'a', source: 'USGS' }),
    report({ id: 'b', source: 'EMSC', timeMs: base + 2 * MIN, lat: 35.5, lng: 135.5 })
  ]);
  assert.equal(events.length, 1);
  assert.deepEqual([...events[0].sources].sort(), ['EMSC', 'USGS']);
});

test('reports outside the time or distance window stay separate', () => {
  const events = mergeReportsLikeBrowser([
    report({ id: 'a', source: 'USGS' }),
    report({ id: 'b', source: 'EMSC', timeMs: base + 4 * MIN }),
    report({ id: 'c', source: 'GFZ', lat: 37 })
  ]);
  assert.equal(events.length, 3);
});

test('the same agency is only added once to a merged event', () => {
  const events = mergeReportsLikeBrowser([
    report({ id: 'a', source: 'USGS' }),
    report({ id: 'b', source: 'USGS', timeMs: base + MIN })
  ]);
  assert.equal(events.length, 1);
  assert.equal(events[0].reports.length, 1);
});

test('the same report id keeps later regional intensity updates', () => {
  const initial = report({
    id: 'jma-1', source: 'JMA', regionalIntensity: [{ addr: '東京', scale: 30 }]
  });
  const updated = report({
    id: 'jma-1', source: 'JMA', regionalIntensity: [{ addr: '東京', scale: 50 }]
  });
  const events = mergeReportsLikeBrowser([initial, updated]);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].reports[0].regionalIntensity, [{ addr: '東京', scale: 50 }]);
});

test('reports without a place or with a bad time are dropped', () => {
  const events = mergeReportsLikeBrowser([
    report({ id: 'a', source: 'USGS', place: '  ' }),
    report({ id: 'b', source: 'EMSC', timeMs: Number.NaN })
  ]);
  assert.equal(events.length, 0);
});

test('events are sorted newest first', () => {
  const events = mergeReportsLikeBrowser([
    report({ id: 'old', source: 'USGS' }),
    report({ id: 'new', source: 'EMSC', timeMs: base + 30 * MIN, lat: 10 })
  ]);
  assert.deepEqual(events.map(event => event.id), ['new', 'old']);
});

test('limitReportsPerSource keeps at most 100 reports per agency', () => {
  const many = Array.from({ length: 150 }, (_, index) =>
    report({ id: `u${index}`, source: 'USGS', timeMs: base + index * MIN }));
  const limited = limitReportsPerSource([...many, report({ id: 'e1', source: 'EMSC' })]);
  assert.equal(limited.filter(item => item.source === 'USGS').length, 100);
  assert.equal(limited.filter(item => item.source === 'EMSC').length, 1);
});

test('limitEventsAcrossSources respects the limit and stays newest first', () => {
  const reports = Array.from({ length: 40 }, (_, index) =>
    report({ id: `r${index}`, source: index % 2 ? 'USGS' : 'EMSC', timeMs: base - index * 10 * MIN, lat: index * 3 }));
  const limited = limitEventsAcrossSources(mergeReportsLikeBrowser(reports), 10);
  assert.equal(limited.length, 10);
  for (let i = 1; i < limited.length; i++) assert.ok(limited[i - 1].timeMs >= limited[i].timeMs);
});
