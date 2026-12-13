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

test('최대진도: 중국은 CENC 발표 진도(로마 숫자)를 표시한다', () => {
    const cenc = est.getHeadlineIntensity({
        lat: 30.0, lng: 103.0, mag: 5.0, depth: '10', source: 'CENC',
        reports: [{ source: 'CENC', rawIntensity: 5 }]
    });
    assert.deepEqual([cenc.country, cenc.agency, cenc.text, cenc.estimated], ['🇨🇳', 'CENC', 'Ⅴ', false]);
    // 중국 지진센터는 Ⅻ(12)까지 쓴다.
    const big = est.describeLevel('cenc', 12);
    assert.strictEqual(big.text, 'Ⅻ');
    assert.strictEqual(est.describeLevel('cenc', 0), null);
});

test('최대진도: 여러 기관이 있으면 JMA, CWA, KMA, CENC 순으로 우선한다', () => {
    const base = { lat: 35, lng: 139, mag: 5, depth: '10', source: 'USGS' };
    const withJma = est.getHeadlineIntensity({ ...base, reports: [{ source: 'CENC', rawIntensity: 6 }, { source: 'JMA', rawIntensity: 40 }] });
    assert.strictEqual(withJma.agency, 'JMA');
    const taiwan = { lat: 23.5, lng: 121.3, mag: 5, depth: '10', source: 'USGS' };
    const withCwa = est.getHeadlineIntensity({ ...taiwan, reports: [{ source: 'CENC', rawIntensity: 6 }, { source: 'CWA', rawIntensity: 5 }] });
    assert.strictEqual(withCwa.agency, 'CWA');
    const korea = { lat: 36, lng: 128, mag: 4, depth: '10', source: 'USGS' };
    const withKma = est.getHeadlineIntensity({ ...korea, reports: [{ source: 'CENC', rawIntensity: 6 }, { source: 'KMA', rawIntensity: 3 }] });
    assert.strictEqual(withKma.agency, 'KMA');
});

test('describeLevel: 기관별 단계 이름', () => {
    assert.strictEqual(est.describeLevel('kma', 4).text, 'Ⅳ');
    assert.strictEqual(est.describeLevel('cwa', 6).text, '5강');
    assert.strictEqual(est.describeLevel('cwa', 0), null);
    assert.strictEqual(est.describeLevel('nope', 3), null);
});
