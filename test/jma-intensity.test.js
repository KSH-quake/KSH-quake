const { test } = require('node:test');
const assert = require('node:assert/strict');
const jma = require('../public/js/jma-intensity.js');

test('prefecture names resolve from kanji, Korean and English, with or without suffix', () => {
  assert.equal(jma.resolvePrefecture('東京都'), 12);
  assert.equal(jma.resolvePrefecture('東京'), 12);
  assert.equal(jma.resolvePrefecture('도쿄도'), 12);
  assert.equal(jma.resolvePrefecture('Tokyo Metropolis'), 12);
  assert.equal(jma.resolvePrefecture('Hyogo Prefecture'), 27);
  assert.equal(jma.resolvePrefecture('北海道'), 0);
  assert.equal(jma.resolvePrefecture('京都府'), 25);
  assert.equal(jma.resolvePrefecture('熊本県'), 42);
  assert.equal(jma.resolvePrefecture('Atlantis'), null);
});

test('an address that only starts with the prefecture still resolves', () => {
  assert.equal(jma.resolvePrefecture(undefined, '熊本県熊本市中央区'), 42);
  assert.equal(jma.resolvePrefecture(null, '東京千代田区大手町'), 12);
});

test('all 47 prefectures are unique', () => {
  const indexes = jma.PREFECTURES.map(([kanji]) => jma.resolvePrefecture(kanji));
  assert.equal(new Set(indexes).size, 47);
});

test('intensity text is parsed in Japanese, Korean and sign notation', () => {
  assert.equal(jma.levelFromText('5弱').key, '5-');
  assert.equal(jma.levelFromText('5強').key, '5+');
  assert.equal(jma.levelFromText('6약').key, '6-');
  assert.equal(jma.levelFromText('6강').key, '6+');
  assert.equal(jma.levelFromText('5+').key, '5+');
  assert.equal(jma.levelFromText('震度3').key, '3');
  assert.equal(jma.levelFromText('7').key, '7');
  assert.equal(jma.levelFromText('abc'), null);
});

test('a plain 5 or 6 keeps its label but ranks as the lower half', () => {
  const five = jma.levelFromText('5');
  assert.equal(five.label, '5');
  assert.equal(five.rank, jma.levelFromText('5-').rank);
});

test('scale codes (10..70) and small integers (1..7) both work', () => {
  assert.equal(jma.levelFromScale(10).key, '1');
  assert.equal(jma.levelFromScale(45).key, '5-');
  assert.equal(jma.levelFromScale(55).key, '6-');
  assert.equal(jma.levelFromScale(70).key, '7');
  assert.equal(jma.levelFromScale(3).key, '3');
  assert.equal(jma.levelFromScale(0), null);
  assert.equal(jma.levelFromScale(-1), null);
  assert.equal(jma.levelFromScale('x'), null);
});

test('parseLevel prefers the intensity text over the numeric scale', () => {
  assert.equal(jma.parseLevel({ intensity: '5強', scale: 40 }).key, '5+');
  assert.equal(jma.parseLevel({ scale: 30 }).key, '3');
  assert.equal(jma.parseLevel({}), null);
});

test('collectEntries skips area rows and rows without intensity, and keeps coordinates', () => {
  const entries = jma.collectEntries({
    points: [
      { addr: 'A観測点', pref: '熊本県', lat: '32.8', lon: '130.7', scale: 40 },
      { addr: '地域', isArea: true, scale: 50 },
      { addr: '震度なし', scale: 0 },
      { addr: 'B観測点', pref: '大分県', scale: 20 }
    ]
  }, null);
  assert.equal(entries.length, 2);
  assert.deepEqual([entries[0].lat, entries[0].lng], [32.8, 130.7]);
  assert.equal(entries[1].lat, null);
});

test('the P2P points on an event are ignored so Cloudflare and direct mode agree', () => {
  // 직접수신에서만 붙던 points를 쓰면 같은 지진이 모드에 따라 다르게 보인다.
  const entries = jma.collectEntries(null, { points: [{ addr: 'X', pref: '東京都', scale: 30 }] });
  assert.equal(entries.length, 0);
  const fromDetail = jma.collectEntries({ points: [{ addr: 'X', pref: '東京都', scale: 30 }] }, { points: [] });
  assert.equal(fromDetail.length, 1);
  assert.equal(fromDetail[0].level.key, '3');
});

const T = Date.parse('2026-12-11T10:00:00Z');
test('matchDetail picks the closest report within 3 minutes and 1.5 degrees', () => {
  const eq = { reports: [{ source: 'JMA', time: new Date(T), lat: 32.8, lng: 130.7 }] };
  const items = [
    { id: 'far-time', occurredAt: new Date(T + 10 * 60000).toISOString(), latitude: 32.8, longitude: 130.7 },
    { id: 'far-place', occurredAt: new Date(T).toISOString(), latitude: 36, longitude: 140 },
    { id: 'near', occurredAt: new Date(T + 60000).toISOString(), latitude: 32.9, longitude: 130.6 },
    { id: 'nearer', occurredAt: new Date(T + 20000).toISOString(), latitude: 32.85, longitude: 130.7 }
  ];
  assert.equal(jma.matchDetail(eq, items).id, 'nearer');
  assert.equal(jma.matchDetail(eq, items.slice(0, 2)), null);
});

test('prefecture maximum combines prefIntensity and points, taking the higher value', () => {
  const entries = jma.collectEntries({
    points: [
      { addr: 'a', pref: '熊本県', scale: 30 },
      { addr: 'b', pref: '熊本県', scale: 50 },
      { addr: 'c', pref: '大分県', scale: 20 }
    ]
  }, null);
  const result = jma.computePrefectureMax(entries, { prefIntensity: [{ name: '大分県', intensity: '4' }] }, null);
  assert.equal(result.get(42).key, '5+');
  assert.equal(result.get(43).key, '4');
});

const square = (x, y, size) => ({ type: 'Polygon', coordinates: [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]] });

test('point in polygon respects holes and multipolygons', () => {
  assert.equal(jma.pointInGeometry(1, 1, square(0, 0, 2)), true);
  assert.equal(jma.pointInGeometry(3, 1, square(0, 0, 2)), false);
  const donut = { type: 'Polygon', coordinates: [square(0, 0, 10).coordinates[0], square(4, 4, 2).coordinates[0]] };
  assert.equal(jma.pointInGeometry(5, 5, donut), false);
  assert.equal(jma.pointInGeometry(1, 1, donut), true);
  const multi = { type: 'MultiPolygon', coordinates: [square(0, 0, 2).coordinates, square(10, 10, 2).coordinates] };
  assert.equal(jma.pointInGeometry(11, 11, multi), true);
});

test('features resolve by any name property, or by the numeric id', () => {
  assert.equal(jma.featurePrefectureIndex({ properties: { nam: 'Kumamoto', nam_ja: '熊本県', id: 43 } }), 42);
  assert.equal(jma.featurePrefectureIndex({ properties: { id: 13 } }), 12);
  assert.equal(jma.featurePrefectureIndex({ properties: { name: 'nowhere' } }), null);
});

test('a point without a usable name is placed by its coordinates', () => {
  const geo = { features: [
    { properties: { nam_ja: '熊本県' }, geometry: square(130, 32, 1) },
    { properties: { nam_ja: '大分県' }, geometry: square(131, 32, 1) }
  ] };
  const locate = jma.buildLocator(geo);
  const entries = [{ name: '???', pref: undefined, lat: 32.5, lng: 131.5, level: jma.levelFromScale(40) }];
  const result = jma.computePrefectureMax(entries, null, locate);
  assert.equal(result.get(43).key, '4');
});

test('세분구역: 관측점 이름으로 구역을 정하고 최대진도를 고른다', () => {
    const api = require('../public/js/jma-intensity.js');
    const L3 = api.levelFromText('3'), L5 = api.levelFromText('5-');
    const entries = [
        { name: '石狩市花川', lat: null, lng: null, level: L3 },
        { name: '石狩市聚富', lat: null, lng: null, level: L5 },
        { name: '모르는곳', lat: null, lng: null, level: L3 }
    ];
    const { result, unmatched } = api.computeAreaMax(entries, { 石狩市花川: '石狩地方北部', 石狩市聚富: '石狩地方北部' }, null);
    assert.strictEqual(result.get('石狩地方北部'), L5);
    assert.strictEqual(unmatched, 1);
});

test('세분구역: 실제 데이터 파일 — 192구역, 모든 관측점이 경계 안 구역과 일치', () => {
    const api = require('../public/js/jma-intensity.js');
    const data = JSON.parse(require('fs').readFileSync(__dirname + '/../public/data/jma-areas.json', 'utf8'));
    assert.strictEqual(data.areas.features.length, 192);
    const names = new Set(data.areas.features.map(f => f.properties.name));
    Object.values(data.stations).forEach(area => assert.ok(names.has(area), area));
    const locate = api.buildAreaLocator(data.areas);
    assert.strictEqual(locate(43.17, 141.32), '石狩地方北部');
    assert.strictEqual(locate(35.68, 139.69) && locate(35.68, 139.69).startsWith('東京都'), true);
});

test('일본 kmoni 지진계 관측점 목록: vals와 같은 순서의 1568곳', () => {
    const data = JSON.parse(require('fs').readFileSync(__dirname + '/../public/data/jp-stations-kmoni.json', 'utf8'));
    assert.strictEqual(data.dataVersion, 'v2025.12.27');
    assert.deepStrictEqual(data.fields, ['code', 'name', 'region', 'lat', 'lon']);
    assert.strictEqual(data.stations.length, 1568);
    const keys = new Set();
    data.stations.forEach(([code, name, region, lat, lon]) => {
        assert.match(code, /^[A-Z0-9]+$/);
        assert.ok(name && region);
        assert.ok(lat > 20 && lat < 47 && lon > 122 && lon < 149, `${name} ${lat},${lon}`);
        keys.add(code);
    });
    assert.strictEqual(keys.size, 1568, '관측점 코드가 겹칩니다');
    assert.deepStrictEqual(data.stations[0], ['ABSH01', '雄武', '北海道', 44.528, 142.844]);
    assert.deepStrictEqual(data.stations.at(-1), ['TCGH19', '大田原2', '栃木県', 36.906, 140.112]);
});

test('matchDetail prefers the report that carries observation points over a closer area-only report', () => {
  const eq = { reports: [{ source: 'JMA', time: '2026-12-18T12:54:00Z', lat: 43.7, lng: 147.0 }] };
  const items = [
    { id: 'quick', occurredAt: '2026-12-18T12:54:00Z', latitude: 43.7, longitude: 147.0, points: [{ addr: '網走地方', isArea: true, intensity: '4', scale: 40 }] },
    { id: 'detail', occurredAt: '2026-12-18T12:54:30Z', latitude: 43.7, longitude: 147.0, points: [{ pref: '北海道', addr: '根室市', intensity: '5+', scale: 55, lat: 43.3, lon: 145.6 }] }
  ];
  assert.equal(jma.matchDetail(eq, items).id, 'detail');
});

test('compactGeoJson rounds coordinates and drops consecutive duplicates', () => {
  const data = { features: [{ properties: { name: 'x' }, geometry: { type: 'Polygon', coordinates: [[[140.00001, 35.00001], [140.00002, 35.00002], [141.1234567, 36], [140.00001, 35.00001]]] } }] };
  const out = jma.compactGeoJson(data);
  assert.deepEqual(out.features[0].geometry.coordinates[0], [[140, 35], [141.123, 36], [140, 35]]);
  assert.equal(out.features[0].properties.name, 'x');
});
