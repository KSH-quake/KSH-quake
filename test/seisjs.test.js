const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeReading, parsePayload } = require('../public/js/seisjs.js');

const sample = { type: 'abc-123', latitude: 41.9, longitude: 12.5, region: 'Roma', Shindo: '1', CalcShindo: 1.2, PGA: 3.4, error_code: [] };

test('normalizeReading keeps usable stations', () => {
  const r = normalizeReading(sample);
  assert.equal(r.id, 'abc-123');
  assert.equal(r.shindo, 1.2);
  assert.equal(r.pga, 3.4);
});

test('normalizeReading rejects bad coordinates, errors and missing intensity', () => {
  assert.equal(normalizeReading({ ...sample, latitude: 99 }), null);
  assert.equal(normalizeReading({ ...sample, error_code: [1] }), null);
  assert.equal(normalizeReading({ ...sample, CalcShindo: undefined }), null);
  assert.equal(normalizeReading({ ...sample, type: '' }), null);
  assert.equal(normalizeReading(null), null);
});

test('parsePayload handles object, array and garbage', () => {
  assert.equal(parsePayload(JSON.stringify(sample)).length, 1);
  assert.equal(parsePayload(JSON.stringify([sample, sample, { x: 1 }])).length, 2);
  assert.deepEqual(parsePayload('not json'), []);
});
