// 쓰나미 경보·주의보가 발표된 예보구의 해안선을 등급색으로 지도에 칠한다.
// 해안선 자료(기상청 津波予報区 GIS, 약 3.5MB)는 실제로 쓰나미 정보가 있을 때만 받는다.
(() => {
    'use strict';

    const PANE = 'tsunamiCoast';
    const BASES = [
        'https://cdn.jsdelivr.net/gh/Ichihai1415/JMA-GIS-GeoJSON@release/',
        'https://raw.githubusercontent.com/Ichihai1415/JMA-GIS-GeoJSON/release/'
    ];
    const FILES = ['AreaTsunami_GIS_20240520_1.geojson', 'AreaTsunami_GIS_20190125_1.geojson'];
    const COLORS = { MajorWarning: '#c01bd6', Warning: '#ff4422', Watch: '#fadc00', Unknown: '#4dabf7' };
    const RANK = { MajorWarning: 4, Warning: 3, Watch: 2, Unknown: 1 };

    // 순수 함수(테스트 대상): 예보구 이름 → 가장 높은 등급
    function gradeByArea(tsunami) {
        const result = new Map();
        for (const area of (tsunami && Array.isArray(tsunami.areas) ? tsunami.areas : [])) {
            if (!area || !area.name || !RANK[area.grade]) continue;
            if (!result.has(area.name) || RANK[area.grade] > RANK[result.get(area.name)]) result.set(area.name, area.grade);
        }
        return result;
    }

    // 순수 함수(테스트 대상): 해안선 자료에서 발표된 예보구의 선만 골라 등급을 붙인다.
    function pickCoasts(features, grades) {
        return (Array.isArray(features) ? features : [])
            .filter(feature => feature && feature.geometry && grades.has(feature.properties && feature.properties.name))
            .map(feature => ({ type: 'Feature', properties: { name: feature.properties.name, grade: grades.get(feature.properties.name) }, geometry: feature.geometry }));
    }

    const api = { gradeByArea, pickCoasts, COLORS };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_TSUNAMI_COAST = api;

    const getMapInstance = () => (typeof map !== 'undefined' ? map : null);
    let layer = null;
    let token = 0;
    let dataPromise = null;
    let drawnKey = '';

    function loadCoasts() {
        if (!dataPromise) {
            dataPromise = (async () => {
                let lastError = null;
                for (const file of FILES) {
                    for (const base of BASES) {
                        try {
                            const response = await fetch(base + file);
                            if (!response.ok) throw new Error(`HTTP ${response.status}`);
                            const data = await response.json();
                            if (!Array.isArray(data && data.features) || data.features.length < 50) throw new Error('해안선 형식이 예상과 다릅니다.');
                            return data.features;
                        } catch (error) { lastError = error; }
                    }
                }
                throw lastError || new Error('해안선 수신 실패');
            })();
            dataPromise.catch(() => { dataPromise = null; });
        }
        return dataPromise;
    }

    function clear() {
        token += 1;
        drawnKey = '';
        const instance = getMapInstance();
        if (layer && instance) instance.removeLayer(layer);
        layer = null;
    }

    // jma-alerts.js가 패널을 갱신할 때마다 호출한다. tsunami가 null이면 해안선을 지운다.
    async function update(tsunami) {
        const grades = gradeByArea(tsunami);
        if (!grades.size) { clear(); return; }
        const key = [...grades].map(([name, grade]) => `${name}:${grade}`).sort().join('|');
        if (key === drawnKey) return;
        const instance = getMapInstance();
        if (!instance || !window.L) return;
        const mine = ++token;
        let features;
        try { features = await loadCoasts(); } catch (error) { console.warn('쓰나미 해안선 수신 실패:', error); return; }
        if (mine !== token) return;
        const picked = pickCoasts(features, grades);
        if (layer) instance.removeLayer(layer);
        layer = null;
        if (!picked.length) return;
        if (!instance.getPane(PANE)) instance.createPane(PANE).style.zIndex = 380;
        const group = L.layerGroup();
        // 어두운 바탕선을 먼저 깔아 지도 위에서도 색이 또렷하게 보이게 한다.
        group.addLayer(L.geoJSON(picked, { pane: PANE, interactive: false, style: () => ({ color: '#05090c', weight: 8, opacity: 0.55, lineCap: 'round', lineJoin: 'round' }) }));
        group.addLayer(L.geoJSON(picked, {
            pane: PANE, interactive: false,
            style: feature => ({ color: COLORS[feature.properties.grade] || COLORS.Unknown, weight: 4.5, opacity: 0.95, lineCap: 'round', lineJoin: 'round' })
        }));
        layer = group.addTo(instance);
        drawnKey = key;
    }

    window.KSH_TSUNAMI_COAST.update = update;
    window.KSH_TSUNAMI_COAST.clear = clear;
})();
