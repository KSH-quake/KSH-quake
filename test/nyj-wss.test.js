const test = require('node:test');
const assert = require('node:assert/strict');
const { toMillis, parseMessage, createDeduper, indexTaiwanStations, toTaiwanReadings } = require('../public/js/nyj-wss.js');

const nied = JSON.stringify({ type: 'data', kind: 'stn', author: 'nied', originTime: 1798368573000, stn: [{ c: 'AIC001', t: 0, s: -1.8 }, { c: 'AIC002', t: 0, s: -2.8 }, { c: 'BAD', s: null }, { c: 'AIC001', t: 0, s: -1.5 }] });
const palert = JSON.stringify({ type: 'data', kind: 'stn', author: 'palert', originTime: 1798368560000, stn: [{ c: 'D001', p: 0.18, v: 0.024577, t: 0, s: -0.4 }, { c: 'ZZZ99', p: 0.1, s: -1 }] });
const exptech = JSON.stringify({ author: 'exptech', kind: 'stn', originTime: '2026-12-27T10:49:34.457Z', stn: [{ c: '1699BCC', p: 0.61, s: 0, lat: 22.6757, long: 120.5055 }, { c: 'NOPOS', p: 1, s: 1 }] });

test('originTime accepts Unix ms, seconds, numeric strings and ISO strings', () => {
  assert.equal(toMillis(1798368573000), 1798368573000);
  assert.equal(toMillis(1798368573), 1798368573000);
  assert.equal(toMillis('1798368573000'), 1798368573000);
  assert.equal(toMillis('2026-12-27T10:49:34.457Z'), Date.parse('2026-12-27T10:49:34.457Z'));
  assert.equal(toMillis('nope'), null);
  assert.equal(toMillis(undefined), null);
});

test('nied messages: last value per code, bad intensities dropped', () => {
  const parsed = parseMessage(nied);
  assert.equal(parsed.author, 'nied');
  assert.equal(parsed.at, 1798368573000);
  assert.deepEqual(parsed.stations.map(s => [s.code, s.intensity]), [['AIC001', -1.5], ['AIC002', -2.8]]);
});

test('palert messages resolve coordinates from the station list and skip unknown codes', () => {
  const parsed = parseMessage(palert);
  assert.equal(parsed.author, 'palert');
  const stations = indexTaiwanStations({ stations: [['D001', 23.894972, 121.542278, 'Hualien', 'x']] });
  const { readings, skipped } = toTaiwanReadings(parsed, stations);
  assert.equal(skipped, 1);
  assert.equal(readings.length, 1);
  assert.deepEqual({ ...readings[0] }, { id: 'palert:D001', lat: 23.894972, lng: 121.542278, intensity: -0.4, pga: 0.18, author: 'palert' });
});

test('exptech messages (no type field, ISO time) use their own lat/long', () => {
  const parsed = parseMessage(exptech);
  assert.equal(parsed.author, 'exptech');
  assert.equal(parsed.at, Date.parse('2026-12-27T10:49:34.457Z'));
  const { readings, skipped } = toTaiwanReadings(parsed, new Map());
  assert.equal(skipped, 1);
  assert.deepEqual({ ...readings[0] }, { id: 'exptech:1699BCC', lat: 22.6757, lng: 120.5055, intensity: 0, pga: 0.61, author: 'exptech' });
});

test('non-station messages and unknown authors are ignored', () => {
  assert.equal(parseMessage(JSON.stringify({ type: 'connect', name: 'NYJquake', kinds: ['stn'] })), null);
  assert.equal(parseMessage(JSON.stringify({ type: 'data', kind: 'eew', author: 'jma', stn: [] })), null);
  assert.equal(parseMessage(JSON.stringify({ type: 'data', kind: 'stn', author: 'other', stn: [] })), null);
  assert.equal(parseMessage('not json'), null);
});

test('deduper drops repeats per author but not across authors', () => {
  const isNew = createDeduper();
  assert.equal(isNew('nied', 100), true);
  assert.equal(isNew('nied', 100), false);
  assert.equal(isNew('nied', 90), false);
  assert.equal(isNew('palert', 100), true);
  assert.equal(isNew('nied', 101), true);
  assert.equal(isNew('nied', null), true);
});

test('bundled coordinate files cover the sample codes', () => {
  const jp = require('../public/data/jp-stations-nied.json');
  const tw = require('../public/data/tw-palert-stations.json');
  assert.ok(jp.stations.some(s => s[0] === 'AIC001'));
  assert.ok(tw.stations.some(s => s[0] === 'D001'));
  assert.ok(jp.stations.length > 1700 && tw.stations.length > 700);
});

test('the greeting sent on open matches the protocol the server expects', () => {
  const { CONNECT_MESSAGE } = require('../public/js/nyj-wss.js');
  assert.deepEqual(JSON.parse(JSON.stringify(CONNECT_MESSAGE)), { type: 'connect', name: 'NYJquake', version: '0.2.7', kinds: ['stn', 'eew', 'eq', 'tsu', 'ntp', 'nyjquake'] });
});
