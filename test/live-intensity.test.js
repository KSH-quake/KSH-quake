const test = require('node:test');
const assert = require('node:assert/strict');
const { summarize } = require('../public/js/live-intensity.js');

const item = (country, label, value, extra = {}) => ({ country, label, value, key: `${country}${Math.random()}`, ...extra });

test('나라별로 계급 수를 센다: 4가 2곳이면 4칸에 2', () => {
  const [jp] = summarize([item('JP', '4', 3.8), item('JP', '4', 3.7), item('JP', '1', 0.9)]);
  assert.equal(jp.country, 'JP');
  assert.equal(jp.counts[0], 1);
  assert.equal(jp.counts[3], 2);
  assert.equal(jp.total, 3);
  assert.equal(jp.maxIndex, 3);
});

test('진도 1 미만(라벨 없음·0)은 세지 않아 위젯이 생기지 않는다', () => {
  assert.deepEqual(summarize([item('JP', '0', 0.2), item('KR', null, 0.1)]), []);
});

test('여러 나라는 나라마다 하나씩, 한국은 MMI 12단계', () => {
  const list = summarize([item('JP', '2', 1.8), item('KR', '2', 1.6, { mmi: 3.2 }), item('KR', '3', 2.9, { mmi: 5.0 })]);
  assert.deepEqual(list.map(entry => entry.country), ['KR', 'JP']);
  assert.equal(list[0].counts.length, 12);
  assert.equal(list[0].counts[2], 1); // MMI 3 → Ⅲ
  assert.equal(list[0].counts[4], 1); // MMI 5 → Ⅴ
  assert.equal(list[1].counts.length, 9);
});
