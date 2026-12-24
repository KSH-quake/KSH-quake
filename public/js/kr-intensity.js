// 한국(KMA) 지진을 선택했을 때 시·군·구를 진도색으로 칠한다.
//  1) api.earthquake.kr/eqk 가 주는 기상청 시·군·구별 진도(sggIntensity)와 시·도별 진도(sidoIntensity)를 쓴다.
//     시·군·구 값이 없는 구역(행정구역이 바뀐 곳 등)은 시·도 값으로 채우고 툴팁에 그렇게 밝힌다.
//  2) 이 API를 못 받거나 해당 지진을 못 찾으면, 최대진도 Ⅱ 이상일 때만 진앙 인근 시·군·구 하나를 칠한다(예전 방식).
(() => {
    'use strict';

    const MIN_LEVEL = 2; // 칠하는 최소 진도(진도 Ⅰ은 칠하지 않음). 예전 방식(진앙 인근 한 곳)의 기준이기도 함
    const EQK_URL = 'https://api.earthquake.kr/eqk?limit=30';
    const EQK_TTL_MS = 30 * 1000;
    // 통계청 시·군·구 코드 앞 2자리 → 기상청 API의 시·도 코드(전남·광주는 '전남광주' 12로 합쳐짐).
    const SIDO_CODE = {
        '11': '11', '21': '26', '22': '27', '23': '28', '24': '12', '25': '30', '26': '31', '29': '36',
        '31': '41', '32': '51', '33': '43', '34': '44', '35': '52', '36': '12', '37': '47', '38': '48', '39': '50'
    };
    const MASK_PANE = 'jmaMask';
    const BOUNDARY_URLS = [
        'https://cdn.jsdelivr.net/gh/southkorea/southkorea-maps@master/kostat/2018/json/skorea-municipalities-2018-geo.json',
        'https://raw.githubusercontent.com/southkorea/southkorea-maps/master/kostat/2018/json/skorea-municipalities-2018-geo.json'
    ];

    // ---------------------------------------------------------------- 순수 함수(테스트 대상)
    function pointInRing(lng, lat, ring) {
        let inside = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [xi, yi] = ring[i];
            const [xj, yj] = ring[j];
            if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
        }
        return inside;
    }

    function polygonsOf(geometry) {
        if (!geometry) return [];
        if (geometry.type === 'Polygon') return [geometry.coordinates];
        if (geometry.type === 'MultiPolygon') return geometry.coordinates;
        return [];
    }

    function containsPoint(geometry, lng, lat) {
        return polygonsOf(geometry).some(polygon => pointInRing(lng, lat, polygon[0] || [])
            && !polygon.slice(1).some(hole => pointInRing(lng, lat, hole)));
    }

    // 꼭짓점까지의 최단 거리(도 단위). 바다 진앙에서 가장 가까운 해안 시·군을 고를 때만 쓴다.
    function vertexDistance(geometry, lng, lat) {
        let best = Infinity;
        polygonsOf(geometry).forEach(polygon => (polygon[0] || []).forEach(([x, y]) => {
            const distance = Math.hypot((x - lng) * Math.cos(lat * Math.PI / 180), y - lat);
            if (distance < best) best = distance;
        }));
        return best;
    }

    // 진앙을 품은 시·군·구, 없으면 maxDegrees 안에서 가장 가까운 곳. 없으면 null.
    function pickRegion(features, lat, lng, maxDegrees = 0.6) {
        if (!Array.isArray(features) || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
        const inside = features.find(feature => containsPoint(feature && feature.geometry, lng, lat));
        if (inside) return inside;
        let best = null;
        let bestDistance = maxDegrees;
        features.forEach(feature => {
            const distance = vertexDistance(feature && feature.geometry, lng, lat);
            if (distance < bestDistance) { best = feature; bestDistance = distance; }
        });
        return best;
    }

    // 선택한 지진에서 한국 최대진도(정수)를 읽는다. 기상청 발표가 없거나 MIN_LEVEL 미만이면 null.
    function koreaLevelOf(eq, minLevel = 1) {
        const reports = Array.isArray(eq && eq.reports) && eq.reports.length ? eq.reports : [eq];
        const kma = reports.find(report => report && report.source === 'KMA');
        const level = Math.round(Number(kma && kma.rawIntensity));
        return kma && Number.isFinite(level) && level >= minLevel ? { level, report: kma } : null;
    }

    const compact = value => String(value ?? '').replace(/\s+/g, '');

    // /eqk 목록에서 선택한 기상청 발표와 같은 지진을 찾는다(발생시각 ±2분, 진앙 0.5° 이내).
    function findEqkItem(items, report) {
        if (!Array.isArray(items) || !report) return null;
        const time = new Date(report.time).getTime();
        const lat = Number(report.lat);
        const lng = Number(report.lng);
        if (!Number.isFinite(time)) return null;
        let best = null;
        let bestGap = 120 * 1000 + 1;
        items.forEach(item => {
            if (!item || !Array.isArray(item.sggIntensity) && !Array.isArray(item.sidoIntensity)) return;
            const gap = Math.abs(new Date(item.occurredAt).getTime() - time);
            if (!(gap < bestGap)) return;
            if (Number.isFinite(lat) && Number.isFinite(lng) && Number.isFinite(item.latitude) && Number.isFinite(item.longitude)
                && (Math.abs(item.latitude - lat) > 0.5 || Math.abs(item.longitude - lng) > 0.5)) return;
            best = item; bestGap = gap;
        });
        return best;
    }

    // 경계 한 구역(feature)의 진도를 정한다. 반환: { scale, pga, how: 'sgg'|'sido' } 또는 null.
    function levelFor(item, feature) {
        const props = (feature && feature.properties) || {};
        const sido = SIDO_CODE[String(props.code || '').slice(0, 2)] || null;
        const name = compact(props.name);
        const sgg = (item && item.sggIntensity) || [];
        const pick = list => {
            if (!list.length) return null;
            const top = list.reduce((a, b) => (Number(b.scale) > Number(a.scale) ? b : a));
            return { scale: Number(top.scale), pga: Number.isFinite(Number(top.pga)) ? Number(top.pga) : null, how: 'sgg' };
        };
        const inSido = sido ? sgg.filter(entry => String(entry.sidoCode) === sido) : sgg;
        let found = pick(inSido.filter(entry => compact(entry.name) === name));
        // 구가 새로 생기거나 합쳐진 경우: "화성시" ↔ "화성시만세구" 처럼 한쪽이 다른 쪽으로 시작하면 묶어서 최대값을 쓴다.
        if (!found && name) found = pick(inSido.filter(entry => compact(entry.name).startsWith(name) || name.startsWith(compact(entry.name))));
        // 시·도가 바뀐 곳(대구 군위군 등): 응답 전체에서 이름이 하나뿐이면 그것을 쓴다.
        if (!found && name) {
            const same = sgg.filter(entry => compact(entry.name) === name);
            if (same.length === 1) found = pick(same);
        }
        if (found && Number.isFinite(found.scale)) return found;
        const sidoEntry = sido && ((item && item.sidoIntensity) || []).find(entry => String(entry.code) === sido);
        if (sidoEntry && Number.isFinite(Number(sidoEntry.scale))) {
            return { scale: Number(sidoEntry.scale), pga: Number.isFinite(Number(sidoEntry.pga)) ? Number(sidoEntry.pga) : null, how: 'sido' };
        }
        return null;
    }

    const api = { pickRegion, containsPoint, koreaLevelOf, findEqkItem, levelFor, MIN_LEVEL };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_KR_INTENSITY = api;

    // ================================================================ 브라우저 전용
    const getMapInstance = () => (typeof map !== 'undefined' ? map : null);
    const escapeText = typeof escapeHtml === 'function' ? escapeHtml : value => String(value ?? '').replace(/[&<>'"]/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[character]));

    let layer = null;
    let activeToken = 0;
    let boundaryPromise = null;
    let eqkCache = { at: 0, promise: null };

    function loadEqk() {
        const now = Date.now();
        if (eqkCache.promise && now - eqkCache.at < EQK_TTL_MS) return eqkCache.promise;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        const promise = fetch(EQK_URL, { signal: controller.signal, cache: 'no-store' })
            .then(response => { if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.json(); })
            .then(data => (Array.isArray(data && data.items) ? data.items : []))
            .finally(() => clearTimeout(timer));
        eqkCache = { at: now, promise };
        promise.catch(() => { if (eqkCache.promise === promise) eqkCache = { at: 0, promise: null }; });
        return promise;
    }

    function loadBoundaries() {
        if (!boundaryPromise) {
            boundaryPromise = (async () => {
                let lastError = null;
                for (const url of BOUNDARY_URLS) {
                    try {
                        const response = await fetch(url);
                        if (!response.ok) throw new Error(`HTTP ${response.status}`);
                        const data = await response.json();
                        if (!Array.isArray(data && data.features) || data.features.length < 100) throw new Error('경계 형식이 예상과 다릅니다.');
                        return data.features;
                    } catch (error) { lastError = error; }
                }
                throw lastError || new Error('경계 수신 실패');
            })();
            boundaryPromise.catch(() => { boundaryPromise = null; });
        }
        return boundaryPromise;
    }

    function clearLayer() {
        if (layer && getMapInstance()) getMapInstance().removeLayer(layer);
        layer = null;
    }

    function ensureMaskPane() {
        const instance = getMapInstance();
        if (!instance.getPane(MASK_PANE)) instance.createPane(MASK_PANE).style.zIndex = 350;
        return MASK_PANE;
    }

    // map.js의 drawActiveData에서 지진을 선택할 때마다 호출한다.
    window.showKoreaIntensity = async function showKoreaIntensity(eq) {
        const token = ++activeToken;
        clearLayer();
        const found = koreaLevelOf(eq, MIN_LEVEL);
        const instance = getMapInstance();
        if (!found || !instance || !window.L || !window.KSH_INTENSITY_ESTIMATE) return;
        const estimate = window.KSH_INTENSITY_ESTIMATE;
        let features = null;
        try { features = await loadBoundaries(); } catch (error) { console.warn('한국 시·군·구 경계 수신 실패:', error); return; }
        if (token !== activeToken) return;

        // 1) 기상청 시·군·구별 진도(api.earthquake.kr/eqk)
        let item = null;
        try { item = findEqkItem(await loadEqk(), found.report); } catch (error) { console.warn('기상청 지역별 진도 수신 실패:', error); }
        if (token !== activeToken) return;
        if (item) {
            const painted = [];
            features.forEach(feature => {
                const level = levelFor(item, feature);
                const info = level && estimate.describeLevel('kma', level.scale);
                if (info && level.scale >= MIN_LEVEL) painted.push({ ...feature, properties: { ...feature.properties, _level: level, _info: info } });
            });
            if (painted.length) {
                const shapes = L.geoJSON({ type: 'FeatureCollection', features: painted }, {
                    pane: ensureMaskPane(),
                    interactive: true,
                    style: feature => ({
                        fillColor: feature.properties._info.color,
                        fillOpacity: 0.7,
                        color: '#0b1220', weight: 0.6
                    }),
                    onEachFeature: (feature, polygon) => {
                        const { _level: level, _info: info, name } = feature.properties;
                        const basis = level.how === 'sgg' ? '기상청 시·군·구별 발표' : '시·군·구 값이 없어 시·도 값을 적용';
                        const pga = level.pga === null ? '' : ` · PGA ${level.pga}`;
                        polygon.bindTooltip(`${escapeText(name)} · 진도 ${escapeText(info.text)}${escapeText(pga)}<br><small>${escapeText(basis)}</small>`, { sticky: true });
                    }
                });
                layer = L.layerGroup([shapes]).addTo(instance);
                if (window.KSH_REGION_BADGES) {
                    KSH_REGION_BADGES.add(layer, painted.map(feature => ({ geometry: feature.geometry, label: feature.properties._info.text, color: feature.properties._info.color })), instance);
                }
                return;
            }
        }

        // 2) 예전 방식: 진앙 인근 시·군·구 하나(최대진도 Ⅱ 이상일 때만)
        if (found.level < MIN_LEVEL) return;
        const described = estimate.describeLevel('kma', found.level);
        const lat = Number(found.report.lat);
        const lng = Number(found.report.lng);
        if (!described || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
        const region = pickRegion(features, lat, lng);
        if (!region) return;
        layer = L.geoJSON(region, {
            pane: ensureMaskPane(),
            interactive: true,
            style: { fillColor: described.color, fillOpacity: 0.7, color: '#0b1220', weight: 1 }
        }).bindTooltip(`${escapeText(region.properties && region.properties.name)} · 최대진도 ${escapeText(described.text)}<br><small>진앙 인근 기준(지역별 진도를 받지 못해 최대진도만 표시)</small>`, { sticky: true }).addTo(instance);
    };
})();
