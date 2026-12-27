import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parseFdsnText, parseIpmaReports, parseAfricaReports, parseIgpReports, parseCsnReports } from '../src/sources.ts';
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

test('reads BGR rows (14 columns with EventType) and skips explosions', () => {
  const text = `#EventID|Time|Latitude|Longitude|Depth/km|Author|Catalog|Contributor|ContributorID|MagType|Magnitude|MagAuthor|EventLocationName|EventType
bgr2026ziacta|2026-12-23T06:09:32.49|48.243|7.972|10.0|||BGR|bgr2026ziacta|ML|1.0||France|earthquake
bgr2026zzzz|2026-12-23T07:00:00.00|50.1|9.0|1.0|||BGR|bgr2026zzzz|ML|1.2||Germany|explosion
`;
  const reports = parseFdsnText(text, 'BGR', 'Germany region', true);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].id, 'BGR_bgr2026ziacta');
  assert.equal(reports[0].mag, 1);
  assert.equal(reports[0].place, 'France');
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
  assert.deepEqual(removal.bindings, ['ETHZ', 'NIEP', 'KNMI', 'SSN', 'IRSC', 'SGC']);
});

const parityContext = () => vm.createContext({
  Date,
  parseDateValue: (value: string, assumeUtc: boolean) => new Date(assumeUtc && !/[zZ]|[+-]\d\d:\d\d$/.test(value) ? `${value}Z` : value)
}) as Record<string, any>;
const apiText = readFileSync(new URL('../../public/js/api.js', import.meta.url), 'utf8');
const browserParse = (start: string, end: string, name: string) => {
  const context = parityContext();
  vm.runInContext(`${apiText.slice(apiText.indexOf(start), apiText.indexOf(end))}; this.parse = ${name};`, context);
  return context.parse as (data: unknown) => any[];
};
const normalize = (items: any[]) => JSON.parse(JSON.stringify(items));

test('Peru IGP: UTC date and time fields; Worker and browser agree', () => {
  const data = [
    { codigo: '2026-0100', fecha_utc: '2026-12-17', hora_utc: '03:04:05', latitud: '-15.2', longitud: '-72.1', magnitud: '4.1', profundidad: '45', referencia: '26 km al S de Chala, Arequipa' },
    { codigo: '2026-0101', fecha_utc: '2026-12-17', hora_utc: '09:00:00', latitud: -12, longitud: -77, magnitud: 3.2, profundidad: 60, referencia: 'Lima' },
    { codigo: '2026-0102', fecha_local: '16/12/2026', hora_local: '23:30:00', latitud: -10, longitud: -76, magnitud: 3.0, profundidad: 20, referencia: 'Local only' },
    { codigo: 'bad', fecha_utc: '', hora_utc: '', latitud: 0, longitud: 0 }
  ];
  const reports = parseIgpReports(data);
  assert.equal(reports.length, 3);
  assert.equal(reports[0].id, 'IGP_2026-0101');
  assert.equal(reports[2].time, '2026-12-17T03:04:05.000Z');
  assert.equal(reports[1].time, '2026-12-17T04:30:00.000Z', 'local UTC-5 time converted');
  assert.equal(reports[2].depth, 45);
  const browser = browserParse('function requireParsed', 'async function fetchIGP', 'parseIGP')(data)
    .map(item => [item.id, item.time.toISOString(), item.mag, item.depth, item.place]);
  assert.deepEqual(normalize(browser), reports.map(item => [item.id, item.time, item.mag, item.depth, item.place]));
});

test('Peru IGP: timestamp-style date and time fields (1970 epoch-day clock)', () => {
  const data = [
    { codigo: 'x1', idlistasismos: 1, fecha_local: '2026-12-17T00:00:00.000000Z', hora_local: '1970-01-01T22:04:05.000000Z',
      fecha_utc: '2026-12-18T00:00:00.000000Z', hora_utc: '1970-01-01T03:04:05.000000Z', latitud: -15.2, longitud: -72.1, magnitud: 4.1, profundidad: 45, referencia: 'Chala' }
  ];
  const reports = parseIgpReports(data);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].time, '2026-12-18T03:04:05.000Z');
  const browser = browserParse('function requireParsed', 'async function fetchIGP', 'parseIGP')(data);
  assert.equal(browser[0].time.toISOString(), reports[0].time);
});

test('Africa agencies: EMSC features split by auth; Worker and browser agree', () => {
  const data = { features: [
    { id: '1', geometry: { coordinates: [3.1, 36.7, -10] }, properties: { auth: 'SASN', time: '2026-12-17T01:02:03.0Z', mag: 3.4, depth: 10, flynn_region: 'NORTHERN ALGERIA' } },
    { id: '2', geometry: { coordinates: [31.2, 30.0, -12] }, properties: { auth: 'MAD', time: '2026-12-17T05:00:00.0Z', mag: 2.9, depth: 12, flynn_region: 'EGYPT' } },
    { id: '3', geometry: { coordinates: [10, 10, -5] }, properties: { auth: 'GFZ', time: '2026-12-17T06:00:00.0Z', mag: 4.0, depth: 5, flynn_region: 'OTHER' } }
  ] };
  const algeria = parseAfricaReports(data, 'SASN');
  assert.equal(algeria.length, 1);
  assert.equal(algeria[0].id, 'SASN_1');
  assert.equal(algeria[0].depth, 10);
  assert.equal(parseAfricaReports(data, 'MAD')[0].place, 'EGYPT');
  assert.equal(parseAfricaReports(data, 'CRAAG').length, 0);
  const context = parityContext();
  context.numberOrZero = (value: unknown) => (Number.isFinite(Number(value)) ? Number(value) : 0);
  const start = apiText.indexOf('const AFRICA_DEFAULT_PLACE');
  const end = apiText.indexOf('    window.KSH_parseAfricaFeed');
  vm.runInContext(`${apiText.slice(start, end)}; this.parse = parseAfricaFeed;`, context);
  const browser = (context.parse as (features: any[], code: string) => any[])(data.features, 'SASN');
  assert.deepEqual([browser[0].id, browser[0].time.toISOString(), browser[0].mag, browser[0].depth, browser[0].place],
    [algeria[0].id, algeria[0].time, algeria[0].mag, algeria[0].depth, algeria[0].place]);
});

test('Chile CSN: events list with nested magnitude; Worker and browser agree', () => {
  const data = { events: [
    { id: 'a1', utc_date: '2026-12-17 01:02:03', latitude: -33.1, longitude: -71.6, depth: 30, magnitude: { value: 3.4, measure_unit: 'Ml' }, geo_reference: '12 km al NO de Valparaíso' },
    { id: 'a2', utc_time: '2026-12-17 05:00:00', latitude: -20, longitude: -69, depth: 100, magnitude: { value: 4.9 }, geo_reference: 'Tarapacá' }
  ] };
  const reports = parseCsnReports(data);
  assert.equal(reports[0].id, 'CSN_a2');
  assert.equal(reports[1].mag, 3.4);
  const browser = browserParse('function requireParsed', 'async function fetchCSN', 'parseCSN')(data)
    .map(item => [item.id, item.time.toISOString(), item.mag, item.depth, item.place]);
  assert.deepEqual(normalize(browser), reports.map(item => [item.id, item.time, item.mag, item.depth, item.place]));
});

