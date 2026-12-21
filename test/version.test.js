const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('설정창에 보이는 버전이 CHANGELOG 맨 위 항목과 같다', () => {
    const changelog = fs.readFileSync('CHANGELOG.md', 'utf8');
    const top = /^## v(\d+\.\d+\.\d+)/m.exec(changelog)[1];
    const constants = fs.readFileSync('public/js/constants.js', 'utf8');
    const shown = /window\.KSH_VERSION = '([^']+)'/.exec(constants)[1];
    assert.equal(shown, top);
});

test('index.html의 자체 스크립트·CSS 캐시 버전(?v=)이 앱 버전과 같다', () => {
    const html = fs.readFileSync('index.html', 'utf8');
    const shown = /window\.KSH_VERSION = '([^']+)'/.exec(fs.readFileSync('public/js/constants.js', 'utf8'))[1];
    const stale = [...html.matchAll(/public\/(?:js|css)\/[\w\-./]+\?v=([\w.\-]+)/g)].filter(match => match[1] !== shown).map(match => match[0]);
    assert.deepEqual(stale, [], '버전을 올릴 때 index.html의 ?v= 값도 함께 올려야 브라우저가 새 파일을 받습니다.');
});
