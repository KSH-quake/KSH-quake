const test = require('node:test');
const assert = require('node:assert/strict');
const kr = require('../public/js/kr-intensity.js');

const square = (name, x, y, size = 0.2) => ({ properties: { name }, geometry: { type: 'Polygon', coordinates: [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]] } });
const features = [square('양양군', 128.5, 38.0), square('강릉시', 128.7, 37.6)];

test('pickRegion returns the region containing the epicenter', () => {
  assert.equal(kr.pickRegion(features, 38.1, 128.6).properties.name, '양양군');
});

test('pickRegion falls back to the nearest coastal region for offshore epicenters', () => {
  assert.equal(kr.pickRegion(features, 38.05, 128.95).properties.name, '양양군');
  assert.equal(kr.pickRegion(features, 30, 120), null);
});

test('koreaLevelOf needs a KMA report with intensity 2 or higher', () => {
  const mk = rawIntensity => ({ reports: [{ source: 'KMA', rawIntensity, lat: 38, lng: 128.9 }] });
  assert.equal(kr.koreaLevelOf(mk(2)).level, 2);
  assert.equal(kr.koreaLevelOf(mk(1)), null);
  assert.equal(kr.koreaLevelOf({ reports: [{ source: 'JMA', rawIntensity: 5 }] }), null);
});
