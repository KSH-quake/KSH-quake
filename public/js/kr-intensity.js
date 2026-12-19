// 한국(KMA) 지진을 선택했을 때, 최대진도 Ⅱ 이상이면 진앙 인근 시·군·구를 진도색으로 칠한다.
// 기상청 목록은 전국 최대진도 하나만 알려 주고 지역별·관측점별 값은 주지 않는다.
// 그래서 "진앙을 품은(바다면 가장 가까운) 시·군·구 = 최대진도"로 표시하며, 툴팁에 그 기준을 밝힌다.
(() => {
    'use strict';

    const MIN_LEVEL = 2;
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
    function koreaLevelOf(eq) {
        const reports = Array.isArray(eq && eq.reports) && eq.reports.length ? eq.reports : [eq];
        const kma = reports.find(report => report && report.source === 'KMA');
        const level = Math.round(Number(kma && kma.rawIntensity));
        return kma && Number.isFinite(level) && level >= MIN_LEVEL ? { level, report: kma } : null;
    }

    const api = { pickRegion, containsPoint, koreaLevelOf, MIN_LEVEL };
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
        const found = koreaLevelOf(eq);
        const instance = getMapInstance();
        if (!found || !instance || !window.L || !window.KSH_INTENSITY_ESTIMATE) return;
        const described = window.KSH_INTENSITY_ESTIMATE.describeLevel('kma', found.level);
        const lat = Number(found.report.lat);
        const lng = Number(found.report.lng);
        if (!described || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
        let features = null;
        try { features = await loadBoundaries(); } catch (error) { console.warn('한국 시·군·구 경계 수신 실패:', error); return; }
        if (token !== activeToken) return;
        const region = pickRegion(features, lat, lng);
        if (!region) return;
        layer = L.geoJSON(region, {
            pane: ensureMaskPane(),
            interactive: true,
            style: { fillColor: described.color, fillOpacity: 0.7, color: '#0b1220', weight: 1 }
        }).bindTooltip(`${escapeText(region.properties && region.properties.name)} · 최대진도 ${escapeText(described.text)}<br><small>진앙 인근 기준(기상청은 지역별 진도를 발표하지 않음)</small>`, { sticky: true }).addTo(instance);
    };
})();
