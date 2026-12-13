const test = require('node:test');
const assert = require('node:assert/strict');
const reg = require('../public/js/regional-intensity.js');

const row = (name, level) => `<tr><td>${name}</td><td><img src="/img/roma_${level}.png" alt="${level}"></td><td>12.3</td></tr>`;

test('기상청 진도 상세표: 시·도 행의 진도를 읽는다', () => {
    const html = `<table><tr><th>지역</th><th>진도</th><th>PGA</th></tr>
        ${row('경북', 4)}${row('대구', 3)}${row('경북', 2)}${row('경북 경주시', 5)}</table>`;
    const items = reg.parseKmaIntensityPage(html);
    assert.deepEqual(items.sort((a, b) => a.name.localeCompare(b.name, 'ko')), [
        { name: '경북', level: 4 },
        { name: '대구', level: 3 }
    ]);
});

test('기상청 진도 상세표: 시·도 행이 없으면 모든 행을 쓰고, 진도 이미지가 없으면 비운다', () => {
    const items = reg.parseKmaIntensityPage(`<table>${row('어느시', 2)}</table>`);
    assert.deepEqual(items, [{ name: '어느시', level: 2 }]);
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
