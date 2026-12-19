// 판 경계(PB2002, Bird 2003)를 지도에 선으로 표시한다. HUD 버튼으로 켜고 끄며 선택은 기억한다.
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

    async function show(button) {
        const instance = getMapInstance();
        if (!instance || !window.L) return false;
        const mine = ++token;
        let features;
        try { features = await load(); } catch (error) {
            console.warn('판 경계 수신 실패:', error);
            if (button) button.title = '판 경계를 불러오지 못했습니다.';
            return false;
        }
        if (mine !== token) return true;
        if (!instance.getPane(PANE)) instance.createPane(PANE).style.zIndex = 340;
        if (layer) instance.removeLayer(layer);
        layer = L.geoJSON(features, {
            pane: PANE,
            interactive: false,
            style: { color: '#ff9f43', weight: 1.4, opacity: 0.75, dashArray: '5 4' }
        }).addTo(instance);
        return true;
    }

    function init() {
        const anchor = document.getElementById('settings-btn');
        if (!anchor) return;
        const button = document.createElement('button');
        button.id = 'plate-toggle';
        button.type = 'button';
        button.className = 'hud-btn';
        anchor.parentNode.insertBefore(button, anchor);

        let on = readPreference();
        const paint = () => {
            button.textContent = on ? '🌐 판 경계 켜짐' : '🌐 판 경계 꺼짐';
            button.setAttribute('aria-pressed', String(on));
            button.style.color = on ? '#ff9f43' : '';
            button.style.borderColor = on ? '#ff9f43' : '';
        };
        paint();
        button.addEventListener('click', async () => {
            on = !on;
            savePreference(on);
            paint();
            if (!on) { remove(); return; }
            if (!(await show(button))) { on = false; savePreference(false); paint(); }
        });
        // 지도는 main.js에서 만들어지므로 잠시 뒤에 저장된 선택을 적용한다.
        if (on) setTimeout(async () => { if (!(await show(button))) { on = false; paint(); } }, 800);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
