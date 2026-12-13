import type { EarthquakeEvent, EarthquakeReport } from './types';

// Match the original browser collector: a source that cannot answer inside
// seven seconds must not hold up the whole merged earthquake response.
const FETCH_TIMEOUT_MS = 6_500;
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
  mag?: unknown; depth?: unknown; rawIntensity?: unknown; regionalIntensity?: unknown[]; place?: unknown;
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
    ...(Array.isArray(value.regionalIntensity) ? { regionalIntensity: value.regionalIntensity } : {}),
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
const fetchText = async (url: string, options: FetchOptions = {}): Promise<string> => {
  const target = options.cacheBust ? withCacheBust(url) : url;
  const deadline = Date.now() + (options.deadlineMs || 7_000);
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
      const text = await response.text();
      if (!text.trim() && options.allowEmpty) return '';
      if (text.trim()) {
        if (!options.validate || options.validate(text)) return text;
        lastError = new Error('unexpected response content');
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

const fetchJson = async (url: string, options: FetchOptions = {}): Promise<any> => JSON.parse(await fetchText(url, {
  ...options,
  accept: options.accept || 'application/json,text/plain,*/*'
}));

const fromGeoJson = (source: string, data: any, placeDefault: string, preferFlynnRegion = false): EarthquakeReport[] =>
  (data?.features || []).map((feature: any) => makeReport({
    id: `${source}_${feature.id || feature.properties?.eventid || feature.properties?.id}`,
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

export const normalizeRegionalIntensity = (value: unknown): unknown[] | undefined => {
  if (Array.isArray(value)) {
    return value.filter(item => item && typeof item === 'object');
  }
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  for (const key of ['regions', 'areas', 'points', 'stations', 'intensityByRegion', 'regionalIntensity']) {
    if (Array.isArray(record[key])) return (record[key] as unknown[]).filter(item => item && typeof item === 'object');
  }
  return undefined;
};

const fetchKma = async (): Promise<EarthquakeReport[]> => {
  const params = new URLSearchParams({
    schOption: '', xls: '0', startTm: koreaDateDaysAgo(14), endTm: koreaDateDaysAgo(0),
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
      depth: hypocenter.depth, rawIntensity: record.earthquake?.maxScale,
      regionalIntensity: normalizeRegionalIntensity(record.points),
      place: hypocenter.name || '일본 인근' });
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
    regionalIntensity: normalizeRegionalIntensity(record),
    place: record?.loc || record?.location || 'Taiwan region'
  })).filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null);

const fetchCwa = async (): Promise<EarthquakeReport[]> =>
  parseCwaReports(await fetchJson('https://api.core.exptech.dev/api/v2/eq/report?limit=100'));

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
      regionalIntensity: normalizeRegionalIntensity(record),
      place: record?.location || record?.placeName || 'China region'
    }))
    .filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null);

const fetchCenc = async (): Promise<EarthquakeReport[]> =>
  parseCencReports(await fetchJson('https://api.wolfx.jp/cenc_eqlist.json'));

const fetchFdsnText = async (url: string, source: string, placeDefault: string, earthquakeOnly = false): Promise<EarthquakeReport[]> => {
  const body = await fetchText(url, { accept: 'text/plain,*/*', allowEmpty: true });
  return body.split(/\r?\n/).filter(line => line && !line.startsWith('#')).map(line => {
    const column = line.split('|').map(value => value.trim());
    if (column.length < 13 || (earthquakeOnly && column[13] && !column[13].toLowerCase().includes('earthquake'))) return null;
    return makeReport({ id: `${source}_${column[0]}`, source, time: column[1], assumeUtc: true, lat: column[2],
      lng: column[3], depth: column[4], mag: column[10], place: column[12] || placeDefault });
  }).filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null);
};

const fdsnStartDate = (days = 7) => dateDaysAgo(days);
const fdsn = (
  source: string, host: string, place: string, explicitMidnight = false,
  earthquakeOnly = false, extra = '', historyDays = 7
) => async () => {
  const startDate = fdsnStartDate(historyDays);
  const start = explicitMidnight ? `${startDate}T00:00:00` : startDate;
  return fetchFdsnText(`${host}?format=text&starttime=${start}&limit=100&orderby=time${extra}`, source, place, earthquakeOnly);
};

// SCEDC is collected in the background poll, not on the browser request path.
const fetchScedc = async (): Promise<EarthquakeReport[]> => {
  const url = `https://service.scedc.caltech.edu/fdsnws/event/1/query?format=text&starttime=${fdsnStartDate()}&limit=100&orderby=time`;
  const body = await fetchText(url, { accept: 'text/plain,*/*', timeoutMs: 9_000, deadlineMs: 10_000, allowEmpty: true });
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
  const data = await fetchJson('https://data.bmkg.go.id/DataMKG/TEWS/gempaterkini.json');
  const parseBmkgCoordinate = (value: unknown) => {
    const text = String(value || '').trim();
    const number = Number.parseFloat(text.replace(',', '.'));
    if (!Number.isFinite(number)) return null;
    return /\b(LS|S|BB|W)\b/i.test(text) ? -Math.abs(number) : Math.abs(number);
  };
  return (data?.Infogempa?.gempa || []).map((record: any, index: number) => {
    const coord = String(record.Coordinates || '').split(',').map(numberOrNull);
    const lat = coord[0] ?? parseBmkgCoordinate(record.Lintang);
    const lng = coord[1] ?? parseBmkgCoordinate(record.Bujur);
    return makeReport({ id: `BMKG_${record.DateTime || `${record.Tanggal || ''}_${record.Jam || ''}_${index}`}`,
      source: 'BMKG', time: record.DateTime, lat, lng, mag: record.Magnitude, depth: record.Kedalaman,
      place: record.Wilayah || '인도네시아 인근' });
  }).filter((value: EarthquakeReport | null): value is EarthquakeReport => value !== null);
};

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
    deadlineMs: 28_000,
    validate: text => parsePhivolcsRows(text).length > 0
  });
  return parsePhivolcsRows(html);
};

export const limitReportsPerSource = (reports: EarthquakeReport[]): EarthquakeReport[] => {
  const counts = new Map<string, number>();
  const latestById = new Map<string, EarthquakeReport>();
  [...reports].sort((left, right) => right.timeMs - left.timeMs).forEach(report => {
    const source = report.source.toUpperCase();
    const key = `${source}:${report.id}`;
    latestById.set(key, report);
  });
  return [...latestById.values()].filter(report => {
    const source = report.source.toUpperCase();
    const count = counts.get(source) || 0;
    if (count >= 100) return false;
    counts.set(source, count + 1);
    return true;
  }).sort((left, right) => right.timeMs - left.timeMs);
};

// This is intentionally the server-side equivalent of api.js's
// getMergedCachedData() + mergeEarthquakes(). It is not a proximity shortcut:
// the browser compares latitude and longitude independently, keeps the newest
// report as the card's main report, and only adds one report per agency.
export const mergeReportsLikeBrowser = (reports: EarthquakeReport[]): EarthquakeEvent[] => {
  const now = new Date();
  const limitFor = (source: string) => {
    const date = new Date(now);
    const days = source === 'KMA' ? 14 : source === 'BGS' || source === 'NIEP' ? 30 : 7;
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
      } else {
        const reportIndex = existing.reports.findIndex(item => item.id === report.id);
        if (reportIndex >= 0) existing.reports[reportIndex] = report;
      }
      existing.reports.sort((left, right) => right.timeMs - left.timeMs);
      Object.assign(existing, existing.reports[0], {
        eventKey: existing.eventKey,
        sources: existing.sources,
        reports: existing.reports
      });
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
  { code: 'EMSC', cadence: 'fast', fetcher: async () => fromGeoJson('EMSC', await fetchJson(`https://www.seismicportal.eu/fdsnws/event/1/query?format=json&start=${fdsnStartDate()}&limit=100&orderby=time`), 'EMSC region', true) },
  { code: 'USGS', cadence: 'fast', fetcher: async () => fromGeoJson('USGS', await fetchJson('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_week.geojson'), 'USGS region') },
  { code: 'INGV', cadence: 'regional', fetcher: async () => fromGeoJson('INGV', await fetchJson(`https://webservices.ingv.it/fdsnws/event/1/query?format=geojson&starttime=${fdsnStartDate()}&limit=100&orderby=time`), '이탈리아 인근') },
  { code: 'IPGP', cadence: 'regional', fetcher: fdsn('IPGP', 'https://ws.ipgp.fr/fdsnws/event/1/query', '프랑스 및 인도양 인근', true, true) },
  { code: 'USP', cadence: 'regional', fetcher: fdsn('USP', 'https://moho.iag.usp.br/fdsnws/event/1/query', '브라질 인근', false, true) },
  { code: 'GEONET', cadence: 'regional', fetcher: fetchGeoNet },
  { code: 'GFZ', cadence: 'regional', fetcher: fdsn('GFZ', 'https://geofon.gfz-potsdam.de/fdsnws/event/1/query', 'GFZ region') },
  { code: 'NCEDC', cadence: 'regional', fetcher: fdsn('NCEDC', 'https://service.ncedc.org/fdsnws/event/1/query', 'Northern California region', true, true) },
  { code: 'SCEDC', cadence: 'regional', fetcher: fetchScedc },
  { code: 'ETHZ', cadence: 'regional', fetcher: fdsn('ETHZ', 'https://eida.ethz.ch/fdsnws/event/1/query', 'Switzerland region') },
  { code: 'NIEP', cadence: 'regional', fetcher: fdsn('NIEP', 'https://eida-sc3.infp.ro/fdsnws/event/1/query', 'Romania region', false, false, '', 30) },
  { code: 'NOA', cadence: 'regional', fetcher: fdsn('NOA', 'https://eida.gein.noa.gr/fdsnws/event/1/query', 'Greece region') },
  { code: 'GA', cadence: 'regional', fetcher: fetchGa },
  { code: 'BGS', cadence: 'regional', fetcher: fetchBgs },
  { code: 'PHIVOLCS', cadence: 'regional', fetcher: fetchPhivolcs },
  { code: 'BMKG', cadence: 'regional', fetcher: fetchBmkg },
  { code: 'KNMI', cadence: 'regional', fetcher: fdsn('KNMI', 'https://rdsa.knmi.nl/fdsnws/event/1/query', 'KNMI region', false, true, '&nodata=404') }
];
