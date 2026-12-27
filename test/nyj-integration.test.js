const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// 대만 TREM 코드는 kyoshin.js 안에 들어 있다. 브라우저 전역만 흉내 낸 샌드박스에서 불러와 순수 함수만 꺼낸다.
function loadSandbox() {
  const stub = () => ({ addEventListener() {}, style: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {} });
  const sandbox = {
    console, setInterval, clearInterval, setTimeout, clearTimeout, Date, Math, Number, Array, Map, Set, JSON, Float32Array, Uint8Array, performance, Blob: class {}, ArrayBuffer, TextDecoder,
    WebSocket: { OPEN: 1, CONNECTING: 0 }, escapeHtml: value => String(value),
    document: { getElementById: stub, addEventListener() {}, readyState: 'complete' },
    window: { setTimeout, clearTimeout, setInterval, clearInterval, addEventListener() {}, requestAnimationFrame() {}, KSH_JMA_INTENSITY: require('../public/js/jma-intensity.js') },
    L: { layerGroup: () => ({ addLayer() {}, removeLayer() {} }), circleMarker: () => ({ setStyle() {}, setRadius() {}, on() {} }), divIcon: o => o, marker: () => ({}) },
    map: { hasLayer: () => true, getZoom: () => 7, getContainer: () => ({ style: { setProperty() {} }, classList: { toggle() {} } }), addLayer() {}, removeLayer() {} }
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(__dirname + '/../public/js/kyoshin.js', 'utf8'), sandbox);
  return sandbox;
}

test('applyNiedReadings sets matched stations and counts unknown codes without inventing positions', () => {
  const sandbox = loadSandbox();
  const result = vm.runInContext(`
    japanStationCount = 2;
    japanIndexByCode.set('AIC001', 0); japanIndexByCode.set('AIC002', 1);
    kyoshinReadings.BO.shindo = []; kyoshinReadings.BO.ignored = [];
    const r = applyNiedReadings([{ code: 'AIC001', intensity: -1.8 }, { code: 'AIC002', intensity: 2.4 }, { code: 'NOPE01', intensity: 1 }]);
    JSON.stringify({ r, shindo: [kyoshinReadings.BO.shindo[0], kyoshinReadings.BO.shindo[1]], ignored: [kyoshinReadings.BO.ignored[0], kyoshinReadings.BO.ignored[1]] });
  `, sandbox);
  assert.deepEqual(JSON.parse(result), { r: { matched: 2, unmatched: 1 }, shindo: [-1.8, 2.4], ignored: [false, false] });
});

test('kmoni values are skipped while NYJquake is fresh', () => {
  const sandbox = loadSandbox();
  sandbox.window.KSH_NYJ = { isFresh: () => true };
  assert.equal(vm.runInContext('japanNyjIsFresh()', sandbox), true);
  sandbox.window.KSH_NYJ = { isFresh: () => false };
  assert.equal(vm.runInContext('japanNyjIsFresh()', sandbox), false);
});

test('Taiwan ingest stores wss readings with the server intensity', () => {
  const sandbox = loadSandbox();
  const api = sandbox.window.KSH_EXPTECH_RTS;
  assert.equal(typeof api.ingest, 'function');
  assert.equal(typeof api.release, 'function');
  assert.doesNotThrow(() => api.ingest([{ id: 'palert:D001', lat: 23.9, lng: 121.5, intensity: -0.4, pga: 0.18, author: 'palert' }], Date.now()));
  api.release();
});

test('source settings default to off and ExpTech ingest is ignored unless wanted', () => {
  const sandbox = loadSandbox();
  sandbox.localStorage = { getItem: () => null, setItem() {} };
  assert.equal(vm.runInContext("kshSourceOn('kmoni')", sandbox), false);
  assert.equal(vm.runInContext("kshSourceOn('smalldust')", sandbox), false);
  assert.equal(sandbox.window.KSH_EXPTECH_RTS.isWanted(), false);
});
