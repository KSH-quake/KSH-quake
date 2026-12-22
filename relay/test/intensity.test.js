'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mmiFromPga, mmiFromPgv, PeakTracker } = require('../lib/intensity');
const { parseChannelText, pickChannels } = require('../lib/stations');

test('MMI 환산은 단조 증가하고 범위를 지킨다', () => {
  assert.equal(mmiFromPga(0), 1);
  assert.ok(mmiFromPga(1) < mmiFromPga(10));
  assert.ok(mmiFromPga(10) < mmiFromPga(100));
  assert.ok(mmiFromPgv(0.1) < mmiFromPgv(10));
  assert.ok(mmiFromPga(1e6) <= 10);
  assert.ok(mmiFromPga(100) > 5 && mmiFromPga(100) < 8);
});

test('PeakTracker: 워밍업 전엔 준비 안 됨, 잡음 뒤 큰 진동의 최대값을 낸다', () => {
  const t = new PeakTracker({ warmupSec: 5 });
  const start = Date.UTC(2026, 0, 1);
  const quiet = new Array(100).fill(1000);
  for (let s = 0; s < 8; s += 1) t.push(start + s * 1000, 100, quiet, 1);
  assert.equal(t.warmedUp(), true);
  assert.ok(t.peak() < 1);
  const burst = new Array(100).fill(1000); burst[50] = 1500;
  t.push(start + 8000, 100, burst, 1);
  assert.ok(t.peak() > 400 && t.peak() <= 500);
});

const TEXT = [
  '#Network | Station | Location | Channel | Latitude | Longitude | Elevation | Depth | Azimuth | Dip | SensorDescription | Scale | ScaleFreq | ScaleUnits | SampleRate | StartTime | EndTime',
  'IV|ACATE||HHZ|40.7|15.9|700|0|0|-90|Sensor|1.0E9|1|M/S|100|2015-01-01T00:00:00|',
  'IV|ACATE||HNZ|40.7|15.9|700|0|0|-90|Accel|4.0E5|1|M/S**2|100|2015-01-01T00:00:00|',
  'IV|OLD||HHZ|41|14|1|0|0|-90|Sensor|1.0E9|1|M/S|100|2001-01-01T00:00:00|2005-01-01T00:00:00',
  'IV|NOSC||EHZ|41|14|1|0|0|-90|Sensor||1|M/S|100|2015-01-01T00:00:00|'
].join('\n');

test('채널 텍스트에서 유효한 채널만 읽고 가속도계를 우선 고른다', () => {
  const chans = parseChannelText(TEXT);
  assert.equal(chans.length, 2);
  const picked = pickChannels(chans);
  assert.equal(picked.length, 1);
  assert.equal(picked[0].channel, 'HNZ');
  assert.equal(picked[0].kind, 'acc');
});
