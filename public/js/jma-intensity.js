// 일본(JMA) 지진을 선택했을 때 지도에 진도를 표시한다.
//  - 관측점 모드: 관측점마다 진도색 동그라미 + 숫자
//  - 도도부현 모드: 도도부현 경계를 그 안의 최대진도 색으로 칠함
// 관측점 좌표는 KR_EQK API(api.earthquake.kr)에서 가져온다. 선택한 지진에 대해서만 그린다.
(() => {
    'use strict';

    const AREA_DATA_URL = 'public/data/jma-areas.json?v=1';
    const MODE_KEY = 'ksh-jma-intensity-mode';
    const KR_EQK_URL = 'https://api.earthquake.kr/jp/quake?code=551&limit=60';
    const DETAIL_TTL_MS = 60 * 1000;
    const MATCH_WINDOW_MS = 3 * 60 * 1000;
    const MATCH_DISTANCE_DEGREES = 1.5;
    // 경계 데이터는 처음 도도부현 모드를 켤 때 한 번만 받는다. 해안선이 지도와 맞도록 정밀한 국토수치정보 기반
    // 경계(약 1.3MB)를 먼저 쓰고, 받지 못하면 단순화된 경계로 대체한다.
    const PREFECTURE_GEOJSON_URLS = [
        'https://cdn.jsdelivr.net/npm/japan-choropleth@0.1.0/data/geojson/prefectures.geojson',
        'https://cdn.jsdelivr.net/gh/dataofjapan/land@master/japan.geojson',
        'https://raw.githubusercontent.com/dataofjapan/land/master/japan.geojson'
    ];

    // rank는 비교용 순서, code는 P2P지진정보의 scale 값, label은 진도 계급 표기.
    const LEVELS = [
        { key: '1',  rank: 1, code: 10, label: '1',  korean: '1',  color: '#55a7ff', text: '#06111f' },
        { key: '2',  rank: 2, code: 20, label: '2',  korean: '2',  color: '#62d66b', text: '#06140a' },
        { key: '3',  rank: 3, code: 30, label: '3',  korean: '3',  color: '#d9dc45', text: '#171a00' },
        { key: '4',  rank: 4, code: 40, label: '4',  korean: '4',  color: '#ffb347', text: '#1f1200' },
        { key: '5-', rank: 5, code: 45, label: '5-', korean: '5약', color: '#ff7a45', text: '#1f0a00' },
        { key: '5+', rank: 6, code: 50, label: '5+', korean: '5강', color: '#f0344f', text: '#ffffff' },
        { key: '6-', rank: 7, code: 55, label: '6-', korean: '6약', color: '#d81b60', text: '#ffffff' },
        { key: '6+', rank: 8, code: 60, label: '6+', korean: '6강', color: '#a3166f', text: '#ffffff' },
        { key: '7',  rank: 9, code: 70, label: '7',  korean: '7',  color: '#7b2cbf', text: '#ffffff' }
    ];
    const levelByKey = key => LEVELS.find(level => level.key === key) || null;

    // [한자, 한국어, 영어] — JIS 순서(1~47). dataofjapan GeoJSON의 id와 같은 순서다.
    const PREFECTURES = [
        ['北海道', '홋카이도', 'Hokkaido'], ['青森県', '아오모리현', 'Aomori'], ['岩手県', '이와테현', 'Iwate'],
        ['宮城県', '미야기현', 'Miyagi'], ['秋田県', '아키타현', 'Akita'], ['山形県', '야마가타현', 'Yamagata'],
        ['福島県', '후쿠시마현', 'Fukushima'], ['茨城県', '이바라키현', 'Ibaraki'], ['栃木県', '도치기현', 'Tochigi'],
        ['群馬県', '군마현', 'Gunma'], ['埼玉県', '사이타마현', 'Saitama'], ['千葉県', '지바현', 'Chiba'],
        ['東京都', '도쿄도', 'Tokyo'], ['神奈川県', '가나가와현', 'Kanagawa'], ['新潟県', '니가타현', 'Niigata'],
        ['富山県', '도야마현', 'Toyama'], ['石川県', '이시카와현', 'Ishikawa'], ['福井県', '후쿠이현', 'Fukui'],
        ['山梨県', '야마나시현', 'Yamanashi'], ['長野県', '나가노현', 'Nagano'], ['岐阜県', '기후현', 'Gifu'],
        ['静岡県', '시즈오카현', 'Shizuoka'], ['愛知県', '아이치현', 'Aichi'], ['三重県', '미에현', 'Mie'],
        ['滋賀県', '시가현', 'Shiga'], ['京都府', '교토부', 'Kyoto'], ['大阪府', '오사카부', 'Osaka'],
        ['兵庫県', '효고현', 'Hyogo'], ['奈良県', '나라현', 'Nara'], ['和歌山県', '와카야마현', 'Wakayama'],
        ['鳥取県', '돗토리현', 'Tottori'], ['島根県', '시마네현', 'Shimane'], ['岡山県', '오카야마현', 'Okayama'],
        ['広島県', '히로시마현', 'Hiroshima'], ['山口県', '야마구치현', 'Yamaguchi'], ['徳島県', '도쿠시마현', 'Tokushima'],
        ['香川県', '가가와현', 'Kagawa'], ['愛媛県', '에히메현', 'Ehime'], ['高知県', '고치현', 'Kochi'],
        ['福岡県', '후쿠오카현', 'Fukuoka'], ['佐賀県', '사가현', 'Saga'], ['長崎県', '나가사키현', 'Nagasaki'],
        ['熊本県', '구마모토현', 'Kumamoto'], ['大分県', '오이타현', 'Oita'], ['宮崎県', '미야자키현', 'Miyazaki'],
        ['鹿児島県', '가고시마현', 'Kagoshima'], ['沖縄県', '오키나와현', 'Okinawa']
    ];

    // 공용 escapeHtml(utils.js)을 쓰고, Node 테스트처럼 없을 때만 같은 동작의 대체 함수를 쓴다.
    const escapeText = typeof escapeHtml === 'function' ? escapeHtml : value => String(value ?? '').replace(/[&<>'"]/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[character]));

    // ---------------------------------------------------------------- 이름 → 도도부현
    const normalizeName = value => String(value ?? '')
        .normalize('NFKD').replace(/[̀-ͯ]/g, '')
        .toLowerCase().replace(/\s+/g, '')
        .replace(/prefecture|metropolis|-ken|-to|-fu/g, '');

    const NAME_INDEX = new Map();
    PREFECTURES.forEach(([kanji, korean, english], index) => {
        const stripKanji = kanji.length > 2 ? kanji.replace(/[都道府県]$/, '') : kanji.replace(/[県]$/, '');
        [kanji, stripKanji, korean, korean.replace(/[도부현]$/, ''), english].forEach(name => {
            const key = normalizeName(name);
            if (key) NAME_INDEX.set(key, index);
        });
    });
    // 주소 문자열("東京千代田区…")은 앞부분이 도도부현 이름인 경우가 많다.
    const PREFIX_NAMES = [...NAME_INDEX.entries()]
        .filter(([key]) => /[぀-ヿ一-鿿가-힯]/.test(key))
        .sort((left, right) => right[0].length - left[0].length);

    function resolvePrefecture(...candidates) {
        for (const candidate of candidates) {
            if (candidate === null || candidate === undefined || candidate === '') continue;
            const key = normalizeName(candidate);
            if (NAME_INDEX.has(key)) return NAME_INDEX.get(key);
        }
        for (const candidate of candidates) {
            const key = normalizeName(candidate);
            const hit = key && PREFIX_NAMES.find(([name]) => key.startsWith(name));
            if (hit) return hit[1];
        }
        return null;
    }

    // ---------------------------------------------------------------- 진도 해석
    // 문자열("5弱", "5-", "5강", "4")을 먼저 보고, 없으면 scale(10~70 또는 1~7)을 본다.
    function levelFromText(text) {
        const value = String(text ?? '').replace(/\s+/g, '').replace(/^(震度|진도)/, '');
        let match = value.match(/^([1-7])(弱|약|-|－|−|–)$/);
        if (match) return levelByKey(match[1] === '7' ? '7' : `${match[1]}-`);
        match = value.match(/^([1-7])(強|강|\+|＋)$/);
        if (match) return levelByKey(match[1] === '7' ? '7' : `${match[1]}+`);
        match = value.match(/^([1-7])$/);
        if (match) return { ...levelByKey(match[1] === '5' ? '5-' : match[1] === '6' ? '6-' : match[1]), label: match[1], korean: match[1] };
        return null;
    }

    function levelFromScale(scale) {
        const number = Number(scale);
        if (!Number.isFinite(number) || number <= 0) return null;
        if (number >= 10) {
            const candidates = LEVELS.filter(level => level.code <= number);
            return candidates.length ? candidates[candidates.length - 1] : null;
        }
        const whole = Math.floor(number);
        if (whole < 1 || whole > 7) return null;
        return levelFromText(String(whole));
    }

    function parseLevel(entry) {
        if (!entry) return null;
        const text = entry.intensity ?? entry.maxIntensity ?? entry.shindo;
        if (typeof text === 'string' && text.trim()) {
            const fromText = levelFromText(text);
            if (fromText) return fromText;
        }
        return levelFromScale(entry.scale ?? entry.maxScale ?? entry.maxIntensityScale ?? (typeof text === 'number' ? text : NaN));
    }

    const hasCoordinate = (lat, lng) =>
        lat !== null && lat !== undefined && lat !== '' && lng !== null && lng !== undefined && lng !== ''
        && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng));

    // 상세(KR_EQK)나 P2P points 목록에서 진도가 있는 관측 항목만 골라낸다.
    function collectEntries(detail, eq) {
        // Cloudflare 모드와 직접수신 모드가 같은 결과를 내도록 P2P 이벤트의 points(직접수신에만 있음)는 쓰지 않는다.
        const raw = (Array.isArray(detail?.points) ? detail.points : []) || [];
        return raw.filter(point => point && point.isArea !== true).map(point => {
            const lat = point.lat ?? point.latitude;
            const lng = point.lon ?? point.lng ?? point.longitude;
            return {
                name: point.addr || point.name || point.station || '관측 지점',
                pref: point.pref,
                lat: hasCoordinate(lat, lng) ? Number(lat) : null,
                lng: hasCoordinate(lat, lng) ? Number(lng) : null,
                level: parseLevel(point)
            };
        }).filter(entry => entry.level);
    }

    // ---------------------------------------------------------------- KR_EQK 상세 매칭
    function matchDetail(eq, items) {
        const report = (eq.reports || []).find(item => item.source === 'JMA') || eq;
        const time = new Date(report.time).getTime();
        const lat = Number(report.lat);
        const lng = Number(report.lng);
        if (!Number.isFinite(time)) return null;
        let best = null;
        let bestDiff = Infinity;
        let bestCount = -1;
        for (const item of items || []) {
            const itemTime = new Date(item?.occurredAt || item?.originTime || item?.time).getTime();
            if (!Number.isFinite(itemTime)) continue;
            const diff = Math.abs(itemTime - time);
            if (diff > MATCH_WINDOW_MS) continue;
            const itemLat = item.latitude ?? item.lat;
            const itemLng = item.longitude ?? item.lon ?? item.lng;
            if (hasCoordinate(itemLat, itemLng) && Number.isFinite(lat) && Number.isFinite(lng)
                && Math.hypot(Number(itemLat) - lat, Number(itemLng) - lng) > MATCH_DISTANCE_DEGREES) continue;
            // KR_EQK는 한 지진을 발표 종류별(진원 정보·진도 속보·각지 진도)로 여러 건 싣는다.
            // 관측점 목록이 있는 항목(각지 진도)을 우선하고, 같은 조건이면 시각이 가까운 쪽을 고른다.
            const count = collectEntries(item, eq).length;
            if (count > bestCount || (count === bestCount && diff < bestDiff)) { best = item; bestDiff = diff; bestCount = count; }
        }
        return best;
    }

    // ---------------------------------------------------------------- 도도부현 최대진도
    // 항목마다 (1) 이름으로, 안 되면 (2) 좌표가 어느 도도부현 경계 안인지로 도도부현을 정한다.
    function computePrefectureMax(entries, detail, locate) {
        const result = new Map();
        const note = (index, level) => {
            if (index === null || index === undefined || !level) return;
            const current = result.get(index);
            if (!current || level.rank > current.rank) result.set(index, level);
        };
        (detail?.prefIntensity || []).forEach(item => note(resolvePrefecture(item?.name, item?.pref), parseLevel(item)));
        entries.forEach(entry => {
            let index = resolvePrefecture(entry.pref, entry.name);
            if (index === null && locate && entry.lat !== null) index = locate(entry.lat, entry.lng);
            note(index, entry.level);
        });
        return result;
    }

    function pointInRing(lng, lat, ring) {
        let inside = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [xi, yi] = ring[i];
            const [xj, yj] = ring[j];
            if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
        }
        return inside;
    }

    function pointInGeometry(lng, lat, geometry) {
        const polygons = geometry?.type === 'Polygon' ? [geometry.coordinates]
            : geometry?.type === 'MultiPolygon' ? geometry.coordinates : [];
        return polygons.some(rings => pointInRing(lng, lat, rings[0]) && !rings.slice(1).some(hole => pointInRing(lng, lat, hole)));
    }

    function featurePrefectureIndex(feature) {
        const properties = feature?.properties || {};
        for (const value of Object.values(properties)) {
            if (typeof value !== 'string') continue;
            const index = resolvePrefecture(value);
            if (index !== null) return index;
        }
        const id = Number(properties.id ?? properties.pref ?? properties.code);
        return Number.isInteger(id) && id >= 1 && id <= 47 ? id - 1 : null;
    }

    function buildLocator(geo) {
        const shapes = (geo.features || []).map(feature => {
            const index = featurePrefectureIndex(feature);
            return index === null ? null : { index, geometry: feature.geometry };
        }).filter(Boolean);
        return (lat, lng) => {
            const hit = shapes.find(shape => pointInGeometry(lng, lat, shape.geometry));
            return hit ? hit.index : null;
        };
    }

    // ---------------------------------------------------------------- 세분구역 최대진도
    // 관측점 이름 → 세분구역 이름(기상청 震度観測点一覧表)으로 찾고, 없으면 좌표가 속한 구역으로 정한다.
    function computeAreaMax(entries, stationAreas, locate) {
        const result = new Map();
        let unmatched = 0;
        entries.forEach(entry => {
            let area = stationAreas ? stationAreas[entry.name] : null;
            if (!area && locate && entry.lat !== null) area = locate(entry.lat, entry.lng);
            if (!area) { unmatched += 1; return; }
            const current = result.get(area);
            if (!current || entry.level.rank > current.rank) result.set(area, entry.level);
        });
        return { result, unmatched };
    }

    function buildAreaLocator(areas) {
        const shapes = (areas?.features || []).filter(feature => feature.geometry)
            .map(feature => ({ name: feature.properties?.name, geometry: feature.geometry }));
        return (lat, lng) => {
            const hit = shapes.find(shape => pointInGeometry(lng, lat, shape.geometry));
            return hit ? hit.name : null;
        };
    }

    // 경계 좌표를 소수점 3자리(약 100m)로 줄이고 연속 중복점을 없앤다. 그리기·판정이 가벼워지고 모양은 그대로다.
    function compactCoordinates(node) {
        if (!Array.isArray(node)) return node;
        if (typeof node[0] === 'number') return [Math.round(node[0] * 1000) / 1000, Math.round(node[1] * 1000) / 1000];
        const mapped = node.map(compactCoordinates);
        if (Array.isArray(mapped[0]) && typeof mapped[0][0] === 'number') {
            const kept = mapped.filter((point, index) => index === 0 || point[0] !== mapped[index - 1][0] || point[1] !== mapped[index - 1][1]);
            return kept;
        }
        return mapped;
    }
    function compactGeoJson(data) {
        return {
            ...data,
            features: (data.features || []).map(feature => ({
                ...feature,
                geometry: feature.geometry ? { ...feature.geometry, coordinates: compactCoordinates(feature.geometry.coordinates) } : feature.geometry
            }))
        };
    }

    // ---------------------------------------------------------------- 테스트용 내보내기
    const api = {
        LEVELS, PREFECTURES, resolvePrefecture, levelFromText, levelFromScale, parseLevel,
        collectEntries, matchDetail, computePrefectureMax, computeAreaMax, buildAreaLocator, pointInGeometry, featurePrefectureIndex, buildLocator, compactGeoJson
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_JMA_INTENSITY = api;

    // ================================================================ 브라우저 전용 (지도/화면)
    // constants.js의 `let map`은 window 속성이 아니라 전역 변수라서 이름으로 직접 읽는다.
    const getMapInstance = () => (typeof map !== 'undefined' ? map : null);

    // 표시 단위는 설정창(KSH_INTENSITY_DISPLAY)에서 일본·대만 공통으로 고른다.
    const display = window.KSH_INTENSITY_DISPLAY || null;
    let mode = display ? display.get() : 'points';

    let layer = null;
    let control = null;
    let controlElement = null;
    let activeToken = 0;
    let currentEq = null;
    let currentDetail = null;
    let currentError = null;
    let detailCache = null;
    let detailPromise = null;
    let geoPromise = null;
    let areaPromise = null;
    let fittedToken = 0;

    async function fetchJsonWithTimeout(url, timeoutMs) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return await response.json();
        } finally {
            clearTimeout(timer);
        }
    }

    // Worker 중계(/api/jp/quake)를 먼저 쓰고, 안 되면 KR_EQK에 직접 요청한다.
    // 직접 요청은 KR_EQK가 이 사이트의 출처를 CORS로 허용해야 읽힌다.
    function loadDetailItems() {
        if (detailCache && Date.now() - detailCache.at < DETAIL_TTL_MS) return Promise.resolve(detailCache.items);
        if (!detailPromise) {
            detailPromise = (async () => {
                const base = String(window.KSH_API_BASE_URL || '').replace(/\/$/, '');
                const urls = [...(base ? [`${base}/api/jp/quake`] : []), KR_EQK_URL, 'proxy'];
                let lastError = null;
                for (const url of urls) {
                    try {
                        // 직접 요청이 CORS로 막히면 공개 프록시 경로(api.js)로 받는다.
                        const data = url === 'proxy'
                            ? JSON.parse(await window.KSH_fetchTextAny(KR_EQK_URL, { accept: 'application/json,*/*', timeoutMs: 15000, deadlineMs: 20000 }))
                            : await fetchJsonWithTimeout(url, 12000);
                        if (Array.isArray(data?.items)) {
                            detailCache = { at: Date.now(), items: data.items };
                            return data.items;
                        }
                        lastError = new Error('응답에 items 배열이 없습니다.');
                    } catch (error) {
                        lastError = error;
                    }
                }
                throw lastError || new Error('수신 실패');
            })().finally(() => { detailPromise = null; });
        }
        return detailPromise;
    }

    // KR_EQK에 이 지진이 없거나 관측점이 비어 있으면 P2P지진정보 이력에서 같은 지진을 찾아 대신 쓴다.
    // P2P의 points에는 좌표가 없어 이름 기준으로만 도도부현/세분구역에 묶인다.
    const P2P_QUAKE_URL = 'https://api.p2pquake.net/v2/history?codes=551&limit=100';
    let p2pCache = null;

    function adaptP2pItem(item) {
        const issue = item?.earthquake;
        if (!issue || !Array.isArray(item.points)) return null;
        const jst = String(issue.time || '').replace(/\//g, '-').replace(' ', 'T');
        const hypo = issue.hypocenter || {};
        const time = /^\d{4}-\d\d-\d\dT/.test(jst) ? `${jst}+09:00` : null;
        if (!time) return null;
        return {
            occurredAt: time,
            latitude: hasCoordinate(hypo.latitude, hypo.longitude) && hypo.latitude !== -200 ? hypo.latitude : null,
            longitude: hasCoordinate(hypo.latitude, hypo.longitude) && hypo.longitude !== -200 ? hypo.longitude : null,
            points: item.points
        };
    }

    async function loadP2pItems() {
        if (p2pCache && Date.now() - p2pCache.at < DETAIL_TTL_MS) return p2pCache.items;
        const data = await fetchJsonWithTimeout(P2P_QUAKE_URL, 12000);
        const items = (Array.isArray(data) ? data : []).map(adaptP2pItem).filter(Boolean);
        p2pCache = { at: Date.now(), items };
        return items;
    }

    // 최근 60건 밖의 지진(여진이 많이 쌓인 큰 지진 등)은 더 긴 목록을 한 번 더 받아 찾는다. 서버가 거절하면 다음 크기로 넘어간다.
    const deepCache = new Map();
    async function loadDeepItems(limit) {
        const hit = deepCache.get(limit);
        if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.items;
        const url = KR_EQK_URL.replace(/limit=\d+/, `limit=${limit}`);
        let data;
        try {
            data = await fetchJsonWithTimeout(url, 20000);
        } catch (error) {
            data = JSON.parse(await window.KSH_fetchTextAny(url, { accept: 'application/json,*/*', timeoutMs: 20000, deadlineMs: 25000 }));
        }
        const items = Array.isArray(data?.items) ? data.items : [];
        deepCache.set(limit, { at: Date.now(), items });
        return items;
    }

    async function loadDetailFor(eq) {
        let detail = null;
        let error = null;
        try {
            detail = matchDetail(eq, await loadDetailItems());
        } catch (caught) {
            error = caught;
        }
        if (!detail && !error) {
            for (const limit of [200, 100]) {
                try {
                    detail = matchDetail(eq, await loadDeepItems(limit));
                    if (detail) break;
                } catch (caught) { /* 다음 크기로 */ }
            }
        }
        if (detail && collectEntries(detail, eq).length) return { detail, error: null };
        try {
            const fallback = matchDetail(eq, await loadP2pItems());
            if (fallback && collectEntries(fallback, eq).length) return { detail: fallback, error: null };
        } catch (caught) {
            error = error || caught;
        }
        return { detail, error };
    }

    function loadPrefectureGeo() {
        if (!geoPromise) {
            geoPromise = (async () => {
                let lastError = null;
                for (const url of PREFECTURE_GEOJSON_URLS) {
                    try {
                        const data = await fetchJsonWithTimeout(url, 20000);
                        const features = Array.isArray(data?.features) ? data.features : [];
                        const resolved = features.filter(feature => featurePrefectureIndex(feature) !== null).length;
                        if (resolved < 40) throw new Error('도도부현 경계 형식이 예상과 다릅니다.');
                        const compact = compactGeoJson(data);
                        return { data: compact, locate: buildLocator(compact) };
                    } catch (error) {
                        lastError = error;
                    }
                }
                throw lastError || new Error('경계 데이터 수신 실패');
            })();
            geoPromise.catch(() => { geoPromise = null; });
        }
        return geoPromise;
    }

    function loadAreaData() {
        if (!areaPromise) {
            areaPromise = (async () => {
                const data = await fetchJsonWithTimeout(AREA_DATA_URL, 20000);
                if (!Array.isArray(data?.areas?.features) || !data.stations) throw new Error('세분구역 데이터 형식 오류');
                return { areas: data.areas, stations: data.stations, locate: buildAreaLocator(data.areas) };
            })();
            areaPromise.catch(() => { areaPromise = null; });
        }
        return areaPromise;
    }

    // ---------------------------------------------------------------- 그리기
    // 줌아웃하면 마커도 함께 작아져 지도를 가리지 않는다.
    const markerSize = zoom => (zoom <= 3 ? 9 : zoom === 4 ? 11 : zoom === 5 ? 14 : zoom === 6 ? 18 : zoom === 7 ? 23 : 28);
    function applyMarkerSize() {
        if (!getMapInstance()) return;
        const size = markerSize(Math.floor(getMapInstance().getZoom() + 0.01));
        getMapInstance().getContainer().style.setProperty('--jma-size', `${size}px`);
        getMapInstance().getContainer().style.setProperty('--jma-font', `${Math.max(6, Math.round(size * 0.46))}px`);
    }

    function circleIcon(level) {
        return L.divIcon({
            className: 'jma-intensity-icon',
            html: `<div class="jma-circle" style="background:${level.color};color:${level.text}">${escapeText(level.label)}</div>`,
            iconSize: [0, 0]
        });
    }

    function clearLayer() {
        if (layer && getMapInstance()) getMapInstance().removeLayer(layer);
        layer = null;
    }

    // 위젯에는 범례만 남겼으므로 진행 상황은 콘솔에만 남긴다.
    function setStatus(text, isError = false) {
        (isError ? console.warn : console.debug)('JMA 진도:', text);
    }

    function setVisible(visible) {
        if (display) display.setLegendVisible('jma', visible);
    }

    // ---------------------------------------------------------------- 자동 줌
    // 표시한 최대진도(관측점·지역)와 진앙이 한 화면에 들어오도록 지도를 맞춘다.
    // 지진을 고를 때 한 번만 맞추고, 같은 지진에서 표시 방식만 바꿀 때는 사용자의 줌을 건드리지 않는다.
    const FIT_MAX_ZOOM = 10;
    const FIT_MIN_ZOOM = 4;

    function fitToPoints(points) {
        const instance = getMapInstance();
        if (!instance || !window.L || fittedToken === activeToken) return;
        if (window.KSH_AUTOZOOM && !window.KSH_AUTOZOOM.enabled) return; // 다른 지진을 골랐거나 직접 줌했으면 건드리지 않는다
        const valid = [];
        points.forEach(point => {
            if (!point) return;
            const lat = Number(point[0]);
            const lng = Number(point[1]);
            if (Number.isFinite(lat) && Number.isFinite(lng)) valid.push([lat, lng]);
        });
        if (!valid.length) return;
        if (currentEq && Number.isFinite(Number(currentEq.lat)) && Number.isFinite(Number(currentEq.lng))) {
            valid.push([Number(currentEq.lat), Number(currentEq.lng)]);
        }
        fittedToken = activeToken;
        const size = instance.getSize();
        const left = Math.min(220, Math.round(size.x * 0.28));
        const edge = Math.min(70, Math.round(Math.min(size.x, size.y) * 0.12));
        instance.flyToBounds(L.latLngBounds(valid), {
            paddingTopLeft: [left, edge],
            paddingBottomRight: [edge, edge],
            maxZoom: FIT_MAX_ZOOM,
            duration: 0.9
        });
        // 너무 좁게 잡혀 일본 전체가 안 보이는 일을 막는다.
        instance.once('moveend', () => { if (instance.getZoom() < FIT_MIN_ZOOM) instance.setZoom(FIT_MIN_ZOOM); });
    }

    function representativeCoords(prefectureMax) {
        const points = [];
        prefectureMax.forEach((level, index) => {
            const coords = typeof prefCoords !== 'undefined' ? prefCoords[PREFECTURES[index][0]] : null;
            if (coords) points.push(coords);
        });
        return points;
    }

    function drawPrefectureCircles(prefectureMax) {
        // 좌표가 없을 때의 대체 표시: 도도부현 대표 위치(도청 소재지 부근)에 최대진도를 찍는다.
        let count = 0;
        prefectureMax.forEach((level, index) => {
            const coords = typeof prefCoords !== 'undefined' ? prefCoords[PREFECTURES[index][0]] : null;
            if (!coords) return;
            L.marker(coords, { icon: circleIcon(level), zIndexOffset: level.rank * 100, keyboard: false })
                .bindTooltip(`${escapeText(PREFECTURES[index][1])} · 진도 ${escapeText(level.korean)}`).addTo(layer);
            count += 1;
        });
        return count;
    }

    async function drawPoints(eq, detail, token) {
        const entries = collectEntries(detail, eq);
        const placed = entries.filter(entry => entry.lat !== null);
        if (placed.length) {
            placed.sort((left, right) => left.level.rank - right.level.rank);
            placed.forEach(entry => {
                L.marker([entry.lat, entry.lng], { icon: circleIcon(entry.level), zIndexOffset: entry.level.rank * 100, keyboard: false })
                    .bindTooltip(`${escapeText(entry.name)} · 진도 ${escapeText(entry.level.korean)}`).addTo(layer);
            });
            const top = placed[placed.length - 1].level;
            setStatus(`관측점 ${placed.length}곳 · 최대 진도 ${top.korean}`);
            fitToPoints(placed.map(entry => [entry.lat, entry.lng]));
            return;
        }
        // 좌표가 없으면(P2P 대체 수신) 관측점이 속한 세분구역 중심에 구역별 최대진도를 표시한다.
        if (entries.length) {
            let data = null;
            try { data = await loadAreaData(); } catch (error) { /* 도도부현으로 대체 */ }
            if (token !== undefined && (token !== activeToken || mode !== 'points')) return;
            if (data) {
                const { result } = computeAreaMax(entries, data.stations, null);
                const centers = [];
                data.areas.features.forEach(feature => {
                    const level = result.get(feature.properties.name);
                    if (!level) return;
                    const center = L.geoJSON(feature).getBounds().getCenter();
                    centers.push({ name: feature.properties.name, level, lat: center.lat, lng: center.lng });
                });
                if (centers.length) {
                    centers.sort((left, right) => left.level.rank - right.level.rank);
                    centers.forEach(item => {
                        L.marker([item.lat, item.lng], { icon: circleIcon(item.level), zIndexOffset: item.level.rank * 100, keyboard: false })
                            .bindTooltip(`${escapeText(item.name)} · 최대진도 ${escapeText(item.level.korean)}`).addTo(layer);
                    });
                    setStatus(`관측점 좌표가 없어 세분구역 ${centers.length}곳의 최대진도를 구역 중심에 표시합니다.`);
                    fitToPoints(centers.map(item => [item.lat, item.lng]));
                    return;
                }
            }
        }
        const prefectureMax = computePrefectureMax(entries, detail, null);
        if (prefectureMax.size && drawPrefectureCircles(prefectureMax)) {
            setStatus('관측점 좌표가 없어 도도부현 대표 위치에 최대진도를 표시합니다.');
            fitToPoints(representativeCoords(prefectureMax));
        } else if (currentError) {
            setStatus('관측점 정보를 불러오지 못했습니다.', true);
        } else {
            setStatus('이 지진의 관측점 정보를 찾지 못했습니다. (최근 60건 밖이거나 아직 발표 전)');
        }
    }

    async function drawAreas(eq, detail, token) {
        const entries = collectEntries(detail, eq);
        setStatus('세분구역 경계를 불러오는 중…');
        let data = null;
        try { data = await loadAreaData(); } catch (error) { console.warn('세분구역 데이터 수신 실패:', error); }
        if (token !== activeToken || mode !== 'area') return;
        if (!data) {
            const prefectureMax = computePrefectureMax(entries, detail, null);
            if (prefectureMax.size) { drawPrefectureCircles(prefectureMax); fitToPoints(representativeCoords(prefectureMax)); }
            setStatus('세분구역 데이터를 불러오지 못해 대표 위치에 최대진도를 표시합니다.', true);
            return;
        }
        const { result, unmatched } = computeAreaMax(entries, data.stations, data.locate);
        if (!result.size) {
            setStatus(currentError ? '진도 정보를 불러오지 못했습니다.' : '이 지진의 세분구역별 진도 정보를 찾지 못했습니다.', Boolean(currentError));
            return;
        }
        // 관측점 좌표가 있으면 그 위치로, 없으면 색칠된 구역의 경계 상자로 화면을 맞춘다.
        const fitPoints = entries.filter(entry => entry.lat !== null && entry.level).map(entry => [entry.lat, entry.lng]);
        if (!fitPoints.length) {
            data.areas.features.forEach(feature => {
                if (!result.has(feature.properties.name)) return;
                const box = L.geoJSON(feature).getBounds();
                fitPoints.push([box.getSouth(), box.getWest()], [box.getNorth(), box.getEast()]);
            });
        }
        fitToPoints(fitPoints);
        L.geoJSON(data.areas, {
            pane: ensureMaskPane(),
            interactive: true,
            style: feature => {
                const level = result.get(feature.properties.name);
                return level
                    ? { fillColor: level.color, fillOpacity: 0.7, color: '#0b1220', weight: 1 }
                    : { fillOpacity: 0, color: '#3a4c5a', weight: 0.5 };
            },
            onEachFeature: (feature, shape) => {
                const level = result.get(feature.properties.name);
                if (level) shape.bindTooltip(`${escapeText(feature.properties.name)} · 최대진도 ${escapeText(level.korean)}`, { sticky: true });
            }
        }).addTo(layer);
        if (window.KSH_REGION_BADGES) {
            KSH_REGION_BADGES.add(layer, data.areas.features.filter(feature => result.has(feature.properties.name))
                .map(feature => ({ geometry: feature.geometry, label: result.get(feature.properties.name).korean, color: result.get(feature.properties.name).color })), getMapInstance());
        }
        let top = null;
        result.forEach(level => { if (!top || level.rank > top.rank) top = level; });
        setStatus(`세분구역 ${result.size}곳 · 최대 진도 ${top.korean}` + (unmatched ? ` (관측점 ${unmatched}곳 제외)` : ''));
    }

    async function drawPrefectures(eq, detail, token) {
        const entries = collectEntries(detail, eq);
        setStatus('도도부현 경계를 불러오는 중…');
        let geo = null;
        try { geo = await loadPrefectureGeo(); } catch (error) { console.warn('도도부현 경계 수신 실패:', error); }
        if (token !== activeToken || mode !== 'prefecture') return;

        const prefectureMax = computePrefectureMax(entries, detail, geo?.locate || null);
        if (!geo) {
            if (prefectureMax.size) { drawPrefectureCircles(prefectureMax); fitToPoints(representativeCoords(prefectureMax)); }
            setStatus('도도부현 경계를 불러오지 못해 대표 위치에 최대진도를 표시합니다.', true);
            return;
        }
        if (!prefectureMax.size) {
            setStatus(currentError ? '진도 정보를 불러오지 못했습니다.' : '이 지진의 도도부현별 진도 정보를 찾지 못했습니다.', Boolean(currentError));
            return;
        }
        const prefectureFitPoints = entries.filter(entry => entry.lat !== null && entry.level).map(entry => [entry.lat, entry.lng]);
        fitToPoints(prefectureFitPoints.length ? prefectureFitPoints : representativeCoords(prefectureMax));
        L.geoJSON(geo.data, {
            pane: ensureMaskPane(),
            interactive: true,
            style: feature => {
                const level = prefectureMax.get(featurePrefectureIndex(feature));
                return level
                    ? { fillColor: level.color, fillOpacity: 0.66, color: '#0b1220', weight: 1.2 }
                    : { fillOpacity: 0, color: '#3a4c5a', weight: 0.6 };
            },
            onEachFeature: (feature, shape) => {
                const index = featurePrefectureIndex(feature);
                const level = prefectureMax.get(index);
                if (level) shape.bindTooltip(`${escapeText(PREFECTURES[index][1])} · 최대진도 ${escapeText(level.korean)}`, { sticky: true });
            }
        }).addTo(layer);
        if (window.KSH_REGION_BADGES) {
            KSH_REGION_BADGES.add(layer, geo.data.features.filter(feature => prefectureMax.has(featurePrefectureIndex(feature)))
                .map(feature => { const level = prefectureMax.get(featurePrefectureIndex(feature)); return { geometry: feature.geometry, label: level.korean, color: level.color }; }), getMapInstance());
        }
        let top = null;
        prefectureMax.forEach(level => { if (!top || level.rank > top.rank) top = level; });
        setStatus(`도도부현 ${prefectureMax.size}곳 · 최대 진도 ${top.korean}`);
    }

    // 도도부현 색칠은 지진계 마커(overlayPane, z-index 400)보다 아래에 그려야 지진계가 가려지지 않는다.
    function ensureMaskPane() {
        const instance = getMapInstance();
        if (!instance.getPane('jmaMask')) instance.createPane('jmaMask').style.zIndex = 350;
        return 'jmaMask';
    }

    function redraw() {
        if (!currentEq || !getMapInstance() || !window.L) return;
        clearLayer();
        layer = L.layerGroup().addTo(getMapInstance());
        applyMarkerSize();
        setVisible(true);
        if (mode === 'prefecture') drawPrefectures(currentEq, currentDetail, activeToken);
        else if (mode === 'area') drawAreas(currentEq, currentDetail, activeToken);
        else drawPoints(currentEq, currentDetail, activeToken);
    }

    function setMode(next) {
        if (next === mode) return;
        mode = next;
        redraw();
    }

    function ensureControl() {
        if (control || !getMapInstance() || !window.L) return;
        control = true;
        getMapInstance().on('zoomend', applyMarkerSize);
        if (display) display.subscribe(next => setMode(next));
    }

    // 쓰나미 예보구역 이름("青森県太平洋沿岸" 등)의 앞부분 도도부현을 한국어로 바꾼다. 못 찾으면 null.
    api.prefectureKorean = function prefectureKorean(name) {
        const text = String(name ?? '').normalize('NFKC');
        const hit = PREFECTURES.map(([kanji, korean]) => [kanji, korean]).sort((a, b) => b[0].length - a[0].length)
            .find(([kanji]) => text.startsWith(kanji));
        if (hit) return { korean: hit[1], consumed: hit[0].length };
        const bare = PREFECTURES.map(([kanji, korean]) => [kanji.replace(/[都道府県]$/, ''), korean])
            .filter(([kanji]) => kanji.length >= 2).sort((a, b) => b[0].length - a[0].length)
            .find(([kanji]) => text.startsWith(kanji));
        return bare ? { korean: bare[1], consumed: bare[0].length } : null;
    };

    // 카드 상세의 "지역별 관측진도"용: 세분구역별 최대진도 목록(세분구역 자료가 없으면 도도부현별).
    // 반환: { items: [{ name, level }], error }
    api.loadAreaSummary = async function loadAreaSummary(eq) {
        const { detail, error } = await loadDetailFor(eq);
        const entries = collectEntries(detail, eq);
        if (!entries.length) return { items: [], error };
        let areaData = null;
        try { areaData = await loadAreaData(); } catch (caught) { /* 도도부현으로 대체 */ }
        if (areaData) {
            const { result } = computeAreaMax(entries, areaData.stations, areaData.locate);
            if (result.size) return { items: [...result].map(([name, level]) => ({ name, level })), error };
        }
        let geo = null;
        try { geo = await loadPrefectureGeo(); } catch (caught) { /* 이름으로만 판정 */ }
        const prefectureMax = computePrefectureMax(entries, detail, geo ? geo.locate : null);
        return { items: [...prefectureMax].map(([index, level]) => ({ name: PREFECTURES[index][1], level })), error };
    };

    // map.js의 drawActiveData에서 지진을 선택할 때마다 호출한다.
    window.showJmaIntensity = async function showJmaIntensity(eq) {
        const token = ++activeToken;
        clearLayer();
        currentEq = null;
        currentDetail = null;
        currentError = null;
        ensureControl();
        const isJma = Array.isArray(eq?.sources) && eq.sources.includes('JMA');
        setVisible(isJma);
        if (!isJma || !getMapInstance() || !window.L) return;

        currentEq = eq;
        layer = L.layerGroup().addTo(getMapInstance());
        setStatus('관측점 정보를 불러오는 중…');
        {
            const loaded = await loadDetailFor(eq);
            if (token !== activeToken) return;
            currentDetail = loaded.detail;
            currentError = loaded.error;
            if (loaded.error) console.warn('지진 상세 수신 실패:', loaded.error);
        }
        if (token !== activeToken) return;
        redraw();
    };
})();
