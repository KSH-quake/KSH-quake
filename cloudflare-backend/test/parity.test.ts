// Cloudflare mode and the browser's direct-receive mode must show the same list.
// These tests run the Worker code and the browser code on the same input.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { earthquakeSources, limitEventsAcrossSources, limitReportsPerSource, mergeReportsLikeBrowser } from '../src/sources.ts';
import { historyDaysFor } from '../src/retention.ts';
import type { EarthquakeEvent, EarthquakeReport } from '../src/types.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const MIN = 60_000;
const HOUR = 60 * MIN;

// utils.js is a classic browser script; run it in a sandbox and take its functions.
const utils = vm.createContext({ console }) as Record<string, any>;
vm.runInContext(read('../../public/js/utils.js'), utils);

const apiSource = read('../../public/js/api.js');
const apiConstants = vm.createContext({}) as Record<string, any>;
const constantsBlock = apiSource.slice(
  apiSource.indexOf('const FAST_REFRESH_INTERVAL_MS'),
  apiSource.indexOf('const SOURCE_REPORT_LIMIT') + 'const SOURCE_REPORT_LIMIT = 100;'.length
);
vm.runInContext(`${constantsBlock}; this.out = { SOURCE_REFRESH_INTERVAL_MS, SOURCE_REPORT_LIMIT };`, apiConstants);
const direct = apiConstants.out as { SOURCE_REFRESH_INTERVAL_MS: Record<string, number>; SOURCE_REPORT_LIMIT: number };

test('every agency is refreshed on the same schedule in both modes', () => {
  const hub = read('../src/quake-hub.ts');
  const ms = (name: string) => {
    const match = hub.match(new RegExp(`const ${name} = ([0-9_ *]+);`));
    assert.ok(match, `${name} missing in quake-hub.ts`);
    return Function(`return ${match[1].replace(/_/g, '')}`)() as number;
  };
  const fast = ms('FAST_POLL_MS');
  const jma = ms('JMA_POLL_MS');
  const regional = ms('REGIONAL_POLL_MS');
  earthquakeSources.forEach(source => {
    const expected = source.code === 'JMA' ? jma : source.cadence === 'fast' ? fast : regional;
    const actual = direct.SOURCE_REFRESH_INTERVAL_MS[source.code] ?? direct.SOURCE_REFRESH_INTERVAL_MS.default;
    assert.equal(actual, expected, `${source.code} refresh interval differs between Worker and direct mode`);
  });
});

test('direct mode keeps as many reports per agency as the Worker', () => {
  const reports = Array.from({ length: 150 }, (_, index) => ({
    id: `u${index}`, source: 'USGS', time: '', timeMs: Date.now() - index * MIN, lat: 0, lng: 0,
    mag: 3, depth: 5, rawIntensity: null, place: 'p', collectedAt: ''
  })) as EarthquakeReport[];
  assert.equal(limitReportsPerSource(reports).length, direct.SOURCE_REPORT_LIMIT);
});

test('the history windows in the browser match the Worker retention', () => {
  const fn = apiSource.match(/function getSourceHistoryDays[\s\S]*?\n {4}\}/);
  assert.ok(fn, 'getSourceHistoryDays not found');
  const context = vm.createContext({}) as Record<string, any>;
  const consts = apiSource.match(/const (EARTHQUAKE_HISTORY_DAYS|KMA_HISTORY_DAYS|EXTENDED_HISTORY_SOURCE_DAYS) = \d+;/g);
  assert.equal(consts?.length, 3);
  vm.runInContext(consts.join('\n'), context);
  vm.runInContext(`${fn[0]}; this.days = getSourceHistoryDays;`, context);
  earthquakeSources.forEach(source => {
    assert.equal(context.days(source.code), historyDaysFor(source.code), `${source.code} history window differs`);
  });
});

const make = (id: string, source: string, minutesAgo: number, lat: number, lng: number, extra: Partial<EarthquakeReport> = {}): EarthquakeReport => {
  const timeMs = Date.now() - minutesAgo * MIN;
  return {
    id, source, time: new Date(timeMs).toISOString(), timeMs, lat, lng, mag: 4.5, depth: 10,
    rawIntensity: null, place: `${source} ${id}`, collectedAt: '', ...extra
  };
};

const toBrowser = (report: EarthquakeReport) => ({
  id: report.id, source: report.source, time: new Date(report.timeMs), lat: report.lat, lng: report.lng,
  mag: report.mag, depth: report.depth, rawIntensity: report.rawIntensity, place: report.place
});

test('merging agencies gives the same events in the Worker and the browser', () => {
  const reports = [
    make('j1', 'JMA', 20, 35.0, 135.0, { rawIntensity: 40 }),
    make('u1', 'USGS', 19, 35.4, 135.4),
    make('e1', 'EMSC', 18, 35.2, 134.9),
    make('k1', 'KMA', 50, 36.0, 129.0, { rawIntensity: 3 }),
    make('c1', 'CWA', 90, 23.5, 121.3, { rawIntensity: 5 }),
    make('x1', 'CENC', 89, 23.4, 121.2, { rawIntensity: 5 }),
    make('u2', 'USGS', 200, -33.0, -71.0),
    make('n1', 'CENC', 300, 30.0, 103.0, { rawIntensity: 6 })
  ];
  const worker = mergeReportsLikeBrowser(reports);
  const browser = utils.mergeEarthquakes(
    limitReportsPerSource(reports).filter(report => report.place.trim() !== '').map(toBrowser)
  ) as Array<{ id: string; sources: string[]; reports: Array<{ id: string; source: string; rawIntensity: unknown }> }>;

  assert.equal(browser.length, worker.length);
  const summarize = (events: Array<{ id?: string; sources: string[]; reports: Array<{ id: string; source: string; rawIntensity: unknown }> }>) =>
    events.map(event => ({
      sources: [...event.sources].sort(),
      reports: event.reports.map(report => `${report.source}:${report.id}:${report.rawIntensity}`).sort()
    })).sort((left, right) => left.reports.join().localeCompare(right.reports.join()));
  assert.deepEqual(
    JSON.parse(JSON.stringify(summarize(browser))),
    JSON.parse(JSON.stringify(summarize(worker as unknown as Parameters<typeof summarize>[0])))
  );
});

test('both modes cut a long list down to the same events', () => {
  const sources = ['USGS', 'EMSC', 'JMA', 'KMA', 'CENC'];
  const events: EarthquakeEvent[] = [];
  for (let index = 0; index < 900; index += 1) {
    const source = sources[index % (index < 600 ? 2 : sources.length)];
    const report = make(`r${index}`, source, index, (index % 80) - 40, (index % 160) - 80);
    events.push({ ...report, eventKey: `eq_${report.id}`, sources: [source], reports: [report] });
  }
  const worker = limitEventsAcrossSources(events, 600).map(event => event.eventKey);
  const browser = (utils.limitEventsFairly(events.map(event => ({
    ...toBrowser(event), eventKey: event.eventKey, sources: event.sources
  })), 600) as Array<{ eventKey: string }>).map(event => event.eventKey);
  assert.equal(worker.length, 600);
  assert.deepEqual(JSON.parse(JSON.stringify(browser)), worker);
});
