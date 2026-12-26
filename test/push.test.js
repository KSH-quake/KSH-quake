const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitizePrefs, urlBase64ToUint8Array } = require('../public/js/push.js');

test('push prefs fall back to safe defaults and keep only known agencies', () => {
    assert.deepEqual(sanitizePrefs(null), { enabled: false, minMag: 0, sources: ['KMA', 'JMA', 'CWA'] });
    assert.deepEqual(sanitizePrefs({ enabled: true, minMag: '4', sources: ['JMA', 'X'] }), { enabled: true, minMag: 4, sources: ['JMA'] });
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
