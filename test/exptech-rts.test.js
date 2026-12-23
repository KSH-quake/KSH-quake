const test = require('node:test');
const assert = require('node:assert/strict');
const { parseStationCsv, parseSnapshot } = require('../public/js/exptech-rts.js');

const csv = 'loc_code,id,lat,lon,floor,code,net,time,work\n100,AAA0001,25.0330,121.5654,3,100,H,2024-01-01,1\n,BBB0002,23.5,120.5,1,200,L,2024-01-01,0\n300,CCC0003,0,0,1,300,L,2024-01-01,1\n400,DDD0004,22.6,120.3,2,400,L,2024-01-01,1\n';

test('parseStationCsv keeps active stations with coordinates', () => {
  const m = parseStationCsv(csv);
  assert.deepEqual([...m.keys()], ['AAA0001', 'DDD0004']);
  assert.deepEqual(m.get('AAA0001'), { lat: 25.033, lng: 121.5654 });
  assert.equal(parseStationCsv('').size, 0);
});

test('parseSnapshot maps ids to coordinates and drops unknown or no-signal stations', () => {
  const stations = parseStationCsv(csv);
  const text = JSON.stringify({ source: 'x', ts: 1, stations: { AAA0001: { i: 2.4, pga: 1.234, alert: 1 }, DDD0004: { i: -3.0 }, ZZZ9999: { i: 5 }, BADROW: null } });
  const r = parseSnapshot(text, stations);
  assert.equal(r.length, 1);
  assert.deepEqual(r[0], { id: 'AAA0001', lat: 25.033, lng: 121.5654, intensity: 2.4, pga: 1.234, alert: true });
});

test('parseSnapshot tolerates garbage and a missing pga', () => {
  const stations = parseStationCsv(csv);
  assert.deepEqual(parseSnapshot('nope', stations), []);
  assert.deepEqual(parseSnapshot('{}', stations), []);
  assert.equal(parseSnapshot(JSON.stringify({ stations: { DDD0004: { i: 0.3 } } }), stations)[0].pga, null);
});
