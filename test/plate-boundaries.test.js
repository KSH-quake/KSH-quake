const test = require('node:test');
const assert = require('node:assert/strict');
const plates = require('../public/js/plate-boundaries.js');

test('usableFeatures keeps only line geometries', () => {
  const data = { features: [
    { geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] } },
    { geometry: { type: 'MultiLineString', coordinates: [[[0, 0], [1, 1]]] } },
    { geometry: { type: 'Point', coordinates: [0, 0] } },
    { geometry: null }, null
  ] };
  assert.equal(plates.usableFeatures(data).length, 2);
  assert.deepEqual(plates.usableFeatures(null), []);
});
