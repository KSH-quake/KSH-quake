import { historyDaysFor } from './retention.ts';
import type { EarthquakeEvent, EarthquakeReport } from './types';

// Match the original browser collector: a source that cannot answer inside
// seven seconds must not hold up the whole merged earthquake response.
const FETCH_TIMEOUT_MS = 10_000;
const DAY_MS = 24 * 60 * 60 * 1_000;

export type EarthquakeSource = {
  code: string;
  cadence: 'fast' | 'regional';
  fetcher: () => Promise<EarthquakeReport[]>;
};

const numberOrNull = (value: unknown): number | null => {
  const number = Number.parseFloat(String(value ?? '').replace(/[^\d.\-]/g, ''));
  return Number.isFinite(number) ? number : null;
};

const normalizeTime = (value: unknown, assumeUtc = false, assumeJst = false): { iso: string; ms: number } | null => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    const ms = value < 1_000_000_000_000 ? value * 1000 : value;
    return Number.isFinite(ms) ? { iso: new Date(ms).toISOString(), ms } : null;
  }
  let text = String(value).trim()
    .replace(/^(\d{4})[./](\d{1,2})[./](\d{1,2})/, '$1-$2-$3');
  if (/^\d{4}-\d{2}-\d{2} \d{2}/.test(text)) text = text.replace(' ', 'T');
  if ((assumeUtc || assumeJst) && /^\d{4}-\d{2}-\d{2}T/.test(text) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(text)) {
    text += assumeJst ? '+09:00' : 'Z';
  }
  // SCEDC emits four decimal places; browsers retain only milliseconds.
  text = text.replace(/(\.\d{3})\d+(?=Z$|[+-]\d{2}:?\d{2}$)/, '$1');
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? { iso: new Date(ms).toISOString(), ms } : null;
};

const makeReport = (value: {
  id: unknown; source: string; time: unknown; assumeUtc?: boolean; assumeJst?: boolean; lat: unknown; lng: unknown;
  mag?: unknown; depth?: unknown; rawIntensity?: unknown; place?: unknown;
}): EarthquakeReport | null => {
  const when = normalizeTime(value.time, value.assumeUtc, value.assumeJst);
  const lat = numberOrNull(value.lat);
  const lng = numberOrNull(value.lng);
  if (!value.id || !when || lat === null || lng === null || lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  const rawDepth = value.depth;
  const depth = rawDepth === null || rawDepth === undefined || rawDepth === '-'
    ? null : numberOrNull(rawDepth);
  return {
    id: String(value.id), source: value.source, time: when.iso, timeMs: when.ms, lat, lng,
    mag: numberOrNull(value.mag), depth: depth === null ? null : Math.abs(depth),
    rawIntensity: value.rawIntensity ?? null,
    place: String(value.place || '위치 정보 없음').trim(),
    collectedAt: new Date().toISOString()
  };
};

type FetchOptions = {
  accept?: string;
  skipDirect?: boolean;
  cacheBust?: boolean;
  timeoutMs?: number;
  deadlineMs?: number;
  allowEmpty?: boolean;
  latin1?: boolean; // ISO-8859-1 page (SSN catalog): never fall back to EUC-KR
  // Return false for a response that arrived but is not the expected page
  // (a proxy error page, a captcha, a changed layout). fetchText then moves on
  // to the next route instead of returning something that parses to nothing.
  validate?: (text: string) => boolean;
};

const withCacheBust = (url: string) => `${url}${url.includes('?') ? '&' : '?'}_=${Date.now()}`;

const proxyUrlsFor = (url: string, skipDirect = false) => {
  const proxies = [
    `https://proxy.cors.dev/${url}`,
    `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
    `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(url)}`
  ];
  return skipDirect ? proxies : [url, ...proxies];
};

// This is api.js's direct-then-proxy, seven-second collection policy. It is
// important for providers that reject one network origin but accept another.
// weather.go.kr pages are EUC-KR; most other sources are UTF-8. Try UTF-8 first, then EUC-KR.
export const decodeBody = (bytes: ArrayBuffer, latin1 = false): string => {
  if (latin1) return new TextDecoder('iso-8859-1').decode(bytes);
  const utf8 = new TextDecoder('utf-8').decode(bytes);
  return utf8.includes('\uFFFD') ? new TextDecoder('euc-kr').decode(bytes) : utf8;
};

export const fetchText = async (url: string, options: FetchOptions = {}): Promise<string> => {
  const target = options.cacheBust ? withCacheBust(url) : url;
  const deadline = Date.now() + (options.deadlineMs || 30_000);
  let lastError: unknown = null;
  for (const attempt of proxyUrlsFor(target, options.skipDirect)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Math.min(options.timeoutMs || FETCH_TIMEOUT_MS, remaining));
    try {
      const response = await fetch(attempt, {
        cache: 'no-store',
        headers: { Accept: options.accept || 'application/json,text/plain,*/*' },
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = decodeBody(await response.arrayBuffer(), options.latin1);
      if (!text.trim() && options.allowEmpty) return '';
      if (text.trim()) {
        if (!options.validate || options.validate(text)) return text;
        // Say which route answered and what it looked like, so a failing feed can be diagnosed from /health.
        lastError = new Error(`unexpected response content from ${new URL(attempt).host} (${text.length} chars: ${text.replace(/\s+/g, ' ').slice(0, 80)})`);
      } else {
        lastError = new Error('empty response');
      }
    } catch (error) {
      lastError = error;
    } finally {
      clearTimeout(timeout);
    }
  }
  throw lastError || new Error('7초 안에 응답하지 않았습니다.');
};

export const fetchJson = async (url: string, options: FetchOptions = {}): Promise<any> => JSON.parse(await fetchText(url, {
  ...options,
  accept: options.accept || 'application/json,text/plain,*/*'
}));

const fromGeoJson = (source: string, data: any, placeDefault: string, preferFlynnRegion = false): EarthquakeReport[] =>
  (data?.features || []).map((feature: any) => makeReport({
    id: `${source}_${feature.id || feature.properties?.eventid || feature.properties?.eventId || feature.properties?.id || feature.properties?.publicID || `${feature.properties?.time || feature.properties?.Time}_${feature.geometry?.coordinates?.[1]}_${feature.geometry?.coordinates?.[0]}`}`,
    source,
    time: feature.properties?.time || feature.properties?.Time,
    assumeUtc: true,
    lat: feature.geometry?.coordinates?.[1],
    lng: feature.geometry?.coordinates?.[0],
    mag: feature.properties?.mag ?? feature.properties?.magnitude ?? feature.properties?.Magnitude,
    depth: feature.properties?.depth ?? feature.geometry?.coordinates?.[2],
    place: preferFlynnRegion
      ? feature.properties?.flynn_region || feature.properties?.place || placeDefault
      : feature.properties?.place || feature.properties?.flynn_region || feature.properties?.eventLocationName || placeDefault
  })).filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null);

const dateDaysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 10);

const koreaDateDaysAgo = (days: number) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(Date.now() - days * DAY_MS));
  const value = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
};

const parseKmaIntensity = (value: unknown): number | null => {
  const numerals = ['Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅴ', 'Ⅵ', 'Ⅶ', 'Ⅷ', 'Ⅸ'];
  for (let index = numerals.length - 1; index >= 0; index -= 1) {
    if (String(value).includes(numerals[index])) return index + 1;
  }
  return null;
};

const fetchKma = async (): Promise<EarthquakeReport[]> => {
  const params = new URLSearchParams({
    schOption: '', xls: '0', startTm: koreaDateDaysAgo(30), endTm: koreaDateDaysAgo(0),
    startSize: '', endSize: '', startLat: '', endLat: '', startLon: '', endLon: '',
    lat: '', lon: '', dist: '', keyword: '', dpType: 'a'
  });
  const html = await fetchText(`https://www.weather.go.kr/w/earthquake-volcano/search/korea.do?${params}`, {
    skipDirect: true, cacheBust: true, accept: 'text/html,application/xhtml+xml,*/*'
  });
  const table = html.match(/<table\b[^>]*\bid\s*=\s*["']excel_body["'][^>]*>[\s\S]*?<\/table>/i);
  if (!table) throw new Error('KMA result table not found');
  const text = (value: string) => value.replace(/<br\s*\/?\s*>/gi, ' ').replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
  return (table[0].match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || []).map(row => {
    const values = (row.match(/<td\b[^>]*>[\s\S]*?<\/td>/gi) || []).map(text);
    const time = values[1]?.match(/(\d{4})\/(\d{2})\/(\d{2})\s+(\d{2}:\d{2}:\d{2})/);
    if (values.length < 8 || !time) return null;

    // KMA's table layout is: result number, occurrence time, magnitude,
    // depth, intensity, latitude, longitude, location. Keep this explicit:
    // using columns 3/4 as magnitude/depth produced impossible M13/M20 cards.
    const magnitude = numberOrNull(values[2]);
    const depth = numberOrNull(values[3]);
    if (magnitude === null || magnitude < 0 || magnitude > 10 || depth === null || depth < 0 || depth > 800) return null;
    return makeReport({
      id: `KMA_${time[1]}${time[2]}${time[3]}${time[4].replaceAll(':', '')}`,
      source: 'KMA', time: `${time[1]}-${time[2]}-${time[3]}T${time[4]}+09:00`,
      lat: values[5], lng: values[6], mag: magnitude, depth, rawIntensity: parseKmaIntensity(values[4]), place: values[7]
    });
  }).filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null);
};

const fetchJma = async (): Promise<EarthquakeReport[]> => {
  const data = await fetchJson('https://api.p2pquake.net/v2/history?codes=551&limit=100');
  return (Array.isArray(data) ? data : []).map((record: any) => {
    const hypocenter = record.earthquake?.hypocenter || {};
    return makeReport({ id: `JMA_${record.id}`, source: 'JMA', time: record.earthquake?.time, assumeJst: true, lat: hypocenter.latitude,
      lng: hypocenter.longitude, mag: hypocenter.magnitude === -1 ? null : hypocenter.magnitude,
      depth: hypocenter.depth, rawIntensity: record.earthquake?.maxScale, place: hypocenter.name || '일본 인근' });
  }).filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null);
};

// CWA's reports are published without a token through ExpTech's public Core
// API.  The records retain the CWA report ID and its 0–9 maximum-intensity
// scale, so the UI can distinguish an official Taiwan value from an estimate.
export const parseCwaReports = (data: unknown): EarthquakeReport[] =>
  (Array.isArray(data) ? data : []).map((record: any) => makeReport({
    id: record?.id || record?.identifier ? `CWA_${record.id || record.identifier}` : null,
    source: 'CWA',
    time: record?.time,
    lat: record?.lat ?? record?.epicenterLat,
    lng: record?.lon ?? record?.epicenterLon,
    mag: record?.mag ?? record?.magnitudeValue,
    depth: record?.depth,
    rawIntensity: record?.int,
    place: record?.loc || record?.location || 'Taiwan region'
  })).filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null);

const fetchCwa = async (): Promise<EarthquakeReport[]> =>
  parseCwaReports(await fetchJson('https://api.core.exptech.dev/api/v2/eq/report?limit=300'));

const chinaStandardTime = (value: unknown) => {
  const text = String(value ?? '').trim().replace(' ', 'T');
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(text)
    ? `${text}+08:00`
    : text;
};

// CENC's recent-report feed is exposed by Wolfx in CENC's native fields.
// It is not an EEW-only endpoint: it retains the 50 latest reviewed/automatic
// earthquake reports, ordered by publication time.
export const parseCencReports = (data: unknown): EarthquakeReport[] =>
  Object.values((data && typeof data === 'object') ? data as Record<string, unknown> : {})
    .map((record: any) => makeReport({
      id: record?.EventID ? `CENC_${record.EventID}` : null,
      source: 'CENC',
      time: chinaStandardTime(record?.time),
      lat: record?.latitude,
      lng: record?.longitude,
      mag: record?.magnitude,
      depth: record?.depth,
      rawIntensity: record?.intensity,
      place: record?.location || record?.placeName || 'China region'
    }))
    .filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null);

const fetchCenc = async (): Promise<EarthquakeReport[]> =>
  parseCencReports(await fetchJson('https://api.wolfx.jp/cenc_eqlist.json'));

// FDSN "text" output has 13 columns by default, but some services (NRCan) send 8 with the
// header "#EventID|Time|Latitude|Longitude|Depth/km|MagType|Magnitude|EventLocationName".
// Columns are therefore found by header name, and the 13-column layout is the fallback.
export const parseFdsnText = (body: string, source: string, placeDefault: string, earthquakeOnly = false): EarthquakeReport[] => {
  const lines = body.split(/\r?\n/).filter(line => line.trim() !== '');
  const headerLine = lines.find(line => line.startsWith('#') && line.includes('|')) || '';
  const names = headerLine.replace(/^#\s*/, '').split('|').map(value => value.trim().toLowerCase());
  const find = (...candidates: string[]) => candidates.map(name => names.indexOf(name)).find(index => index >= 0) ?? -1;
  const at = names.length >= 6 && find('eventid') >= 0
    ? { id: find('eventid'), time: find('time'), lat: find('latitude'), lng: find('longitude'), depth: find('depth/km', 'depth'),
        mag: find('magnitude'), place: find('eventlocationname'), type: find('eventtype'), min: names.length }
    : { id: 0, time: 1, lat: 2, lng: 3, depth: 4, mag: 10, place: 12, type: 13, min: 13 };
  return lines.filter(line => !line.startsWith('#')).map(line => {
    const column = line.split('|').map(value => value.trim());
    if (column.length < at.min) return null;
    const type = at.type >= 0 ? column[at.type] : '';
    if (earthquakeOnly && type && !type.toLowerCase().includes('earthquake')) return null;
    return makeReport({ id: `${source}_${column[at.id]}`, source, time: column[at.time], assumeUtc: true, lat: column[at.lat],
      lng: column[at.lng], depth: column[at.depth], mag: at.mag >= 0 ? column[at.mag] : null, place: (at.place >= 0 && column[at.place]) || placeDefault });
  }).filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null);
};

// 줄은 있는데 한 건도 못 읽으면 주소나 형식이 다른 것이므로 빈 목록 대신 원인을 오류로 알린다(지진만 거르는 기관은 제외).
const assertFdsnParsed = (body: string, reports: EarthquakeReport[], source: string, earthquakeOnly: boolean): EarthquakeReport[] => {
  if (!earthquakeOnly && reports.length === 0) {
    const lines = String(body).split(/\r?\n/).filter(line => line.trim() && !line.trim().startsWith('#'));
    if (lines.length > 0) throw new Error(`${source} unexpected content (${lines.length} lines): ${lines[0].slice(0, 80)}`);
  }
  return reports;
};

const fetchFdsnText = async (url: string, source: string, placeDefault: string, earthquakeOnly = false): Promise<EarthquakeReport[]> =>
  fetchText(url, { accept: 'text/plain,*/*', allowEmpty: true })
    .then(body => assertFdsnParsed(body, parseFdsnText(body, source, placeDefault, earthquakeOnly), source, earthquakeOnly));

const fdsnStartDate = (days = 30) => dateDaysAgo(days);
const fdsn = (
  source: string, host: string, place: string, explicitMidnight = false,
  earthquakeOnly = false, extra = '', historyDays = 30,
  fetchOptions: Pick<FetchOptions, 'timeoutMs' | 'deadlineMs'> = {}
) => async () => {
  const startDate = fdsnStartDate(historyDays);
  const start = explicitMidnight ? `${startDate}T00:00:00` : startDate;
  const body = await fetchText(`${host}?format=text&starttime=${start}&limit=100&orderby=time${extra}`, {
    accept: 'text/plain,*/*', allowEmpty: true, ...fetchOptions
  });
  return assertFdsnParsed(body, parseFdsnText(body, source, place, earthquakeOnly), source, earthquakeOnly);
};

// South Africa's SASN is picked out of the EMSC Africa-area feed by its `auth` field; the other African events are added to EMSC. EMSC does not list the other African agencies under their own names. One request is shared for a minute.
export const AFRICA_AGENCIES = ['SASN'] as const;
const AFRICA_DEFAULT_PLACE: Record<string, string> = { SASN: '남아프리카공화국 인근' };
export const parseAfricaReports = (data: any, code: string): EarthquakeReport[] =>
  (Array.isArray(data?.features) ? data.features : [])
    .filter((feature: any) => String(feature?.properties?.auth || '').toUpperCase() === code)
    .map((feature: any) => makeReport({
      id: `${code}_${feature.id || feature.properties?.unid || feature.properties?.source_id}`, source: code,
      time: feature.properties?.time, assumeUtc: true,
      lat: feature.geometry?.coordinates?.[1], lng: feature.geometry?.coordinates?.[0], mag: feature.properties?.mag,
      depth: feature.properties?.depth ?? feature.geometry?.coordinates?.[2],
      place: feature.properties?.flynn_region || AFRICA_DEFAULT_PLACE[code]
    }))
    .filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null);

let africaFeed: { at: number; promise: Promise<any> } | null = null;
const loadAfricaFeed = (): Promise<any> => {
  if (africaFeed && Date.now() - africaFeed.at < 60_000) return africaFeed.promise;
  const url = `https://www.seismicportal.eu/fdsnws/event/1/query?format=json&start=${fdsnStartDate(historyDaysFor('CNRST'))}&limit=500&minlatitude=-36&maxlatitude=38&minlongitude=-20&maxlongitude=53&orderby=time`;
  const promise = fetchJson(url);
  promise.catch(() => { if (africaFeed && africaFeed.promise === promise) africaFeed = null; });
  africaFeed = { at: Date.now(), promise };
  return promise;
};
const africaSource = (code: string) => ({ code, cadence: 'regional' as const, fetcher: async () => parseAfricaReports(await loadAfricaFeed(), code) });

// eida2 answers quickly with the same NOAIG catalog; the main node (eida) often hangs, so it is the fallback.
const NOA_NODES = ['https://eida2.gein.noa.gr', 'https://eida.gein.noa.gr'];
const fetchNoa = async (): Promise<EarthquakeReport[]> => {
  let lastError: unknown = null;
  for (const node of NOA_NODES) {
    try {
      const body = await fetchText(`${node}/fdsnws/event/1/query?format=text&starttime=${fdsnStartDate()}&limit=100&orderby=time`, {
        accept: 'text/plain,*/*', allowEmpty: true, timeoutMs: 12_000, deadlineMs: 30_000
      });
      const reports = parseFdsnText(body, 'NOA', 'Greece region', true);
      if (reports.length) return reports;
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError) throw lastError;
  return [];
};

// SCEDC is collected in the background poll, not on the browser request path.
const fetchScedc = async (): Promise<EarthquakeReport[]> => {
  const url = `https://service.scedc.caltech.edu/fdsnws/event/1/query?format=text&starttime=${fdsnStartDate()}&limit=100&orderby=time`;
  const body = await fetchText(url, { accept: 'text/plain,*/*', timeoutMs: 10_000, deadlineMs: 30_000, allowEmpty: true });
  return body.split(/\r?\n/).filter(line => line && !line.startsWith('#')).map(line => {
    const column = line.split('|').map(value => value.trim());
    if (column.length < 13) return null;
    return makeReport({ id: `SCEDC_${column[0]}`, source: 'SCEDC', time: column[1], assumeUtc: true, lat: column[2],
      lng: column[3], depth: column[4], mag: column[10], place: column[12] || 'Southern California region' });
  }).filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null);
};

const fetchGeoNet = async (): Promise<EarthquakeReport[]> => {
  const data = await fetchJson('https://api.geonet.org.nz/quake?MMI=0');
  return (data?.features || []).map((feature: any) => makeReport({
    id: `GEONET_${feature.properties?.publicID || feature.id}`, source: 'GEONET', time: feature.properties?.time,
    lat: feature.geometry?.coordinates?.[1], lng: feature.geometry?.coordinates?.[0],
    mag: feature.properties?.magnitude, depth: feature.properties?.depth, place: feature.properties?.locality || '뉴질랜드 인근'
  })).filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null).slice(0, 100);
};

const fetchBmkg = async (): Promise<EarthquakeReport[]> => {
  // M5+ list, felt-earthquake list and the latest single event, merged; one feed alone is enough.
  const feeds = await Promise.allSettled(['gempaterkini', 'gempadirasakan', 'autogempa']
    .map(name => fetchJson(`https://data.bmkg.go.id/DataMKG/TEWS/${name}.json`)));
  if (feeds.every(feed => feed.status === 'rejected')) throw (feeds[0] as PromiseRejectedResult).reason;
  const records = feeds.flatMap((feed: any) => {
    if (feed.status !== 'fulfilled') return [];
    const gempa = feed.value?.Infogempa?.gempa;
    return Array.isArray(gempa) ? gempa : (gempa ? [gempa] : []);
  });
  const parseBmkgCoordinate = (value: unknown) => {
    const text = String(value || '').trim();
    const number = Number.parseFloat(text.replace(',', '.'));
    if (!Number.isFinite(number)) return null;
    return /\b(LS|S|BB|W)\b/i.test(text) ? -Math.abs(number) : Math.abs(number);
  };
  return records.map((record: any, index: number) => {
    const coord = String(record.Coordinates || '').split(',').map(numberOrNull);
    const lat = coord[0] ?? parseBmkgCoordinate(record.Lintang);
    const lng = coord[1] ?? parseBmkgCoordinate(record.Bujur);
    return makeReport({ id: `BMKG_${record.DateTime || `${record.Tanggal || ''}_${record.Jam || ''}_${index}`}`,
      source: 'BMKG', time: record.DateTime, lat, lng, mag: record.Magnitude, depth: record.Kedalaman,
      place: record.Wilayah || '인도네시아 인근' });
  }).filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null);
};

// AFAD (Türkiye) public JSON API; times are UTC.
const fetchAfad = async (): Promise<EarthquakeReport[]> => {
  const stamp = (date: Date) => date.toISOString().slice(0, 19);
  const end = new Date();
  const start = new Date(end.getTime() - 30 * 24 * 60 * 60 * 1_000);
  const data = await fetchJson(`https://servisnet.afad.gov.tr/apigateway/deprem/apiv2/event/filter?start=${stamp(start)}&end=${stamp(end)}&orderby=timedesc&limit=100`);
  return (Array.isArray(data) ? data : []).map((record: any) => makeReport({
    id: `AFAD_${record.eventID}`, source: 'AFAD', time: record.date, assumeUtc: true, lat: record.latitude, lng: record.longitude,
    mag: record.magnitude, depth: record.depth,
    place: `${record.location || 'Türkiye'}${record.country && record.country !== 'Türkiye' ? ` (${record.country})` : ''}`
  })).filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null);
};

export const parseIpmaReports = (data: unknown): EarthquakeReport[] =>
  (Array.isArray((data as any)?.data) ? (data as any).data : [])
    .map((item: any) => {
      const time = item.time || item.datetime || (item.data ? `${item.data}T${item.hora || '00:00:00'}` : null);
      const magnitude = numberOrNull(item.magnitud ?? item.magnitude ?? item.mag);
      const lat = item.lat ?? item.latitude;
      const lng = item.lon ?? item.longitude;
      return makeReport({
        id: `IPMA_${item.eventID || item.id || `${time}_${lat}_${lng}`}`,
        source: 'IPMA',
        time,
        assumeUtc: true,
        lat,
        lng,
        mag: magnitude === -99 ? null : magnitude,
        depth: item.depth,
        place: item.local || item.locality || item.location || 'Portugal region'
      });
    })
    .filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null)
    .sort((left: EarthquakeReport, right: EarthquakeReport) => right.timeMs - left.timeMs)
    .slice(0, 100);

// Spain IGN RSS: UTC time in the title (dd/mm/yyyy h:mm:ss), geo:lat/geo:long, magnitude and region in the description. Last 10 days.
export const parseIgnRss = (xml: string): EarthquakeReport[] => {
  const items = String(xml || '').match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  const tag = (block: string, name: string) => {
    const match = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(block);
    return match ? match[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim() : '';
  };
  return items.map(block => {
    const when = /(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})/.exec(tag(block, 'title'));
    if (!when) return null;
    const time = new Date(Date.UTC(+when[3], +when[2] - 1, +when[1], +when[4], +when[5], +when[6]));
    const description = tag(block, 'description');
    const magnitude = /Magnitud\s+([\d.,]+)/i.exec(description);
    const region = /\sen\s+(.+?)\s*$/i.exec(description.replace(/\s+/g, ' '));
    const evid = /evid=([A-Za-z0-9]+)/.exec(`${tag(block, 'guid')} ${tag(block, 'link')}`);
    return makeReport({
      id: `IGN_${evid ? evid[1] : time.getTime()}`,
      source: 'IGN',
      time: time.toISOString(),
      assumeUtc: true,
      lat: tag(block, 'geo:lat'),
      lng: tag(block, 'geo:long'),
      mag: magnitude ? parseFloat(magnitude[1].replace(',', '.')) : null,
      depth: null,
      place: region ? region[1] : 'Spain region'
    });
  })
    .filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null)
    .sort((left: EarthquakeReport, right: EarthquakeReport) => right.timeMs - left.timeMs)
    .slice(0, 100);
};

const fetchIgn = async (): Promise<EarthquakeReport[]> => {
  const reports = parseIgnRss(await fetchText('https://www.ign.es/ign/RssTools/sismologia.xml', { accept: 'application/xml,text/xml,*/*' }));
  if (!reports.length) throw new Error('IGN response format not recognised');
  return reports;
};

const fetchIpma = async (): Promise<EarthquakeReport[]> =>
  parseIpmaReports(await fetchJson('https://api.ipma.pt/open-data/observation/seismic/7.json'));

// 응답이 비어 있지 않은데 한 건도 못 읽으면 형식이 바뀐 것이므로, 원인이 수신 상태 패널에 보이도록 오류로 알린다.
const requireParsed = (source: string, input: unknown[], reports: EarthquakeReport[]): EarthquakeReport[] => {
  if (input.length > 0 && reports.length === 0) {
    const keys = input[0] && typeof input[0] === 'object' ? Object.keys(input[0] as object).slice(0, 30).join(',') : typeof input[0];
    throw new Error(`${source} response format not recognised (fields: ${keys})`);
  }
  return reports;
};
const listFrom = (data: unknown, ...names: string[]): unknown[] => {
  if (Array.isArray(data)) return data;
  for (const name of names) if (Array.isArray((data as any)?.[name])) return (data as any)[name];
  throw new Error(`unexpected response: ${JSON.stringify(data)?.slice(0, 80)}`);
};

// IGP gives UTC and local (UTC-5, no DST) date/time; use UTC when present, else convert the local one. dd/mm/yyyy is accepted too.
const igpDate = (value: unknown): string | null => {
  const text = String(value ?? '').trim();
  const dmy = /^(\d{2})[/-](\d{2})[/-](\d{4})/.exec(text);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null;
};
// The time field is either "13:11:49" or a full timestamp like "1970-01-01T13:11:49.000000Z"; keep only h:m:s.
const igpClock = (value: unknown): string | null => {
  const match = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(value ?? ''));
  return match ? `${match[1].padStart(2, '0')}:${match[2]}:${match[3] || '00'}` : null;
};
const igpTime = (item: any): string | null => {
  const utcDate = igpDate(item.fecha_utc);
  const utcClock = igpClock(item.hora_utc);
  if (utcDate && utcClock) return `${utcDate}T${utcClock}`;
  if (utcDate && String(item.fecha_utc).length > 10) return String(item.fecha_utc).replace(' ', 'T');
  const localDate = igpDate(item.fecha_local);
  const localClock = igpClock(item.hora_local);
  return localDate && localClock ? `${localDate}T${localClock}-05:00` : null;
};

// Peru IGP: JSON list for the year, UTC date and time in separate fields.
export const parseIgpReports = (data: unknown): EarthquakeReport[] => {
  const list = listFrom(data, 'data', 'sismos');
  return requireParsed('IGP', list, list
    .map((item: any) => makeReport({
      id: `IGP_${item.codigo || `${igpTime(item)}_${item.latitud ?? item.lat}_${item.longitud ?? item.lon}`}`,
      source: 'IGP', time: igpTime(item), assumeUtc: true,
      lat: item.latitud ?? item.lat, lng: item.longitud ?? item.lon, mag: item.magnitud ?? item.magnitude, depth: item.profundidad ?? item.depth,
      place: item.referencia || 'Perú'
    }))
    .filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null)
    .sort((left: EarthquakeReport, right: EarthquakeReport) => right.timeMs - left.timeMs)
    .slice(0, 100));
};

const fetchIgp = async (): Promise<EarthquakeReport[]> =>
  parseIgpReports(await fetchJson(`https://ultimosismo.igp.gob.pe/api/ultimo-sismo/ajaxb/${new Date().getUTCFullYear()}`, { timeoutMs: 12_000, deadlineMs: 30_000 }));

const csnTime = (item: any): unknown => item.utc_date ?? item.utc_time ?? item.utc ?? item.time ?? null;

// Chile CSN, through the public api.xor.cl relay of the Centro Sismológico Nacional list.
export const parseCsnReports = (data: unknown): EarthquakeReport[] => {
  const list = listFrom(data, 'events', 'data');
  return requireParsed('CSN', list, list
    .map((item: any) => makeReport({
      id: `CSN_${item.id || `${csnTime(item)}_${item.latitude}_${item.longitude}`}`,
      source: 'CSN', time: csnTime(item), assumeUtc: true, lat: item.latitude, lng: item.longitude,
      mag: item.magnitude?.value ?? item.magnitude, depth: item.depth, place: item.geo_reference || 'Chile'
    }))
    .filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null)
    .sort((left: EarthquakeReport, right: EarthquakeReport) => right.timeMs - left.timeMs)
    .slice(0, 100));
};

const fetchCsn = async (): Promise<EarthquakeReport[]> =>
  parseCsnReports(await fetchJson('https://api.xor.cl/sismo/recent', { timeoutMs: 12_000, deadlineMs: 30_000 }));

// The remaining two providers below match the original browser collector.
// They are kept on the server so selecting GA/BGS never relies on a browser
// CORS proxy or disappears behind the global newest-500 cutoff.
const fetchGa = async (): Promise<EarthquakeReport[]> => {
  const url = "https://earthquakes.ga.gov.au/geoserver/earthquakes/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=earthquakes:earthquakes_seven_days&outputFormat=application/json&CQL_FILTER=display_flag='Y'&maxFeatures=100&sortBy=origin_time+D";
  const data = await fetchJson(url);
  return (data?.features || []).map((feature: any) => {
    const props = feature.properties || {};
    const coordinates = feature.geometry?.coordinates || [];
    return makeReport({
      id: `GA_${props.event_id || feature.id}`,
      source: 'GA',
      time: props.origin_time || props.epicentral_time,
      assumeUtc: true,
      lat: coordinates[1],
      lng: coordinates[0],
      mag: props.preferred_magnitude ?? props.mw ?? props.mb ?? props.ml ?? props.md,
      depth: props.depth,
      place: props.description || 'Australia region'
    });
  }).filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null);
};

const decodeXmlText = (value: string) => value
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/<[^>]*>/g, ' ')
  .replace(/&amp;/gi, '&')
  .replace(/&lt;/gi, '<')
  .replace(/&gt;/gi, '>')
  .replace(/&#39;/gi, "'")
  .replace(/&quot;/gi, '"')
  .replace(/\s+/g, ' ')
  .trim();

const xmlElement = (item: string, name: string) => {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = item.match(new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i'));
  return match ? decodeXmlText(match[1]) : '';
};

const fetchBgs = async (): Promise<EarthquakeReport[]> => {
  const xml = await fetchText('https://earthquakes.bgs.ac.uk/feeds/MhSeismology.xml', { accept: 'application/xml,text/xml,*/*' });
  const items = xml.match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) || [];
  return items.map((item, index) => {
    const description = xmlElement(item, 'description');
    const title = xmlElement(item, 'title');
    const link = xmlElement(item, 'link');
    const place = description.match(/Location:\s*([^;]+)/i)?.[1]?.trim() || 'United Kingdom region';
    const depth = description.match(/Depth:\s*([0-9.]+)/i)?.[1];
    const mag = description.match(/Magnitude:\s*([0-9.]+)/i)?.[1] || title.match(/M\s*([0-9.]+)/i)?.[1];
    const id = link.split('/').pop()?.replace('.html', '') || String(index);
    return makeReport({
      id: `BGS_${id}`,
      source: 'BGS',
      time: xmlElement(item, 'pubDate'),
      lat: xmlElement(item, 'geo:lat') || xmlElement(item, 'lat'),
      lng: xmlElement(item, 'geo:long') || xmlElement(item, 'long'),
      mag,
      depth,
      place
    });
  }).filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null);
};

export const parsePhivolcsTime = (value: string) => {
  // The page prints Philippine Standard Time, e.g. "11 December 2026 - 07:30 PM".
  const match = value.trim().match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})\s*[-\u2013\u2014]\s*(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!match) return null;
  const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  const month = months.indexOf(match[2].toLowerCase());
  if (month < 0) return null;
  const hour = (Number(match[4]) % 12) + (match[6].toUpperCase() === 'PM' ? 12 : 0);
  return `${match[3]}-${String(month + 1).padStart(2, '0')}-${match[1].padStart(2, '0')}T${String(hour).padStart(2, '0')}:${match[5]}:00+08:00`;
};

const htmlText = (value: string) => decodeXmlText(value.replace(/&nbsp;|&#160;/gi, ' '))
  .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
  .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 16)));

export const parsePhivolcsRows = (html: string): EarthquakeReport[] => {
  const rows = html.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [];
  const reports = rows.flatMap((row, index) => {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
      .map(match => htmlText(match[1].replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim());
    if (cells.length < 6) return [];
    const time = parsePhivolcsTime(cells[0]);
    if (!time) return [];
    const coordinates = row.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    const id = coordinates?.split(/[\\/]/).pop()?.replace(/\.html?$/i, '') || `row-${index}`;
    const report = makeReport({
      id: `PHIVOLCS_${id}`,
      source: 'PHIVOLCS',
      time,
      lat: cells[1],
      lng: cells[2],
      depth: cells[3],
      mag: cells[4],
      place: cells[5] ? `Philippines: ${cells[5]}` : 'Philippines'
    });
    return report ? [report] : [];
  });
  return reports.sort((left, right) => right.timeMs - left.timeMs).slice(0, 100);
};

// The PHIVOLCS site is slow and often rejects datacenter addresses, so it gets
// a longer deadline than the other agencies (it is only polled every 5 minutes).
// A page that yields no rows is reported as a failure, never as "0 earthquakes":
// otherwise the hub would keep serving old rows while claiming the source is fine.
const fetchPhivolcs = async (): Promise<EarthquakeReport[]> => {
  const html = await fetchText('https://earthquake.phivolcs.dost.gov.ph/', {
    accept: 'text/html,application/xhtml+xml,*/*',
    timeoutMs: 15_000,
    deadlineMs: 30_000,
    validate: text => parsePhivolcsRows(text).length > 0
  });
  return parsePhivolcsRows(html);
};

export const limitReportsPerSource = (reports: EarthquakeReport[]): EarthquakeReport[] => {
  const counts = new Map<string, number>();
  const seenIds = new Set<string>();
  return [...reports]
    .sort((left, right) => right.timeMs - left.timeMs)
    .filter(report => {
      const source = report.source.toUpperCase();
      const key = `${source}:${report.id}`;
      if (seenIds.has(key)) return false;
      const count = counts.get(source) || 0;
      if (count >= 100) return false;
      seenIds.add(key);
      counts.set(source, count + 1);
      return true;
    });
};

// This is intentionally the server-side equivalent of api.js's
// getMergedCachedData() + mergeEarthquakes(). It is not a proximity shortcut:
// the browser compares latitude and longitude independently, keeps the newest
// report as the card's main report, and only adds one report per agency.
export const mergeReportsLikeBrowser = (reports: EarthquakeReport[]): EarthquakeEvent[] => {
  const now = new Date();
  const limitFor = (source: string) => {
    const date = new Date(now);
    const days = historyDaysFor(source);
    date.setDate(date.getDate() - days);
    return Date.parse(date.toISOString().slice(0, 10));
  };
  const merged: EarthquakeEvent[] = [];
  const sourceData = limitReportsPerSource(reports)
    .filter(report => report.place.trim() !== '' && Number.isFinite(report.timeMs) && report.timeMs >= limitFor(report.source));

  sourceData.forEach(report => {
    const existing = merged.find(event =>
      Math.abs(report.timeMs - event.timeMs) <= 3 * 60 * 1_000
      && Math.abs(report.lat - event.lat) <= 1.5
      && Math.abs(report.lng - event.lng) <= 1.5
    );
    if (existing) {
      if (!existing.sources.includes(report.source)) {
        existing.reports.push(report);
        existing.sources.push(report.source);
      }
      return;
    }
    merged.push({
      ...report,
      eventKey: `eq_${report.id.replace(/[^a-zA-Z0-9_.-]/g, '_')}`,
      sources: [report.source],
      reports: [report]
    });
  });
  return merged.sort((left, right) => right.timeMs - left.timeMs);
};

export const limitEventsAcrossSources = (events: EarthquakeEvent[], limit: number): EarthquakeEvent[] => {
  const ordered = [...events].sort((left, right) => right.timeMs - left.timeMs);
  const sourceCodes = [...new Set(ordered.flatMap(event => event.sources.map(source => source.toUpperCase())))];
  if (sourceCodes.length === 0) return ordered.slice(0, limit);

  const perSourceQuota = Math.max(1, Math.floor(limit / sourceCodes.length));
  const selected = new Map<string, EarthquakeEvent>();
  sourceCodes.forEach(source => {
    ordered.filter(event => event.sources.some(value => value.toUpperCase() === source))
      .slice(0, perSourceQuota)
      .forEach(event => selected.set(event.eventKey, event));
  });
  ordered.forEach(event => {
    if (selected.size < limit) selected.set(event.eventKey, event);
  });
  return [...selected.values()]
    .sort((left, right) => right.timeMs - left.timeMs)
    .slice(0, limit);
};

export const earthquakeSources: EarthquakeSource[] = [
  { code: 'KMA', cadence: 'fast', fetcher: fetchKma },
  { code: 'JMA', cadence: 'fast', fetcher: fetchJma },
  { code: 'CWA', cadence: 'fast', fetcher: fetchCwa },
  { code: 'CENC', cadence: 'fast', fetcher: fetchCenc },
  { code: 'EMSC', cadence: 'fast', fetcher: async () => {
    const global = fromGeoJson('EMSC', await fetchJson(`https://www.seismicportal.eu/fdsnws/event/1/query?format=json&start=${fdsnStartDate()}&limit=100&orderby=time`), 'EMSC region', true);
    // The global newest-100 rarely contains small African events; add the rest of the Africa-area feed (SASN has its own source).
    let africa: EarthquakeReport[] = [];
    try {
      const feed = await loadAfricaFeed();
      africa = fromGeoJson('EMSC', { features: (feed?.features || []).filter((f: any) => String(f?.properties?.auth || '').toUpperCase() !== 'SASN') }, 'EMSC region', true);
    } catch { /* the global list alone is still valid */ }
    const seen = new Set(global.map(report => report.id));
    return [...global, ...africa.filter(report => !seen.has(report.id))];
  } },
  { code: 'USGS', cadence: 'fast', fetcher: async () => fromGeoJson('USGS', await fetchJson('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_week.geojson'), 'USGS region') },
  { code: 'INGV', cadence: 'regional', fetcher: async () => fromGeoJson('INGV', await fetchJson(`https://webservices.ingv.it/fdsnws/event/1/query?format=geojson&starttime=${fdsnStartDate(historyDaysFor('INGV'))}&limit=100&orderby=time`), '이탈리아 인근') },
  { code: 'IPGP', cadence: 'regional', fetcher: fdsn('IPGP', 'https://ws.ipgp.fr/fdsnws/event/1/query', '프랑스 및 인도양 인근', true, true) },
  { code: 'USP', cadence: 'regional', fetcher: fdsn('USP', 'https://moho.iag.usp.br/fdsnws/event/1/query', '브라질 인근', false, true) },
  { code: 'GEONET', cadence: 'regional', fetcher: fetchGeoNet },
  { code: 'GFZ', cadence: 'regional', fetcher: fdsn('GFZ', 'https://geofon.gfz-potsdam.de/fdsnws/event/1/query', 'GFZ region') },
  { code: 'NCEDC', cadence: 'regional', fetcher: fdsn('NCEDC', 'https://service.ncedc.org/fdsnws/event/1/query', 'Northern California region', true, true) },
  { code: 'SCEDC', cadence: 'regional', fetcher: fetchScedc },
  { code: 'NOA', cadence: 'regional', fetcher: fetchNoa },
  { code: 'GA', cadence: 'regional', fetcher: fetchGa },
  { code: 'BGS', cadence: 'regional', fetcher: fetchBgs },
  { code: 'PHIVOLCS', cadence: 'regional', fetcher: fetchPhivolcs },
  { code: 'BMKG', cadence: 'regional', fetcher: fetchBmkg },
  { code: 'AFAD', cadence: 'regional', fetcher: fetchAfad },
  { code: 'BGR', cadence: 'regional', fetcher: fdsn('BGR', 'https://eida.bgr.de/fdsnws/event/1/query', 'Germany region', false, true) },
  { code: 'NRCAN', cadence: 'regional', fetcher: fdsn('NRCAN', 'https://earthquakescanada.nrcan.gc.ca/fdsnws/event/1/query', 'Canada region') },
  { code: 'IPMA', cadence: 'regional', fetcher: fetchIpma },
  { code: 'IGN', cadence: 'regional', fetcher: fetchIgn },
  { code: 'IGP', cadence: 'regional', fetcher: fetchIgp },
  { code: 'CSN', cadence: 'regional', fetcher: fetchCsn },
  africaSource('SASN'),
  africaSource('DJI')
];
