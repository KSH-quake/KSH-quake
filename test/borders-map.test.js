const test = require('node:test');
const assert = require('node:assert/strict');
const borders = require('../public/js/borders-map.js');

test('slimFeatures keeps polygons only and drops properties', () => {
  const data = { features: [
    { properties: { NAME: 'x', big: 'y' }, geometry: { type: 'Polygon', coordinates: [] } },
    { properties: {}, geometry: { type: 'MultiPolygon', coordinates: [] } },
    { properties: {}, geometry: { type: 'LineString', coordinates: [] } },
    null
  ] };
  const out = borders.slimFeatures(data);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0].properties, {});
  assert.deepEqual(borders.slimFeatures(undefined), []);
});

test('normalizeMode falls back to tiles', () => {
  assert.equal(borders.normalizeMode('borders'), 'borders');
  assert.equal(borders.normalizeMode('x'), 'tiles');
  assert.equal(borders.normalizeMode(null), 'tiles');
});
