// 대만(CWA) 지진을 선택했을 때 지도에 진도를 표시한다. 일본(jma-intensity.js)과 같은 방식이다.
//  - 관측점 모드: 관측소마다 진도색 동그라미 + 진도
//  - 시·현 모드: 22개 시·현 경계를 그 안의 최대진도 색으로 칠함
// 자료는 ExpTech 지진 보고서 상세(list: 현·시 → 관측소 → 진도)이고, Worker 중계 또는 직접 수신을 쓴다.
(() => {
    'use strict';

    const COUNTY_DATA_URL = 'public/data/tw-counties.json?v=1';
    const MODE_KEY = 'ksh-tw-intensity-mode';
    const MASK_PANE = 'jmaMask';

    // ---------------------------------------------------------------- 순수 함수(테스트 대상)
    // ExpTech 상세의 list에서 관측소 목록을 만든다. describe(int) → 진도 정보 또는 null.
    function collectStations(data, describe) {
        const list = data && typeof data === 'object' ? data.list : null;
        if (!list || typeof list !== 'object') return [];
        const stations = [];
        Object.entries(list).forEach(([county, value]) => {
            const towns = value && typeof value.town === 'object' ? value.town : {};
            Object.entries(towns || {}).forEach(([name, station]) => {
                const lat = Number(station && station.lat);
                const lng = Number(station && station.lon);
                const level = describe(Number(station && station.int));
                if (!level || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
                stations.push({ county, name, lat, lng, level });
            });
        });
        return stations.sort((left, right) => left.level.rank - right.level.rank);
    }

    // 현·시별 최대진도: Map(정규화한 이름 → 진도 정보). 발표된 현·시 진도가 없으면 관측소 최대값으로 대신한다.
    function collectCountyMax(data, describe, normalize) {
        const result = new Map();
        const list = data && typeof data === 'object' ? data.list : null;
        if (!list || typeof list !== 'object') return result;
        Object.entries(list).forEach(([county, value]) => {
            let level = describe(Number(value && value.int));
            const towns = value && typeof value.town === 'object' ? Object.values(value.town || {}) : [];
            towns.forEach(station => {
                const candidate = describe(Number(station && station.int));
                if (candidate && (!level || candidate.rank > level.rank)) level = candidate;
            });
            if (level) result.set(normalize(county), level);
        });
        return result;
    }

    const api = { collectStations, collectCountyMax };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_TW_INTENSITY = api;

    // ================================================================ 브라우저 전용 (지도/화면)
    const getMapInstance = () => (typeof map !== 'undefined' ? map : null);
    const escapeText = typeof escapeHtml === 'function' ? escapeHtml : value => String(value ?? '').replace(/[&<>'"]/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[character]));

    const describe = value => (window.KSH_INTENSITY_ESTIMATE ? window.KSH_INTENSITY_ESTIMATE.describeLevel('cwa', value) : null);
    const regional = () => window.KSH_REGIONAL_INTENSITY || null;
    const normalizeCounty = name => (regional() ? regional().normalizeTwCounty(name) : String(name ?? ''));
    const countyKorean = name => (regional() ? regional().twCountyKorean(name) : String(name ?? ''));

    let mode = 'points';
    try { if (localStorage.getItem(MODE_KEY) === 'county') mode = 'county'; } catch (error) { /* 저장소 사용 불가 */ }

    let layer = null;
    let controlElement = null;
    let control = null;
    let activeToken = 0;
    let currentEq = null;
    let currentData = null;
    let currentError = null;
    let fittedToken = 0;
    let countyPromise = null;

    function loadCounties() {
        if (!countyPromise) {
            countyPromise = fetch(COUNTY_DATA_URL).then(response => {
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                return response.json();
            }).catch(error => { countyPromise = null; throw error; });
        }
        return countyPromise;
    }

    function clearLayer() {
        if (layer && getMapInstance()) getMapInstance().removeLayer(layer);
        layer = null;
    }

    function setStatus(text, isError = false) {
        const element = controlElement && controlElement.querySelector('.jma-ctrl-status');
        if (!element) return;
        element.textContent = text;
        element.classList.toggle('error', isError);
    }

    function setVisible(visible) {
        if (!controlElement) return;
        controlElement.hidden = !visible;
        const credit = controlElement.querySelector('.jma-ctrl-credit');
        if (credit) credit.hidden = mode !== 'county';
        controlElement.querySelectorAll('[data-mode]').forEach(button => {
            button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
        });
    }

    function circleIcon(level) {
        return L.divIcon({
            className: 'jma-intensity-icon',
            html: `<div class="jma-circle" style="background:${level.color};color:${level.textColor}">${escapeText(level.text)}</div>`,
            iconSize: [0, 0]
        });
    }

    function ensureMaskPane() {
        const instance = getMapInstance();
        if (!instance.getPane(MASK_PANE)) instance.createPane(MASK_PANE).style.zIndex = 350;
        return MASK_PANE;
    }

    // 표시한 진도 위치와 진앙이 한 화면에 들어오게 맞춘다. 지진을 고를 때 한 번만 맞춘다.
    function fitToPoints(points) {
        const instance = getMapInstance();
        if (!instance || !window.L || fittedToken === activeToken) return;
        const valid = points.filter(point => point && Number.isFinite(point[0]) && Number.isFinite(point[1]));
        if (currentEq && Number.isFinite(Number(currentEq.lat)) && Number.isFinite(Number(currentEq.lng))) {
            valid.push([Number(currentEq.lat), Number(currentEq.lng)]);
        }
        if (!valid.length) return;
        fittedToken = activeToken;
        const size = instance.getSize();
        const left = Math.min(220, Math.round(size.x * 0.28));
        const edge = Math.min(70, Math.round(Math.min(size.x, size.y) * 0.12));
        instance.flyToBounds(L.latLngBounds(valid), {
            paddingTopLeft: [left, edge], paddingBottomRight: [edge, edge], maxZoom: 9, duration: 0.9
        });
    }

    function drawPoints() {
        const stations = collectStations(currentData, describe);
        if (!stations.length) {
            setStatus(currentError ? '관측소 진도를 불러오지 못했습니다.' : '이 지진의 관측소 진도 정보가 아직 없습니다.', Boolean(currentError));
            return;
        }
        stations.forEach(station => {
            L.marker([station.lat, station.lng], { icon: circleIcon(station.level), zIndexOffset: station.level.rank * 100, keyboard: false })
                .bindTooltip(`${escapeText(countyKorean(station.county))} ${escapeText(station.name)} · 진도 ${escapeText(station.level.text)}`).addTo(layer);
        });
        setStatus(`관측소 ${stations.length}곳 · 최대 진도 ${stations[stations.length - 1].level.text}`);
        fitToPoints(stations.map(station => [station.lat, station.lng]));
    }

    async function drawCounties(token) {
        const result = collectCountyMax(currentData, describe, normalizeCounty);
        if (!result.size) {
            setStatus(currentError ? '진도 정보를 불러오지 못했습니다.' : '이 지진의 시·현별 진도 정보가 아직 없습니다.', Boolean(currentError));
            return;
        }
        setStatus('시·현 경계를 불러오는 중…');
        let data = null;
        try { data = await loadCounties(); } catch (error) { console.warn('대만 시·현 경계 수신 실패:', error); }
        if (token !== activeToken || mode !== 'county') return;
        if (!data) {
            setStatus('시·현 경계를 불러오지 못했습니다. 관측점 모드를 이용해 주세요.', true);
            return;
        }
        const fit = collectStations(currentData, describe).map(station => [station.lat, station.lng]);
        if (!fit.length) {
            data.features.forEach(feature => {
                if (!result.has(feature.properties.name)) return;
                const box = L.geoJSON(feature).getBounds();
                fit.push([box.getSouth(), box.getWest()], [box.getNorth(), box.getEast()]);
            });
        }
        fitToPoints(fit);
        L.geoJSON(data, {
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
                if (level) shape.bindTooltip(`${escapeText(countyKorean(feature.properties.name))} · 최대진도 ${escapeText(level.text)}`, { sticky: true });
            }
        }).addTo(layer);
        let top = null;
        result.forEach(level => { if (!top || level.rank > top.rank) top = level; });
        setStatus(`시·현 ${result.size}곳 · 최대 진도 ${top.text}`);
    }

    function redraw() {
        if (!currentEq || !getMapInstance() || !window.L) return;
        clearLayer();
        layer = L.layerGroup().addTo(getMapInstance());
        setVisible(true);
        if (mode === 'county') drawCounties(activeToken);
        else drawPoints();
    }

    function setMode(next) {
        if (next === mode) return;
        mode = next;
        try { localStorage.setItem(MODE_KEY, mode); } catch (error) { /* 저장소 사용 불가 */ }
        redraw();
    }

    function ensureControl() {
        if (control || !getMapInstance() || !window.L) return;
        const legend = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(describe).filter(Boolean)
            .map(level => `<span style="background:${level.color};color:${level.textColor}">${escapeText(level.text)}</span>`).join('');
        const Control = L.Control.extend({
            options: { position: 'topleft' },
            onAdd() {
                const element = L.DomUtil.create('div', 'jma-ctrl');
                element.hidden = true;
                element.innerHTML = `
                    <div class="jma-ctrl-title">대만 진도 표시</div>
                    <div class="jma-ctrl-modes" role="group" aria-label="진도 표시 방식">
                        <button type="button" data-mode="points">관측점</button>
                        <button type="button" data-mode="county">시·현</button>
                    </div>
                    <div class="jma-ctrl-legend" aria-hidden="true">${legend}</div>
                    <div class="jma-ctrl-status" role="status"></div>
                    <div class="jma-ctrl-credit" hidden>경계: 內政部國土測繪中心 縣市界線 · g0v/twgeojson</div>`;
                L.DomEvent.disableClickPropagation(element);
                L.DomEvent.disableScrollPropagation(element);
                element.querySelectorAll('[data-mode]').forEach(button =>
                    button.addEventListener('click', () => setMode(button.dataset.mode)));
                controlElement = element;
                return element;
            }
        });
        control = new Control().addTo(getMapInstance());
    }

    // map.js의 drawActiveData에서 지진을 선택할 때마다 호출한다.
    window.showTaiwanIntensity = async function showTaiwanIntensity(eq) {
        const token = ++activeToken;
        clearLayer();
        currentEq = null;
        currentData = null;
        currentError = null;
        ensureControl();
        const reports = Array.isArray(eq && eq.reports) ? eq.reports : [];
        const cwa = reports.find(report => report.source === 'CWA' && String(report.id || '').startsWith('CWA_'))
            || (eq && eq.source === 'CWA' && String(eq.id || '').startsWith('CWA_') ? eq : null);
        setVisible(Boolean(cwa));
        if (!cwa || !getMapInstance() || !window.L || !regional() || !regional().loadCwaReport) return;

        currentEq = eq;
        layer = L.layerGroup().addTo(getMapInstance());
        setStatus('관측소 정보를 불러오는 중…');
        try {
            currentData = await regional().loadCwaReport(String(cwa.id).slice(4));
        } catch (error) {
            if (token !== activeToken) return;
            currentError = error;
            console.warn('ExpTech 보고서 상세 수신 실패:', error);
        }
        if (token !== activeToken) return;
        redraw();
    };
})();
