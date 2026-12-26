const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitizePrefs, urlBase64ToUint8Array } = require('../public/js/push.js');

test('push prefs fall back to safe defaults and keep only known agencies', () => {
    assert.deepEqual(sanitizePrefs(null), { enabled: false, minMag: 0, sources: ['KMA', 'JMA', 'CWA'], lat: null, lng: null, radiusKm: 0 });
    assert.deepEqual(sanitizePrefs({ enabled: true, minMag: '4', sources: ['JMA', 'X'] }), { enabled: true, minMag: 4, sources: ['JMA'], lat: null, lng: null, radiusKm: 0 });
    assert.deepEqual(sanitizePrefs({ sources: [] }).sources, ['KMA', 'JMA', 'CWA']);
    assert.equal(sanitizePrefs({ minMag: 50 }).minMag, 9);
    assert.equal(sanitizePrefs({ enabled: 'yes' }).enabled, false);
});

test('VAPID public key decodes from base64url to 65 bytes', () => {
    const key = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString('base64url');
    const bytes = urlBase64ToUint8Array(key);
    assert.equal(bytes.length, 65);
    assert.equal(bytes[0], 4);
});

test('registered place is rounded and needs a valid radius choice', () => {
    const p = sanitizePrefs({ lat: 37.5665, lng: 126.978, radiusKm: 300 });
    assert.deepEqual([p.lat, p.lng, p.radiusKm], [37.6, 127, 300]);
    assert.equal(sanitizePrefs({ lat: 37, lng: 127, radiusKm: 123 }).radiusKm, 0);
    assert.equal(sanitizePrefs({ lat: null, lng: null, radiusKm: 300 }).radiusKm, 0);
});
