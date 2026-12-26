const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// 대만 TREM 코드는 kyoshin.js 안에 들어 있다. 브라우저 전역만 흉내 낸 샌드박스에서 불러와 순수 함수만 꺼낸다.
function loadExptech() {
  const stub = () => ({ addEventListener() {}, style: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {} });
  const sandbox = {
    console, Date, Math, Number, Array, Map, Set, JSON, Float32Array, Uint8Array, performance, Blob: class {}, ArrayBuffer, TextDecoder,
    WebSocket: { OPEN: 1, CONNECTING: 0 }, escapeHtml: value => String(value),
    document: { getElementById: stub, addEventListener() {}, readyState: 'complete' },
    window: { setTimeout, clearTimeout, setInterval, clearInterval, addEventListener() {}, requestAnimationFrame() {}, KSH_JMA_INTENSITY: require('../public/js/jma-intensity.js') },
    L: { layerGroup: () => ({ addLayer() {}, removeLayer() {} }), circleMarker: () => ({ setStyle() {}, setRadius() {}, on() {} }), divIcon: o => o, marker: () => ({}) },
    map: { hasLayer: () => true, getZoom: () => 7, getContainer: () => ({ style: { setProperty() {} }, classList: { toggle() {} } }), addLayer() {}, removeLayer() {} }
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(__dirname + '/../public/js/kyoshin.js', 'utf8'), sandbox);
  const api = sandbox.window.KSH_EXPTECH_RTS;
  // 샌드박스 객체는 프로토타입이 달라 deepStrictEqual이 실패하므로 이쪽 객체로 복제해 돌려준다.
  const clone = value => JSON.parse(JSON.stringify(value));
  const cloneMap = map => new Map([...map].map(([key, value]) => [key, clone(value)]));
  const wrap = new WeakMap();
  return {
    parseStationCsv: text => { const map = api.parseStationCsv(text); wrap.set(map, true); return cloneMap(map); },
    parseSnapshot: (text, stations) => clone(api.parseSnapshot(text, new Map([...stations]))),
  };
}
const { parseStationCsv, parseSnapshot } = loadExptech();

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
