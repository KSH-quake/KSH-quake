'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseRecord, sampleRate } = require('../lib/mseed');
const { buildRecord } = require('./helpers');

test('int32 레코드의 헤더와 샘플을 읽는다', () => {
  const start = Date.UTC(2026, 11, 22, 12, 0, 5);
  const r = parseRecord(buildRecord({ samples: [1, -2, 300000, -400000], start }));
  assert.equal(r.network, 'IV'); assert.equal(r.station, 'ACATE'); assert.equal(r.channel, 'HNZ');
  assert.equal(r.rate, 100); assert.equal(r.startMs, start);
  assert.deepEqual([...r.samples], [1, -2, 300000, -400000]);
});

test('Steim1: 8비트 차분 4개를 푼다', () => {
  // 첫 프레임: 워드0=코드, 워드1=X0, 워드2=Xn, 워드3부터 데이터. 워드3 코드 01(8비트×4).
  const nibbles = (0b01 << (30 - 2 * 3)) >>> 0;
  const diffWord = ((0 & 0xff) << 24) | ((1 & 0xff) << 16) | ((2 & 0xff) << 8) | (255 & 0xff); // 차분 0,1,2,-1 (첫 차분은 무시)
  const words = [nibbles, 100, 102, diffWord];
  const r = parseRecord(buildRecord({ encoding: 10, samples: [0, 0, 0, 0], dataWords: words }));
  assert.deepEqual([...r.samples], [100, 101, 103, 102]);
});

test('Steim2: 30비트 1개, 15비트 2개, 4비트 7개를 푼다', () => {
  // 워드3: 코드10, dnib 01 → 30비트 1개(+5). 워드4: 코드10, dnib 10 → 15비트 2개(-3, +4). 워드5: 코드11, dnib 10 → 4비트 7개.
  const nib = ((0b10 << 24) | (0b10 << 22) | (0b11 << 20)) >>> 0;
  const w3 = ((0b01 << 30) | 5) >>> 0;
  const w4 = ((0b10 << 30) | ((((-3) & 0x7fff) << 15) | 4)) >>> 0;
  const small = [1, 1, -1, -1, 2, 0, 0];
  let body = 0; small.forEach(v => { body = (body << 4) | (v & 0xf); });
  const w5 = ((0b10 << 30) | (body & 0x3fffffff)) >>> 0;
  // 첫 차분(w3의 +5)은 X0 이전 값과의 차이라 무시된다. 이어서 -3, +4, 그리고 4비트 7개.
  const r = parseRecord(buildRecord({ encoding: 11, samples: new Array(10).fill(0), dataWords: [nib, 1000, 0, w3, w4, w5] }));
  assert.deepEqual([...r.samples], [1000, 997, 1001, 1002, 1003, 1002, 1001, 1003, 1003, 1003]);
});

test('표본율 계산과 잘못된 입력', () => {
  assert.equal(sampleRate(100, 1), 100);
  assert.equal(sampleRate(1, -10), 0.1);
  assert.equal(sampleRate(-10, 1), 0.1);
  assert.equal(parseRecord(Buffer.alloc(10)), null);
  assert.equal(parseRecord(Buffer.alloc(512)), null);
});
