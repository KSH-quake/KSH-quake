const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// 내 위치 표시를 markerPane의 circleMarker로 그리면 그 칸에 캔버스가 생겨 지진계 점의 클릭을 가로챈다(v0.68~v0.75.0 버그).
test('내 위치 점은 DOM 마커로 그린다(지진계 클릭을 막지 않게)', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'map.js'), 'utf8');
    assert.ok(!/circleMarker\([^)]*pane:\s*'markerPane'/.test(source));
    assert.ok(source.includes('ksh-user-dot'));
});
