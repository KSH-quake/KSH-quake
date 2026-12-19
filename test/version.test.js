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
