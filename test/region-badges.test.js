const test = require('node:test');
const assert = require('node:assert/strict');
const { featureCenter, textColorFor } = require('../public/js/region-badges.js');

test('featureCenter returns the centroid as [lat, lng]', () => {
  const square = { type: 'Polygon', coordinates: [[[0, 0], [4, 0], [4, 2], [0, 2], [0, 0]]] };
  assert.deepEqual(featureCenter(square), [1, 2]);
});

test('featureCenter uses the biggest part of a MultiPolygon', () => {
  const geometry = { type: 'MultiPolygon', coordinates: [
    [[[100, 50], [101, 50], [101, 51], [100, 51], [100, 50]]],
    [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]]
  ] };
  assert.deepEqual(featureCenter(geometry), [5, 5]);
});

test('featureCenter stays inside a concave (C-shaped) region', () => {
  const c = { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 2], [2, 2], [2, 8], [10, 8], [10, 10], [0, 10], [0, 0]]] };
  const [lat, lng] = featureCenter(c);
  const inArm = (lng <= 2 && lat >= 0 && lat <= 10) || (lat <= 2 && lng <= 10) || (lat >= 8 && lng <= 10);
  assert.ok(inArm, `center ${lat},${lng} is outside the shape`);
});

test('featureCenter rejects bad geometry', () => {
  assert.equal(featureCenter(null), null);
  assert.equal(featureCenter({ type: 'Point', coordinates: [0, 0] }), null);
  assert.equal(featureCenter({ type: 'Polygon', coordinates: [[[0, 0], [1, 1]]] }), null);
});

test('textColorFor picks readable text', () => {
  assert.equal(textColorFor('#ffd23f'), '#0b1220');
  assert.equal(textColorFor('#c1121f'), '#fff');
  assert.equal(textColorFor('red'), '#fff');
});
