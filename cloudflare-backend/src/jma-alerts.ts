// Japan tsunami information (P2P地震情報 code 552, mirrors JMA) and long-period ground motion
// observations (気象庁 XML feed, VXSE62). Stateless: the Worker edge-caches the result for the
// browser, so the Durable Object (and its free-tier write quota) is never involved.
import { fetchJson, fetchText } from './sources.ts';

export type TsunamiGrade = 'MajorWarning' | 'Warning' | 'Watch' | 'Unknown';
export type TsunamiArea = {
  name: string;
  grade: TsunamiGrade;
  immediate: boolean;
  arrival: string | null;
  condition: string | null;
  maxHeight: string | null;
};
export type TsunamiInfo = { issuedAt: string; areas: TsunamiArea[]; maxGrade: TsunamiGrade };
export type LongPeriodInfo = {
  id: string;
  reportedAt: string | null;
  originTime: string | null;
  hypocenter: string | null;
  magnitude: number | null;
  lat: number | null;
  lng: number | null;
  maxLgInt: number;
  areas: Array<{ name: string; lgInt: number }>;
};
export type JmaAlerts = {
  tsunami: TsunamiInfo | null;
  longPeriod: LongPeriodInfo[];
  errors: { tsunami?: string; longPeriod?: string };
  fetchedAt: string;
};

const GRADE_RANK: Record<TsunamiGrade, number> = { MajorWarning: 4, Warning: 3, Watch: 2, Unknown: 1 };
const TSUNAMI_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const LONG_PERIOD_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const P2P_TSUNAMI_URL = 'https://api.p2pquake.net/v2/history?codes=552&limit=10';
export const JMA_LONG_FEED_URL = 'https://www.data.jma.go.jp/developer/xml/feed/eqvol_l.xml';

// P2P times are Japan time ("2026/12/18 22:40:00.000"); keep them as written so the page shows the same clock as KST.
const normalizeGrade = (value: unknown): TsunamiGrade =>
  value === 'MajorWarning' || value === 'Warning' || value === 'Watch' ? value : 'Unknown';

const jstToMs = (value: unknown): number => {
  const match = /^(\d{4})[/-](\d{2})[/-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(value ?? ''));
  return match ? Date.parse(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}+09:00`) : NaN;
};

// history: newest first. The newest information decides: a cancellation (or an old one) means no active tsunami alert.
export const parseTsunamiHistory = (history: unknown, now = Date.now()): TsunamiInfo | null => {
  const list = Array.isArray(history) ? history.filter((item: any) => item && item.code === 552) : [];
  const latest: any = list[0];
  if (!latest || latest.cancelled === true) return null;
  const time = jstToMs(latest.issue?.time ?? latest.time);
  if (!Number.isFinite(time) || now - time > TSUNAMI_MAX_AGE_MS) return null;
  const areas: TsunamiArea[] = (Array.isArray(latest.areas) ? latest.areas : [])
    .filter((area: any) => area && typeof area.name === 'string')
    .map((area: any) => ({
      name: area.name,
      grade: normalizeGrade(area.grade),
      immediate: area.immediate === true,
      arrival: area.firstHeight?.arrivalTime || null,
      condition: area.firstHeight?.condition || null,
      maxHeight: area.maxHeight?.description || null
    }))
    .sort((left: TsunamiArea, right: TsunamiArea) => GRADE_RANK[right.grade] - GRADE_RANK[left.grade]);
  if (!areas.length) return null;
  return {
    issuedAt: String(latest.issue?.time ?? latest.time),
    areas,
    maxGrade: areas.reduce((top: TsunamiGrade, area: TsunamiArea) => (GRADE_RANK[area.grade] > GRADE_RANK[top] ? area.grade : top), 'Unknown' as TsunamiGrade)
  };
};

const tag = (xml: string, name: string): string | null => {
  const match = new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`).exec(xml);
  return match ? match[1].trim() : null;
};

// Atom feed: newest-first entries whose title starts with the given text → their XML urls.
export const parseFeedEntries = (xml: string, titlePrefix: string): Array<{ url: string; updated: string | null }> =>
  [...String(xml).matchAll(/<entry>([\s\S]*?)<\/entry>/g)]
    .filter(entry => (tag(entry[1], 'title') || '').startsWith(titlePrefix))
    .map(entry => ({
      url: /<link[^>]*href="([^"]+)"/.exec(entry[1])?.[1] || tag(entry[1], 'id') || '',
      updated: tag(entry[1], 'updated')
    }))
    .filter(entry => /^https?:\/\//.test(entry.url));

export const parseLongPeriodFeed = (xml: string) => parseFeedEntries(xml, '長周期地震動に関する観測情報');
export const parseTsunamiFeed = (xml: string) => parseFeedEntries(xml, '津波警報・注意報・予報');

// 津波警報・注意報・予報 (VTSE41). Kind names decide the grade; "津波なし" and cancellations are not active.
export const parseTsunamiXml = (xml: string, now = Date.now()): TsunamiInfo | null => {
  const head = /<Head>([\s\S]*?)<\/Head>/.exec(xml)?.[1] || '';
  const title = tag(head, 'Title') || '';
  const reportedAt = tag(head, 'ReportDateTime');
  if (/解除|取消/.test(title) || tag(head, 'InfoType') === '取消') return null;
  const time = Date.parse(reportedAt || '');
  if (!Number.isFinite(time) || now - time > TSUNAMI_MAX_AGE_MS) return null;
  const areas: TsunamiArea[] = [...xml.matchAll(/<Item>([\s\S]*?)<\/Item>/g)].flatMap(item => {
    const body = item[1];
    const name = tag(/<Area>([\s\S]*?)<\/Area>/.exec(body)?.[1] || '', 'Name');
    const kind = /<Kind>\s*<Name>([^<]*)<\/Name>/.exec(body)?.[1] || '';
    const grade: TsunamiGrade | null = kind.includes('大津波警報') ? 'MajorWarning'
      : kind.includes('津波警報') ? 'Warning' : kind.includes('津波注意報') ? 'Watch' : kind.includes('津波予報') ? 'Unknown' : null;
    if (!name || !grade) return [];
    const condition = tag(body, 'Condition');
    return [{
      name, grade,
      immediate: Boolean(condition && condition.includes('ただちに')),
      arrival: tag(body, 'ArrivalTime'),
      condition,
      maxHeight: /<(?:[\w-]+:)?TsunamiHeight[^>]*description="([^"]*)"/.exec(body)?.[1] || null
    }];
  }).sort((left, right) => GRADE_RANK[right.grade] - GRADE_RANK[left.grade]);
  if (!areas.length) return null;
  return {
    issuedAt: reportedAt || '',
    areas,
    maxGrade: areas.reduce((top: TsunamiGrade, area: TsunamiArea) => (GRADE_RANK[area.grade] > GRADE_RANK[top] ? area.grade : top), 'Unknown' as TsunamiGrade)
  };
};

export const parseLongPeriodXml = (xml: string, id: string): LongPeriodInfo | null => {
  const intensity = /<Intensity>([\s\S]*?)<\/Intensity>/.exec(xml)?.[1];
  if (!intensity) return null;
  const maxLgInt = Number.parseInt(tag(intensity, 'MaxLgInt') || '', 10);
  const areas = [...intensity.matchAll(/<Area>([\s\S]*?)<\/Area>/g)]
    .map(area => ({ name: tag(area[1], 'Name') || '', lgInt: Number.parseInt(tag(area[1], 'MaxLgInt') || '', 10) }))
    .filter(area => area.name && Number.isFinite(area.lgInt) && area.lgInt >= 1)
    .sort((left, right) => right.lgInt - left.lgInt);
  const top = Number.isFinite(maxLgInt) ? maxLgInt : (areas[0]?.lgInt ?? NaN);
  if (!Number.isFinite(top) || top < 1) return null;
  const earthquake = /<Earthquake>([\s\S]*?)<\/Earthquake>/.exec(xml)?.[1] || '';
  const magnitude = Number.parseFloat(tag(earthquake, 'Magnitude') || '');
  const coordinate = /^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/.exec(tag(earthquake, 'Coordinate') || '');
  return {
    id,
    lat: coordinate ? Number.parseFloat(coordinate[1]) : null,
    lng: coordinate ? Number.parseFloat(coordinate[2]) : null,
    reportedAt: tag(xml, 'ReportDateTime'),
    originTime: tag(earthquake, 'OriginTime'),
    hypocenter: tag(/<Hypocenter>([\s\S]*?)<\/Hypocenter>/.exec(earthquake)?.[1] || '', 'Name'),
    magnitude: Number.isFinite(magnitude) ? magnitude : null,
    maxLgInt: top,
    areas
  };
};

const FEED_OPTIONS = { accept: 'application/xml,text/xml,*/*', timeoutMs: 10_000, deadlineMs: 12_000 };

const fetchFromFeed = async (now: number): Promise<{ tsunami: TsunamiInfo | null; longPeriod: LongPeriodInfo[] }> => {
  const feed = await fetchText(JMA_LONG_FEED_URL, FEED_OPTIONS);
  const tsunamiEntry = parseTsunamiFeed(feed)[0];
  const longEntries = parseLongPeriodFeed(feed)
    .filter(entry => !entry.updated || now - Date.parse(entry.updated) <= LONG_PERIOD_MAX_AGE_MS)
    .slice(0, 3);
  const [tsunami, longPeriod] = await Promise.all([
    tsunamiEntry ? fetchText(tsunamiEntry.url, FEED_OPTIONS).then(xml => parseTsunamiXml(xml, now)) : Promise.resolve(null),
    Promise.allSettled(longEntries.map(async entry => parseLongPeriodXml(await fetchText(entry.url, FEED_OPTIONS), entry.url)))
      .then(results => results.flatMap(result => (result.status === 'fulfilled' && result.value ? [result.value] : [])))
  ]);
  return { tsunami, longPeriod };
};

// The JMA feed is the source of truth (it also carries 津波予報). P2P is only a fallback when the feed cannot be read.
export const fetchJmaAlerts = async (now = Date.now()): Promise<JmaAlerts> => {
  const errors: JmaAlerts['errors'] = {};
  let tsunami: TsunamiInfo | null = null;
  let longPeriod: LongPeriodInfo[] = [];
  try {
    ({ tsunami, longPeriod } = await fetchFromFeed(now));
  } catch (error) {
    errors.longPeriod = error instanceof Error ? error.message : String(error);
    try {
      tsunami = parseTsunamiHistory(await fetchJson(P2P_TSUNAMI_URL, { timeoutMs: 9_000, deadlineMs: 11_000 }), now);
    } catch (fallbackError) {
      errors.tsunami = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
    }
  }
  return { tsunami, longPeriod, errors, fetchedAt: new Date(now).toISOString() };
};
