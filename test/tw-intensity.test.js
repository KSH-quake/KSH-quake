const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const tw = require('../public/js/tw-intensity.js');
const est = require('../public/js/intensity-estimate.js');
const reg = require('../public/js/regional-intensity.js');

const describe = value => est.describeLevel('cwa', value);
const report = {
    list: {
        南投縣: { int: 2, town: { 玉山: { lat: 23.49, lon: 120.96, int: 2 } } },
        臺東縣: { int: 2, town: { 利稻: { lat: 23.19, lon: 121.03, int: 2 }, 池上: { lat: 23.1, lon: 121.22, int: 1 } } },
        花蓮縣: { int: 2, town: { 富里: { lat: 23.2, lon: 121.29, int: 2 }, 壞: { lat: 'x', lon: 121, int: 3 } } }
    }
};

test('관측소 목록: 좌표가 있고 진도 1 이상인 곳만, 약한 것부터', () => {
    const stations = tw.collectStations(report, describe);
    assert.strictEqual(stations.length, 4);
    assert.strictEqual(stations[0].name, '池上');
    assert.deepEqual(stations.map(station => station.level.rank), [1, 2, 2, 2]);
    assert.deepEqual(tw.collectStations(null, describe), []);
});

test('현·시별 최대진도: 발표값과 관측소 최대값 중 큰 쪽, 이름은 정규화', () => {
    const result = tw.collectCountyMax({
        list: { 台東縣: { int: 1, town: { a: { lat: 1, lon: 1, int: 4 } } }, 花蓮縣: { int: 5, town: {} }, 無: { int: 0 } }
    }, describe, reg.normalizeTwCounty);
    assert.strictEqual(result.get('臺東縣').text, describe(4).text);
    assert.strictEqual(result.get('花蓮縣').text, describe(5).text);
    assert.ok(!result.has('無'));
});

test('시·현 경계 자료: 22곳이고 ExpTech 이름과 모두 맞는다', () => {
    const data = JSON.parse(fs.readFileSync(`${__dirname}/../public/data/tw-counties.json`, 'utf8'));
    assert.strictEqual(data.features.length, 22);
    data.features.forEach(feature => {
        assert.ok(reg.TW_COUNTIES_KO[feature.properties.name], `${feature.properties.name} 한국어 이름 없음`);
        assert.ok(feature.geometry.coordinates.length >= 1);
    });
});
