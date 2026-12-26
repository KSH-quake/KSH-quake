import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNotification, distanceKm, matchesPrefs, sanitizePrefs } from '../src/push-hub.ts';

const event: any = { eventKey: 'eq_JMA_1', sources: ['JMA'], mag: 3.1, lat: 34.2, lng: 131.5, place: '야마구치현 중부', timeMs: Date.UTC(2026, 11, 26, 0, 32), depth: 10, reports: [] };

test('prefs are sanitized to known agencies and a sane magnitude', () => {
  assert.deepEqual(sanitizePrefs({ sources: ['JMA', 'EVIL'], minMag: '3' }), { sources: ['JMA'], minMag: 3, lat: null, lng: null, radiusKm: 0 });
  assert.deepEqual(sanitizePrefs(null), { sources: ['KMA', 'JMA', 'CWA'], minMag: 0, lat: null, lng: null, radiusKm: 0 });
  assert.equal(sanitizePrefs({ minMag: 99 }).minMag, 9);
  assert.deepEqual(sanitizePrefs({ sources: [] }).sources, ['KMA', 'JMA', 'CWA']);
});

test('an earthquake is sent only to subscribers who chose its agency and magnitude', () => {
  assert.equal(matchesPrefs(event, { sources: ['JMA'], minMag: 3, lat: null, lng: null, radiusKm: 0 }), true);
  assert.equal(matchesPrefs(event, { sources: ['KMA'], minMag: 0, lat: null, lng: null, radiusKm: 0 }), false);
  assert.equal(matchesPrefs(event, { sources: ['JMA'], minMag: 3.2, lat: null, lng: null, radiusKm: 0 }), false);
  assert.equal(matchesPrefs({ ...event, mag: null }, { sources: ['JMA'], minMag: 0, lat: null, lng: null, radiusKm: 0 }), true);
  assert.equal(matchesPrefs({ ...event, mag: null }, { sources: ['JMA'], minMag: 2, lat: null, lng: null, radiusKm: 0 }), false);
});

test('notification text names magnitude, place, time (KST) and agency and links to the quake', () => {
  const n = buildNotification(event);
  assert.equal(n.title, '지진 M3.1 · 야마구치현 중부');
  assert.ok(n.body.includes('일본 기상청'));
  assert.ok(n.body.includes('깊이 10km'));
  assert.equal(n.url, './#eq=eq_JMA_1');
  assert.equal(n.tag, 'eq_JMA_1');
});

test('location filter keeps only earthquakes within the chosen radius of the registered place', () => {
  const base = { sources: ['JMA'], minMag: 0 };
  const hiroshima = { ...base, lat: 34.4, lng: 132.5, radiusKm: 200 };
  const seoul = { ...base, lat: 37.6, lng: 127.0, radiusKm: 200 };
  assert.equal(matchesPrefs(event, hiroshima), true);   // 야마구치 ↔ 히로시마 약 90km
  assert.equal(matchesPrefs(event, seoul), false);      // 서울에서는 800km 이상
  assert.equal(matchesPrefs(event, { ...seoul, radiusKm: 0 }), true); // 반경 0 = 제한 없음
  assert.ok(Math.abs(distanceKm(37.57, 126.98, 35.18, 129.08) - 325) < 10);
});

test('location prefs are rounded to 0.1 degree and dropped when invalid', () => {
  assert.deepEqual(sanitizePrefs({ lat: 37.5665, lng: 126.978, radiusKm: 300 }), { sources: ['KMA', 'JMA', 'CWA'], minMag: 0, lat: 37.6, lng: 127, radiusKm: 300 });
  assert.equal(sanitizePrefs({ lat: 99, lng: 0, radiusKm: 300 }).lat, null);
  assert.equal(sanitizePrefs({ lat: 10, lng: 10, radiusKm: 123 }).radiusKm, 0);
  assert.equal(sanitizePrefs({ lat: null, lng: null, radiusKm: 300 }).radiusKm, 0);
});
