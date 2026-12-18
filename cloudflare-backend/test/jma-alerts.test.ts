import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { parseTsunamiHistory, parseLongPeriodFeed, parseLongPeriodXml } from '../src/jma-alerts.ts';

const NOW = Date.parse('2026-12-18T14:00:00Z'); // 23:00 JST

const tsunami = (overrides: Record<string, unknown> = {}) => ({
  code: 552, cancelled: false, issue: { source: '気象庁', time: '2026/12/18 22:40:00', type: 'Focus' },
  areas: [
    { grade: 'Watch', immediate: false, name: '宮城県', firstHeight: { arrivalTime: '2026/12/18 23:30:00', condition: '第１波の到達' }, maxHeight: { description: '１ｍ', value: 1 } },
    { grade: 'MajorWarning', immediate: true, name: '岩手県', firstHeight: { condition: 'ただちに津波来襲と予測' }, maxHeight: { description: '巨大', value: 10 } },
    { grade: 'Warning', immediate: false, name: '青森県太平洋沿岸', maxHeight: { description: '３ｍ' } }
  ],
  ...overrides
});

test('쓰나미: 가장 높은 등급이 먼저, 최신 발표가 해제면 경보 없음', () => {
  const info = parseTsunamiHistory([tsunami()], NOW)!;
  assert.equal(info.maxGrade, 'MajorWarning');
  assert.deepEqual(info.areas.map(area => area.name), ['岩手県', '青森県太平洋沿岸', '宮城県']);
  assert.equal(info.areas[0].immediate, true);
  assert.equal(info.areas[2].arrival, '2026/12/18 23:30:00');
  assert.equal(parseTsunamiHistory([tsunami({ cancelled: true }), tsunami()], NOW), null);
});

test('쓰나미: 24시간이 지났거나 지역이 없으면 없음, 알 수 없는 등급은 예보', () => {
  assert.equal(parseTsunamiHistory([tsunami({ issue: { time: '2026/12/17 20:00:00' } })], NOW), null);
  assert.equal(parseTsunamiHistory([tsunami({ areas: [] })], NOW), null);
  assert.equal(parseTsunamiHistory([], NOW), null);
  assert.equal(parseTsunamiHistory({ not: 'array' }, NOW), null);
  const forecast = parseTsunamiHistory([tsunami({ areas: [{ grade: 'Unknown', name: '千葉県' }] })], NOW)!;
  assert.equal(forecast.maxGrade, 'Unknown');
});

const FEED = `<feed><entry><title>降灰予報（定時）</title><id>https://x/1.xml</id><updated>2026-12-18T13:00:00Z</updated><link type="application/xml" href="https://x/1.xml"/></entry>
<entry><title>長周期地震動に関する観測情報</title><id>https://www.data.jma.go.jp/developer/xml/data/a.xml</id><updated>2026-12-18T13:30:00Z</updated><link type="application/xml" href="https://www.data.jma.go.jp/developer/xml/data/a.xml"/></entry></feed>`;

test('장주기지진동: 피드에서 해당 제목만 골라낸다', () => {
  const entries = parseLongPeriodFeed(FEED);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].url, 'https://www.data.jma.go.jp/developer/xml/data/a.xml');
});

const XML = `<Report><Head><ReportDateTime>2026-12-18T22:50:00+09:00</ReportDateTime></Head><Body>
<Earthquake><OriginTime>2026-12-18T22:38:00+09:00</OriginTime><Hypocenter><Area><Name>三陸沖</Name></Area></Hypocenter><jmx_eb:Magnitude type="Mj" description="M7.0">7.0</jmx_eb:Magnitude></Earthquake>
<Intensity><Observation><MaxInt>5-</MaxInt><MaxLgInt>3</MaxLgInt>
<Pref><Name>岩手県</Name><MaxLgInt>3</MaxLgInt><Area><Name>岩手県沿岸北部</Name><MaxLgInt>3</MaxLgInt></Area><Area><Name>岩手県内陸</Name><MaxLgInt>2</MaxLgInt></Area></Pref>
<Pref><Name>東京都</Name><MaxLgInt>1</MaxLgInt><Area><Name>東京都２３区</Name><MaxLgInt>1</MaxLgInt></Area></Pref>
</Observation></Intensity></Body></Report>`;

test('장주기지진동: 최대 계급·진앙·세분구역별 계급을 읽는다', () => {
  const info = parseLongPeriodXml(XML, 'a')!;
  assert.equal(info.maxLgInt, 3);
  assert.equal(info.hypocenter, '三陸沖');
  assert.equal(info.magnitude, 7);
  assert.deepEqual(info.areas.map(area => [area.name, area.lgInt]), [['岩手県沿岸北部', 3], ['岩手県内陸', 2], ['東京都２３区', 1]]);
  assert.equal(parseLongPeriodXml('<Report></Report>', 'b'), null);
});

const loadBrowser = () => {
  const context = vm.createContext({ window: {}, document: { readyState: 'complete', getElementById: () => null }, console, Date }) as any;
  vm.runInContext(readFileSync(new URL('../../public/js/jma-alerts.js', import.meta.url), 'utf8'), context);
  return context.window.KSH_JMA_ALERTS;
};

test('쓰나미 해석: 브라우저(직접 수신)와 Worker가 같은 결과를 낸다', () => {
  const browser = loadBrowser();
  const now = Date.now();
  const jst = (msAgo: number) => new Date(now - msAgo + 9 * 3600_000).toISOString().slice(0, 19).replace('T', ' ').replace(/-/g, '/');
  const cases = [
    [tsunami({ issue: { time: jst(3600_000) } })],
    [tsunami({ issue: { time: jst(3600_000) }, cancelled: true })],
    [tsunami({ issue: { time: jst(3600_000) }, areas: [{ grade: 'Unknown', name: '千葉県' }] })],
    [],
    [tsunami({ issue: { time: jst(30 * 3600_000) } })]
  ];
  cases.forEach(history => {
    assert.equal(JSON.stringify(browser.parseTsunamiHistory(history, now)), JSON.stringify(parseTsunamiHistory(history, now)));
  });
  assert.ok(parseTsunamiHistory(cases[0], now), '1시간 전 발표는 활성');
});

test('표시용 한국어: 높이, 도달 상태, 도도부현 이름', () => {
  const browser = loadBrowser();
  assert.equal(browser.koreanHeight('１０ｍ超'), '10m 초과');
  assert.equal(browser.koreanHeight('巨大'), '거대(10m 초과)');
  assert.equal(browser.koreanCondition('ただちに津波来襲と予測'), '즉시 도달 예상');
  assert.equal(browser.koreanArea('伊豆諸島'), '伊豆 제도');
  const context = vm.createContext({ window: {}, document: { readyState: 'complete', getElementById: () => null }, console, Date }) as any;
  context.window.KSH_JMA_INTENSITY = { prefectureKorean: (name: string) => (name.startsWith('青森県') ? { korean: '아오모리현', consumed: 3 } : null) };
  vm.runInContext(readFileSync(new URL('../../public/js/jma-alerts.js', import.meta.url), 'utf8'), context);
  assert.equal(context.window.KSH_JMA_ALERTS.koreanArea('青森県太平洋沿岸'), '아오모리현 태평양 연안');
});
