const test = require('node:test');
const assert = require('node:assert/strict');
const { outlineFeatures, SETS } = require('../public/js/region-borders.js');
const fs = require('node:fs');
const path = require('node:path');

test('outlineFeatures keeps polygons only and drops properties', () => {
  const data = { features: [
    { type: 'Feature', properties: { name: 'a' }, geometry: { type: 'Polygon', coordinates: [] } },
    { type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon', coordinates: [] } },
    { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [] } },
    { type: 'Feature', properties: {}, geometry: null }, null
  ] };
  const out = outlineFeatures(data);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0].properties, {});
  assert.deepEqual(outlineFeatures(null), []);
});

test('the bundled Taiwan county file satisfies its own minimum', () => {
  const tw = JSON.parse(fs.readFileSync(path.join(__dirname, '../public/data/tw-counties.json'), 'utf8'));
  const set = SETS.find(item => item.name === '대만');
  assert.ok(outlineFeatures(tw).length >= set.minFeatures);
});
