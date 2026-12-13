const test = require('node:test');
const assert = require('node:assert/strict');
const est = require('../public/js/intensity-estimate.js');

test('PGV 추정: 규모가 커지면 커지고, 깊을수록 작아진다', () => {
    assert.ok(est.estimatePgv(5, 10) > est.estimatePgv(4, 10));
    assert.ok(est.estimatePgv(5, 10) > est.estimatePgv(5, 60));
    assert.strictEqual(est.estimatePgv(null, 10), null);
    assert.strictEqual(est.estimatePgv('', 10), null);
});

test('PGV→MMI(Worden 2012): 두 구간 경계(logPGV 0.53)에서 연속', () => {
    const pgv = Math.pow(10, 0.53);
    const below = est.pgvToMmi(pgv * 0.9999);
    const above = est.pgvToMmi(pgv * 1.0001);
    assert.ok(Math.abs(below - above) < 0.01, `${below} vs ${above}`);
    assert.ok(est.pgvToMmi(1) > 3.7 && est.pgvToMmi(1) < 3.9);
});

test('PGV→대만(CWA) 진도: 분급표 경계', () => {
    const cases = [[0.1, '0'], [0.2, '1'], [0.7, '2'], [1.9, '3'], [5.7, '4'], [15, '5-'], [30, '5+'], [50, '6-'], [80, '6+'], [140, '7'], [500, '7']];
    cases.forEach(([pgv, key]) => assert.strictEqual(est.pgvToCwaKey(pgv), key, `PGV ${pgv}`));
});

test('지역 판정: 대만·한국 사각형, 그 밖은 null', () => {
    assert.strictEqual(est.regionOf(24.0, 121.6), 'taiwan');
    assert.strictEqual(est.regionOf(36.1, 129.3), 'korea');
    assert.strictEqual(est.regionOf(35.0, 139.0), null);
    assert.strictEqual(est.regionOf('x', 1), null);
});

const quake = (extra) => ({ lat: 36, lng: 128, mag: 3, depth: '10.0', ...extra });

test('최대진도: 일본은 JMA 발표값(병합 항목의 다른 기관이 대표여도)', () => {
    const jma = est.getHeadlineIntensity(quake({ lat: 35, lng: 139, source: 'USGS', reports: [{ source: 'USGS' }, { source: 'JMA', rawIntensity: 55 }] }));
    assert.deepEqual([jma.country, jma.text, jma.estimated], ['🇯🇵', '6약', false]);
    // JMA 보고가 있는데 진도가 없으면 추정하지 않는다.
    assert.strictEqual(est.getHeadlineIntensity(quake({ lat: 24, lng: 121.6, source: 'JMA', reports: [{ source: 'JMA', rawIntensity: null }] })), null);
});

test('최대진도: 한국은 KMA 표의 진도 우선, 없으면 추정', () => {
    const official = est.getHeadlineIntensity(quake({ source: 'KMA', reports: [{ source: 'KMA', rawIntensity: 4 }] }));
    assert.deepEqual([official.text, official.estimated], ['Ⅳ', false]);
    const guessed = est.getHeadlineIntensity(quake({ source: 'KMA', reports: [{ source: 'KMA', rawIntensity: null }] }));
    assert.strictEqual(guessed.estimated, true);
    assert.match(guessed.text, /^[ⅠⅡⅢⅣⅤⅥⅦⅧⅨ]$/);
    // KMA가 아닌 출처라도 한국 사각형 안이면 추정한다.
    assert.strictEqual(est.getHeadlineIntensity(quake({ source: 'EMSC', reports: [{ source: 'EMSC' }] })).country, '🇰🇷');
});

test('최대진도: 대만은 사각형 안의 지진을 추정, 규모 없으면 표시하지 않음', () => {
    const taiwan = est.getHeadlineIntensity({ lat: 24.0, lng: 121.6, mag: 6.2, depth: '15.0', source: 'USGS', reports: [{ source: 'USGS' }] });
    assert.deepEqual([taiwan.country, taiwan.estimated], ['🇹🇼', true]);
    assert.ok(['5약', '5강', '6약'].includes(taiwan.text), taiwan.text);
    assert.strictEqual(est.getHeadlineIntensity({ lat: 24.0, lng: 121.6, mag: null, depth: '-', source: 'USGS', reports: [{ source: 'USGS' }] }), null);
    assert.strictEqual(est.getHeadlineIntensity({ lat: -20, lng: -70, mag: 5, depth: '30', source: 'USGS', reports: [{ source: 'USGS' }] }), null);
});

test('최대진도: 대만은 CWA 발표값을 추정값보다 우선한다', () => {
    const official = est.getHeadlineIntensity({
        lat: 23.47, lng: 121.30, mag: 3.8, depth: '11.8', source: 'CWA',
        reports: [{ source: 'CWA', rawIntensity: 6 }]
    });
    assert.deepEqual([official.country, official.text, official.estimated], ['🇹🇼', '5강', false]);
});

test('최대진도: CWA 발표 진도가 0이면 추정값으로 대신하지 않고 표시하지 않는다', () => {
    const none = est.getHeadlineIntensity({
        lat: 23.47, lng: 121.30, mag: 5.5, depth: '11.8', source: 'CWA',
        reports: [{ source: 'CWA', rawIntensity: 0 }]
    });
    assert.strictEqual(none, null);
    // 발표값 자체가 없으면 기존처럼 추정한다.
    const guessed = est.getHeadlineIntensity({
        lat: 23.47, lng: 121.30, mag: 5.5, depth: '11.8', source: 'CWA',
        reports: [{ source: 'CWA', rawIntensity: null }]
    });
    assert.strictEqual(guessed.estimated, true);
});

test('지역 진도: JMA 관측점의 최고 발표 진도를 지역 진도로 보고한다', () => {
    const regional = est.getRegionalIntensity({
        reports: [{ source: 'JMA', rawIntensity: null, points: [
            { addr: '熊本市', pref: '熊本県', scale: 45 },
            { addr: '大分市', pref: '大分県', scale: 30 }
        ] }]
    });
    assert.equal(regional.length, 2);
    assert.equal(regional.sort((a, b) => b.level.rank - a.level.rank)[0].level.key, '5-');

    const headline = est.getHeadlineIntensity({
        lat: 32.8, lng: 130.7, mag: 5.4, depth: '10',
        reports: [{ source: 'JMA', rawIntensity: null, points: [
            { addr: '熊本市', pref: '熊本県', scale: 45 }
        ] }]
    });
    assert.deepEqual([headline.text, headline.estimated, headline.country], ['5약', false, '🇯🇵']);
});

test('진도 없음: CENC 보고에 강도 필드가 없으면 추정값으로 속이지 않는다', () => {
    assert.strictEqual(est.getHeadlineIntensity({
        lat: 37.17, lng: 117.90, mag: 3, depth: '10',
        reports: [{ source: 'CENC', rawIntensity: null, regionalIntensity: null }]
    }), null);
});

test('지역 진도: CWA 8/9와 CENC 6+는 원국가 스케일로 판정한다', () => {
    const cwa = est.getRegionalIntensity({
        reports: [{ source: 'CWA', regionalIntensity: [
            { name: '花蓮縣', intensity: 8 },
            { name: '台東縣', intensity: 9 }
        ] }]
    });
    assert.deepEqual(cwa.map(item => item.level.text), ['6강', '7']);

    const cenc = est.getRegionalIntensity({
        reports: [{ source: 'CENC', regionalIntensity: [
            { name: '山东省', intensity: '6+' }
        ] }]
    });
    assert.equal(cenc.length, 1);
    assert.equal(cenc[0].level.text, '6+');
    assert.equal(cenc[0].level.rank, 11);
});

test('지역 진도: 기존 JMA/KMA 스케일은 그대로 해석한다', () => {
    const kma = est.getRegionalIntensity({
        reports: [{ source: 'KMA', regionalIntensity: [
            { name: '경북', intensity: 'Ⅴ' },
            { name: '경남', intensity: 6 }
        ] }]
    });
    assert.deepEqual(kma.map(item => item.level.text), ['Ⅴ', 'Ⅵ']);
});

test('no-intensity 카드 레이아웃은 보고·무보고 두 상태 모두 4칸 행을 사용한다', () => {
    const fs = require('node:fs');
    const css = fs.readFileSync(__dirname + '/../public/css/style.css', 'utf8');
    const ui = fs.readFileSync(__dirname + '/../public/js/ui.js', 'utf8');
    assert.match(css, /\.eq-item\.has-intensity, \.eq-item\.has-no-intensity \{[^}]*60px 58px minmax\(0, 1fr\) 58px/);
    assert.match(ui, /headline \? ' has-intensity' : ' has-no-intensity'/);
});

test('브라우저 병합: 같은 기관 보고가 갱신되면 regionalIntensity를 교체한다', () => {
    const { mergeEarthquakes } = require('../public/js/utils.js');
    const time = new Date('2026-12-13T12:00:00+09:00');
    const merged = mergeEarthquakes([
        { id: 'JMA_1', source: 'JMA', time, lat: 35, lng: 139, mag: 5, depth: '10', rawIntensity: null,
          regionalIntensity: [{ addr: '東京', scale: 30 }], place: 'Tokyo' },
        { id: 'JMA_1', source: 'JMA', time, lat: 35, lng: 139, mag: 5, depth: '10', rawIntensity: null,
          regionalIntensity: [{ addr: '東京', scale: 50 }], place: 'Tokyo' }
    ]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].reports[0].regionalIntensity[0].scale, 50);
});
