import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parseFdsnText, parseIpmaReports } from '../src/sources.ts';
import { buildPruneStatements, buildRemovedSourcesStatement } from '../src/retention.ts';

// NRCan sends 8 columns (shape and values taken from its live FDSN text output).
const nrcan = `#EventID|Time|Latitude|Longitude|Depth/km|MagType|Magnitude|EventLocationName
ca2026ytqi|2026-12-15T11:21:22.000Z|49.5|-132.1|10|Mw'|4.34|202 km W of Port Hardy, BC
ca2026yrms|2026-12-14T20:00:00.000Z|55.0|-119.9|5|MLy|2.91|suspected industry-related, 58 km SSE of Grande Prairie, AB
`;
const standard = `#EventID | Time | Latitude | Longitude | Depth/km | Author | Catalog | Contributor | ContributorID | MagType | Magnitude | MagAuthor | EventLocationName
x1|2026-12-15T01:00:00|35.5|-117.5|7.1|a|b|c|d|ml|2.5|e|Ridgecrest
`;

test('reads the 8-column NRCan layout by header name instead of dropping every row', () => {
  const reports = parseFdsnText(nrcan, 'NRCAN', 'Canada region');
  assert.equal(reports.length, 2);
  assert.equal(reports[0].id, 'NRCAN_ca2026ytqi');
  assert.equal(reports[0].time, '2026-12-15T11:21:22.000Z');
  assert.equal(reports[0].mag, 4.34);
  assert.equal(reports[0].depth, 10);
  assert.equal(reports[0].place, '202 km W of Port Hardy, BC');
});

test('still reads the standard 13-column layout', () => {
  const reports = parseFdsnText(standard, 'SCEDC', 'x');
  assert.equal(reports.length, 1);
  assert.equal(reports[0].mag, 2.5);
  assert.equal(reports[0].place, 'Ridgecrest');
  assert.equal(parseFdsnText(standard.split('\n').slice(1).join('\n'), 'SCEDC', 'x').length, 1); // no header: fixed layout
});

test('the browser parser gives the same events as the Worker parser', () => {
  const apiSource = readFileSync(new URL('../../public/js/api.js', import.meta.url), 'utf8');
  const block = apiSource.slice(apiSource.indexOf('function parseFdsnText'), apiSource.indexOf('window.KSH_parseFdsnText'));
  const context = vm.createContext({
    numberOrZero: (value: unknown) => { const n = parseFloat(String(value)); return Number.isFinite(n) ? n : 0; },
    parseDateValue: (value: string) => new Date(/Z$|[+-]\d\d:\d\d$/.test(value) ? value : `${value}Z`)
  }) as Record<string, any>;
  vm.runInContext(`${block}; this.parse = parseFdsnText;`, context);
  [[nrcan, 'NRCAN'], [standard, 'SCEDC']].forEach(([text, source]) => {
    const browser = (context.parse(text, source, 'p') as any[]).map(item => [item.id, item.time.toISOString(), item.mag, item.depth, item.place, item.lat, item.lng]);
    const worker = parseFdsnText(text, source, 'p').map(item => [item.id, item.time, item.mag, item.depth, item.place, item.lat, item.lng]);
    assert.deepEqual(JSON.parse(JSON.stringify(browser)), worker);
  });
});

test('parses IPMA records, treats its unknown magnitude sentinel as missing, and sorts newest first', () => {
  const data = { data: [
    { eventID: 'older', time: '2026-12-14T12:00:00', lat: 38.7, lon: -9.1, magnitud: '2.1', depth: 8, local: 'Lisbon' },
    { eventID: 'newer', time: '2026-12-15T12:00:00', lat: 37.5, lon: -25.0, magnitud: '-99', depth: 4, local: 'Azores' }
  ] };
  const reports = parseIpmaReports(data);
  assert.equal(reports.length, 2);
  assert.equal(reports[0].id, 'IPMA_newer');
  assert.equal(reports[0].time, '2026-12-15T12:00:00.000Z');
  assert.equal(reports[0].mag, null);
  assert.equal(reports[0].place, 'Azores');
  assert.equal(reports[1].mag, 2.1);

  const apiSource = readFileSync(new URL('../../public/js/api.js', import.meta.url), 'utf8');
  const block = apiSource.slice(apiSource.indexOf('function parseIPMA'), apiSource.indexOf('async function fetchIPMA'));
  const context = vm.createContext({
    Date,
    parseDateValue: (value: string, assumeUtc: boolean) => new Date(assumeUtc && !/[zZ]|[+-]\d\d:\d\d$/.test(value) ? `${value}Z` : value),
    numberOrZero: (value: unknown) => { const number = parseFloat(String(value)); return Number.isFinite(number) ? number : 0; }
  }) as Record<string, any>;
  vm.runInContext(`${block}; this.parse = parseIPMA;`, context);
  const browser = (context.parse(data) as any[]).map(item => [item.id, item.time.toISOString(), item.mag, item.depth, item.place]);
  const worker = reports.map(item => [item.id, item.time, item.mag, item.depth, item.place]);
  assert.deepEqual(JSON.parse(JSON.stringify(browser)), worker);
});

test('events reported only by a removed agency are deleted on prune', () => {
  const removal = buildRemovedSourcesStatement();
  assert.ok(removal.sql.includes('NOT IN'));
  assert.ok(!buildPruneStatements(Date.now()).some(statement => statement.sql.includes('NOT IN')), 'the purge is not part of the periodic cycle');
  assert.deepEqual(removal.bindings, ['ETHZ', 'NIEP', 'KNMI']);
});
