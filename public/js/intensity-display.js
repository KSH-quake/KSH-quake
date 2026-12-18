// 일본·대만 진도 표시의 공통 설정과 범례.
//  - 표시 단위(관측점 / 시·현 / 세분구역)는 설정창에서 고르며 일본·대만이 같은 값을 쓴다.
//    (대만에는 세분구역 자료가 없어 시·현으로 보여 준다.)
//  - 범례는 지도 오른쪽 아래에 하나만 두고, 일본이나 대만 지진을 선택했을 때만 보인다.
(() => {
    'use strict';

    const STORAGE_KEY = 'ksh-intensity-display';
    const VALID = ['points', 'prefecture', 'area'];
    const LEGEND = [
        ['1', '#55a7ff', '#06111f'], ['2', '#62d66b', '#06140a'], ['3', '#d9dc45', '#171a00'],
        ['4', '#ffb347', '#1f1200'], ['5-', '#ff7a45', '#1f0a00'], ['5+', '#f0344f', '#ffffff'],
        ['6-', '#d81b60', '#ffffff'], ['6+', '#a3166f', '#ffffff'], ['7', '#7b2cbf', '#ffffff']
    ];

    const readStorage = key => { try { return localStorage.getItem(key); } catch (error) { return null; } };

    // 이전 버전에서 따로 저장하던 값(일본: points/area/prefecture, 대만: points/county)을 한 번 이어받는다.
    let value = (() => {
        const saved = readStorage(STORAGE_KEY);
        if (VALID.includes(saved)) return saved;
        const jma = readStorage('ksh-jma-intensity-mode');
        if (jma === 'area' || jma === 'prefecture') return jma;
        return readStorage('ksh-tw-intensity-mode') === 'county' ? 'prefecture' : 'points';
    })();

    const listeners = new Set();
    const visibleBy = new Set();
    let legendElement = null;
    let legendControl = null;

    function renderLegend() {
        if (!legendElement) return;
        legendElement.hidden = visibleBy.size === 0;
    }

    function ensureLegend() {
        if (legendControl || typeof map === 'undefined' || !map || !window.L) return;
        const Control = L.Control.extend({
            options: { position: 'bottomright' },
            onAdd() {
                const element = L.DomUtil.create('div', 'intensity-legend');
                element.hidden = true;
                element.setAttribute('role', 'img');
                element.setAttribute('aria-label', '진도 범례 1, 2, 3, 4, 5-, 5+, 6-, 6+, 7');
                element.innerHTML = `<span class="intensity-legend-title">진도</span>${LEGEND.map(([label, color, text]) =>
                    `<span class="intensity-legend-chip" style="background:${color};color:${text}">${label}</span>`).join('')}`;
                L.DomEvent.disableClickPropagation(element);
                legendElement = element;
                return element;
            }
        });
        legendControl = new Control().addTo(map);
        renderLegend();
    }

    window.KSH_INTENSITY_DISPLAY = {
        VALID,
        LEGEND,
        get: () => value,
        set(next) {
            if (!VALID.includes(next) || next === value) return;
            value = next;
            try { localStorage.setItem(STORAGE_KEY, value); } catch (error) { /* 저장소 사용 불가 */ }
            listeners.forEach(listener => listener(value));
        },
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        // source: 'jma' | 'tw'. 둘 중 하나라도 보여 줄 지진이 선택돼 있으면 범례를 연다.
        setLegendVisible(source, visible) {
            if (visible) { visibleBy.add(source); ensureLegend(); } else visibleBy.delete(source);
            renderLegend();
        }
    };
})();
