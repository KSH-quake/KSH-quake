const test = require('node:test');
const assert = require('node:assert/strict');
const { shouldZoomOut } = require('../public/js/follow.js');

test('follow only zooms out, and ignores tiny differences', () => {
    assert.equal(shouldZoomOut(8, 6.5), true);
    assert.equal(shouldZoomOut(8, 7.9), false);
    assert.equal(shouldZoomOut(6, 7), false);
    assert.equal(shouldZoomOut(NaN, 5), false);
});
