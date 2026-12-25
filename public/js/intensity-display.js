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

    // 세로 범례: 왼쪽은 기상청(MMI) 계급, 오른쪽은 일본 기상청(JMA) 계급. 둘은 근사 대응이다.
    const LEGEND_ROWS = [
        ['Ⅹ+', '7', '#7b2cbf', '#ffffff'], ['Ⅸ', '6+', '#a3166f', '#ffffff'], ['Ⅷ', '6-', '#d81b60', '#ffffff'],
        ['Ⅶ', '5+', '#f0344f', '#ffffff'], ['Ⅵ', '5-', '#ff7a45', '#1f0a00'], ['Ⅴ', '4', '#ffb347', '#1f1200'],
        ['Ⅳ', '3', '#d9dc45', '#171a00'], ['Ⅲ', '2', '#62d66b', '#06140a'], ['Ⅱ', '1', '#55a7ff', '#06111f'],
        ['Ⅰ', '0', '#5b6772', '#e6edf1']
    ];
    const LEGEND_COLLAPSE_KEY = 'ksh-legend-collapsed';

    function renderLegend() {
        if (!legendElement) return;
        legendElement.hidden = false; // 범례는 늘 보인다(접을 수는 있다).
    }

    function ensureLegend() {
        if (legendControl || typeof map === 'undefined' || !map || !window.L) return false;
        const Control = L.Control.extend({
            options: { position: 'bottomright' },
            onAdd() {
                const element = L.DomUtil.create('div', 'intensity-legend');
                element.setAttribute('role', 'img');
                element.setAttribute('aria-label', '진도 범례: 기상청 계급과 일본 기상청 계급의 대응');
                element.title = '기상청(왼쪽)과 일본 기상청(오른쪽) 진도 계급은 근사 대응입니다. 눌러서 접고 펼 수 있습니다.';
                let collapsed = false;
                try { collapsed = localStorage.getItem(LEGEND_COLLAPSE_KEY) === '1' || (window.innerWidth <= 820 && localStorage.getItem(LEGEND_COLLAPSE_KEY) === null); } catch (error) { /* 기본 펼침 */ }
                element.classList.toggle('collapsed', collapsed);
                element.innerHTML = '<div class="il-head"><span>KMA</span><span>JMA</span></div>'
                    + LEGEND_ROWS.map(([kma, jma, color, text]) => `<div class="il-row"><span class="il-k">${kma}</span><span class="il-j" style="background:${color};color:${text}">${jma}</span></div>`).join('');
                element.addEventListener('click', () => {
                    const next = !element.classList.contains('collapsed');
                    element.classList.toggle('collapsed', next);
                    try { localStorage.setItem(LEGEND_COLLAPSE_KEY, next ? '1' : '0'); } catch (error) { /* 저장 불가 */ }
                });
                L.DomEvent.disableClickPropagation(element);
                legendElement = element;
                return element;
            }
        });
        legendControl = new Control().addTo(map);
        renderLegend();
        return true;
    }

    // 지도는 map.js에서 만들어지므로 준비될 때까지 잠깐 기다렸다가 범례를 붙인다.
    (function waitForMap(tries) {
        if (ensureLegend() || tries <= 0) return;
        setTimeout(() => waitForMap(tries - 1), 300);
    })(40);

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
