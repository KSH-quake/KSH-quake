const test = require('node:test');
const assert = require('node:assert/strict');
const reg = require('../public/js/regional-intensity.js');

const row = (name, level, pga = 1) => `<tr><td>${name}</td><td><img src="/img/roma_${level}.png" alt="${level}"></td><td>${pga}</td></tr>`;

test('기상청 진도 상세표: 시·군·구 행을 시·도 이름과 함께 읽고, 시·도 요약 행은 쓰지 않는다', () => {
    const html = `<table><tr><th>행정구역</th><th>진도</th><th>PGA</th></tr>
        ${row('경북 +', 4, 1.06)}${row('울진군', 4, 1.06)}${row('봉화군', 2, 0.09)}${row('경주시', 1, 0.02)}
        ${row('강원 +', 2, 0.2)}${row('삼척시', 2, 0.2)}</table>`;
    const items = reg.parseKmaIntensityPage(html);
    assert.deepEqual(items, [
        { name: '경북 울진군', level: 4 }, { name: '경북 봉화군', level: 2 }, { name: '경북 경주시', level: 1 },
        { name: '강원 삼척시', level: 2 }
    ]);
});

test('기상청 진도 상세표: 지진계에 잡히지 않은 행(진도 Ⅰ, PGA 0.0)은 뺀다', () => {
    const html = `<table>${row('서울 +', 1, 0)}${row('강남구', 1, 0)}${row('경북 +', 1, 0.01)}${row('경주시', 1, 0.01)}${row('울릉군', 1, 0)}</table>`;
    assert.deepEqual(reg.parseKmaIntensityPage(html), [{ name: '경북 경주시', level: 1 }]);
});

test('기상청 진도 상세표: 시·군·구 행이 없으면 시·도 행을 쓰고, 진도 이미지가 없으면 비운다', () => {
    assert.deepEqual(reg.parseKmaIntensityPage(`<table>${row('경북 +', 3, 0.4)}${row('강원 +', 2, 0.1)}</table>`), [
        { name: '경북', level: 3 }, { name: '강원', level: 2 }
    ]);
    assert.deepEqual(reg.parseKmaIntensityPage(`<table>${row('어느시', 2)}</table>`), [{ name: '어느시', level: 2 }]);
    assert.deepEqual(reg.parseKmaIntensityPage('<table><tr><td>없음</td></tr></table>'), []);
    assert.deepEqual(reg.parseKmaIntensityPage(null), []);
});

test('기상청 상세 주소용 시각: 세계시를 한국 표준시 14자리로', () => {
    assert.strictEqual(reg.kmaDetailStamp('2026-12-13T00:05:09Z'), '20261213090509');
    assert.strictEqual(reg.kmaDetailStamp(new Date('2026-12-12T16:00:00Z')), '20261213010000');
    assert.strictEqual(reg.kmaDetailStamp('abc'), null);
});

test('CWA 보고서 상세: 현·시별 진도', () => {
    const items = reg.parseCwaReportDetail({ list: { 花蓮縣: { int: 5, town: {} }, 宜蘭縣: { int: 3 }, 壞資料: { int: 'x' } } });
    assert.deepEqual(items, [{ name: '花蓮縣', level: 5 }, { name: '宜蘭縣', level: 3 }]);
    assert.deepEqual(reg.parseCwaReportDetail({}), []);
    assert.deepEqual(reg.parseCwaReportDetail(null), []);
});

test('지역 묶기: 높은 진도 순, 같은 진도는 가나다순·중복 제거', () => {
    const describe = level => level >= 1 ? { text: `진도 ${level}`, rank: level, color: '#fff', textColor: '#000' } : null;
    const groups = reg.groupAreas([
        { name: '다', level: 2 }, { name: '가', level: 2 }, { name: '가', level: 2 },
        { name: '나', level: 4 }, { name: '없음', level: 0 }
    ], describe);
    assert.deepEqual(groups.map(group => [group.text, group.areas]), [
        ['진도 4', ['나']],
        ['진도 2', ['가', '다']]
    ]);
});

test('대만 현·시 이름: 臺/台 표기와 옛 이름을 맞춰 한국어로', () => {
    assert.strictEqual(reg.twCountyKorean('花蓮縣'), '화롄현');
    assert.strictEqual(reg.twCountyKorean('臺東縣'), '타이둥현');
    assert.strictEqual(reg.twCountyKorean('台東縣'), '타이둥현');
    assert.strictEqual(reg.normalizeTwCounty('桃園縣'), '桃園市');
    assert.strictEqual(reg.twCountyKorean('모르는곳'), '모르는곳');
    assert.strictEqual(Object.keys(reg.TW_COUNTIES_KO).length, 22);
});
