import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRegionalIntensity, parseCencReports, parseCwaReports } from '../src/sources.ts';

test('CWA reports retain the official maximum intensity and epoch timestamp', () => {
  const reports = parseCwaReports([{
    id: '115000-2026-1211-065948',
    lat: 23.47,
    lon: 121.3,
    depth: 11.8,
    loc: '花蓮縣卓溪鄉',
    mag: 3.8,
    time: 1_796_943_588_000,
    int: 2
  }]);

  assert.equal(reports.length, 1);
  assert.deepEqual(reports[0], {
    id: 'CWA_115000-2026-1211-065948', source: 'CWA',
    time: '2026-12-10T22:59:48.000Z', timeMs: 1_796_943_588_000,
    lat: 23.47, lng: 121.3, mag: 3.8, depth: 11.8, rawIntensity: 2,
    place: '花蓮縣卓溪鄉', collectedAt: reports[0].collectedAt
  });
});

test('CENC report times are interpreted as China Standard Time', () => {
  const reports = parseCencReports({
    No1: {
      EventID: 'AU.20261213051411.1', time: '2026-12-13 05:14:11',
      location: '山东淄博市高青县', magnitude: '3.0', depth: '10',
      latitude: '37.17', longitude: '117.90', intensity: '5'
    },
    md5: 'checksum-only, not an earthquake'
  });

  assert.equal(reports.length, 1);
  assert.equal(reports[0].id, 'CENC_AU.20261213051411.1');
  assert.equal(reports[0].time, '2026-12-12T21:14:11.000Z');
  assert.equal(reports[0].timeMs, Date.parse('2026-12-12T21:14:11Z'));
  assert.deepEqual([reports[0].lat, reports[0].lng, reports[0].mag, reports[0].depth, reports[0].rawIntensity], [37.17, 117.9, 3, 10, '5']);
});

test('JMA, CWA and CENC preserve only published regional intensity arrays', () => {
  assert.deepEqual(normalizeRegionalIntensity({
    points: [{ addr: '熊本県熊本市', pref: '熊本県', scale: 40 }]
  }), [{ addr: '熊本県熊本市', pref: '熊本県', scale: 40 }]);
  assert.equal(normalizeRegionalIntensity({ regions: 'no regional array' }), undefined);
  assert.deepEqual(normalizeRegionalIntensity({
    areas: [{ name: '花蓮縣', intensity: 4 }]
  }), [{ name: '花蓮縣', intensity: 4 }]);
});
