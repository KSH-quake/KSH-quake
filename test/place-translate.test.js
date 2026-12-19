const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = { window: {}, document: { body: null }, localStorage: { getItem: () => null, setItem() {} }, console };
vm.createContext(context);
vm.runInContext(fs.readFileSync('public/js/place-translate.js', 'utf8'), context);
const api = context.window.KSH_PLACE_TRANSLATE;

test('한자 덩어리는 2자 이상만 찾는다', () => {
    assert.deepEqual([...api.findRuns('신장克孜勒苏주 乌恰현 中')], ['克孜勒苏', '乌恰']);
});

test('검색 결과에서 한국어 이름이 있고 이름이 같은 항목을 고른다', () => {
    const results = [
        { match: { text: '乌恰县乌鲁克恰提乡' }, display: { label: { language: 'ko', value: '엉뚱' } } },
        { match: { text: '乌恰县' }, display: { label: { language: 'ko', value: '우차현' } } }
    ];
    assert.equal(api.pickKorean('乌恰', results), '우차현');
    assert.equal(api.pickKorean('乌恰', [{ match: { text: '乌恰县' }, display: { label: { language: 'en', value: 'Wuqia' } } }]), null);
});

test('뒤에 같은 접미사가 이미 있으면 한국어 이름 끝의 접미사를 뺀다', () => {
    const cache = { 乌恰: { ko: '우차현', at: Date.now() }, 秀林: { ko: '슈린', at: Date.now() } };
    assert.equal(api.substitute('신장 乌恰현', cache), '신장 우차현');
    assert.equal(api.substitute('화롄 秀林향', cache), '화롄 슈린향');
    assert.equal(api.substitute('모르는 地名', cache), '모르는 地名');
});
