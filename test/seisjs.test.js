const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeReading, parsePayload, parseStationList } = require('../public/js/seisjs.js');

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

test('0,0 coordinates fall back to the station list, and are dropped without one', () => {
  const zero = { ...sample, latitude: 0, longitude: 0 };
  assert.equal(normalizeReading(zero), null);
  const stations = parseStationList({ 'abc-123': { latitude: 41.9, longitude: 12.5, region: 'Roma' } });
  const r = normalizeReading({ ...zero, latitude: null, longitude: null, region: '' }, stations);
  assert.equal(r.lat, 41.9);
  assert.equal(r.region, 'Roma');
});

test('parseStationList accepts arrays and skips 0,0 entries', () => {
  const list = parseStationList([{ type: 'a', latitude: 1, longitude: 2 }, { type: 'b', latitude: 0, longitude: 0 }]);
  assert.deepEqual([...list.keys()], ['a']);
});

test('coordinates near 0,0 are treated as unset', () => {
  assert.equal(normalizeReading({ ...sample, latitude: 0.0001, longitude: -0.0002 }), null);
});

test('private stations (location hidden) are dropped even if the list knows them', () => {
  const stations = parseStationList({ 'abc-123': { latitude: 41.9, longitude: 12.5 } });
  assert.equal(normalizeReading({ ...sample, private: true, latitude: 0, longitude: 0 }, stations), null);
});
