    // A source is only useful when its complete request can finish within 7 seconds.
    // Keep a small margin for parsing and retry bookkeeping inside that budget.
    const EARTHQUAKE_SOURCE_TIMEOUT_MS = 7000;
    const EARTHQUAKE_POLL_TIMEOUT_MS = 6500;
    const EARTHQUAKE_HISTORY_DAYS = 7;
    const KMA_HISTORY_DAYS = 14;
    const EXTENDED_HISTORY_SOURCE_DAYS = 30;
    const UNIFIED_EARTHQUAKE_LIMIT = 600;
    const UNIFIED_DATA_POLL_INTERVAL_MS = 15000;
    let unifiedFetchInFlight = false;
    let queuedUnifiedFetch = false;
    const sourceCache = {};
    const sourceState = {};
    let lastRenderedFingerprint = null;

    // 갱신 주기는 Cloudflare Worker(quake-hub.ts)와 같게 맞춘다: 빠른 기관 30초(JMA 15초), 나머지 5분.
    // 직접수신이라고 더 자주/드물게 갱신하면 같은 지진이 모드에 따라 다른 시각에 나타난다.
    // 기관 목록·주기는 test/parity.test.js가 sources.ts와 비교한다.
    const FAST_REFRESH_INTERVAL_MS = 30 * 1000;
    const REGIONAL_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
    const SOURCE_REFRESH_INTERVAL_MS = {
        default: REGIONAL_REFRESH_INTERVAL_MS,
        KMA: FAST_REFRESH_INTERVAL_MS,
        JMA: 15 * 1000,
        CWA: FAST_REFRESH_INTERVAL_MS,
        CENC: FAST_REFRESH_INTERVAL_MS,
        EMSC: FAST_REFRESH_INTERVAL_MS,
        USGS: FAST_REFRESH_INTERVAL_MS
    };
    // 기관별로 보관하는 최대 건수(Worker의 limitReportsPerSource와 같다).
    const SOURCE_REPORT_LIMIT = 100;
    // 대만·인도네시아·이탈리아는 30일치, 최대 300건까지 모은다.
    const DEEP_SOURCES = new Set(['CWA', 'BMKG', 'INGV']);
    const DEEP_REPORT_LIMIT = 300;
    const sourceReportLimit = code => (DEEP_SOURCES.has(code) ? DEEP_REPORT_LIMIT : SOURCE_REPORT_LIMIT);

    function getSourceHistoryDays(sourceCode) {
        if (sourceCode === 'KMA') return KMA_HISTORY_DAYS;
        if (sourceCode === 'BGS' || sourceCode === 'CWA' || sourceCode === 'BMKG' || sourceCode === 'INGV') return EXTENDED_HISTORY_SOURCE_DAYS;
        return EARTHQUAKE_HISTORY_DAYS;
    }

    function withCacheBust(url) {
        const separator = url.includes('?') ? '&' : '?';
        return `${url}${separator}_=${Date.now()}`;
    }

    async function fetchTextWithTimeout(url, options = {}, timeoutMs = EARTHQUAKE_POLL_TIMEOUT_MS, latin1 = false) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        try {
            const response = await fetch(url, {
                cache: 'no-store',
                ...options,
                signal: controller.signal
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            // 기상청 페이지는 EUC-KR이라 UTF-8로 읽다가 깨지면 EUC-KR로 다시 읽는다.
            const bytes = await response.arrayBuffer();
            if (latin1) return new TextDecoder('iso-8859-1').decode(bytes); // SSN 카탈로그 페이지는 ISO-8859-1
            const utf8 = new TextDecoder('utf-8').decode(bytes);
            return utf8.includes('\uFFFD') ? new TextDecoder('euc-kr').decode(bytes) : utf8;
        } catch (error) {
            if (error && error.name === 'AbortError') throw new Error(`응답 시간 초과 (${Math.round(timeoutMs / 1000)}초)`);
            throw error;
        } finally {
            clearTimeout(timer);
        }
    }

    function proxyUrlsFor(url, skipDirect = false) {
        const proxiedUrls = [
            `https://proxy.cors.dev/${url}`,
            `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
            `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(url)}`
        ];
        return skipDirect ? proxiedUrls : [url, ...proxiedUrls];
    }

    async function fetchTextAny(url, options = {}) {
        const targetUrl = options.cacheBust ? withCacheBust(url) : url;
        const attempts = options.proxy === false ? [targetUrl] : proxyUrlsFor(targetUrl, options.skipDirect);
        const headers = new Headers(options.headers || {});
        if (!headers.has('Accept')) headers.set('Accept', options.accept || '*/*');

        let lastError = null;
        const deadline = Date.now() + (options.deadlineMs || EARTHQUAKE_SOURCE_TIMEOUT_MS);
        for (let index = 0; index < attempts.length; index += 1) {
            const attemptUrl = attempts[index];
            const remainingMs = deadline - Date.now();
            if (remainingMs <= 0) break;

            try {
                // 첫 경로가 시간을 다 쓰지 않도록, 남은 시간을 남은 경로 수로 나눈 몫(최소 4초)까지만 기다린다.
                const share = Math.max(4000, remainingMs / (attempts.length - index));
                const requestTimeout = Math.min(
                    options.timeoutMs || EARTHQUAKE_POLL_TIMEOUT_MS,
                    remainingMs,
                    share
                );
                const text = await fetchTextWithTimeout(attemptUrl, { headers }, requestTimeout, options.latin1);
                if (text && text.trim()) {
                    if (!options.validate || options.validate(text)) return text;
                    lastError = new Error('unexpected response content'); // 프록시 오류 페이지 등은 다음 경로로 넘어간다
                } else {
                    lastError = new Error('empty response');
                }
            } catch (e) {
                lastError = e;
            }
        }

        throw lastError || new Error('7초 안에 응답하지 않았습니다.');
    }

    // 지역별 진도(regional-intensity.js)처럼 다른 스크립트도 같은 프록시 경로를 쓰도록 내보낸다.
    window.KSH_fetchTextAny = fetchTextAny;

    async function fetchJSONAny(url, options = {}) {
        const text = await fetchTextAny(url, {
            ...options,
            accept: options.accept || 'application/json,text/plain,*/*'
        });
        return JSON.parse(text);
    }

    function parseDateValue(value, assumeUtc = false, assumeJst = false) {
        if (value === null || value === undefined || value === '') return new Date(NaN);
        if (typeof value === 'number') return new Date(value < 1000000000000 ? value * 1000 : value);

        let text = String(value).trim();
        if (!text) return new Date(NaN);
        if (/^\d{4}[./]\d{1,2}[./]\d{1,2}/.test(text)) {
            // Replace only the three date components.  Replacing every dot
            // would corrupt SCEDC's fractional seconds (.5600) into -5600.
            text = text.replace(/^(\d{4})[./](\d{1,2})[./](\d{1,2})/, '$1-$2-$3');
        }
        // SCEDC FDSN returns e.g. "2026/10/17 01:50:33.5600" in UTC.
        // Convert separators before adding T/Z; otherwise browsers interpret it
        // as local time and the displayed Korean time is nine hours wrong.
        if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(text)) text = text.replace(' ', 'T');
        if ((assumeUtc || assumeJst) && /^\d{4}-\d{2}-\d{2}T/.test(text) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(text)) {
            text += assumeJst ? '+09:00' : 'Z';
        }
        // JavaScript Date accepts milliseconds to three digits.  SCEDC emits
        // four decimal places (for example .5600), so keep millisecond precision.
        text = text.replace(/(\.\d{3})\d+(?=Z$|[+-]\d{2}:?\d{2}$)/, '$1');
        return new Date(text);
    }

    function numberOrZero(value) {
        const num = parseFloat(String(value ?? '').replace(/[^\d.\-]/g, ''));
        return Number.isFinite(num) ? num : 0;
    }

    function cleanDepth(value) {
        if (value === null || value === undefined || value === '' || value === '-') return '-';
        const num = parseFloat(String(value).replace(/[^\d.\-]/g, ''));
        if (!Number.isFinite(num) || num < 0) return '-';
        return Number.isFinite(num) ? Math.abs(num) : 0;
    }

    function safeEvent(eq) {
        if (!eq) return null;

        const time = eq.time instanceof Date ? eq.time : parseDateValue(eq.time);
        const lat = parseFloat(eq.lat);
        const lng = parseFloat(eq.lng);
        if (Number.isNaN(time.getTime()) || !Number.isFinite(lat) || !Number.isFinite(lng)
            || lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;

        const rawMagnitude = eq.mag;
        const parsedMagnitude = rawMagnitude === null || rawMagnitude === undefined || rawMagnitude === ''
            ? NaN
            : parseFloat(String(rawMagnitude).replace(/[^\d.\-]/g, ''));
        const mag = Number.isFinite(parsedMagnitude) ? parsedMagnitude : null;
        const depth = cleanDepth(eq.depth);
        const scaleInfo = getUnifiedScale(mag, eq.rawIntensity, eq.source);

        return {
            ...eq,
            time,
            lat,
            lng,
            mag,
            depth: typeof depth === 'number' ? depth.toFixed(1) : depth,
            place: translateRegion(eq.place || '위치 알 수 없음'),
            scaleInfo
        };
    }

    function koreaDateDaysAgo(days) {
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Seoul',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).formatToParts(new Date(Date.now() - (days * 24 * 60 * 60 * 1000)));
        const value = Object.fromEntries(parts
            .filter(part => part.type !== 'literal')
            .map(part => [part.type, part.value]));
        return `${value.year}-${value.month}-${value.day}`;
    }

    function buildKmaSearchUrl() {
        const params = new URLSearchParams({
            schOption: '',
            xls: '0',
            startTm: koreaDateDaysAgo(KMA_HISTORY_DAYS),
            endTm: koreaDateDaysAgo(0),
            startSize: '',
            endSize: '',
            startLat: '',
            endLat: '',
            startLon: '',
            endLon: '',
            lat: '',
            lon: '',
            dist: '',
            keyword: '',
            dpType: 'a'
        });
        return `https://www.weather.go.kr/w/earthquake-volcano/search/korea.do?${params.toString()}`;
    }

    function kmaText(html) {
        return String(html)
            .replace(/<br\s*\/?\s*>/gi, ' ')
            .replace(/<[^>]*>/g, ' ')
            .replace(/&nbsp;/gi, ' ')
            .replace(/&amp;/gi, '&')
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function parseKmaTime(value) {
        const match = String(value).match(/(\d{4})\/(\d{2})\/(\d{2})\s+(\d{2}):(\d{2}):(\d{2})/);
        return match ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}+09:00` : '';
    }

    function parseKmaIntensity(value) {
        const numerals = ['Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅴ', 'Ⅵ', 'Ⅶ', 'Ⅷ', 'Ⅸ'];
        for (let index = numerals.length - 1; index >= 0; index -= 1) {
            if (String(value).includes(numerals[index])) return index + 1;
        }
        return null;
    }

    function parseKmaSearchPage(html) {
        const table = String(html).match(/<table\b[^>]*\bid\s*=\s*["']excel_body["'][^>]*>[\s\S]*?<\/table>/i);
        if (!table) throw new Error('기상청 지진 검색 결과 표를 찾지 못했습니다.');

        const rows = table[0].match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [];
        return rows.map(row => {
            const cells = row.match(/<td\b[^>]*>[\s\S]*?<\/td>/gi) || [];
            if (cells.length < 8) return null;

            const values = cells.map(kmaText);
            const time = parseKmaTime(values[1]);
            if (!time) return null;
            return {
                // The table's first column is its changing result-order number;
                // the occurrence time is the stable KMA event identifier here.
                id: `KMA_${time.replace(/\D/g, '')}`,
                source: 'KMA',
                time,
                mag: values[2],
                depth: values[3],
                rawIntensity: parseKmaIntensity(values[4]),
                lat: values[5],
                lng: values[6],
                place: values[7]
            };
        }).filter(Boolean);
    }

    async function fetchKMA() {
        try {
            // KMA does not grant browser CORS access. This is a public, read-only
            // request, so route it through the keyless proxy rather than a GAS app.
            const html = await fetchTextAny(buildKmaSearchUrl(), {
                skipDirect: true,
                cacheBust: true,
                accept: 'text/html,application/xhtml+xml,*/*'
            });
            const events = parseKmaSearchPage(html);
            if (!events.length) throw new Error('기상청 검색 결과가 비어 있습니다.');
            return events;
        } catch (error) {
            console.warn('KMA 수신 실패:', error);
            return [];
        }
    }

    async function fetchJMA() {
        try {
            const data = await fetchJSONAny('https://api.p2pquake.net/v2/history?codes=551&limit=100');
            return (Array.isArray(data) ? data : []).map(eq => {
                const hypo = eq.earthquake?.hypocenter || {};
                return {
                    id: `JMA_${eq.id}`,
                    source: 'JMA',
                    place: hypo.name || '일본 인근',
                    time: parseDateValue(eq.earthquake?.time, false, true),
                    lat: parseFloat(hypo.latitude),
                    lng: parseFloat(hypo.longitude),
                    mag: hypo.magnitude === -1 ? null : numberOrZero(hypo.magnitude),
                    depth: Math.abs(numberOrZero(hypo.depth)),
                    rawIntensity: eq.earthquake?.maxScale
                };
            });
        } catch (e) {
            console.warn('JMA 수신 실패:', e);
            return [];
        }
    }

    async function fetchEMSC() {
        try {
            const startDate = getHistoryLimitDateString(EARTHQUAKE_HISTORY_DAYS);
            const data = await fetchJSONAny(`https://www.seismicportal.eu/fdsnws/event/1/query?format=json&start=${startDate}&limit=500`);
            return (data.features || []).map(f => ({
                id: `EMSC_${f.id}`,
                source: 'EMSC',
                place: f.properties?.flynn_region || f.properties?.place || 'EMSC region',
                time: parseDateValue(f.properties?.time, true),
                lat: f.geometry?.coordinates?.[1],
                lng: f.geometry?.coordinates?.[0],
                mag: f.properties?.mag,
                depth: Math.abs(numberOrZero(f.geometry?.coordinates?.[2])),
                rawIntensity: null
            }));
        } catch (e) {
            console.warn('EMSC 수신 실패:', e);
            return [];
        }
    }

    async function fetchUSGS() {
        try {
            const data = await fetchJSONAny('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_week.geojson');
            return (data.features || []).map(f => ({
                id: `USGS_${f.id}`,
                source: 'USGS',
                place: f.properties?.place || 'USGS region',
                time: parseDateValue(f.properties?.time),
                lat: f.geometry?.coordinates?.[1],
                lng: f.geometry?.coordinates?.[0],
                mag: f.properties?.mag,
                depth: Math.abs(numberOrZero(f.geometry?.coordinates?.[2])),
                rawIntensity: null
            }));
        } catch (e) {
            console.warn('USGS 수신 실패:', e);
            return [];
        }
    }

    async function fetchFDSNWS(url, sourceName, placeDefault) {
        try {
            const data = await fetchJSONAny(url);
            return (data.features || []).map(f => ({
                id: `${sourceName}_${f.id || f.properties?.eventid || f.properties?.id}`,
                source: sourceName,
                place: f.properties?.place || f.properties?.flynn_region || f.properties?.eventLocationName || placeDefault,
                time: parseDateValue(f.properties?.time || f.properties?.Time, true),
                lat: f.geometry?.coordinates?.[1],
                lng: f.geometry?.coordinates?.[0],
                mag: f.properties?.mag || f.properties?.magnitude || f.properties?.Magnitude,
                depth: Math.abs(numberOrZero(f.geometry?.coordinates?.[2])),
                rawIntensity: null
            }));
        } catch (e) {
            console.warn(`${sourceName} 수신 실패:`, e);
            return [];
        }
    }

    async function fetchINGV() {
        const startDate = getHistoryLimitDateString(EXTENDED_HISTORY_SOURCE_DAYS);
        return fetchFDSNWS(`https://webservices.ingv.it/fdsnws/event/1/query?format=geojson&starttime=${startDate}&limit=300&orderby=time`, 'INGV', '이탈리아 인근');
    }

    async function fetchIPGP() {
        const startDate = getHistoryLimitDateString(EARTHQUAKE_HISTORY_DAYS);
        return fetchFDSNText(`https://ws.ipgp.fr/fdsnws/event/1/query?format=text&starttime=${startDate}T00:00:00&limit=100&orderby=time`, 'IPGP', '프랑스 및 인도양 인근', { earthquakeOnly: true });
    }

    async function fetchUSP() {
        const startDate = getHistoryLimitDateString(EARTHQUAKE_HISTORY_DAYS);
        return fetchFDSNText(`https://moho.iag.usp.br/fdsnws/event/1/query?format=text&starttime=${startDate}&limit=100&orderby=time`, 'USP', '브라질 인근', { earthquakeOnly: true });
    }

    async function fetchGeoNet() {
        try {
            const data = await fetchJSONAny('https://api.geonet.org.nz/quake?MMI=0');
            return (data.features || []).map(f => ({
                id: `GEONET_${f.properties?.publicID || f.id}`,
                source: 'GEONET',
                place: f.properties?.locality || '뉴질랜드 인근',
                time: parseDateValue(f.properties?.time),
                lat: f.geometry?.coordinates?.[1],
                lng: f.geometry?.coordinates?.[0],
                mag: f.properties?.magnitude,
                depth: Math.abs(numberOrZero(f.properties?.depth)),
                rawIntensity: null
            })).slice(0, 100);
        } catch (e) {
            console.warn('GeoNet 수신 실패:', e);
            return [];
        }
    }

    // FDSN text는 기본 13열이지만 NRCan처럼 8열(#EventID|Time|Latitude|Longitude|Depth/km|MagType|Magnitude|EventLocationName)을
    // 보내는 곳이 있어, 머리글 이름으로 열을 찾고 없으면 13열 구성을 쓴다. Worker의 parseFdsnText와 같은 규칙이다.
    function parseFdsnText(text, sourceName, placeDefault, earthquakeOnly = false) {
        const lines = String(text).split(/\r?\n/).filter(line => line.trim() !== '');
        const headerLine = lines.find(line => line.startsWith('#') && line.includes('|')) || '';
        const names = headerLine.replace(/^#\s*/, '').split('|').map(value => value.trim().toLowerCase());
        const find = (...candidates) => { const hit = candidates.map(name => names.indexOf(name)).find(index => index >= 0); return hit === undefined ? -1 : hit; };
        const at = names.length >= 6 && find('eventid') >= 0
            ? { id: find('eventid'), time: find('time'), lat: find('latitude'), lng: find('longitude'), depth: find('depth/km', 'depth'), mag: find('magnitude'), place: find('eventlocationname'), type: find('eventtype'), min: names.length }
            : { id: 0, time: 1, lat: 2, lng: 3, depth: 4, mag: 10, place: 12, type: 13, min: 13 };
        return lines.filter(line => !line.startsWith('#')).map(line => {
            const cols = line.split('|').map(value => value.trim());
            if (cols.length < at.min) return null;
            const eventType = (at.type >= 0 ? cols[at.type] || '' : '').toLowerCase();
            if (earthquakeOnly && eventType && !eventType.includes('earthquake')) return null;
            return {
                id: `${sourceName}_${cols[at.id]}`,
                source: sourceName,
                place: (at.place >= 0 && cols[at.place]) || placeDefault,
                time: parseDateValue(cols[at.time], true),
                lat: parseFloat(cols[at.lat]),
                lng: parseFloat(cols[at.lng]),
                mag: at.mag >= 0 ? numberOrZero(cols[at.mag]) : 0,
                depth: Math.abs(numberOrZero(cols[at.depth])),
                rawIntensity: null
            };
        }).filter(Boolean);
    }
    window.KSH_parseFdsnText = parseFdsnText;

    async function fetchFDSNText(url, sourceName, placeDefault, options = {}) {
        try {
            const text = await fetchTextAny(url, {
                accept: 'text/plain,*/*', skipDirect: options.skipDirect,
                timeoutMs: options.timeoutMs, deadlineMs: options.deadlineMs
            });
            const items = parseFdsnText(text, sourceName, placeDefault, options.earthquakeOnly);
            if (!options.earthquakeOnly && items.length === 0) {
                // 줄은 있는데 한 건도 못 읽으면 빈 목록 대신 원인을 오류로 알린다.
                const lines = String(text).split(/\r?\n/).filter(line => line.trim() && !line.trim().startsWith('#'));
                if (lines.length > 0) throw new Error(`${sourceName} unexpected content (${lines.length} lines): ${lines[0].slice(0, 80)}`);
            }
            return items;
        } catch (e) {
            console.warn(`${sourceName} 수신 실패:`, e);
            throw e;
        }
    }

    async function fetchGFZ() {
        const startDate = getHistoryLimitDateString(EARTHQUAKE_HISTORY_DAYS);
        return fetchFDSNText(`https://geofon.gfz-potsdam.de/fdsnws/event/1/query?format=text&starttime=${startDate}&limit=100&orderby=time`, 'GFZ', 'GFZ region');
    }

    async function fetchNCEDC() {
        const startDate = getHistoryLimitDateString(EARTHQUAKE_HISTORY_DAYS);
        return fetchFDSNText(`https://service.ncedc.org/fdsnws/event/1/query?format=text&starttime=${startDate}T00:00:00&limit=100&orderby=time`, 'NCEDC', 'Northern California region', { earthquakeOnly: true });
    }

    async function fetchSCEDC() {
        const startDate = getHistoryLimitDateString(EARTHQUAKE_HISTORY_DAYS);
        return fetchFDSNText(`https://service.scedc.caltech.edu/fdsnws/event/1/query?format=text&starttime=${startDate}&limit=100&orderby=time`, 'SCEDC', 'Southern California region', { earthquakeOnly: true });
    }

    async function fetchNOA() {
        const startDate = getHistoryLimitDateString(EARTHQUAKE_HISTORY_DAYS);
        let lastError = null;
        for (const node of ['https://eida2.gein.noa.gr', 'https://eida.gein.noa.gr']) { // eida2가 빠르고, 본 서버(eida)는 자주 멈춘다
            try {
                const text = await fetchTextAny(`${node}/fdsnws/event/1/query?format=text&starttime=${startDate}&limit=100&orderby=time`, {
                    accept: 'text/plain,*/*', timeoutMs: 10000, deadlineMs: 24000
                });
                const reports = parseFdsnText(text, 'NOA', 'Greece region', true);
                if (reports.length) return reports;
            } catch (error) {
                lastError = error;
            }
        }
        if (lastError) throw lastError;
        return [];
    }

    function parseIPMA(data) {
        const rows = Array.isArray(data?.data) ? data.data : [];
        return rows.map(item => {
            const time = item.time || item.datetime || (item.data ? `${item.data}T${item.hora || '00:00:00'}` : null);
            const lat = item.lat ?? item.latitude;
            const lng = item.lon ?? item.longitude;
            const rawMagnitude = item.magnitud ?? item.magnitude ?? item.mag;
            const magnitude = Number.parseFloat(String(rawMagnitude ?? '').replace(/[^\d.\-]/g, ''));
            const parsedDepth = Number.parseFloat(String(item.depth ?? '').replace(/[^\d.\-]/g, ''));
            return {
                id: `IPMA_${item.eventID || item.id || `${time}_${lat}_${lng}`}`,
                source: 'IPMA',
                place: item.local || item.locality || item.location || 'Portugal region',
                time: parseDateValue(time, true),
                lat: parseFloat(lat),
                lng: parseFloat(lng),
                mag: Number.isFinite(magnitude) && magnitude !== -99 ? magnitude : null,
                depth: Number.isFinite(parsedDepth) ? Math.abs(parsedDepth) : '-',
                rawIntensity: null
            };
        }).filter(item => item.time instanceof Date && Number.isFinite(item.time.getTime())
            && Number.isFinite(item.lat) && Number.isFinite(item.lng))
            .sort((left, right) => right.time - left.time)
            .slice(0, 100);
    }

    async function fetchIPMA() {
        return parseIPMA(await fetchJSONAny('https://api.ipma.pt/open-data/observation/seismic/7.json'));
    }

    // 응답이 비어 있지 않은데 한 건도 못 읽으면 형식이 바뀐 것이므로, 원인이 수신 상태 패널에 보이도록 오류로 알린다.
    function requireParsed(source, input, items) {
        if (input.length > 0 && items.length === 0) {
            const first = input[0];
            const keys = first && typeof first === 'object' ? Object.keys(first).slice(0, 30).join(',') : typeof first;
            throw new Error(`${source} response format not recognised (fields: ${keys})`);
        }
        return items;
    }

    function listFrom(data, ...names) {
        if (Array.isArray(data)) return data;
        for (const name of names) if (Array.isArray(data?.[name])) return data[name];
        throw new Error(`unexpected response: ${String(JSON.stringify(data)).slice(0, 80)}`);
    }

    // IGP는 UTC와 현지(UTC-5) 날짜·시각을 함께 준다. UTC가 있으면 그것을, 없으면 현지 시각을 변환해 쓴다. dd/mm/yyyy도 받는다.
    function igpDate(value) {
        const text = String(value ?? '').trim();
        const dmy = /^(\d{2})[/-](\d{2})[/-](\d{4})/.exec(text);
        if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
        return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null;
    }

    // 시각 칸은 "13:11:49"일 수도, "1970-01-01T13:11:49.000000Z"처럼 날짜가 붙어 있을 수도 있어 시:분:초만 뽑는다.
    function igpClock(value) {
        const match = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(value ?? ''));
        return match ? `${match[1].padStart(2, '0')}:${match[2]}:${match[3] || '00'}` : null;
    }

    function igpTime(item) {
        const utcDate = igpDate(item.fecha_utc);
        const utcClock = igpClock(item.hora_utc);
        if (utcDate && utcClock) return `${utcDate}T${utcClock}`;
        if (utcDate && String(item.fecha_utc).length > 10) return String(item.fecha_utc).replace(' ', 'T');
        const localDate = igpDate(item.fecha_local);
        const localClock = igpClock(item.hora_local);
        return localDate && localClock ? `${localDate}T${localClock}-05:00` : null;
    }

    function parseIGP(data) {
        const list = listFrom(data, 'data', 'sismos');
        return requireParsed('IGP', list, list.map(item => {
            const time = igpTime(item);
            const lat = item.latitud ?? item.lat;
            const lng = item.longitud ?? item.lon;
            const magnitude = Number.parseFloat(item.magnitud ?? item.magnitude);
            const depth = Number.parseFloat(item.profundidad ?? item.depth);
            return {
                id: `IGP_${item.codigo || `${time}_${lat}_${lng}`}`,
                source: 'IGP',
                place: item.referencia || 'Perú',
                time: parseDateValue(time, true),
                lat: parseFloat(lat),
                lng: parseFloat(lng),
                mag: Number.isFinite(magnitude) ? magnitude : null,
                depth: Number.isFinite(depth) ? Math.abs(depth) : '-',
                rawIntensity: null
            };
        }).filter(item => item.time instanceof Date && Number.isFinite(item.time.getTime())
            && Number.isFinite(item.lat) && Number.isFinite(item.lng))
            .sort((left, right) => right.time - left.time)
            .slice(0, 100));
    }

    async function fetchIGP() {
        return parseIGP(await fetchJSONAny(`https://ultimosismo.igp.gob.pe/api/ultimo-sismo/ajaxb/${new Date().getUTCFullYear()}`));
    }

    function csnTime(item) {
        return item.utc_date ?? item.utc_time ?? item.utc ?? item.time ?? null;
    }

    function parseCSN(data) {
        const list = listFrom(data, 'events', 'data');
        return requireParsed('CSN', list, list.map(item => {
            const magnitude = Number.parseFloat(item.magnitude?.value ?? item.magnitude);
            const depth = Number.parseFloat(item.depth);
            return {
                id: `CSN_${item.id || `${csnTime(item)}_${item.latitude}_${item.longitude}`}`,
                source: 'CSN',
                place: item.geo_reference || 'Chile',
                time: parseDateValue(csnTime(item), true),
                lat: parseFloat(item.latitude),
                lng: parseFloat(item.longitude),
                mag: Number.isFinite(magnitude) ? magnitude : null,
                depth: Number.isFinite(depth) ? Math.abs(depth) : '-',
                rawIntensity: null
            };
        }).filter(item => item.time instanceof Date && Number.isFinite(item.time.getTime())
            && Number.isFinite(item.lat) && Number.isFinite(item.lng))
            .sort((left, right) => right.time - left.time)
            .slice(0, 100));
    }

    async function fetchCSN() {
        return parseCSN(await fetchJSONAny('https://api.xor.cl/sismo/recent'));
    }

    // 이란 IRSC(테헤란대 지구물리연구소) 공개 지진 목록 페이지(HTML 표). 열 순서: 날짜, 시각(UTC), 위도, 경도, 깊이, 규모, 지역.
    function parseIRSC(html) {
        const rows = String(html).match(/<tr[\s\S]*?<\/tr>/gi) || [];
        const items = [];
        for (const row of rows) {
            const cells = [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)]
                .map(cell => cell[1].replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim());
            const dateIndex = cells.findIndex(cell => /^\d{4}[/-]\d{2}[/-]\d{2}/.test(cell));
            if (dateIndex < 0) continue;
            const dateMatch = /^(\d{4})[/-](\d{2})[/-](\d{2})(?:[ T]+(\d{2}:\d{2}:\d{2}))?/.exec(cells[dateIndex]);
            let cursor = dateIndex + 1;
            let clock = dateMatch[4];
            if (!clock && /^\d{2}:\d{2}:\d{2}/.test(cells[cursor] || '')) clock = cells[cursor++].slice(0, 8);
            if (!clock) continue;
            const numbers = [];
            let place = '';
            for (; cursor < cells.length; cursor += 1) {
                const value = Number.parseFloat((cells[cursor].match(/-?\d+(?:\.\d+)?/) || [''])[0]);
                if (numbers.length < 4 && Number.isFinite(value)) numbers.push(value);
                else if (cells[cursor] && !/^-?[\d.\s]+$/.test(cells[cursor])) place = cells[cursor];
            }
            if (numbers.length < 4) continue;
            const [lat, lng, depth, mag] = numbers;
            const time = parseDateValue(`${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}T${clock}`, true);
            if (!(time instanceof Date) || !Number.isFinite(time.getTime()) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
            items.push({
                id: `IRSC_${dateMatch[1]}${dateMatch[2]}${dateMatch[3]}T${clock}_${lat}_${lng}`,
                source: 'IRSC', place: place || 'Iran', time, lat, lng, mag, depth: Math.abs(depth), rawIntensity: null
            });
        }
        if (rows.length > 3 && items.length === 0) throw new Error(`IRSC page format not recognised (${rows.length} table rows)`);
        return items.sort((left, right) => right.time - left.time).slice(0, 100);
    }

    async function fetchIRSC() {
        return parseIRSC(await fetchTextAny('http://irsc.ut.ac.ir/bulletin.php', { accept: 'text/html,*/*', timeoutMs: 10000, deadlineMs: 24000 }));
    }

    async function fetchSGC() {
        const startDate = getHistoryLimitDateString(7);
        return fetchFDSNText(`https://sismo.sgc.gov.co/fdsnws/event/1/query?format=text&starttime=${startDate}&limit=100&orderby=time`, 'SGC', 'Colombia 인근', { timeoutMs: 10000, deadlineMs: 24000 });
    }

    async function fetchGA() {
        try {
            const url = `https://earthquakes.ga.gov.au/geoserver/earthquakes/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=earthquakes:earthquakes_seven_days&outputFormat=application/json&CQL_FILTER=display_flag='Y'&maxFeatures=100&sortBy=origin_time+D`;
            const data = await fetchJSONAny(url);
            return (data.features || []).map(f => {
                const props = f.properties || {};
                const coords = f.geometry?.coordinates || [];
                return {
                    id: `GA_${props.event_id || f.id}`,
                    source: 'GA',
                    place: props.description || 'Australia region',
                    time: parseDateValue(props.origin_time || props.epicentral_time, true),
                    lat: parseFloat(coords[1]),
                    lng: parseFloat(coords[0]),
                    mag: props.preferred_magnitude ?? props.mw ?? props.mb ?? props.ml ?? props.md,
                    depth: Math.abs(numberOrZero(props.depth)),
                    rawIntensity: null
                };
            });
        } catch (e) {
            console.warn('GA 수신 실패:', e);
            return [];
        }
    }

    async function fetchBGS() {
        try {
            const xml = await fetchTextAny('https://earthquakes.bgs.ac.uk/feeds/MhSeismology.xml', { accept: 'application/xml,text/xml,*/*' });
            const doc = new DOMParser().parseFromString(xml, 'text/xml');
            return Array.from(doc.querySelectorAll('item')).map((item, index) => {
                const getText = (tagName) => item.getElementsByTagName(tagName)[0]?.textContent?.trim() || '';
                const getGeoText = (tagName) => (
                    item.getElementsByTagNameNS('http://www.w3.org/2003/01/geo/wgs84_pos#', tagName)[0]?.textContent?.trim()
                    || getText(`geo:${tagName}`)
                    || getText(tagName)
                );
                const description = getText('description');
                const title = getText('title');
                const link = getText('link');
                const place = description.match(/Location:\s*([^;]+)/)?.[1]?.trim() || 'United Kingdom region';
                const depth = description.match(/Depth:\s*([0-9.]+)/)?.[1];
                const mag = description.match(/Magnitude:\s*([0-9.]+)/)?.[1] || title.match(/M\s*([0-9.]+)/)?.[1];
                const id = link.split('/').pop()?.replace('.html', '') || index;
                return {
                    id: `BGS_${id}`,
                    source: 'BGS',
                    place,
                    time: parseDateValue(getText('pubDate')),
                    lat: parseFloat(getGeoText('lat')),
                    lng: parseFloat(getGeoText('long')),
                    mag,
                    depth: Math.abs(numberOrZero(depth)),
                    rawIntensity: null
                };
            });
        } catch (e) {
            console.warn('BGS 수신 실패:', e);
            return [];
        }
    }

    function parsePhivolcsTime(value) {
        const match = String(value).trim().match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})\s*-\s*(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
        if (!match) return null;
        const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
        const month = months.indexOf(match[2].toLowerCase());
        if (month < 0) return null;
        const hour = (Number(match[4]) % 12) + (match[6].toUpperCase() === 'PM' ? 12 : 0);
        return `${match[3]}-${String(month + 1).padStart(2, '0')}-${match[1].padStart(2, '0')}T${String(hour).padStart(2, '0')}:${match[5]}:00+08:00`;
    }

    async function fetchPHIVOLCS() {
        const html = await fetchTextAny('https://earthquake.phivolcs.dost.gov.ph/', {
            accept: 'text/html,application/xhtml+xml,*/*',
            timeoutMs: 6500,
            deadlineMs: 7000
        });
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const cutoff = Date.now() - EARTHQUAKE_HISTORY_DAYS * 24 * 60 * 60 * 1000;
        return Array.from(doc.querySelectorAll('tr')).flatMap((row, index) => {
            const cells = Array.from(row.querySelectorAll('td'))
                .map(cell => cell.textContent.replace(/\s+/g, ' ').trim());
            if (cells.length < 6) return [];
            const time = parsePhivolcsTime(cells[0]);
            if (!time || Date.parse(time) < cutoff) return [];
            const href = row.querySelector('a[href]')?.getAttribute('href') || '';
            const id = href.split(/[\\/]/).pop()?.replace(/\.html?$/i, '') || `row-${index}`;
            return [{
                id: `PHIVOLCS_${id}`,
                source: 'PHIVOLCS',
                time: parseDateValue(time),
                lat: parseFloat(cells[1]),
                lng: parseFloat(cells[2]),
                depth: numberOrZero(cells[3]),
                mag: numberOrZero(cells[4]),
                rawIntensity: null,
                place: cells[5] ? `Philippines: ${cells[5]}` : 'Philippines'
            }];
        }).filter(Boolean).sort((left, right) => right.time - left.time).slice(0, 100);
    }

    function parseBMKGCoordinate(value) {
        const text = String(value || '').trim();
        const num = parseFloat(text.replace(',', '.'));
        if (!Number.isFinite(num)) return NaN;
        if (/\b(LS|S|BB|W)\b/i.test(text)) return -Math.abs(num);
        return Math.abs(num);
    }

    async function fetchBMKG() {
        try {
            // 규모 5 이상 목록, 유감(느낀) 지진 목록, 최신 1건을 합친다. 하나만 받아져도 쓴다.
            const feeds = await Promise.allSettled(['gempaterkini', 'gempadirasakan', 'autogempa']
                .map(name => fetchJSONAny(`https://data.bmkg.go.id/DataMKG/TEWS/${name}.json`)));
            if (feeds.every(feed => feed.status === 'rejected')) throw feeds[0].reason;
            const rows = feeds.flatMap(feed => {
                if (feed.status !== 'fulfilled') return [];
                const gempa = feed.value?.Infogempa?.gempa;
                return Array.isArray(gempa) ? gempa : (gempa ? [gempa] : []);
            });
            return rows.map((eq, index) => {
                const coords = String(eq.Coordinates || '').split(',').map(v => parseFloat(v.trim()));
                const lat = Number.isFinite(coords[0]) ? coords[0] : parseBMKGCoordinate(eq.Lintang);
                const lng = Number.isFinite(coords[1]) ? coords[1] : parseBMKGCoordinate(eq.Bujur);
                const idSeed = eq.DateTime || `${eq.Tanggal || ''}_${eq.Jam || ''}_${index}`;

                return {
                    id: `BMKG_${idSeed}`,
                    source: 'BMKG',
                    place: eq.Wilayah || '인도네시아 인근',
                    time: parseDateValue(eq.DateTime),
                    lat,
                    lng,
                    mag: eq.Magnitude,
                    depth: eq.Kedalaman,
                    rawIntensity: null
                };
            });
        } catch (e) {
            console.warn('BMKG 수신 실패:', e);
            return [];
        }
    }

    async function fetchCWA() {
        try {
            const rows = await fetchJSONAny('https://api.core.exptech.dev/api/v2/eq/report?limit=300');
            return (Array.isArray(rows) ? rows : []).filter(eq => eq && eq.id).map(eq => ({
                id: `CWA_${eq.id}`,
                source: 'CWA',
                place: eq.loc || 'Taiwan region',
                time: parseDateValue(eq.time),
                lat: eq.lat,
                lng: eq.lon,
                mag: eq.mag,
                depth: eq.depth,
                rawIntensity: eq.int
            }));
        } catch (e) {
            console.warn('CWA 수신 실패:', e);
            return [];
        }
    }

    async function fetchCENC() {
        try {
            const data = await fetchJSONAny('https://api.wolfx.jp/cenc_eqlist.json');
            return Object.values(data && typeof data === 'object' ? data : {}).filter(eq => eq && eq.EventID).map(eq => ({
                id: `CENC_${eq.EventID}`,
                source: 'CENC',
                place: eq.location || eq.placeName || 'China region',
                time: parseDateValue(`${String(eq.time || '').replace(' ', 'T')}+08:00`),
                lat: eq.latitude,
                lng: eq.longitude,
                mag: eq.magnitude,
                depth: eq.depth,
                rawIntensity: eq.intensity
            }));
        } catch (e) {
            console.warn('CENC 수신 실패:', e);
            return [];
        }
    }

    async function fetchNRCAN() {
        const startDate = getHistoryLimitDateString(EARTHQUAKE_HISTORY_DAYS);
        return fetchFDSNText(`https://earthquakescanada.nrcan.gc.ca/fdsnws/event/1/query?format=text&starttime=${startDate}&limit=100&orderby=time`, 'NRCAN', 'Canada region');
    }

    // 튀르키예 재난긴급사태관리청(AFAD). 시각은 UTC다.
    async function fetchAFAD() {
        try {
            const pad = value => String(value).padStart(2, '0');
            const stamp = date => `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
            const end = new Date();
            const start = new Date(end.getTime() - EARTHQUAKE_HISTORY_DAYS * 24 * 60 * 60 * 1000);
            const rows = await fetchJSONAny(`https://servisnet.afad.gov.tr/apigateway/deprem/apiv2/event/filter?start=${stamp(start)}&end=${stamp(end)}&orderby=timedesc&limit=100`);
            return (Array.isArray(rows) ? rows : []).map(record => ({
                id: `AFAD_${record.eventID}`,
                source: 'AFAD',
                place: `${record.location || 'Türkiye'}${record.country && record.country !== 'Türkiye' ? ` (${record.country})` : ''}`,
                time: parseDateValue(record.date, true),
                lat: parseFloat(record.latitude),
                lng: parseFloat(record.longitude),
                mag: record.magnitude,
                depth: record.depth,
                rawIntensity: null
            }));
        } catch (e) {
            console.warn('AFAD 수신 실패:', e);
            return [];
        }
    }

    // 멕시코 SSN(UNAM) 카탈로그(rows.json 또는 CSV). CSV 열: Fecha,Hora,Magnitud,Latitud,Longitud,Profundidad,Referencia de localizacion,Fecha UTC,Hora UTC,Estatus
    function parseCsvLine(line) {
        const cells = [];
        let current = '';
        let quoted = false;
        for (let index = 0; index < line.length; index += 1) {
            const char = line[index];
            if (quoted) {
                if (char === '"' && line[index + 1] === '"') { current += '"'; index += 1; }
                else if (char === '"') quoted = false;
                else current += char;
            } else if (char === '"') quoted = true;
            else if (char === ',') { cells.push(current); current = ''; }
            else current += char;
        }
        cells.push(current);
        return cells.map(cell => cell.trim());
    }

    function parseSsnRowsJson(text) {
        const rows = JSON.parse(text);
        if (!Array.isArray(rows)) throw new Error('SSN rows JSON 형식이 아닙니다.');
        return rows.map(row => {
            const stamp = /(\d{4}-\d{2}-\d{2})\D+(\d{2}:\d{2}:\d{2})/.exec(String((row && row.datetimeutc) || ''));
            const lat = Number(row && row.latitude);
            const lng = Number(row && row.longitude);
            if (!stamp || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
            const time = new Date(`${stamp[1]}T${stamp[2]}Z`);
            if (Number.isNaN(time.getTime())) return null;
            const magRaw = row.magnitude && row.magnitude.value;
            const depthRaw = row.depth && row.depth.value;
            const mag = magRaw === '' || magRaw == null ? NaN : Number(magRaw);
            const depth = depthRaw === '' || depthRaw == null ? NaN : Number(depthRaw);
            return {
                id: `SSN_${stamp[1]}T${stamp[2]}_${lat}_${lng}`,
                source: 'SSN',
                place: String((row.location && row.location.value) || 'México').trim(),
                time, lat, lng,
                mag: Number.isFinite(mag) ? mag : null,
                depth: Number.isFinite(depth) ? Math.abs(depth) : '-',
                rawIntensity: null
            };
        }).filter(Boolean).sort((left, right) => right.time - left.time).slice(0, SOURCE_REPORT_LIMIT);
    }

    function parseSsnCatalogCsv(text) {
        if (String(text).replace(/^\uFEFF/, '').trimStart().startsWith('[')) return parseSsnRowsJson(text);
        const strip = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
        const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim() !== '');
        const headerIndex = lines.findIndex(line => strip(line).startsWith('fecha,') && strip(line).includes('magnitud'));
        if (headerIndex < 0) throw new Error('SSN 카탈로그 머리글을 찾지 못했습니다.');
        const header = parseCsvLine(lines[headerIndex]).map(strip);
        const at = name => header.indexOf(name);
        const col = { mag: at('magnitud'), lat: at('latitud'), lng: at('longitud'), depth: at('profundidad'), place: at('referencia de localizacion'), date: at('fecha utc'), time: at('hora utc') };
        if (Object.values(col).some(index => index < 0)) throw new Error('SSN 카탈로그 열 구성이 바뀌었습니다.');
        return lines.slice(headerIndex + 1).map(line => {
            const cells = parseCsvLine(line);
            const time = new Date(`${cells[col.date]}T${cells[col.time]}Z`);
            const lat = parseFloat(cells[col.lat]);
            const lng = parseFloat(cells[col.lng]);
            if (Number.isNaN(time.getTime()) || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
            const mag = parseFloat(cells[col.mag]);
            const depth = parseFloat(cells[col.depth]);
            return {
                id: `SSN_${cells[col.date]}T${cells[col.time]}_${lat}_${lng}`,
                source: 'SSN',
                place: cells[col.place] || 'México',
                time, lat, lng,
                mag: Number.isFinite(mag) ? mag : null,
                depth: Number.isFinite(depth) ? Math.abs(depth) : '-',
                rawIntensity: null
            };
        }).filter(Boolean).sort((left, right) => right.time - left.time).slice(0, SOURCE_REPORT_LIMIT);
    }

    // 카탈로그 페이지 스크립트에 조회마다 새로 만들어지는 rows 파일 이름이 들어 있어, 페이지에서 이름을 읽은 뒤 그 파일을 받는다.
    const SSN_PAGE_URL = 'http://www2.ssn.unam.mx:8080/catalogo/';
    async function fetchSSN() {
        try {
            const base = String(window.KSH_API_BASE_URL || '').replace(/\/$/, '');
            if (base) {
                try { // Worker가 파싱해 둔 최신 보고를 먼저 받는다(공개 프록시가 8080 포트나 700 kB 응답을 막는 경우가 많다).
                    const data = JSON.parse(await fetchTextAny(`${base}/api/ssn`, { accept: 'application/json', proxy: false, timeoutMs: 10000, deadlineMs: 26000 }));
                    const relayed = (Array.isArray(data && data.reports) ? data.reports : []).map(item => ({
                        id: item.id, source: 'SSN', place: item.place || 'México', time: new Date(item.time),
                        lat: item.lat, lng: item.lng, mag: item.mag, depth: item.depth === null ? '-' : item.depth, rawIntensity: null
                    })).filter(item => !Number.isNaN(item.time.getTime()));
                    if (relayed.length) return relayed;
                } catch (relayError) {
                    console.warn('SSN 중계 수신 실패, 직접 수신으로 전환:', relayError);
                }
            }
            const pageUrl = String(window.KSH_SSN_PAGE_URL || '').trim() || SSN_PAGE_URL;
            // 파일 이름은 14자리 날짜·시각 + 무작위 문자다. 주소를 '+'로 이어 붙인 스크립트에서도 찾도록 이름만 찾는다.
            const rowsName = text => /(\d{8,}[A-Za-z0-9]*_rows\.json)/.exec(text);
            const page = await fetchTextAny(pageUrl, { accept: 'text/html,*/*', latin1: true, timeoutMs: 10000, deadlineMs: 26000, validate: text => rowsName(text) !== null });
            const match = rowsName(page);
            if (!match) throw new Error('SSN rows 파일 이름을 찾지 못했습니다.');
            return parseSsnCatalogCsv(await fetchTextAny(new URL(`json/${match[1]}`, pageUrl).toString(), { accept: 'application/json,*/*', timeoutMs: 10000, deadlineMs: 26000 }));
        } catch (e) {
            console.warn('SSN 수신 실패:', e);
            throw e;
        }
    }
    window.KSH_parseSsnCatalogCsv = parseSsnCatalogCsv;

    const EARTHQUAKE_SOURCE_FETCHERS = [
        { code: 'KMA', fetcher: fetchKMA },
        { code: 'JMA', fetcher: fetchJMA },
        { code: 'EMSC', fetcher: fetchEMSC },
        { code: 'USGS', fetcher: fetchUSGS },
        { code: 'INGV', fetcher: fetchINGV },
        { code: 'IPGP', fetcher: fetchIPGP },
        { code: 'USP', fetcher: fetchUSP },
        { code: 'GEONET', fetcher: fetchGeoNet },
        { code: 'GFZ', fetcher: fetchGFZ },
        { code: 'NCEDC', fetcher: fetchNCEDC },
        { code: 'SCEDC', fetcher: fetchSCEDC },
        { code: 'NOA', fetcher: fetchNOA },
        { code: 'GA', fetcher: fetchGA },
        { code: 'BGS', fetcher: fetchBGS },
        { code: 'PHIVOLCS', fetcher: fetchPHIVOLCS },
        { code: 'BMKG', fetcher: fetchBMKG },
        { code: 'CWA', fetcher: fetchCWA },
        { code: 'CENC', fetcher: fetchCENC },
        { code: 'SSN', fetcher: fetchSSN },
        { code: 'AFAD', fetcher: fetchAFAD },
        { code: 'NRCAN', fetcher: fetchNRCAN },
        { code: 'IPMA', fetcher: fetchIPMA },
        { code: 'IGP', fetcher: fetchIGP },
        { code: 'CSN', fetcher: fetchCSN },
        { code: 'IRSC', fetcher: fetchIRSC },
        { code: 'SGC', fetcher: fetchSGC }
    ];

    function getSourceRefreshInterval(code) {
        return SOURCE_REFRESH_INTERVAL_MS[code] || SOURCE_REFRESH_INTERVAL_MS.default;
    }

    function isSourceRefreshDue(sourceConfig, force = false) {
        const state = sourceState[sourceConfig.code] || {};
        if (state.inFlight) return false;
        if (force) return true;
        return Date.now() - (state.lastStartedAt || 0) >= getSourceRefreshInterval(sourceConfig.code);
    }

    async function fetchSourceSafely(sourceConfig) {
        const status = sourceState[sourceConfig.code] || (sourceState[sourceConfig.code] = {});
        try {
            const items = await sourceConfig.fetcher();
            status.lastSuccessAt = Date.now();
            status.error = null;
            status.failures = 0;
            if (Array.isArray(items) && items.length > 0) {
                const cachedById = new Map((sourceCache[sourceConfig.code] || []).map(item => [item.id, item]));
                items.forEach(item => cachedById.set(item.id, item));
                const historyDays = getSourceHistoryDays(sourceConfig.code);
                const cutoff = Date.now() - historyDays * 24 * 60 * 60 * 1000;
                sourceCache[sourceConfig.code] = [...cachedById.values()]
                    .filter(item => {
                        const time = item.time instanceof Date ? item.time.getTime() : parseDateValue(item.time).getTime();
                        return Number.isFinite(time) && time >= cutoff;
                    })
                    .sort((left, right) => {
                        const leftTime = left.time instanceof Date ? left.time.getTime() : parseDateValue(left.time).getTime();
                        const rightTime = right.time instanceof Date ? right.time.getTime() : parseDateValue(right.time).getTime();
                        return rightTime - leftTime;
                    })
                    .slice(0, sourceReportLimit(sourceConfig.code));
            }
            return {
                code: sourceConfig.code,
                items: sourceCache[sourceConfig.code] || []
            };
        } catch (e) {
            console.warn(`${sourceConfig.code} 수신 실패:`, e);
            status.error = (e && e.message) || String(e);
            status.failures = (status.failures || 0) + 1;
            return { code: sourceConfig.code, items: sourceCache[sourceConfig.code] || [] };
        }
    }

    async function refreshSource(sourceConfig, { rerenderOnDone = false } = {}) {
        const state = sourceState[sourceConfig.code] || {};
        if (state.inFlight && state.promise) return state.promise;

        state.inFlight = true;
        state.lastStartedAt = Date.now();
        sourceState[sourceConfig.code] = state;

        state.promise = fetchSourceSafely(sourceConfig)
            .then(result => {
                state.lastFinishedAt = Date.now();
                state.lastCount = result.items.length;
                if (rerenderOnDone && result.items.length > 0) renderUnifiedDataFromCache();
                return result;
            })
            .finally(() => {
                state.inFlight = false;
                updateConnectionStatus();
            });

        return state.promise;
    }

    function waitForSourceBriefly(sourceConfig, timeoutMs = 2500) {
        return Promise.race([
            refreshSource(sourceConfig, { rerenderOnDone: true }),
            new Promise(resolve => {
                setTimeout(() => {
                    resolve({
                        code: sourceConfig.code,
                        items: sourceCache[sourceConfig.code] || [],
                        timedOut: true
                    });
                }, timeoutMs);
            })
        ]);
    }

    function getCachedSourceResults() {
        return EARTHQUAKE_SOURCE_FETCHERS.map(source => ({
            code: source.code,
            items: sourceCache[source.code] || []
        }));
    }

    function getMergedCachedData() {
        const rawData = getCachedSourceResults().flatMap(result => result.items);
        const normalizedData = rawData
            .map(safeEvent)
            .filter(eq => {
                if (!eq || !eq.place || eq.place.trim() === '') return false;
                const historyDays = getSourceHistoryDays(eq.source);
                const limitTime = new Date(getHistoryLimitDateString(historyDays)).getTime();
                return eq.time.getTime() >= limitTime;
            });

        normalizedData.sort((a, b) => b.time - a.time);
        return mergeEarthquakes(normalizedData);
    }

    function updateConnectionStatus(textOverride = null, colorOverride = null) {
        const statusEl = document.getElementById('conn-status');
        if (!statusEl) return;

        if (textOverride) {
            statusEl.innerHTML = `<span style="color:${colorOverride || '#feca57'};">● ${textOverride}</span>`;
            return;
        }

        const okSources = getCachedSourceResults().filter(result => result.items.length > 0).length;
        const updatingCount = Object.values(sourceState).filter(state => state.inFlight).length;
        const statusColor = okSources > 0 ? '#00C851' : '#ffbb33';
        const statusText = window.KSH_DIRECT_EARTHQUAKE_FALLBACK
            ? '저장 한도 초과 · 기관 직접 수신 (20초 갱신)'
            : okSources > 0 ? '통신 정상' : '수신 대기';
        const updatingText = updatingCount > 0 ? ` / ${updatingCount}개 갱신중` : '';
        statusEl.innerHTML = `<span style="color:${statusColor};">● ${statusText} · 공개 데이터 수신 (${okSources}/${EARTHQUAKE_SOURCE_FETCHERS.length}, ${new Date().toLocaleTimeString('ko-KR')}${updatingText})</span>`;
    }

    let notificationsPrimed = false;

    function renderUnifiedDataFromCache() {
        const mergedData = getMergedCachedData();

        // 처음 받은 목록은 알리지 않고, 그 뒤에 새로 생긴 지진만 shouldNotifyEarthquake 규칙으로 알린다.
        if (notificationsPrimed) {
            try {
                mergedData.filter(shouldNotifyEarthquake).reverse().forEach(newEq => {
                    showToast(newEq);
                    alertSound.currentTime = 0;
                    alertSound.play().catch(e => console.error('오디오 재생 실패:', e));
                });
            } catch (error) {
                console.warn('지진 알림 표시 실패:', error);
            }
        } else if (mergedData.length > 0) {
            mergedData.forEach(eq => [eq.id, ...(eq.reports || []).map(report => report.id)].forEach(id => notifiedReportIds.add(id)));
            notificationsPrimed = true;
        }

        // Worker가 보내는 목록과 같은 규칙(기관별 균등 배분 후 최대 600건)으로 줄인 다음 선택한 기관으로 거른다.
        const displayData = limitEventsFairly(mergedData, UNIFIED_EARTHQUAKE_LIMIT).filter(matchesSelectedFilters)
            .map(event => presentEvent(event, getSelectedFilterSources()));

        const renderFingerprint = displayData
            .slice(0, 20)
            .map(eq => `${eq.id}:${(eq.sources || []).join(',')}`)
            .join('|') + `#${quakeListFilterSignature()}#${displayData.length}`;

        if (displayData.length > 0) {
            const latestDisplayId = displayData[0].id + (displayData[0].sources ? displayData[0].sources.join('-') : '');
            if (latestDisplayId !== lastLatestEqId || renderFingerprint !== lastRenderedFingerprint) {
                lastLatestEqId = latestDisplayId;
                lastRenderedFingerprint = renderFingerprint;
                renderListAndMap(displayData);
            }
        } else {
            lastRenderedFingerprint = '';
            renderListAndMap(displayData);
        }

        updateConnectionStatus();
    }

    window.renderCachedEarthquakeData = renderUnifiedDataFromCache;

    // 기관별 수신 상태 패널(source-status.js)에 직접 수신 기록을 넘긴다.
    window.KSH_getDirectSourceRows = () => EARTHQUAKE_SOURCE_FETCHERS.map(source => {
        const state = sourceState[source.code] || {};
        const count = (sourceCache[source.code] || []).length;
        const failed = Boolean(state.error);
        return {
            code: source.code,
            ok: !failed && (count > 0 || Boolean(state.lastSuccessAt)),
            count,
            lastSuccessAt: state.lastSuccessAt || null,
            error: failed ? state.error : (state.lastSuccessAt ? '' : '아직 수신하지 않았습니다.'),
            failures: state.failures || 0
        };
    });
    if (!window.KSH_sourceStatusProvider) {
        window.KSH_sourceStatusProvider = () => ({ mode: 'direct', degraded: false, rows: window.KSH_getDirectSourceRows() });
    }

    async function loadUnifiedDataOnce(options = {}) {
        updateConnectionStatus('빠른 수신 중...');

        const selectedSources = getSelectedFilterSources();
        const dueSources = EARTHQUAKE_SOURCE_FETCHERS.filter(source =>
            isSourceRefreshDue(source, options.force
                && (selectedSources.length === 0 || selectedSources.includes(source.code)))
        );

        await Promise.all(dueSources.map(source => waitForSourceBriefly(source)));
        renderUnifiedDataFromCache();
    }

    async function fetchUnifiedData(options = {}) {
        if (unifiedFetchInFlight) {
            if (options.force) queuedUnifiedFetch = true;
            return;
        }

        unifiedFetchInFlight = true;
        try {
            await loadUnifiedDataOnce(options);
        } catch (e) {
            console.error('통합 수신 실패:', e);
            const statusEl = document.getElementById('conn-status');
            if (statusEl) statusEl.innerHTML = `<span style="color:#ff4444;">● 연결 지연</span>`;
        } finally {
            unifiedFetchInFlight = false;
            if (queuedUnifiedFetch) {
                queuedUnifiedFetch = false;
                fetchUnifiedData({ force: true });
            }
        }
    }

    window.fetchEarthquakeSourceDirect = async sourceCode => {
        const source = EARTHQUAKE_SOURCE_FETCHERS.find(item => item.code === sourceCode);
        if (!source) throw new Error(`알 수 없는 지진 기관입니다: ${sourceCode}`);
        const result = await refreshSource(source);
        const historyDays = getSourceHistoryDays(sourceCode);
        const limitTime = new Date(getHistoryLimitDateString(historyDays)).getTime();
        return result.items
            .map(safeEvent)
            .filter(event => event && event.time.getTime() >= limitTime)
            .sort((left, right) => right.time - left.time);
    };
