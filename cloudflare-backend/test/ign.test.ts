import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parseIgnRss } from '../src/sources.ts';

// Shape follows the live feed (title with UTC time, geo:lat/geo:long, link with evid). The description wording is assumed.
const xml = `<?xml version="1.0"?><rss><channel>
<item><title>-Info.terremoto: 25/12/2026 8:15:57</title><link>https://www.ign.es/web/ign/portal/ultimos-terremotos?evid=es2026zewaw</link>
<description>Magnitud 2.7 mbLg en ATLÁNTICO-CANARIAS</description><guid>https://www.ign.es/x?evid=es2026zewaw</guid><geo:lat>29.1196</geo:lat><geo:long>-16.3417</geo:long></item>
<item><title>-Info.terremoto: 25/12/2026 4:45:33</title><link>https://www.ign.es/x?evid=es2026zeabc</link>
<description><![CDATA[Magnitud 2,6 mbLg en GOLFO DE CÁDIZ]]></description><geo:lat>36.6869</geo:lat><geo:long>-7.0431</geo:long></item>
<item><title>sin fecha</title><geo:lat>1</geo:lat><geo:long>2</geo:long></item>
</channel></rss>`;

test('parses the IGN RSS feed (UTC time, coordinates, magnitude, region)', () => {
  const reports = parseIgnRss(xml);
  assert.equal(reports.length, 2);
  assert.equal(reports[0].id, 'IGN_es2026zewaw');
  assert.equal(reports[0].time, '2026-12-25T08:15:57.000Z');
  assert.equal(reports[0].mag, 2.7);
  assert.equal(reports[0].place, 'ATLÁNTICO-CANARIAS');
  assert.equal(reports[1].mag, 2.6);
  assert.equal(reports[1].place, 'GOLFO DE CÁDIZ');
  assert.equal(parseIgnRss('').length, 0);
});

test('the browser IGN parser reads the same events as the Worker', () => {
  const apiSource = readFileSync(new URL('../../public/js/api.js', import.meta.url), 'utf8');
  const block = apiSource.match(/function parseIGN[\s\S]*?\n {4}\}\n/);
  assert.ok(block, 'parseIGN not found');
  const context = vm.createContext({}) as Record<string, any>;
  vm.runInContext(`${block[0]}; this.parse = parseIGN;`, context);
  const browser = (context.parse(xml) as any[]).map(item => [item.id, item.time.toISOString(), item.mag, item.place, item.lat, item.lng]);
  const worker = parseIgnRss(xml).map(item => [item.id, item.time, item.mag, item.place, item.lat, item.lng]);
  assert.deepEqual(JSON.parse(JSON.stringify(browser)), worker);
});
