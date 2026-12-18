const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const load = file => {
    const context = vm.createContext({ window: {}, document: { readyState: 'complete', getElementById: () => null, addEventListener() {} }, console });
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
    return context;
};
const utils = load('public/js/utils.js');
const tr = text => utils.translateRegion(text);

test('멕시코 SSN 거리 표기와 주 약어를 번역한다', () => {
    assert.equal(tr('27 km al SUROESTE de PINOTEPA NACIONAL, OAX'), 'PINOTEPA NACIONAL(와하카) 기준 남서쪽 27km 지점');
    assert.equal(tr('5 km al NORTE de CD HIDALGO, CHIS'), 'CD HIDALGO(치아파스) 기준 북쪽 5km 지점');
    assert.equal(tr('98 km al SUR de CD ALTAMIRANO, XYZ'), 'CD ALTAMIRANO, XYZ 기준 남쪽 98km 지점');
});

test('칠레·페루 약어 방향 표기를 번역한다', () => {
    assert.equal(tr('12 km al NO de Valparaíso'), '발파라이소 기준 북서쪽 12km 지점');
    assert.equal(tr('26 km al S de Chala, Arequipa'), 'Chala, 아레키파 기준 남쪽 26km 지점');
});

test('그리스·튀르키예·포르투갈·캐나다 지명을 단어 단위로 번역한다', () => {
    assert.equal(tr('Crete, Greece'), '크레타, 그리스');
    assert.equal(tr('Aegean Sea'), '에게해');
    assert.equal(tr('Malatya (Yeşilyurt)'), '말라티아 (Yeşilyurt)');
    assert.equal(tr('Akdeniz'), '지중해');
    assert.equal(tr('Açores - Faial'), '아조레스 - Faial');
    assert.equal(tr('Vancouver Island, British Columbia'), '밴쿠버섬, 브리티시컬럼비아');
});

test('다른 단어 속에 든 글자는 건드리지 않는다', () => {
    assert.equal(tr('Van Horn, Texas'), 'Van Horn, 텍사스');
    assert.equal(tr('Ordulu'), 'Ordulu');
    assert.equal(tr('Albanian Alps'), 'Albanian Alps');
});

test('기존 번역은 그대로 유지된다', () => {
    assert.equal(tr('10 km SSE of Foo, Alaska'), 'Foo, 알래스카 기준 남남동쪽 10km 해역/지점');
    assert.equal(tr('北海道'), '홋카이도');
});

test('수신 상태 패널: 실패한 기관이 먼저, 시간 표기와 오류 줄임', () => {
    const ui = load('public/js/source-status.js').window.KSH_sourceStatusUi;
    const rows = ui.sortRows([{ code: 'B', ok: true }, { code: 'A', ok: true }, { code: 'Z', ok: false }]);
    assert.equal(rows.map(row => row.code).join(','), 'Z,A,B');
    assert.equal(ui.relativeTime(Date.now() - 5_000), '방금');
    assert.equal(ui.relativeTime(Date.now() - 5 * 60_000), '5분 전');
    assert.equal(ui.relativeTime(Date.now() - 3 * 3600_000), '3시간 전');
    assert.equal(ui.relativeTime(null), '-');
    assert.ok(ui.shortError('x'.repeat(300)).length <= 151);
});
