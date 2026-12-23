const test = require('node:test');
const assert = require('node:assert/strict');
const { parseStationText } = require('../public/js/seismic-stations.js');

test('parseStationText reads FDSN text rows and skips bad/ended/duplicate stations', () => {
  const text = [
    '#Network | Station | Latitude | Longitude | Elevation | SiteName | StartTime | EndTime',
    'IV|ACATE|40.7|15.9|700|Acate|2015-06-10T00:00:00|',
    'IV|ACATE|40.7|15.9|700|Acate|2015-06-10T00:00:00|',
    'IV|OLD|41|14|10|Old|2001-01-01T00:00:00|2005-01-01T00:00:00',
    'IV|BAD|abc|14|10|Bad|2001-01-01T00:00:00|',
    'GE|WLF|49.66|6.15|295|Walferdange|1993-01-01T00:00:00|2599-12-31T23:59:59'
  ].join('\n');
  const stations = parseStationText(text);
  assert.deepEqual(stations.map(s => s.id), ['IV.ACATE', 'GE.WLF']);
  assert.equal(stations[0].lat, 40.7);
  assert.deepEqual(parseStationText(null), []);
});

test('bundled Raspberry Shake list parses to thousands of active stations', () => {
  const text = require('node:fs').readFileSync(require('node:path').join(__dirname, '../public/data/raspishake-stations.txt'), 'utf8');
  const list = parseStationText(text);
  assert.ok(list.length > 4000);
  assert.ok(list.every(s => s.id.startsWith('AM.') && Math.abs(s.lat) < 85));
});
