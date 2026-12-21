// "국경만" 지도: 타일 이미지 없이 국가 경계선만 그려 가볍게 쓰는 배경.
// 먼저 해상도가 낮은 110m 경계를 바로 그리고, 받아지면 더 자세한 50m 경계로 바꾼다.
(() => {
    'use strict';

    const STORAGE_KEY = 'ksh-basemap-mode';
    const PANE = 'bordersBase';
    const SOURCES = [
        { url: 'https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@master/geojson/ne_110m_admin_0_countries.geojson', minFeatures: 150 },
        { url: 'https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@master/geojson/ne_50m_admin_0_countries.geojson', minFeatures: 200 }
    ];

    // 순수 함수(테스트 대상): 면(Polygon) 지형만 남기고 속성은 버려 메모리를 줄인다.
    function slimFeatures(data) {
        const features = Array.isArray(data && data.features) ? data.features : [];
        return features
            .filter(feature => feature && feature.geometry && (feature.geometry.type === 'Polygon' || feature.geometry.type === 'MultiPolygon'))
            .map(feature => ({ type: 'Feature', properties: {}, geometry: feature.geometry }));
    }

    function normalizeMode(value) { return value === 'borders' ? 'borders' : 'tiles'; }

    const api = { slimFeatures, normalizeMode };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;

    function readMode() {
        try { return normalizeMode(localStorage.getItem(STORAGE_KEY)); } catch (error) { return 'tiles'; }
    }
    function saveMode(mode) {
        try { localStorage.setItem(STORAGE_KEY, mode); } catch (error) { /* 저장 불가 */ }
    }

    let group = null;
    let token = 0;
    const cache = {};

    async function fetchSource(source) {
        if (!cache[source.url]) {
            cache[source.url] = (async () => {
                const response = await fetch(source.url);
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const features = slimFeatures(await response.json());
                if (features.length < source.minFeatures) throw new Error('국경 자료 형식이 예상과 다릅니다.');
                return features;
            })();
            cache[source.url].catch(() => { delete cache[source.url]; });
        }
        return cache[source.url];
    }

    function draw(instance, features) {
        if (!instance.getPane(PANE)) instance.createPane(PANE).style.zIndex = 150;
        const next = L.layerGroup([-360, 0, 360].map(offset => L.geoJSON(features, {
            pane: PANE,
            interactive: false,
            coordsToLatLng: coords => L.latLng(coords[1], coords[0] + offset),
            style: { fillColor: '#16212b', fillOpacity: 1, color: '#5d7385', weight: 0.9, opacity: 0.9 }
        }))).addTo(instance);
        if (group) instance.removeLayer(group);
        group = next;
    }

    async function show(instance) {
        const mine = ++token;
        instance.getContainer().style.background = '#0a1016';
        for (const source of SOURCES) {
            try {
                const features = await fetchSource(source);
                if (mine !== token) return;
                draw(instance, features);
            } catch (error) {
                console.warn('국경 지도 수신 실패:', error);
                if (!group) return false;
            }
        }
        return true;
    }

    function hide(instance) {
        token += 1;
        if (group && instance) instance.removeLayer(group);
        group = null;
        if (instance) instance.getContainer().style.background = '';
    }

    window.KSH_BORDERS_MAP = { mode: readMode, show, hide, saveMode, normalizeMode };

    function init() {
        const radios = document.querySelectorAll('input[name="basemap-mode"]');
        if (!radios.length) return;
        const mode = readMode();
        radios.forEach(radio => {
            radio.checked = radio.value === mode;
            radio.addEventListener('change', () => {
                if (!radio.checked) return;
                saveMode(radio.value);
                if (typeof setBaseMapMode === 'function') setBaseMapMode(radio.value);
            });
        });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
