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

// Atom feed: newest-first entries titled 長周期地震動に関する観測情報 → their XML urls.
export const parseLongPeriodFeed = (xml: string): Array<{ url: string; updated: string | null }> =>
  [...String(xml).matchAll(/<entry>([\s\S]*?)<\/entry>/g)]
    .filter(entry => /<title>\s*長周期地震動に関する観測情報/.test(entry[1]))
    .map(entry => ({
      url: /<link[^>]*href="([^"]+)"/.exec(entry[1])?.[1] || tag(entry[1], 'id') || '',
      updated: tag(entry[1], 'updated')
    }))
    .filter(entry => /^https?:\/\//.test(entry.url));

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
  return {
    id,
    reportedAt: tag(xml, 'ReportDateTime'),
    originTime: tag(earthquake, 'OriginTime'),
    hypocenter: tag(/<Hypocenter>([\s\S]*?)<\/Hypocenter>/.exec(earthquake)?.[1] || '', 'Name'),
    magnitude: Number.isFinite(magnitude) ? magnitude : null,
    maxLgInt: top,
    areas
  };
};

const fetchLongPeriod = async (now: number): Promise<LongPeriodInfo[]> => {
  const feed = parseLongPeriodFeed(await fetchText(JMA_LONG_FEED_URL, { accept: 'application/xml,text/xml,*/*', timeoutMs: 10_000, deadlineMs: 12_000 }));
  const recent = feed
    .filter(entry => !entry.updated || now - Date.parse(entry.updated) <= LONG_PERIOD_MAX_AGE_MS)
    .slice(0, 3);
  const settled = await Promise.allSettled(recent.map(async entry =>
    parseLongPeriodXml(await fetchText(entry.url, { accept: 'application/xml,text/xml,*/*', timeoutMs: 10_000, deadlineMs: 12_000 }), entry.url)));
  return settled.flatMap(result => (result.status === 'fulfilled' && result.value ? [result.value] : []));
};

export const fetchJmaAlerts = async (now = Date.now()): Promise<JmaAlerts> => {
  const errors: JmaAlerts['errors'] = {};
  const [tsunami, longPeriod] = await Promise.all([
    fetchJson(P2P_TSUNAMI_URL, { timeoutMs: 9_000, deadlineMs: 11_000 })
      .then(history => parseTsunamiHistory(history, now))
      .catch(error => { errors.tsunami = error instanceof Error ? error.message : String(error); return null; }),
    fetchLongPeriod(now)
      .catch(error => { errors.longPeriod = error instanceof Error ? error.message : String(error); return [] as LongPeriodInfo[]; })
  ]);
  return { tsunami, longPeriod, errors, fetchedAt: new Date(now).toISOString() };
};
