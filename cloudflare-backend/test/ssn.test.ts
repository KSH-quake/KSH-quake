import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { configureSsn, fetchSsn, parseSsnCatalogCsv, splitCsvLine, ssnUrl } from '../src/ssn.ts';

// Header and row shapes copied from the SSN catalog CSV (www2.ssn.unam.mx:8080/catalogo).
const csv = `Fecha,Hora,Magnitud,Latitud,Longitud,Profundidad,"Referencia de localizacion","Fecha UTC","Hora UTC","Estatus"
2025-09-19,04:44:43,1.2,17.361,-93.217,3.0,"19 km al SUROESTE de PICHUCALCO, CHIS ",2025-09-19,10:44:43,verificado
2025-09-19,05:00:54,no calculable,17.361,-93.221,3.0,"20 km al SUROESTE de PICHUCALCO, CHIS ",2025-09-19,11:00:54,verificado
2025-09-19,05:10:00,4.5,16.0,-98.2,,"10 km al NORTE de X, GRO",2025-09-19,11:10:00,automatico
mala,fila
`;

test('parses SSN catalog rows using the UTC columns, keeping SSN as the only source', () => {
  const reports = parseSsnCatalogCsv(csv);
  assert.equal(reports.length, 3);
  assert.ok(reports.every(report => report.source === 'SSN' && report.id.startsWith('SSN_')));
  assert.equal(reports[0].time, '2025-09-19T11:10:00.000Z'); // newest first, UTC (local 05:10 + 6h)
  assert.equal(reports[2].mag, 1.2);
  assert.equal(reports[2].place, '19 km al SUROESTE de PICHUCALCO, CHIS');
  assert.equal(reports[1].mag, null); // "no calculable"
  assert.equal(reports[0].depth, null);
});

test('rejects a changed catalog layout instead of guessing', () => {
  assert.throws(() => parseSsnCatalogCsv('<html>error</html>'), /header/);
  assert.throws(() => parseSsnCatalogCsv('Fecha,Magnitud,Latitud\n1,2,3'), /columns/);
  assert.deepEqual(splitCsvLine('a,"b, c",""'), ['a', 'b, c', '']);
});

test('is disabled until a download URL is configured, and fills {start}/{end}', async () => {
  configureSsn('');
  await assert.rejects(fetchSsn(async () => csv), /not configured/);
  configureSsn('http://example.test/cat.csv?from={start}&to={end}');
  assert.match(ssnUrl(), /from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}/);
  assert.equal((await fetchSsn(async () => csv)).length, 3);
  configureSsn('');
});

test('the browser parser gives the same events as the Worker parser', () => {
  const apiSource = readFileSync(new URL('../../public/js/api.js', import.meta.url), 'utf8');
  const block = apiSource.slice(apiSource.indexOf('function parseCsvLine'), apiSource.indexOf('async function fetchSSN'));
  const context = vm.createContext({ SOURCE_REPORT_LIMIT: 100 }) as Record<string, any>;
  vm.runInContext(`${block}; this.parse = parseSsnCatalogCsv;`, context);
  const browser = (context.parse(csv) as any[]).map(item => [item.id, item.time.toISOString(), item.mag, item.lat, item.lng]);
  const worker = parseSsnCatalogCsv(csv).map(item => [item.id, item.time, item.mag, item.lat, item.lng]);
  assert.deepEqual(JSON.parse(JSON.stringify(browser)), worker);
});

const rowsJson = JSON.stringify([
  { id: 1, datetime: '2026-12-01 &nbsp; 00:03:11', location: { options: { sortValue: 'BCS' }, value: '12 km al SUROESTE de SAN JOSE DEL CABO, BCS' }, latitude: 22.973, longitude: -109.77,
    depth: { options: { sortValue: '410.6' }, value: '10.6' }, magnitude: { options: {}, value: 1.0 }, datetimeutc: '2026-12-01  &nbsp; 06:03:11' },
  { id: 2, location: { value: 'x' }, latitude: 16.01, longitude: -97.062, depth: { value: '' }, magnitude: { value: 3.7 }, datetimeutc: '2026-12-01  &nbsp; 06:45:44' },
  { id: 3, latitude: 1, longitude: 2, datetimeutc: 'bad' }
]);

test('parses the rows.json the SSN catalog page loads, ignoring sort keys', () => {
  const reports = parseSsnCatalogCsv(rowsJson);
  assert.equal(reports.length, 2);
  assert.equal(reports[0].time, '2026-12-01T06:45:44.000Z');
  assert.equal(reports[0].depth, null);
  assert.equal(reports[1].depth, 10.6); // not the 410.6 sort key
  assert.equal(reports[1].mag, 1);
  assert.equal(reports[1].place, '12 km al SUROESTE de SAN JOSE DEL CABO, BCS');
});

test('the browser parser reads rows.json like the Worker parser', () => {
  const apiSource = readFileSync(new URL('../../public/js/api.js', import.meta.url), 'utf8');
  const block = apiSource.slice(apiSource.indexOf('function parseCsvLine'), apiSource.indexOf('async function fetchSSN'));
  const context = vm.createContext({ SOURCE_REPORT_LIMIT: 100 }) as Record<string, any>;
  vm.runInContext(`${block}; this.parse = parseSsnCatalogCsv;`, context);
  const browser = (context.parse(rowsJson) as any[]).map(item => [item.id, item.time.toISOString(), item.mag, item.depth === '-' ? null : item.depth]);
  const worker = parseSsnCatalogCsv(rowsJson).map(item => [item.id, item.time, item.mag, item.depth]);
  assert.deepEqual(JSON.parse(JSON.stringify(browser)), worker);
});
