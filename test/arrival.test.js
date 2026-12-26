const test = require('node:test');
const assert = require('node:assert/strict');
const { arrivalInfo, distanceKm } = require('../public/js/arrival.js');

test('거리: 서울-부산 약 325km', () => {
  const km = distanceKm(37.57, 126.98, 35.18, 129.08);
  assert.ok(km > 315 && km < 335, String(km));
});

test('도착 시각: 진앙 바로 위면 깊이만큼, 멀면 거리에 비례', () => {
  const origin = Date.parse('2026-12-26T00:00:00Z');
  const eew = { lat: 36, lng: 128, depth: '10km', time: new Date(origin) };
  const here = arrivalInfo(eew, { lat: 36, lng: 128 }, origin);
  assert.ok(Math.abs(here.sLeft - 10 / 3.5) < 0.01);
  const far = arrivalInfo(eew, { lat: 36, lng: 129.1 }, origin + 10_000);
  assert.ok(far.sLeft > 15 && far.sLeft < 22, String(far.sLeft));
  assert.ok(far.pLeft < far.sLeft);
});

test('위치나 진앙을 모르면 null, 깊이 분석중이면 10km로 본다', () => {
  const eew = { lat: 36, lng: 128, depth: '분석중', time: new Date(0) };
  assert.equal(arrivalInfo(eew, null), null);
  assert.equal(arrivalInfo({ ...eew, lat: 0, lng: 0 }, { lat: 1, lng: 1 }), null);
  assert.ok(Math.abs(arrivalInfo(eew, { lat: 36, lng: 128 }, 0).hypoKm - 10) < 1e-9);
});
