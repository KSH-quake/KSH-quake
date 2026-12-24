// 한국(시·군·구), 일본(도도부현), 대만(縣市)의 지역 경계를 평소에도 가는 선으로 보여 준다.
// 진도를 칠할 때 쓰는 경계와 같은 데이터를 쓴다. 설정창 체크박스로 켜고 끄며 기본은 켜짐이다.
(() => {
    'use strict';

    const STORAGE_KEY = 'ksh-region-borders';
    const PANE = 'regionBorders';
    const SETS = [
        {
            name: '한국', minFeatures: 100,
            urls: [
                'https://cdn.jsdelivr.net/gh/southkorea/southkorea-maps@master/kostat/2018/json/skorea-municipalities-2018-geo.json',
                'https://raw.githubusercontent.com/southkorea/southkorea-maps/master/kostat/2018/json/skorea-municipalities-2018-geo.json'
            ]
        },
        {
            name: '일본', minFeatures: 40,
            urls: [
                'https://cdn.jsdelivr.net/npm/japan-choropleth@0.1.0/data/geojson/prefectures.geojson',
                'https://cdn.jsdelivr.net/gh/dataofjapan/land@master/japan.geojson',
                'https://raw.githubusercontent.com/dataofjapan/land/master/japan.geojson'
            ]
        },
        { name: '대만', minFeatures: 15, urls: ['public/data/tw-counties.json'] }
    ];

    // 순수 함수(테스트 대상): 면(Polygon) 지형만 남기고 속성은 버려 메모리를 줄인다.
    function outlineFeatures(data) {
        const features = Array.isArray(data && data.features) ? data.features : [];
        return features
            .filter(feature => feature && feature.geometry && (feature.geometry.type === 'Polygon' || feature.geometry.type === 'MultiPolygon'))
            .map(feature => ({ type: 'Feature', properties: {}, geometry: feature.geometry }));
    }

    const api = { outlineFeatures, SETS };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_REGION_BORDERS = api;

    const getMapInstance = () => (typeof map !== 'undefined' ? map : null);
    const cache = new Map();
    let group = null;
    let token = 0;

    // 저장된 값이 없으면 켜짐이다.
    function readPreference() { try { return localStorage.getItem(STORAGE_KEY) !== '0'; } catch (error) { return true; } }
    function savePreference(on) { try { localStorage.setItem(STORAGE_KEY, on ? '1' : '0'); } catch (error) { /* 저장 불가 */ } }

    function loadSet(set) {
        if (!cache.has(set.name)) {
            const promise = (async () => {
                let lastError = null;
                for (const url of set.urls) {
                    try {
                        const response = await fetch(url);
                        if (!response.ok) throw new Error(`HTTP ${response.status}`);
                        const features = outlineFeatures(await response.json());
                        if (features.length < set.minFeatures) throw new Error(`${set.name} 경계 형식이 예상과 다릅니다.`);
                        return features;
                    } catch (error) { lastError = error; }
                }
                throw lastError || new Error(`${set.name} 경계 수신 실패`);
            })();
            promise.catch(() => cache.delete(set.name));
            cache.set(set.name, promise);
        }
        return cache.get(set.name);
    }

    function remove() {
        token += 1;
        const instance = getMapInstance();
        if (group && instance) instance.removeLayer(group);
        group = null;
    }

    // 한 나라가 실패해도 나머지는 그린다. 하나라도 그렸으면 true.
    async function show() {
        const instance = getMapInstance();
        if (!instance || !window.L) return false;
        const mine = ++token;
        const results = await Promise.allSettled(SETS.map(loadSet));
        if (mine !== token) return true;
        const layers = [];
        if (!instance.getPane(PANE)) instance.createPane(PANE).style.zIndex = 330;
        const renderer = L.canvas({ pane: PANE, padding: 0.5 });
        results.forEach((result, index) => {
            if (result.status !== 'fulfilled') { console.warn(`${SETS[index].name} 지역 경계 수신 실패:`, result.reason); return; }
            layers.push(L.geoJSON(result.value, {
                pane: PANE, renderer, interactive: false,
                style: { fill: false, color: '#9fb3c8', weight: 0.7, opacity: 0.55 }
            }));
        });
        if (!layers.length) return false;
        if (group) instance.removeLayer(group);
        group = L.layerGroup(layers).addTo(instance);
        return true;
    }

    function init() {
        const checkbox = document.getElementById('region-borders-toggle');
        if (!checkbox) return;
        checkbox.checked = readPreference();
        checkbox.addEventListener('change', async () => {
            savePreference(checkbox.checked);
            if (!checkbox.checked) { remove(); return; }
            if (!(await show())) { checkbox.checked = false; savePreference(false); }
        });
        // 지도는 main.js에서 만들어지므로 잠시 뒤에 저장된 선택을 적용한다.
        if (checkbox.checked) setTimeout(() => { show(); }, 800);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
