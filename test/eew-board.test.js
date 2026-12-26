const test = require('node:test');
const assert = require('node:assert/strict');
const { summarize, partition, elapsedText, nextShakeState, MIN_STATIONS, HOLD_MS } = require('../public/js/eew-board.js');

test('summarize sorts by value and drops unusable rows', () => {
  const s = summarize([
    { value: 1.2, label: '1', color: '#55a7ff' }, { value: 3.4, label: '3', color: '#d9dc45' },
    { value: NaN, label: '2' }, { value: 2, label: null }, null, { value: 2.1, label: '2' }
  ]);
  assert.equal(s.total, 3);
  assert.equal(s.top.label, '3');
  assert.deepEqual(s.rows.map(r => r.label), ['3', '2', '1']);
});

test('summarize caps rows and reports how many are hidden', () => {
  const many = Array.from({ length: 100 }, (_, i) => ({ value: i / 10, label: String(i) }));
  const s = summarize(many, 80);
  assert.equal(s.rows.length, 80);
  assert.equal(s.hidden, 20);
  assert.deepEqual(summarize(null), { total: 0, strong: 0, top: null, rows: [], hidden: 0 });
});

test('elapsedText counts mm:ss from the announcement', () => {
  assert.equal(elapsedText(0, 65_000), '01:05');
  assert.equal(elapsedText(5000, 1000), '00:00');
});

test('summarize counts intensity 1+ stations separately from detected zero-intensity ones', () => {
  const s = summarize([{ value: 1.4, label: '1' }, { value: 0.1, label: '0' }, { value: -0.5, label: '0' }]);
  assert.equal(s.total, 3);
  assert.equal(s.strong, 1);
  assert.deepEqual(s.rows.map(r => r.label), ['1', '0', '0']);
});

test('shake board opens on enough intensity-1 stations or a detection and closes after the hold time', () => {
  let state = { active: false, since: 0, until: 0 };
  state = nextShakeState(state, 1000, { strong: MIN_STATIONS - 1, detected: false });
  assert.equal(state.active, false);
  state = nextShakeState(state, 2000, { strong: MIN_STATIONS, detected: false });
  assert.equal(state.active, true);
  assert.equal(state.since, 2000);
  state = nextShakeState(state, 5000, { strong: 0, detected: true });
  assert.equal(state.since, 2000);
  assert.equal(state.until, 5000 + HOLD_MS);
  state = nextShakeState(state, 5000 + HOLD_MS - 1, { strong: 0, detected: false });
  assert.equal(state.active, true);
  state = nextShakeState(state, 5000 + HOLD_MS + 1, { strong: 0, detected: false });
  assert.equal(state.active, false);
});

test('partition splits detected events into separate groups and leaves other observed stations apart', () => {
  const items = [
    { key: 'a1', value: 0.1, label: '0', name: 'A1' }, { key: 'a2', value: 0.2, label: '0', name: 'A2' },
    { key: 'b1', value: -0.4, label: '0', name: 'B1' }, { key: 'b2', value: 0.0, label: '0', name: 'B2' },
    { key: 'c1', value: 1.6, label: '2', name: 'C1' }, { key: 'd1', value: 0.1, label: '0', name: 'D1' }
  ];
  const { detected, observed } = partition(items, [{ id: 1, memberIds: ['a1', 'a2'] }, { id: 2, memberIds: ['b1', 'b2'] }]);
  assert.equal(detected.length, 2);
  assert.deepEqual(detected[0].rows.map(r => r.name), ['A2', 'A1']);
  assert.deepEqual(detected[1].rows.map(r => r.name), ['B2', 'B1']);
  assert.deepEqual(observed.map(r => r.name), ['C1']);
});
