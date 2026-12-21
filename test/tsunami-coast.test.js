const test = require('node:test');
const assert = require('node:assert/strict');
const coast = require('../public/js/tsunami-coast.js');

test('gradeByArea keeps the highest grade per forecast area', () => {
  const grades = coast.gradeByArea({ areas: [
    { name: '石川県能登', grade: 'Warning' }, { name: '石川県能登', grade: 'MajorWarning' },
    { name: '新潟県佐渡', grade: 'Watch' }, { name: 'x', grade: 'Bogus' }
  ] });
  assert.equal(grades.get('石川県能登'), 'MajorWarning');
  assert.equal(grades.get('新潟県佐渡'), 'Watch');
  assert.equal(grades.has('x'), false);
  assert.equal(coast.gradeByArea(null).size, 0);
});

test('pickCoasts selects only announced areas and attaches grades', () => {
  const features = [
    { properties: { name: '石川県能登' }, geometry: { type: 'LineString', coordinates: [] } },
    { properties: { name: '愛知県外海' }, geometry: { type: 'LineString', coordinates: [] } },
    null
  ];
  const out = coast.pickCoasts(features, new Map([['石川県能登', 'Warning']]));
  assert.equal(out.length, 1);
  assert.equal(out[0].properties.grade, 'Warning');
});
