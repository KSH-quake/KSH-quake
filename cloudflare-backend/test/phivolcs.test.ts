import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePhivolcsRows, parsePhivolcsTime } from '../src/sources.ts';

const row = (when: string, lat: string, lng: string, depth: string, mag: string, place: string, href = '2026_1211_1130_B1.html') =>
  `<tr><td><a href="Earthquake_Information/${href}">${when}</a></td><td>${lat}</td><td>${lng}</td><td>${depth}</td><td>${mag}</td><td>${place}</td></tr>`;

// Layout copied from the visible structure of the agency page: a header row,
// then one row per earthquake, all inside an outer layout table.
const page = (rows: string) => `<html><body><table><tr><td>
  <table><tr><th>Date - Time (Philippine Time)</th><th>Latitude</th><th>Longitude</th><th>Depth</th><th>Mag</th><th>Location</th></tr>
  ${rows}
  </table></td></tr></table></body></html>`;

test('parses the PST time string as UTC+8', () => {
  assert.equal(parsePhivolcsTime('11 December 2026 - 07:30 PM'), '2026-12-11T19:30:00+08:00');
  assert.equal(parsePhivolcsTime('01 December 2026 - 12:05 AM'), '2026-12-01T00:05:00+08:00');
  assert.equal(parsePhivolcsTime('01 December 2026 - 12:05 PM'), '2026-12-01T12:05:00+08:00');
  assert.equal(parsePhivolcsTime('5 January 2027 – 9:14 am'), '2027-01-05T09:14:00+08:00');
  assert.equal(parsePhivolcsTime('not a date'), null);
});

test('parses rows, newest first, and keeps the Korean-visible fields', () => {
  const html = page([
    row('11 December 2026 - 07:24 PM', '6.60', '126.48', '191', '2.3', '045 km S 82° E of Generoso (Davao Oriental)', 'b.html'),
    row('11 December 2026 - 07:30 PM', '9.98', '126.09', '033', '1.9', '005 km S 27° E of Burgos (Surigao Del Norte)', 'a.html')
  ].join('\n'));
  const reports = parsePhivolcsRows(html);
  assert.deepEqual(reports.map(report => report.id), ['PHIVOLCS_a', 'PHIVOLCS_b']);
  assert.equal(reports[0].mag, 1.9);
  assert.equal(reports[0].depth, 33);
  assert.equal(reports[0].lat, 9.98);
  assert.equal(reports[0].time, new Date('2026-12-11T11:30:00Z').toISOString());
  assert.match(reports[0].place, /^Philippines: 005 km S/);
});

test('tolerates non-breaking spaces and tags inside cells', () => {
  const html = page(row('11&nbsp;December&nbsp;2026&nbsp;-&nbsp;07:30&nbsp;PM', '9.98', '126.09', '033', '<b>1.9</b>', 'Burgos&nbsp;(Surigao Del Norte)'));
  const [report] = parsePhivolcsRows(html);
  assert.equal(report.mag, 1.9);
  assert.equal(report.place, 'Philippines: Burgos (Surigao Del Norte)');
});

test('a page without earthquake rows yields no reports (callers must treat that as a failure)', () => {
  assert.deepEqual(parsePhivolcsRows('<html><body>Access Denied</body></html>'), []);
  assert.deepEqual(parsePhivolcsRows(page('')), []);
});

test('skips rows with an unreadable date or coordinates', () => {
  const html = page([
    row('yesterday', '9.98', '126.09', '033', '1.9', 'x', 'bad1.html'),
    row('11 December 2026 - 07:30 PM', 'n/a', '126.09', '033', '1.9', 'x', 'bad2.html'),
    row('11 December 2026 - 07:30 PM', '9.98', '126.09', '033', '1.9', 'ok', 'good.html')
  ].join(''));
  assert.deepEqual(parsePhivolcsRows(html).map(report => report.id), ['PHIVOLCS_good']);
});
