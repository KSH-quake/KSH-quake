// 판 경계(PB2002, Bird 2003)를 지도에 선으로 표시한다. 설정창 체크박스로 켜고 끄며 선택은 기억한다.
(() => {
    'use strict';

    const STORAGE_KEY = 'ksh-plate-boundaries';
    const PANE = 'plateBoundaries';
    const URLS = [
        'https://cdn.jsdelivr.net/gh/fraxen/tectonicplates@master/GeoJSON/PB2002_boundaries.json',
        'https://raw.githubusercontent.com/fraxen/tectonicplates/master/GeoJSON/PB2002_boundaries.json'
    ];

    // 순수 함수(테스트 대상): 선(LineString) 지형만 남긴다.
    function usableFeatures(data) {
        const features = Array.isArray(data && data.features) ? data.features : [];
        return features.filter(feature => feature && feature.geometry
            && (feature.geometry.type === 'LineString' || feature.geometry.type === 'MultiLineString'));
    }

    const api = { usableFeatures };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_PLATE_BOUNDARIES = api;

    const getMapInstance = () => (typeof map !== 'undefined' ? map : null);
    let layer = null;
    let dataPromise = null;
    let token = 0;

    function readPreference() {
        try { return localStorage.getItem(STORAGE_KEY) === '1'; } catch (error) { return false; }
    }
    function savePreference(on) {
        try { localStorage.setItem(STORAGE_KEY, on ? '1' : '0'); } catch (error) { /* 저장 불가 */ }
    }

    function load() {
        if (!dataPromise) {
            dataPromise = (async () => {
                let lastError = null;
                for (const url of URLS) {
                    try {
                        const response = await fetch(url);
                        if (!response.ok) throw new Error(`HTTP ${response.status}`);
                        const features = usableFeatures(await response.json());
                        if (features.length < 50) throw new Error('판 경계 형식이 예상과 다릅니다.');
                        return features;
                    } catch (error) { lastError = error; }
                }
                throw lastError || new Error('판 경계 수신 실패');
            })();
            dataPromise.catch(() => { dataPromise = null; });
        }
        return dataPromise;
    }

    function remove() {
        token += 1;
        const instance = getMapInstance();
        if (layer && instance) instance.removeLayer(layer);
        layer = null;
    }

    async function show(control) {
        const instance = getMapInstance();
        if (!instance || !window.L) return false;
        const mine = ++token;
        let features;
        try { features = await load(); } catch (error) {
            console.warn('판 경계 수신 실패:', error);
            if (control) control.title = '판 경계를 불러오지 못했습니다.';
            return false;
        }
        if (mine !== token) return true;
        if (!instance.getPane(PANE)) instance.createPane(PANE).style.zIndex = 340;
        if (layer) instance.removeLayer(layer);
        // 지도를 좌우로 넘겨도 이어지도록 경도 -360, 0, +360 에 하나씩 그린다.
        layer = L.layerGroup([-360, 0, 360].map(offset => L.geoJSON(features, {
            pane: PANE,
            interactive: false,
            coordsToLatLng: coords => L.latLng(coords[1], coords[0] + offset),
            style: { color: '#ff9f43', weight: 1.4, opacity: 0.75, dashArray: '5 4' }
        }))).addTo(instance);
        return true;
    }

    function init() {
        const checkbox = document.getElementById('plate-toggle');
        if (!checkbox) return;
        checkbox.checked = readPreference();
        checkbox.addEventListener('change', async () => {
            savePreference(checkbox.checked);
            if (!checkbox.checked) { remove(); return; }
            if (!(await show(checkbox))) { checkbox.checked = false; savePreference(false); }
        });
        // 지도는 main.js에서 만들어지므로 잠시 뒤에 저장된 선택을 적용한다.
        if (checkbox.checked) setTimeout(async () => { if (!(await show(checkbox))) checkbox.checked = false; }, 800);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
