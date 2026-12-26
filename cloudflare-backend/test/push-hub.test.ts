import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNotification, matchesPrefs, sanitizePrefs } from '../src/push-hub.ts';

const event: any = { eventKey: 'eq_JMA_1', sources: ['JMA'], mag: 3.1, place: '야마구치현 중부', timeMs: Date.UTC(2026, 11, 26, 0, 32), depth: 10, reports: [] };

test('prefs are sanitized to known agencies and a sane magnitude', () => {
  assert.deepEqual(sanitizePrefs({ sources: ['JMA', 'EVIL'], minMag: '3' }), { sources: ['JMA'], minMag: 3 });
  assert.deepEqual(sanitizePrefs(null), { sources: ['KMA', 'JMA', 'CWA'], minMag: 0 });
  assert.equal(sanitizePrefs({ minMag: 99 }).minMag, 9);
  assert.deepEqual(sanitizePrefs({ sources: [] }).sources, ['KMA', 'JMA', 'CWA']);
});

test('an earthquake is sent only to subscribers who chose its agency and magnitude', () => {
  assert.equal(matchesPrefs(event, { sources: ['JMA'], minMag: 3 }), true);
  assert.equal(matchesPrefs(event, { sources: ['KMA'], minMag: 0 }), false);
  assert.equal(matchesPrefs(event, { sources: ['JMA'], minMag: 3.2 }), false);
  assert.equal(matchesPrefs({ ...event, mag: null }, { sources: ['JMA'], minMag: 0 }), true);
  assert.equal(matchesPrefs({ ...event, mag: null }, { sources: ['JMA'], minMag: 2 }), false);
});

test('notification text names magnitude, place, time (KST) and agency and links to the quake', () => {
  const n = buildNotification(event);
  assert.equal(n.title, '지진 M3.1 · 야마구치현 중부');
  assert.ok(n.body.includes('일본 기상청'));
  assert.ok(n.body.includes('깊이 10km'));
  assert.equal(n.url, './#eq=eq_JMA_1');
  assert.equal(n.tag, 'eq_JMA_1');
});
