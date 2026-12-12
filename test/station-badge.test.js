const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// kyoshin.js 는 브라우저 전역 스크립트라서, 필요한 전역만 흉내 낸 샌드박스에서 불러온다.
function loadKyoshin() {
    const layers = new Set();
    const makeMarker = (latlng, options) => {
        const marker = { latlng, options, icon: options.icon, handlers: {}, setIcon(icon) { marker.icon = icon; }, setZIndexOffset(value) { marker.options.zIndexOffset = value; }, on(name, fn) { marker.handlers[name] = fn; } };
        return marker;
    };
    const stubElement = () => ({ addEventListener() {}, style: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {} });
    const sandbox = {
        console, Date, Math, Number, Array, Map, Set, JSON, Float32Array, Uint8Array, performance,
        Blob: class {}, ArrayBuffer, TextDecoder, WebSocket: { OPEN: 1, CONNECTING: 0 },
        escapeHtml: value => String(value),
        document: { getElementById: stubElement, addEventListener() {} },
        window: {
            setTimeout, clearTimeout, setInterval, clearInterval, addEventListener() {}, requestAnimationFrame() {},
            KSH_JMA_INTENSITY: require('../public/js/jma-intensity.js')
        },
        L: {
            layerGroup: () => ({ addLayer: layer => layers.add(layer), removeLayer: layer => layers.delete(layer) }),
            circleMarker: () => ({ setStyle() {}, setRadius() {}, on() {} }),
            divIcon: options => options,
            marker: makeMarker
        },
        map: { hasLayer: () => true, getZoom: () => 7, getContainer: () => ({ style: { setProperty() {} }, classList: { toggle() {} } }), addLayer() {}, removeLayer() {} }
    };
    sandbox.L.marker = (latlng, options) => makeMarker(latlng, options);
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(__dirname + '/../public/js/kyoshin.js', 'utf8') + '\n;this.__api = { seismometerIntensityLabel, createStationBadgeSet, getKoreaSeismometerIntensity };', sandbox);
    return { api: sandbox.__api, layers };
}

test('지진계 숫자 라벨: 진도 1(0.5) 미만은 없음, 계급 경계는 기상청 기준', () => {
    const { api } = loadKyoshin();
    const label = api.seismometerIntensityLabel;
    assert.strictEqual(label(0.49), null);
    assert.strictEqual(label(NaN), null);
    const cases = [[0.5, '1'], [1.49, '1'], [1.5, '2'], [2.5, '3'], [3.5, '4'], [4.49, '4'], [4.5, '5-'], [4.99, '5-'], [5.0, '5+'], [5.5, '6-'], [6.0, '6+'], [6.5, '7'], [7.2, '7']];
    cases.forEach(([value, expected]) => assert.strictEqual(label(value), expected, String(value)));
});

test('한국 지진계 값: 소수점 없는 MMI(12=1.2)를 색상과 같은 규칙으로 보정', () => {
    const { api } = loadKyoshin();
    assert.ok(Number.isNaN(api.getKoreaSeismometerIntensity(undefined)));
    assert.strictEqual(api.getKoreaSeismometerIntensity(10), 0);
    assert.ok(Math.abs(api.getKoreaSeismometerIntensity(35) - 1.8) < 1e-9);
});

test('숫자 마커: 3개 복사본 생성, 같은 라벨이면 재사용, 라벨 바뀌면 아이콘 교체, 빈 라벨이면 제거', () => {
    const { api, layers } = loadKyoshin();
    const clicks = [];
    const set = api.createStationBadgeSet({ addLayer: layer => layers.add(layer), removeLayer: layer => layers.delete(layer) }, { interactive: true, onClick: key => clicks.push(key) });
    set.set('a', 35, 139, '3');
    assert.strictEqual(layers.size, 3);
    const first = [...layers];
    set.set('a', 35, 139, '3');
    assert.strictEqual(layers.size, 3);
    assert.deepEqual([...layers], first);
    set.set('a', 35, 139, '5-');
    assert.strictEqual(layers.size, 3);
    assert.match(first[0].icon.html, />5-</);
    first[1].handlers.click();
    assert.deepEqual(clicks, ['a']);
    set.set('a', 35.5, 139, '5-');
    assert.strictEqual(layers.size, 3, '위치가 바뀌면 새로 만들고 옛 것은 지운다');
    assert.ok(![...layers].some(layer => first.includes(layer)));
    set.set('a', 35.5, 139, null);
    assert.strictEqual(layers.size, 0);
});
