const test = require('node:test');
const assert = require('node:assert/strict');
const { buildShareUrl, parseShareKey, cardInfo } = require('../public/js/share.js');

test('share url round-trips keys with special characters', () => {
  const key = 'JMA_2024#01/01 16:10';
  const url = buildShareUrl('https://x.example/app/?a=1#old', key);
  assert.ok(url.startsWith('https://x.example/app/?a=1#eq='));
  assert.equal(parseShareKey(new URL(url).hash), key);
});

test('parseShareKey ignores other hashes and bad escapes', () => {
  assert.equal(parseShareKey(''), null);
  assert.equal(parseShareKey('#other=1'), null);
  assert.equal(parseShareKey('#eq='), null);
  assert.equal(parseShareKey('#eq=%E0%A4%A'), null);
});

test('cardInfo formats a quake and tolerates missing fields', () => {
  const info = cardInfo({ mag: '4.84', depth: '10', time: new Date('2026-12-25T00:00:00Z'), lat: 36.1234, lng: 127.5, place: '충남 서천', source: 'KMA' }, { text: 'Ⅴ', estimated: true }, 'https://u');
  assert.equal(info.mag, 'M 4.8');
  assert.equal(info.depth, '10 km');
  assert.equal(info.coords, '36.12, 127.50');
  assert.equal(info.intensity, '추정 진도 Ⅴ');
  assert.match(info.when, /\(KST\)$/);
  const empty = cardInfo({}, null, '');
  assert.equal(empty.mag, 'M N/A');
  assert.equal(empty.depth, '정보 없음');
  assert.equal(empty.intensity, '');
});
