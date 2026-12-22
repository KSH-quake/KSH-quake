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

test('koreaLevelOf needs a KMA report with intensity at or above the minimum', () => {
  const mk = rawIntensity => ({ reports: [{ source: 'KMA', rawIntensity, lat: 38, lng: 128.9 }] });
  assert.equal(kr.koreaLevelOf(mk(2), 2).level, 2);
  assert.equal(kr.koreaLevelOf(mk(1), 2), null);
  assert.equal(kr.koreaLevelOf(mk(1)).level, 1);
  assert.equal(kr.koreaLevelOf(mk(0)), null);
  assert.equal(kr.koreaLevelOf({ reports: [{ source: 'JMA', rawIntensity: 5 }] }), null);
});

const item = {
  occurredAt: '2026-12-22T23:58:24+09:00', latitude: 36.09, longitude: 126.79,
  sidoIntensity: [{ code: '44', name: '충남', scale: 5, pga: 3.78 }, { code: '12', name: '전남광주', scale: 2, pga: 0.22 }, { code: '27', name: '대구', scale: 1, pga: 0.04 }],
  sggIntensity: [
    { sido: '충남', sidoCode: '44', name: '서천군', scale: 5, pga: 3.78 },
    { sido: '경기', sidoCode: '41', name: '화성시만세구', scale: 1, pga: 0.05 },
    { sido: '경기', sidoCode: '41', name: '화성시효행구', scale: 2, pga: 0.07 },
    { sido: '전남광주', sidoCode: '12', name: '서구', scale: 2, pga: 0.16 },
    { sido: '대구', sidoCode: '27', name: '군위군', scale: 1, pga: 0.02 }
  ]
};
const feat = (code, name) => ({ properties: { code, name } });

test('findEqkItem matches by time and place', () => {
  const report = { time: '2026-12-22T23:58:00+09:00', lat: 36.1, lng: 126.8 };
  assert.equal(kr.findEqkItem([item], report), item);
  assert.equal(kr.findEqkItem([item], { ...report, time: '2026-12-22T23:50:00+09:00' }), null);
  assert.equal(kr.findEqkItem([item], { ...report, lat: 38, lng: 128 }), null);
  assert.equal(kr.findEqkItem([], report), null);
});

test('levelFor uses the sigungu value, merged/split names, a unique name, then the sido value', () => {
  assert.deepEqual(kr.levelFor(item, feat('34010', '서천군')), { scale: 5, pga: 3.78, how: 'sgg' });
  // 화성시(2018 경계) ← 만세구·효행구 중 큰 값
  assert.equal(kr.levelFor(item, feat('31240', '화성시')).scale, 2);
  // 광주 서구(2018 코드 24)는 전남광주(12)의 서구
  assert.equal(kr.levelFor(item, feat('24050', '서구')).scale, 2);
  // 군위군은 2018 경계에서 경북(37)이지만 지금은 대구: 이름이 하나뿐이라 찾는다
  assert.equal(kr.levelFor(item, feat('37310', '군위군')).scale, 1);
  // 시·군·구 값이 없으면 시·도 값
  assert.deepEqual(kr.levelFor(item, feat('34050', '당진시')), { scale: 5, pga: 3.78, how: 'sido' });
  assert.equal(kr.levelFor(item, feat('11010', '종로구')), null);
});
