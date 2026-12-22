const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeUrl, parseMessage, colorForMmi } = require('../public/js/relay-stations.js');

test('normalizeUrl accepts only ws/wss addresses', () => {
  assert.equal(normalizeUrl(' wss://relay.example.com/ws '), 'wss://relay.example.com/ws');
  assert.equal(normalizeUrl('https://x.com'), '');
  assert.equal(normalizeUrl('javascript:alert(1)'), '');
  assert.equal(normalizeUrl(''), '');
});

test('parseMessage reads relay snapshots and drops bad rows', () => {
  const ok = { type: 'relay:IV.ACATE', region: 'IV.ACATE', latitude: 40.7, longitude: 15.9, mmi: 2.4, pga: 0.8, pgv: null };
  const rows = parseMessage(JSON.stringify([ok, { ...ok, type: '' }, { ...ok, latitude: 99 }, { ...ok, mmi: 'x' }, null]));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].pga, 0.8);
  assert.equal(rows[0].pgv, null);
  assert.deepEqual(parseMessage('garbage'), []);
});

test('colorForMmi steps up with intensity', () => {
  assert.notEqual(colorForMmi(1), colorForMmi(5));
  assert.equal(colorForMmi(9), '#a4161a');
});
