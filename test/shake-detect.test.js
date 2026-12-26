const test = require('node:test');
const assert = require('node:assert/strict');
const { ShakeDetector, SOURCES, levelOf, holdMs, distanceKm } = require('../public/js/shake-detect.js');

// 위도·경도 0.09° ≈ 10km 간격의 격자 관측점
function grid(n = 5) {
  const out = [];
  for (let i = 0; i < n; i += 1) for (let j = 0; j < n; j += 1) out.push({ id: `s${i}${j}`, lat: 35 + i * 0.09, lng: 135 + j * 0.11, label: `점${i}${j}` });
  return out;
}
function run(detector, stations, seconds, valueOf, t0 = 0) {
  for (let t = 0; t <= seconds; t += 1) detector.feed(stations.map(s => ({ ...s, value: valueOf(s, t) })), t0 + t * 1000);
}
const make = () => { const events = []; return { events, d: new ShakeDetector({ ...SOURCES.kmoni }, e => events.push(e)) }; };

test('distanceKm is roughly right', () => {
  assert.ok(Math.abs(distanceKm(35, 135, 36, 135) - 111) < 2);
});

test('quiet network produces no events', () => {
  const { events, d } = make();
  run(d, grid(), 30, () => -2.5);
  assert.equal(events.length, 0);
});

test('a spreading rise in neighbouring stations starts one event and ends it later', () => {
  const { events, d } = make();
  const stations = grid();
  const wave = new Set(['s11', 's12', 's13', 's21', 's22', 's23', 's31', 's32', 's33']);
  run(d, stations, 40, (s, t) => (wave.has(s.id) && t >= 15 ? (t < 25 ? -0.2 : -2.4) : -2.5));
  const starts = events.filter(e => e.type === 'start');
  assert.equal(starts.length, 1);
  assert.ok(starts[0].event.count >= 4);
  assert.ok(starts[0].event.maxValue >= -1);
  assert.ok(Number.isFinite(starts[0].event.lat));
  // 한참 뒤 끝난다
  run(d, stations, 200, () => -2.5, 41_000);
  assert.ok(events.some(e => e.type === 'end'));
});

test('a single noisy station with no rising neighbours is ignored', () => {
  const { events, d } = make();
  run(d, grid(), 30, (s, t) => (s.id === 's22' && t >= 15 ? 0 : -2.5));
  assert.equal(events.filter(e => e.type === 'start').length, 0);
});

test('an always-high station is excluded as an outlier and never alerts', () => {
  const { events, d } = make();
  run(d, grid(), 40, (s, t) => (s.id === 's22' ? 4.0 : -2.5));
  assert.equal(events.length, 0);
  assert.equal(d.stations.get('s22').excluded, true);
});

test('event strength only goes up and upgrades notify once per level', () => {
  const { events, d } = make();
  const stations = grid();
  const wave = ['s11', 's12', 's21', 's22', 's23', 's32']; // 지진파가 한 곳씩 퍼져 나간다
  const startAt = id => 15 + wave.indexOf(id) * 2;
  run(d, stations, 70, (s, t) => (wave.includes(s.id) && t >= startAt(s.id) ? (t < 30 ? -0.5 : t < 45 ? 1.5 : -2.5) : -2.5));
  const levels = events.filter(e => e.type === 'start' || e.type === 'upgrade').map(e => e.event.level);
  assert.ok(levels.length >= 2);
  assert.deepEqual(levels, [...levels].sort((a, b) => a - b));
  assert.equal(new Set(levels).size, levels.length);
});


test('helpers', () => {
  assert.equal(levelOf(-3), -1);
  assert.equal(levelOf(-1.2), 0);
  assert.equal(levelOf(5.2), 4);
  assert.ok(holdMs(-3) === 15_000 && holdMs(10) === 90_000);
});

test('two neighbouring stations are enough, but only after the rise lasts the confirmation time', () => {
  const brief = make();
  const stations = grid(3);
  const pair = new Set(['s11', 's12']);
  run(brief.d, stations, 40, (s, t) => (pair.has(s.id) && t >= 15 && t < 17 ? 0 : -2.5));
  assert.equal(brief.events.filter(e => e.type === 'start').length, 0, '2초짜리 상승은 오탐으로 본다');
  const lasting = make();
  run(lasting.d, stations, 40, (s, t) => (pair.has(s.id) && t >= 15 ? 0 : -2.5));
  const starts = lasting.events.filter(e => e.type === 'start');
  assert.equal(starts.length, 1);
  assert.equal(starts[0].event.count, 2);
});

test('a detection that does not spread for 5 seconds is switched off and its stations are muted for a while', () => {
  const { events, d } = make();
  const stations = grid(3);
  const pair = new Set(['s11', 's12']);
  run(d, stations, 40, (s, t) => (pair.has(s.id) && t >= 15 ? -0.5 : -2.5));
  const starts = events.filter(e => e.type === 'start');
  const ends = events.filter(e => e.type === 'end');
  assert.equal(starts.length, 1);
  assert.ok(ends.length >= 1, '퍼지지 않으면 감지가 꺼진다');
  assert.equal(d.memberIds().size, 0);
  // 꺼진 뒤 바로 다시 감지하지 않는다(30초 쉬기)
  assert.equal(events.filter(e => e.type === 'start').length, 1);
});

test('a detection that keeps spreading stays on, and one that already reached intensity 1 is kept even without spreading', () => {
  const spreading = make();
  const stations = grid(3);
  const order = ['s11', 's12', 's21', 's22', 's10'];
  run(spreading.d, stations, 28, (s, t) => (order.includes(s.id) && t >= 15 + order.indexOf(s.id) * 2 ? -0.5 : -2.5));
  assert.ok(spreading.d.memberIds().size >= 4);
  const strong = make();
  const pair = new Set(['s11', 's12']);
  run(strong.d, stations, 40, (s, t) => (pair.has(s.id) && t >= 15 ? 1.4 : -2.5));
  assert.equal(strong.d.memberIds().size, 2);
});
