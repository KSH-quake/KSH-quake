// ============================================
// 한국·일본 실시간 지진계 (jpkreq WebSocket)
// ============================================
let isKyoshinEnabled = false;
let isKyoshinLoaded = false;
let kyoshinLayerGroup = L.layerGroup();
let kyoshinSocket = null;
let kyoshinReconnectTimer = null;
let kyoshinReconnectAttempt = 0;
let kyoshinStationLayoutSignature = '';

const KSH_SEISMOMETER_WS_URL = 'wss://jpkreq.com:2053/ws?stationDelta=1';
// 직접 연결이 데이터 없이 바로 끊기면(서버가 접속 사이트를 확인해 거부) Worker 중계로 바꿔 연결한다.
const KSH_SEISMOMETER_RELAY_URL = 'wss://ksh-quake-api.jaikon-kimi.workers.dev/api/seis-relay';
let kyoshinUseRelay = false;
let kyoshinDirectFailures = 0;
// 한국(KS)·대만 등(OR)은 jpkreq, 일본(BO)은 api.earthquake.kr 의 kmoni(NIED 강진모니터) 웹소켓과 고정 관측점 목록을 쓴다.
const KSH_STATION_GROUPS = ['KS', 'OR'];
// 일본 지진계 이름 한국어 번역표(public/data/station-names-ko.json). 못 찾으면 원문 그대로 둔다.
let stationNamesKo = new Map();
if (typeof fetch === 'function') {
    fetch('public/data/station-names-ko.json').then(response => response.json()).then(table => { stationNamesKo = new Map(Object.entries(table)); }).catch(() => { /* 번역표 없이도 동작 */ });
}
// 지역(도도부현) 이름은 사이트의 번역 사전(utils.js translateRegion)을 쓴다. 사전에 없으면 원문 그대로.
function koRegionName(region) {
    const text = String(region || '');
    if (!text || typeof translateRegion !== 'function') return text;
    try { return String(translateRegion(text) || text).trim(); } catch (error) { return text; }
}
function koStationName(name) {
    const text = String(name || '');
    return stationNamesKo.get(text) || text;
}

const KSH_JAPAN_WS_URL = 'wss://api.earthquake.kr/ws';
const KSH_JAPAN_STATIONS_URL = 'public/data/jp-stations-kmoni.json?v=1';

// A station has three copies so it remains visible on Leaflet's wrapped world map.
let kyoshinMarkers = { KS: [], OR: [], BO: [] };
// Avoid redrawing an SVG marker when a full WebSocket snapshot repeats the
// same value. That redraw was a second source of visible flashing.
const kyoshinMarkerColors = { KS: [], OR: [], BO: [] };
// The station catalogue changes by a few Japanese stations at a time.  Keep
// coordinates separately so that only those points are replaced, rather than
// rebuilding all ~5,000 wrapped markers for every catalogue delta.
const kyoshinStationCoordinates = { KS: [], OR: [], BO: [] };
const kyoshinRetiredMarkerSets = new Set();
// BO's `idx` is a position in the latest server snapshot, not a permanent
// Japanese station identifier. Keep a stable geographic key for its marker,
// then map each incoming array position to that marker.
const kyoshinJapanStationKeyBySourceIndex = [];
const kyoshinJapanSourceIndexByStationKey = new Map();
const kyoshinJapanMarkersByKey = new Map();
const kyoshinJapanMarkerColorsByKey = new Map();
const kyoshinStationMetadata = { KS: [], OR: [], BO: new Map() };
const kyoshinStationLastUpdatedAt = { KS: [], OR: [], BO: new Map() };

// 지진계 출처 설정(설정창). small-dust(대만 CWA 중계)·kmoni(api.earthquake.kr)는 기본 꺼짐이고 NYJquake WSS만 기본으로 쓴다.
const KSH_SRC_KEYS = { kmoni: 'ksh-src-kmoni', smalldust: 'ksh-src-smalldust' };
function kshSourceOn(name) { try { return localStorage.getItem(KSH_SRC_KEYS[name]) === '1'; } catch (error) { return false; } }
window.KSH_SRC = { isOn: kshSourceOn, set(name, on) { try { localStorage.setItem(KSH_SRC_KEYS[name], on ? '1' : '0'); } catch (error) { /* 저장 불가 */ } window.dispatchEvent(new CustomEvent('ksh-src-change', { detail: { name, on: !!on } })); } };
const kyoshinReadings = {
    KS: [],
    OR: [],
    BO: { shindo: [], pga: [], ignored: [], detection: [] }
};

// Client-side station replay: compact typed-array snapshots are kept only in
// this tab. No historical data is requested or sent to a backend.
const STATION_REPLAY_SAMPLE_MS = 3_000;
const STATION_REPLAY_MAX_AGE_MS = 30 * 60 * 1_000;
const STATION_REPLAY_PLAYBACK_RATE = 12;
const kyoshinReplaySnapshots = [];
const kyoshinReplayCatalogs = new Map();
const kyoshinReplayCatalogIdsBySignature = new Map();
let kyoshinReplayNextCatalogId = 1;
let kyoshinReplayCurrentCatalogId = null;
let kyoshinReplayCaptureTimer = null;
let kyoshinReplayLastCaptureAt = 0;
let isKyoshinReplaying = false;
let kyoshinReplayActiveIndex = null;
let kyoshinReplayAnimationId = null;

// These are the supplied PGA palette colours, but the supplied PGA values are
// deliberately not used. The colour anchors below are intensity positions:
// raw instrumental-shindo for Japan and calibrated MMI for Korea. Interpolating
// between them makes every small intensity change visible through the full 0–7
// range, including 5-, 5+, 6-, 6+, and 7.
const JAPAN_INTENSITY_ANCHORS = [
    [-3, '#0006D2'], [-2.5, '#0006D2'], [-2, '#003FF4'],
    [-1.5, '#008ee1'], [-1, '#00ad90'], [-0.5, '#00c070'],
    [0.80, '#31fe16'], [1.00, '#88f000'], [1.25, '#c8ff00'],
    [1.50, '#d0ff00'], [1.75, '#fffb00'], [2.00, '#ffee00'],
    [2.25, '#ffd900'], [2.50, '#ffd900'], [2.75, '#ffa600'],
    [3.00, '#ffa600'], [3.25, '#ff9900'], [3.50, '#ff9900'],
    [3.75, '#ff7300'], [4.00, '#ff7300'], [4.25, '#ff4800'],
    [4.50, '#FC3100'], [4.75, '#FC3100'], [5.00, '#F60500'],
    [5.25, '#F60500'], [5.50, '#F60500'], [5.75, '#F60500'],
    [6.00, '#CD0000'], [6.25, '#CD0000'], [6.50, '#B20000'],
    [6.75, '#B20000'], [7.00, '#B20000']
];

const KOREA_INTENSITY_ANCHORS = [
    [0.00, '#0006D2'], [0.10, '#0006D2'], [0.20, '#0064E1'],
    [0.35, '#00A4AD'], [0.50, '#00C096'], [0.66, '#99FE16'],
    [0.80, '#a7ff03'], [1.00, '#88f000'], [1.25, '#c8ff00'],
    [1.50, '#d0ff00'], [1.75, '#fffb00'], [2.00, '#ffee00'],
    [2.25, '#ffd900'], [2.50, '#ffd900'], [2.75, '#ffa600'],
    [3.00, '#ffa600'], [3.25, '#ff9900'], [3.50, '#ff9900'],
    [3.75, '#ff7300'], [4.00, '#ff7300'], [4.25, '#ff4800'],
    [4.50, '#FC3100'], [4.75, '#FC3100'], [5.00, '#F60500'],
    [5.25, '#F60500'], [5.50, '#F60500'], [5.75, '#F60500'],
    [6.00, '#CD0000'], [6.25, '#CD0000'], [6.50, '#B20000'],
    [6.75, '#B20000'], [7.00, '#B20000']
];
// 진도 1 이상 지진계의 숫자 마커는 줌 5 이상에서만 보이고, 크기도 줌에 맞춘다.
const KSH_BADGE_MIN_ZOOM = 5;

function updateKyoshinBadgeSize() {
    if (typeof map === 'undefined' || !map) return;
    const container = map.getContainer();
    const zoom = Math.floor(map.getZoom() + 0.01); // 줌이 0.25 단위로 바뀌어도 단계가 흔들리지 않게 정수 단계로 본다
    // 줌아웃하면 마커도 같이 작아진다(줌 5에서 10px, 확대할수록 커져 줌 9 이상에서 26px).
    const size = zoom <= 5 ? 10 : zoom === 6 ? 14 : zoom === 7 ? 18 : zoom === 8 ? 22 : 26;
    container.style.setProperty('--kyo-badge-size', `${size}px`);
    container.style.setProperty('--kyo-badge-font', `${Math.max(6, Math.round(size * 0.5))}px`);
    container.classList.toggle('kyo-badges-hidden', zoom < KSH_BADGE_MIN_ZOOM);
}

function updateKyoshinMarkerSize() {
    updateKyoshinBadgeSize();
    if (!isKyoshinEnabled || !isKyoshinLoaded) return;

    const dynamicRadius = Math.max(1.0, (map.getZoom() * 0.8) - 1.5);
    ['KS', 'OR'].forEach(group => {
        kyoshinMarkers[group].forEach(markersForPoint => {
            if (!markersForPoint) return;
            markersForPoint.forEach(marker => marker.setRadius(dynamicRadius));
        });
    });
    kyoshinJapanMarkersByKey.forEach(markersForPoint => {
        markersForPoint.forEach(marker => marker.setRadius(dynamicRadius));
    });
}

function colourForIntensity(intensity, anchors) {
    if (!Number.isFinite(intensity)) return 'transparent';

    const clamped = Math.min(Math.max(intensity, anchors[0][0]), anchors[anchors.length - 1][0]);
    let lower = anchors[0];
    let upper = anchors[anchors.length - 1];
    for (let index = 1; index < anchors.length; index += 1) {
        if (clamped <= anchors[index][0]) {
            lower = anchors[index - 1];
            upper = anchors[index];
            break;
        }
    }

    const ratio = upper[0] === lower[0] ? 0 : (clamped - lower[0]) / (upper[0] - lower[0]);
    const from = lower[1].match(/[a-f\d]{2}/gi).map(value => Number.parseInt(value, 16));
    const to = upper[1].match(/[a-f\d]{2}/gi).map(value => Number.parseInt(value, 16));
    const channels = from.map((value, index) => Math.round(value + ((to[index] - value) * ratio)));
    return `rgb(${channels.join(', ')})`;
}

// 한국 지진계 값을 색상과 같은 보정 규칙으로 0~7 진도 눈금에 맞춘다.
function getKoreaSeismometerIntensity(rawMmi) {
    const encodedValue = Number(rawMmi);
    if (!Number.isFinite(encodedValue)) return NaN;

    // Fractional Korean MMI values arrive without a decimal point (12 = 1.2).
    const receivedMmi = encodedValue >= 10 ? encodedValue / 10 : encodedValue;
    return Math.max(0, (receivedMmi - 1.0) * 0.72);
}

// 지진계 색상 방식: 'new'는 낮은 진도를 어둡게 한 연속 색, 'classic'은 기존 선명한 연속 색상.
const STATION_COLOR_MODE_KEY = 'ksh-station-color-mode';
let stationColorMode = 'new';
try { if (localStorage.getItem(STATION_COLOR_MODE_KEY) === 'classic') stationColorMode = 'classic'; } catch (error) { /* 기본값 */ }
// '새 방식': 낮은 진도는 살짝 어두운 연속 색, 진도 1 근처부터 기존 선명한 색으로 이어진다.
const JAPAN_DIM_ANCHORS = [
    [-3, '#2a364e'], [-2.5, '#2a3c58'], [-2, '#2a4268'], [-1.5, '#2a5a72'],
    [-1.1, '#2E6776'], [-0.4, '#329758'], [0, '#339f52'], [0.5, '#35a84a'],
    [0.8, '#34ae42'], [1.0, '#58cf2e'], [1.25, '#b5ec10'], [1.5, '#d0ff00']
].concat(JAPAN_INTENSITY_ANCHORS.filter(anchor => anchor[0] > 1.5));
const KOREA_DIM_ANCHORS = [
    [0, '#2a364e'], [0.1, '#2a3c58'], [0.2, '#2a4268'], [0.35, '#2a5a72'],
    [0.5, '#2E6776'], [0.66, '#329758'], [0.8, '#34ae42'], [1.0, '#58cf2e'], [1.25, '#b5ec10']
].concat(KOREA_INTENSITY_ANCHORS.filter(anchor => anchor[0] > 1.25));

function getKoreaSeismometerColor(rawMmi) {
    const anchors = stationColorMode === 'new' ? KOREA_DIM_ANCHORS : KOREA_INTENSITY_ANCHORS;
    return colourForIntensity(getKoreaSeismometerIntensity(rawMmi), anchors);
}

// 기상청 진도 계급 경계(0.5, 1.5, 2.5, 3.5, 4.5, 5.0, 5.5, 6.0, 6.5)로 숫자 라벨을 정한다. 1 미만은 null.
function seismometerIntensityLabel(intensity) {
    if (!Number.isFinite(intensity) || intensity < 0.5) return null;
    if (intensity < 4.5) return String(Math.floor(intensity + 0.5));
    if (intensity < 5.0) return '5-';
    if (intensity < 5.5) return '5+';
    if (intensity < 6.0) return '6-';
    if (intensity < 6.5) return '6+';
    return '7';
}

// 지진 최대진도 마커(jma-intensity.js)와 같은 색을 쓴다.
function seismometerBadgeLevel(label) {
    const levels = (window.KSH_JMA_INTENSITY && window.KSH_JMA_INTENSITY.LEVELS) || [];
    return levels.find(level => level.key === label) || null;
}

// 라벨이 있는 관측점마다 숫자 마커(좌우 세계 복사본 3개)를 두고, 라벨이 바뀔 때만 갱신한다.
function createStationBadgeSet(layerGroup, { interactive = false, onClick = null } = {}) {
    const badges = new Map();
    const iconFor = label => {
        const level = seismometerBadgeLevel(label);
        const background = level ? level.color : '#cbd5df';
        const color = level ? level.text : '#0b1220';
        return L.divIcon({
            className: 'kyo-badge-icon',
            html: `<div class="kyo-badge" style="background:${background};color:${color}">${escapeHtml(label)}</div>`,
            iconSize: [0, 0]
        });
    };
    const zIndexFor = label => 600 + ((seismometerBadgeLevel(label) || { rank: 0 }).rank * 10);
    const api = {
        set(key, lat, lon, label) {
            const current = badges.get(key);
            if (!label) { api.remove(key); return; }
            if (current && current.lat === lat && current.lon === lon) {
                if (current.label === label) return;
                const icon = iconFor(label);
                current.markers.forEach(marker => { marker.setIcon(icon); marker.setZIndexOffset(zIndexFor(label)); });
                current.label = label;
                return;
            }
            if (current) api.remove(key);
            const icon = iconFor(label);
            const markers = [-360, 0, 360].map(offset => {
                const marker = L.marker([lat, lon + offset], {
                    icon, interactive, keyboard: false, zIndexOffset: zIndexFor(label)
                });
                if (onClick) marker.on('click', () => onClick(key));
                layerGroup.addLayer(marker);
                return marker;
            });
            badges.set(key, { label, lat, lon, markers });
        },
        remove(key) {
            const current = badges.get(key);
            if (!current) return;
            current.markers.forEach(marker => layerGroup.removeLayer(marker));
            badges.delete(key);
        },
        clear() {
            [...badges.keys()].forEach(key => api.remove(key));
        }
    };
    return api;
}

const kyoshinBadgeSets = {
    KS: createStationBadgeSet(kyoshinLayerGroup, { interactive: true, onClick: key => showKyoshinStationDetails('KS', Number(key)) }),
    OR: createStationBadgeSet(kyoshinLayerGroup, { interactive: true, onClick: key => showKyoshinStationDetails('OR', Number(key)) }),
    BO: createStationBadgeSet(kyoshinLayerGroup, { interactive: true, onClick: key => showKyoshinStationDetails('BO', 0, key) })
};

function getStationIntensity(group, index) {
    if (group === 'BO') {
        const reading = kyoshinReadings.BO;
        return reading.ignored[index] === true ? NaN : Number(reading.shindo[index]);
    }
    return getKoreaSeismometerIntensity(kyoshinReadings[group][index]);
}

function updateStationBadge(group, index, intensity, stationKey = String(index)) {
    const label = seismometerIntensityLabel(intensity);
    if (group === 'BO') {
        const metadata = kyoshinStationMetadata.BO.get(stationKey);
        if (!metadata) return;
        kyoshinBadgeSets.BO.set(stationKey, metadata.lat, metadata.lon, label);
        return;
    }
    const coordinates = kyoshinStationCoordinates[group][index];
    if (!coordinates) return;
    kyoshinBadgeSets[group].set(String(index), coordinates.lat, coordinates.lon, label);
}

function getJapanSeismometerColor(rawShindo) {
    return colourForIntensity(Number(rawShindo), stationColorMode === 'new' ? JAPAN_DIM_ANCHORS : JAPAN_INTENSITY_ANCHORS);
}

// 지진계 색 범례: 지진계가 켜져 있을 때만 지도 왼쪽 아래에 보인다. 진도 1 미만(0 이하)도 따로 보여 준다.
// 색은 점을 칠하는 함수와 같은 것(getJapanSeismometerColor)이라 색상 방식(새/기존)을 바꾸면 함께 바뀐다. 눌러서 접을 수 있다.
const STATION_LEGEND_ROWS = [
    ['7', 6.7], ['6+', 6.2], ['6-', 5.7], ['5+', 5.2], ['5-', 4.7], ['4', 4], ['3', 3], ['2', 2], ['1', 1],
    ['0.5~1 미만', 0.7], ['0~0.5', 0.25], ['-1~0', -0.5], ['-2~-1', -1.5], ['-3 이하', -2.8]
];
const STATION_LEGEND_COLLAPSE_KEY = 'ksh-station-legend-collapsed';
let stationLegendControl = null;
function renderStationLegend() {
    if (!stationLegendControl) return;
    const element = stationLegendControl.getContainer();
    const rows = STATION_LEGEND_ROWS.map(([label, value]) => `<div class="sl-row"><i style="background:${getJapanSeismometerColor(value)}"></i><span>${escapeHtml(label)}</span></div>`).join('');
    element.innerHTML = '<div class="sl-head">지진계 진도</div><div class="sl-body">' + rows + '<div class="sl-note">계측진도 기준 · 대만은 PGA를 환산</div></div>';
}
function setStationLegendVisible(visible) {
    if (typeof map === 'undefined' || !map) return;
    if (!visible) {
        if (stationLegendControl) { stationLegendControl.remove(); stationLegendControl = null; }
        return;
    }
    if (stationLegendControl) { renderStationLegend(); return; }
    const Control = L.Control.extend({
        options: { position: 'bottomleft' },
        onAdd() {
            const element = L.DomUtil.create('div', 'station-legend');
            let collapsed = false;
            try { collapsed = localStorage.getItem(STATION_LEGEND_COLLAPSE_KEY) === '1'; } catch (error) { /* 기본 펼침 */ }
            element.classList.toggle('collapsed', collapsed);
            element.title = '눌러서 접기/펼치기';
            element.addEventListener('click', () => {
                const next = !element.classList.contains('collapsed');
                element.classList.toggle('collapsed', next);
                try { localStorage.setItem(STATION_LEGEND_COLLAPSE_KEY, next ? '1' : '0'); } catch (error) { /* 저장 불가 */ }
            });
            L.DomEvent.disableClickPropagation(element);
            return element;
        }
    });
    stationLegendControl = new Control();
    stationLegendControl.addTo(map);
    renderStationLegend();
}

// 색상 방식을 바꾸면 모든 지진계 점을 새 색으로 다시 칠한다.
function setStationColorMode(mode) {
    stationColorMode = mode === 'classic' ? 'classic' : 'new';
    try { localStorage.setItem(STATION_COLOR_MODE_KEY, stationColorMode); } catch (error) { /* 저장 불가 */ }
    kyoshinJapanMarkerColorsByKey.clear();
    renderStationLegend();
    Object.keys(kyoshinMarkerColors).forEach(group => { kyoshinMarkerColors[group] = []; });
    kyoshinReadings.BO.shindo.forEach((value, index) => refreshJapanStation(index));
    ['KS', 'OR'].forEach(group => (kyoshinReadings[group] || []).forEach((value, index) => refreshKoreanStation(group, index)));
}
document.addEventListener('DOMContentLoaded', () => {
    const select = document.getElementById('station-color-mode');
    if (!select) return;
    select.value = stationColorMode;
    select.addEventListener('change', () => setStationColorMode(select.value));
});

function getStationColor(group, index) {
    if (group === 'BO') {
        const reading = kyoshinReadings.BO;
        return reading.ignored[index] === true
            ? 'transparent'
            : getJapanSeismometerColor(reading.shindo[index]);
    }
    return getKoreaSeismometerColor(kyoshinReadings[group][index]);
}

function setJapanStationStyleByKey(stationKey, color, intensity = NaN) {
    updateStationBadge('BO', kyoshinJapanSourceIndexByStationKey.get(stationKey), intensity, stationKey);
    const markersForPoint = kyoshinJapanMarkersByKey.get(stationKey);
    if (!markersForPoint || kyoshinJapanMarkerColorsByKey.get(stationKey) === color) return;
    kyoshinJapanMarkerColorsByKey.set(stationKey, color);
    markersForPoint.forEach(marker => marker.setStyle({ fillColor: color }));
}

function setStationStyle(group, index, color, intensity = NaN) {
    if (group === 'BO') return setJapanStationStyleByKey(kyoshinJapanStationKeyBySourceIndex[index], color, intensity);

    updateStationBadge(group, index, intensity);
    const markersForPoint = kyoshinMarkers[group][index];
    if (!markersForPoint) return;
    if (kyoshinMarkerColors[group][index] === color) return;
    kyoshinMarkerColors[group][index] = color;
    markersForPoint.forEach(marker => marker.setStyle({ fillColor: color }));
}

function refreshKoreanStation(group, index) {
    if (isKyoshinReplaying) return;
    setStationStyle(group, index, getStationColor(group, index), getStationIntensity(group, index));
}

function refreshJapanStation(index) {
    if (isKyoshinReplaying) return;
    setStationStyle('BO', index, getStationColor('BO', index), getStationIntensity('BO', index));
}

function stationMetadataFor(group, stationIndex, stationKey = String(stationIndex)) {
    return group === 'BO'
        ? kyoshinStationMetadata.BO.get(stationKey)
        : kyoshinStationMetadata[group][stationIndex];
}

// 관측소 상세 창의 값(계측진도·갱신 시각)을 지금 수신값으로 만든다. 창을 연 뒤에도 같은 함수로 계속 갱신한다.
function kyoshinDetailValues(group, effectiveIndex, stationKey) {
    const isJapan = group === 'BO';
    const rawValue = isJapan
        ? Number(kyoshinReadings.BO.shindo[effectiveIndex])
        : Number(kyoshinReadings[group][effectiveIndex]);
    const intensity = isJapan ? rawValue : getKoreaSeismometerIntensity(rawValue);
    const label = Number.isFinite(rawValue) ? seismometerIntensityLabel(intensity) : null;
    const receivedValue = isJapan
        ? (Number.isFinite(rawValue) ? `계측진도 ${rawValue.toFixed(2)}` : '계측진도 수신 대기')
        : (Number.isFinite(rawValue)
            ? `MMI ${(rawValue >= 10 ? rawValue / 10 : rawValue).toFixed(1)}`
            : 'MMI 수신 대기');
    const updatedAt = isJapan
        ? kyoshinStationLastUpdatedAt.BO.get(stationKey)
        : kyoshinStationLastUpdatedAt[group][effectiveIndex];
    const updateText = updatedAt instanceof Date
        ? updatedAt.toLocaleTimeString('ko-KR', { hour12: false })
        : '수신 대기';
    // 일본 기상청 규칙: 계측진도 0.5 이상 1.5 미만이 진도 1이다(0.70 → 진도 1).
    const classText = Number.isFinite(rawValue) ? `진도 ${label || 0}` : '';
    return { receivedValue, updateText, classText };
}

function showKyoshinStationDetails(group, stationIndex, stationKey = String(stationIndex)) {
    const effectiveIndex = group === 'BO'
        ? kyoshinJapanSourceIndexByStationKey.get(stationKey)
        : stationIndex;
    const metadata = stationMetadataFor(group, effectiveIndex, stationKey);
    if (!metadata || !Number.isInteger(effectiveIndex)) return;

    const isJapan = group === 'BO';
    const { receivedValue, updateText, classText } = kyoshinDetailValues(group, effectiveIndex, stationKey);
    const escape = escapeHtml;
    const country = isJapan ? '🇯🇵 일본 지진계' : '🇰🇷 한국 지진계';
    const stationName = koStationName(metadata.name) || metadata.code || '관측소';
    const descriptor = koRegionName(metadata.region) || metadata.code || group;
    kyoshinOpenDetail = { group, effectiveIndex, stationKey, token: `${group}:${stationKey}` };

    openDetailPanel('지진계 관측소', `
        <div class="detail-place" data-live-station="${escape(kyoshinOpenDetail.token)}">${country} · ${escape(stationName)}</div>
        <div class="detail-primary"><span id="kyoshin-detail-value">${receivedValue}${classText ? ` · ${classText}` : ''}</span><span id="kyoshin-detail-updated">갱신 ${updateText}</span></div>
        <dl class="detail-grid">
            <div><dt>관측소 코드 / 지역</dt><dd>${escape(descriptor)}</dd></div>
            <div><dt>관측망</dt><dd>${escape(group)}</dd></div>
            <div><dt>위도</dt><dd>${Number(metadata.lat).toFixed(4)}°</dd></div>
            <div><dt>경도</dt><dd>${Number(metadata.lon).toFixed(4)}°</dd></div>
        </dl>
    `);
    if (!kyoshinDetailTimer) kyoshinDetailTimer = window.setInterval(tickKyoshinDetail, 1000);
}

let kyoshinOpenDetail = null;
let kyoshinDetailTimer = null;
// 상세 창이 열려 있는 동안 1초마다 값과 갱신 시각을 최신으로 바꾼다(창을 연 순간의 값에 머물지 않게). 창이 닫히면 멈춘다.
function tickKyoshinDetail() {
    const marker = kyoshinOpenDetail && document.querySelector(`[data-live-station="${CSS.escape(kyoshinOpenDetail.token)}"]`);
    if (!marker) { // 닫혔거나 다른 창으로 바뀜
        kyoshinOpenDetail = null;
        window.clearInterval(kyoshinDetailTimer);
        kyoshinDetailTimer = null;
        return;
    }
    const { group, effectiveIndex, stationKey } = kyoshinOpenDetail;
    const { receivedValue, updateText, classText } = kyoshinDetailValues(group, effectiveIndex, stationKey);
    const value = document.getElementById('kyoshin-detail-value');
    const updated = document.getElementById('kyoshin-detail-updated');
    if (value) value.textContent = `${receivedValue}${classText ? ` · ${classText}` : ''}`;
    if (updated) updated.textContent = `갱신 ${updateText}`;
}

function getStationDescriptors(stationsByGroup, group) {
    const stations = Array.isArray(stationsByGroup[group]) ? stationsByGroup[group] : [];
    const descriptorsByIndex = new Map();

    stations.forEach((station, fallbackIndex) => {
        const lat = Number(station.lat);
        const lon = Number(station.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

        const stationIndex = Number.isInteger(Number(station.idx))
            ? Number(station.idx)
            : fallbackIndex;
        const stationKey = group === 'BO'
            ? `${station.region || ''}\u001f${station.name || ''}\u001f${lat.toFixed(6)}\u001f${lon.toFixed(6)}`
            : String(stationIndex);
        descriptorsByIndex.set(stationIndex, {
            stationIndex,
            lat,
            lon,
            stationKey,
            name: station.name || '',
            region: station.region || '',
            code: station.code || ''
        });
    });

    return [...descriptorsByIndex.values()].sort((left, right) => left.stationIndex - right.stationIndex);
}

function addKyoshinStationMarkers(group, stationIndex, lat, lon, stationKey = String(stationIndex)) {
    const color = getStationColor(group, stationIndex);
    const markersForPoint = [-360, 0, 360].map(offset => {
        const marker = L.circleMarker([lat, lon + offset], {
            radius: 3,
            fillColor: color,
            color: 'transparent',
            weight: 0,
            fillOpacity: 1,
            interactive: true
        });
        marker.on('click', () => showKyoshinStationDetails(group, stationIndex, stationKey));
        kyoshinLayerGroup.addLayer(marker);
        return marker;
    });

    if (group === 'BO') {
        kyoshinJapanMarkersByKey.set(stationKey, markersForPoint);
        kyoshinJapanMarkerColorsByKey.set(stationKey, color);
    } else {
        kyoshinMarkers[group][stationIndex] = markersForPoint;
        kyoshinMarkerColors[group][stationIndex] = color;
        kyoshinStationCoordinates[group][stationIndex] = { lat, lon };
    }
    updateStationBadge(group, stationIndex, getStationIntensity(group, stationIndex), stationKey);
    return markersForPoint;
}

function reconcileJapanStationMetadata(descriptors) {
    // Replace this lookup for every metadata message: upstream changes the
    // array order even when all station locations themselves are unchanged.
    kyoshinJapanStationKeyBySourceIndex.length = 0;
    kyoshinJapanSourceIndexByStationKey.clear();
    kyoshinReplayCurrentCatalogId = null;
    let addedCount = 0;
    descriptors.forEach(({ stationIndex, lat, lon, stationKey, name, region, code }) => {
        kyoshinJapanStationKeyBySourceIndex[stationIndex] = stationKey;
        kyoshinJapanSourceIndexByStationKey.set(stationKey, stationIndex);
        kyoshinStationMetadata.BO.set(stationKey, { name, region, code, lat, lon });
        if (kyoshinJapanMarkersByKey.has(stationKey)) return;
        addKyoshinStationMarkers('BO', stationIndex, lat, lon, stationKey);
        addedCount += 1;
    });
    return addedCount;
}

function retireKyoshinStationMarkers(markersForPoint) {
    if (!markersForPoint || markersForPoint.length === 0) return;

    // Draw the new point first, then remove only the replaced point after the
    // requested 0.4-second overlap.  A metadata delta therefore never makes
    // the entire Japanese network vanish and reappear.
    const retiredMarkers = [...markersForPoint];
    kyoshinRetiredMarkerSets.add(retiredMarkers);
    window.setTimeout(() => {
        kyoshinRetiredMarkerSets.delete(retiredMarkers);
        retiredMarkers.forEach(marker => kyoshinLayerGroup.removeLayer(marker));
    }, 400);
}

function buildKyoshinStations(stationsByGroup) {
    const descriptorsByGroup = Object.fromEntries(
        KSH_STATION_GROUPS.map(group => [group, getStationDescriptors(stationsByGroup, group)])
    );
    const japanAddedCount = 0;
    // Japanese idx values are a transient array position. The geographic
    // station key is the only safe identity to include in the BO signature.
    const layoutSignature = KSH_STATION_GROUPS.map(group => descriptorsByGroup[group]
        .map(({ stationIndex, lat, lon }) => `${stationIndex}:${lat.toFixed(6)}:${lon.toFixed(6)}`)
        .sort()
        .join(','))
        .join('|');

    // Index-to-key mapping above still needs refreshing on every meta message,
    // but no Leaflet work is needed when the actual location set is unchanged.
    if (layoutSignature === kyoshinStationLayoutSignature) return;

    let stationCount = kyoshinJapanMarkersByKey.size;
    let addedCount = japanAddedCount;
    let movedCount = 0;
    let removedCount = 0;
    KSH_STATION_GROUPS.forEach(group => {
        // Keep all observed Japanese station markers at their fixed location.
        // A snapshot can omit 1–3 records temporarily, and it may assign the
        // same station a different idx in its next update.
        const incomingStations = descriptorsByGroup[group];
        const incomingIndexes = new Set();
        stationCount += incomingStations.length;

        incomingStations.forEach(({ stationIndex, lat, lon, name, region, code }) => {
            incomingIndexes.add(stationIndex);
            kyoshinStationMetadata[group][stationIndex] = { name, region, code, lat, lon };
            const previousCoordinates = kyoshinStationCoordinates[group][stationIndex];
            if (previousCoordinates
                && previousCoordinates.lat === lat
                && previousCoordinates.lon === lon) return;

            const previousMarkers = kyoshinMarkers[group][stationIndex];
            addKyoshinStationMarkers(group, stationIndex, lat, lon);
            if (previousMarkers) {
                movedCount += 1;
                retireKyoshinStationMarkers(previousMarkers);
            } else {
                addedCount += 1;
            }
        });

        kyoshinStationCoordinates[group].forEach((coordinates, stationIndex) => {
            if (!coordinates || incomingIndexes.has(stationIndex)) return;
            const previousMarkers = kyoshinMarkers[group][stationIndex];
            kyoshinStationCoordinates[group][stationIndex] = undefined;
            kyoshinMarkers[group][stationIndex] = undefined;
            kyoshinBadgeSets[group].remove(String(stationIndex));
            if (previousMarkers) {
                removedCount += 1;
                retireKyoshinStationMarkers(previousMarkers);
            }
        });
    });

    isKyoshinLoaded = stationCount > 0;
    kyoshinStationLayoutSignature = layoutSignature;
    if (isKyoshinEnabled && !map.hasLayer(kyoshinLayerGroup)) map.addLayer(kyoshinLayerGroup);
    updateKyoshinMarkerSize();
    if (isKyoshinReplaying && Number.isInteger(kyoshinReplayActiveIndex)) {
        applyReplaySnapshot(kyoshinReplaySnapshots[kyoshinReplayActiveIndex]);
    }
    console.info(`한국·일본 지진계 ${stationCount.toLocaleString()}개: 추가 ${addedCount}, 이동 ${movedCount}, 제거 ${removedCount}`);
}

function applyKoreanReadings(group, update) {
    if (!update || typeof update !== 'object') return;

    // 한국(KS) 값은 약한 흔들림 감지에도 넘긴다. 바뀐 값만 모아 한 번에 보낸다.
    const shakeBatch = [];
    const flushShake = () => {
        if (group === 'KS' && shakeBatch.length && window.KSH_SHAKE) window.KSH_SHAKE.feed('korea', shakeBatch);
    };
    const applyReading = (rawIndex, mmi) => {
        const index = Number(rawIndex);
        if (!Number.isInteger(index) || index < 0) return;
        // 값이 같아도 방금 받은 것이므로 갱신 시각은 항상 새로 쓴다(관측점 위젯이 실시간으로 보이도록).
        kyoshinStationLastUpdatedAt[group][index] = new Date();
        if (Object.is(kyoshinReadings[group][index], mmi)) return;
        kyoshinReadings[group][index] = mmi;
        refreshKoreanStation(group, index);
        const meta = group === 'KS' ? kyoshinStationMetadata.KS[index] : null;
        if (meta && window.KSH_SHAKE && window.KSH_SHAKE.isEnabled()) {
            shakeBatch.push({ id: `KS${index}`, lat: meta.lat, lng: meta.lon, value: getKoreaSeismometerIntensity(mmi), label: meta.region || meta.name || '' });
        }
    };

    if (Array.isArray(update.mmi)) {
        const indexes = Array.isArray(update.idx)
            ? update.idx
            : update.mmi.map((_, index) => index);
        update.mmi.forEach((mmi, position) => applyReading(indexes[position], mmi));
    }

    // jpkreq sends later Korean readings as alternating index/value pairs,
    // for example { patch: { mmi: [12, 13, 32, 12] } }. Apply those deltas
    // instead of waiting for another full snapshot.
    const patchedMmi = update.patch?.mmi;
    if (Array.isArray(patchedMmi)) {
        for (let position = 0; position + 1 < patchedMmi.length; position += 2) {
            applyReading(patchedMmi[position], patchedMmi[position + 1]);
        }
    }
    flushShake();
}

// ---- 일본 지진계: api.earthquake.kr kmoni ----
let japanStationsPromise = null;
const japanIndexByCode = new Map(); // 관측소 코드 → kmoni 관측점 번호(NYJquake nied 값을 위치에 맞출 때 쓴다)
let japanSocket = null;
let japanReconnectTimer = null;
let japanReconnectAttempt = 0;
let japanWatchdogTimer = null;
let japanLastMessageAt = 0;
let japanStationCount = 0;
let japanLengthMismatchWarned = false;
const JAPAN_SILENCE_LIMIT_MS = 15_000;

function loadJapanStations() {
    if (!japanStationsPromise) {
        japanStationsPromise = fetch(KSH_JAPAN_STATIONS_URL)
            .then(response => {
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                return response.json();
            })
            .then(data => {
                const stations = (data.stations || []).map(([code, name, region, lat, lon], idx) => ({
                    code, name, region, lat, lon, idx
                }));
                if (stations.length !== 1_568) {
                    throw new Error(`예상한 1,568개 대신 ${stations.length}개 관측점을 받았습니다.`);
                }
                japanIndexByCode.clear();
                stations.forEach(station => japanIndexByCode.set(station.code, station.idx));
                const descriptors = getStationDescriptors({ BO: stations }, 'BO');
                reconcileJapanStationMetadata(descriptors);
                japanStationCount = descriptors.length;
                isKyoshinLoaded = true;
                if (isKyoshinEnabled && !map.hasLayer(kyoshinLayerGroup)) map.addLayer(kyoshinLayerGroup);
                updateKyoshinMarkerSize();
                console.info(`일본 지진계 ${descriptors.length.toLocaleString()}개 관측점을 불러왔습니다.`);
            });
        japanStationsPromise.catch(error => {
            console.warn('일본 지진계 관측점 목록을 불러오지 못했습니다.', error);
            japanStationsPromise = null;
        });
    }
    return japanStationsPromise;
}

// vals[i] 는 kmoni 관측점 파일의 idx i 와 같은 순서이고, 값은 계측진도 ×10(-29 = -2.9), null 은 결측이다.
// NYJquake WSS(nied)로 일본 값이 최근에 오고 있으면 같은 관측점을 덮어쓰지 않도록 kmoni 값은 건너뛴다. nied가 끊기면 5초 뒤 kmoni로 돌아간다.
function japanNyjIsFresh() {
    return !!(window.KSH_NYJ && window.KSH_NYJ.isFresh && window.KSH_NYJ.isFresh());
}

// NYJquake WSS의 nied 관측점 값(계측진도 s)을 기존 일본 관측점 위치에 반영한다. 코드가 기존 위치 목록에 없으면 위치를 지어내지 않고 건너뛰며 개수만 돌려준다.
function applyNiedReadings(list) {
    const result = { matched: 0, unmatched: 0 };
    if (!Array.isArray(list) || japanStationCount === 0) return result;
    const reading = kyoshinReadings.BO;
    const now = new Date();
    const forShake = [];
    list.forEach(({ code, intensity }) => {
        const index = japanIndexByCode.get(code);
        if (index === undefined || !Number.isFinite(intensity)) { result.unmatched += 1; return; }
        result.matched += 1;
        if (reading.shindo[index] !== intensity || reading.ignored[index] !== false) {
            reading.shindo[index] = intensity;
            reading.ignored[index] = false;
            refreshJapanStation(index);
        }
        const key = kyoshinJapanStationKeyBySourceIndex[index];
        if (key) {
            kyoshinStationLastUpdatedAt.BO.set(key, now);
            const meta = kyoshinStationMetadata.BO.get(key);
            if (meta) forShake.push({ id: key, lat: meta.lat, lng: meta.lon, value: intensity, label: meta.region || meta.name || '' });
        }
    });
    if (forShake.length && window.KSH_SHAKE && window.KSH_SHAKE.isEnabled()) window.KSH_SHAKE.feed('kmoni', forShake);
    return result;
}

function applyJapanKmoni(data) {
    if (japanNyjIsFresh()) return;
    const vals = data && data.vals;
    if (!Array.isArray(vals)) return;
    if (vals.length !== japanStationCount) {
        if (!japanLengthMismatchWarned) {
            japanLengthMismatchWarned = true;
            console.warn(`일본 지진계 값 ${vals.length}개 / 관측점 ${japanStationCount}개가 일치하지 않아 잘못된 위치에 표시하지 않습니다.`);
        }
        return;
    }
    japanLengthMismatchWarned = false;
    const reading = kyoshinReadings.BO;
    const now = new Date();
    for (let index = 0; index < japanStationCount; index += 1) {
        const value = vals[index];
        const missing = typeof value !== 'number' || !Number.isFinite(value);
        const shindo = missing ? NaN : value / 10;
        if (!missing) {
            const key = kyoshinJapanStationKeyBySourceIndex[index];
            if (key) kyoshinStationLastUpdatedAt.BO.set(key, now);
        }
        if (reading.shindo[index] === shindo && reading.ignored[index] === missing) continue;
        reading.shindo[index] = shindo;
        reading.ignored[index] = missing;
        refreshJapanStation(index);
    }
    feedShakeDetectorJapan(vals);
}

// 약한 흔들림 감지(shake-detect.js)에 이번 스냅샷의 관측점별 계측진도를 넘긴다.
function feedShakeDetectorJapan(vals) {
    if (!window.KSH_SHAKE || !window.KSH_SHAKE.isEnabled()) return;
    const readings = [];
    for (let index = 0; index < vals.length; index += 1) {
        const value = vals[index];
        if (typeof value !== 'number' || !Number.isFinite(value)) continue;
        const key = kyoshinJapanStationKeyBySourceIndex[index];
        const meta = key && kyoshinStationMetadata.BO.get(key);
        if (!meta) continue;
        readings.push({ id: key, lat: meta.lat, lng: meta.lon, value: value / 10, label: meta.region || meta.name || '' });
    }
    window.KSH_SHAKE.feed('kmoni', readings);
}

function handleJapanMessage(event) {
    const parse = text => {
        let message;
        try { message = JSON.parse(text); } catch (error) { return; }
        japanLastMessageAt = Date.now();
        // `active` means that kmoni has detected notable shaking.  It is false
        // during ordinary background motion, but `vals` is still a complete
        // current observation snapshot and must update the markers.
        if (message && message.event === 'kmoni' && message.data) {
            applyJapanKmoni(message.data);
        }
    };
    if (typeof event.data === 'string') parse(event.data);
    else if (event.data instanceof Blob) event.data.text().then(parse).catch(() => {});
    else if (event.data instanceof ArrayBuffer) parse(new TextDecoder().decode(event.data));
}

function openJapanSocket() {
    if (!isKyoshinEnabled || !kshSourceOn('kmoni')) return;
    if (japanSocket && (japanSocket.readyState === WebSocket.OPEN || japanSocket.readyState === WebSocket.CONNECTING)) return;
    if (japanReconnectTimer) window.clearTimeout(japanReconnectTimer);
    japanReconnectTimer = null;
    try {
        const socket = new WebSocket(KSH_JAPAN_WS_URL);
        japanSocket = socket;
        japanLastMessageAt = Date.now();
        if (!japanWatchdogTimer) {
            japanWatchdogTimer = window.setInterval(() => {
                if (!isKyoshinEnabled || !japanSocket || japanSocket.readyState === WebSocket.CONNECTING) return;
                if (Date.now() - japanLastMessageAt > JAPAN_SILENCE_LIMIT_MS) {
                    console.warn('일본 지진계 데이터가 오지 않아 다시 연결합니다.');
                    const stale = japanSocket;
                    japanSocket = null;
                    try { stale.close(); } catch (error) { /* 이미 닫힘 */ }
                    japanReconnectAttempt = 0;
                    openJapanSocket();
                }
            }, 5_000);
        }
        socket.addEventListener('open', () => { if (japanSocket === socket) japanReconnectAttempt = 0; });
        socket.addEventListener('message', handleJapanMessage);
        socket.addEventListener('close', () => {
            if (japanSocket !== socket) return;
            japanSocket = null;
            if (!isKyoshinEnabled || japanReconnectTimer) return;
            japanReconnectAttempt += 1;
            japanReconnectTimer = window.setTimeout(() => { japanReconnectTimer = null; openJapanSocket(); },
                Math.min(10_000, 1_000 * japanReconnectAttempt));
        });
    } catch (error) {
        console.error('일본 지진계 WebSocket을 열지 못했습니다.', error);
    }
}

function closeJapanSocket() {
    if (window.KSH_NYJ) window.KSH_NYJ.stop();
    closeKmoniSocket();
}

function closeKmoniSocket() {
    if (japanReconnectTimer) window.clearTimeout(japanReconnectTimer);
    japanReconnectTimer = null;
    if (japanWatchdogTimer) window.clearInterval(japanWatchdogTimer);
    japanWatchdogTimer = null;
    const socket = japanSocket;
    japanSocket = null;
    if (socket) socket.close(1000, '지진계 레이어를 사용자가 끔');
}

window.addEventListener('ksh-src-change', event => {
    if (!event.detail || event.detail.name !== 'kmoni' || !isKyoshinEnabled) return;
    if (event.detail.on) openJapanSocket(); else closeKmoniSocket();
});

(function initSourceToggles() {
    const wire = () => [['src-kmoni-toggle', 'kmoni'], ['src-smalldust-toggle', 'smalldust']].forEach(([id, name]) => {
        const box = document.getElementById(id);
        if (!box) return;
        box.checked = kshSourceOn(name);
        box.addEventListener('change', () => window.KSH_SRC.set(name, box.checked));
    });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire); else wire();
})();

function startJapanSeismometers() {
    loadJapanStations().then(() => { openJapanSocket(); if (window.KSH_NYJ) window.KSH_NYJ.start(); }).catch(() => {});
}

function applyJapanReadings(update) {
    if (!update) return;
    const reading = kyoshinReadings.BO;
    const changedIndexes = new Set();

    ['shindo', 'pga', 'ignored', 'detection'].forEach(field => {
        if (!Array.isArray(update[field])) return;
        reading[field] = update[field].slice();
        update[field].forEach((_, index) => changedIndexes.add(index));
    });

    if (update.patch && typeof update.patch === 'object') {
        Object.entries(update.patch).forEach(([field, pairs]) => {
            if (!Array.isArray(pairs) || !Array.isArray(reading[field])) return;
            for (let position = 0; position + 1 < pairs.length; position += 2) {
                const index = Number(pairs[position]);
                if (!Number.isInteger(index) || index < 0) continue;
                reading[field][index] = pairs[position + 1];
                changedIndexes.add(index);
            }
        });
    }

    changedIndexes.forEach(index => {
        const stationKey = kyoshinJapanStationKeyBySourceIndex[index];
        if (stationKey) kyoshinStationLastUpdatedAt.BO.set(stationKey, new Date());
        refreshJapanStation(index);
    });
}

function copyReplayValues(values) {
    const copy = new Float32Array(values.length);
    copy.fill(Number.NaN);
    values.forEach((value, index) => {
        const numericValue = Number(value);
        if (Number.isFinite(numericValue)) copy[index] = numericValue;
    });
    return copy;
}

function copyReplayFlags(values) {
    const copy = new Uint8Array(values.length);
    values.forEach((value, index) => { copy[index] = value === true ? 1 : 0; });
    return copy;
}

function getReplayJapanCatalogId() {
    if (kyoshinReplayCurrentCatalogId !== null) return kyoshinReplayCurrentCatalogId;

    const keys = kyoshinJapanStationKeyBySourceIndex.slice();
    const signature = keys.join('\u001e');
    let catalogId = kyoshinReplayCatalogIdsBySignature.get(signature);
    if (!catalogId) {
        catalogId = kyoshinReplayNextCatalogId++;
        kyoshinReplayCatalogIdsBySignature.set(signature, catalogId);
        kyoshinReplayCatalogs.set(catalogId, keys);
    }
    kyoshinReplayCurrentCatalogId = catalogId;
    return catalogId;
}

function updateStationReplayUi() {
    const panel = document.getElementById('station-replay-panel');
    const scrubber = document.getElementById('station-replay-scrubber');
    const rangeMinutes = Number(document.getElementById('station-replay-range').value);
    const status = document.getElementById('station-replay-status');
    const startText = document.getElementById('station-replay-start');
    const currentText = document.getElementById('station-replay-current');
    const endText = document.getElementById('station-replay-end');
    const playButton = document.getElementById('station-replay-play');
    const liveButton = document.getElementById('station-replay-live');
    const formatTime = timestamp => new Date(timestamp).toLocaleTimeString('ko-KR', { hour12: false });

    if (kyoshinReplaySnapshots.length === 0) {
        scrubber.min = '0'; scrubber.max = '0'; scrubber.value = '0';
        status.textContent = isKyoshinEnabled ? '기록 수집 중…' : '지진계를 먼저 켜세요';
        startText.textContent = '--:--:--'; currentText.textContent = '--:--:--'; endText.textContent = '--:--:--';
        playButton.disabled = true; liveButton.disabled = true;
        playButton.textContent = `▶ ${STATION_REPLAY_PLAYBACK_RATE}× 재생`;
        return;
    }

    const minimumTimestamp = Date.now() - (rangeMinutes * 60 * 1_000);
    const firstIndex = Math.max(0, kyoshinReplaySnapshots.findIndex(snapshot => snapshot.timestamp >= minimumTimestamp));
    const lastIndex = kyoshinReplaySnapshots.length - 1;
    const selectedIndex = isKyoshinReplaying && Number.isInteger(kyoshinReplayActiveIndex)
        ? Math.max(firstIndex, Math.min(lastIndex, kyoshinReplayActiveIndex))
        : lastIndex;
    const firstSnapshot = kyoshinReplaySnapshots[firstIndex];
    const selectedSnapshot = kyoshinReplaySnapshots[selectedIndex];
    const lastSnapshot = kyoshinReplaySnapshots[lastIndex];
    const availableMinutes = Math.max(0, Math.floor((lastSnapshot.timestamp - firstSnapshot.timestamp) / 60_000));

    scrubber.min = String(firstIndex);
    scrubber.max = String(lastIndex);
    scrubber.value = String(selectedIndex);
    startText.textContent = formatTime(firstSnapshot.timestamp);
    currentText.textContent = formatTime(selectedSnapshot.timestamp);
    endText.textContent = formatTime(lastSnapshot.timestamp);
    status.textContent = isKyoshinReplaying
        ? `과거 재생 중 · ${formatTime(selectedSnapshot.timestamp)}`
        : `${availableMinutes}분 기록 · 현재`;
    playButton.disabled = lastIndex <= firstIndex;
    liveButton.disabled = !isKyoshinReplaying;
    playButton.textContent = kyoshinReplayAnimationId
        ? '❚❚ 일시정지'
        : `▶ ${STATION_REPLAY_PLAYBACK_RATE}× 재생`;

    if (panel.hidden) return;
}

function captureKyoshinReplaySnapshot() {
    kyoshinReplayCaptureTimer = null;
    if (!isKyoshinEnabled || !isKyoshinLoaded) return;

    const timestamp = Date.now();
    kyoshinReplaySnapshots.push({
        timestamp,
        ks: copyReplayValues(kyoshinReadings.KS),
        or: copyReplayValues(kyoshinReadings.OR),
        japanCatalogId: getReplayJapanCatalogId(),
        japanShindo: copyReplayValues(kyoshinReadings.BO.shindo),
        japanIgnored: copyReplayFlags(kyoshinReadings.BO.ignored)
    });
    kyoshinReplayLastCaptureAt = timestamp;

    const oldestAllowedTimestamp = timestamp - STATION_REPLAY_MAX_AGE_MS;
    while (kyoshinReplaySnapshots.length > 0 && kyoshinReplaySnapshots[0].timestamp < oldestAllowedTimestamp) {
        kyoshinReplaySnapshots.shift();
    }
    updateStationReplayUi();
}

function scheduleKyoshinReplaySnapshot() {
    if (!isKyoshinEnabled || !isKyoshinLoaded || kyoshinReplayCaptureTimer) return;
    const elapsed = Date.now() - kyoshinReplayLastCaptureAt;
    const delay = Math.max(80, STATION_REPLAY_SAMPLE_MS - elapsed);
    kyoshinReplayCaptureTimer = window.setTimeout(captureKyoshinReplaySnapshot, delay);
}

function applyReplaySnapshot(snapshot) {
    snapshot.ks.forEach((value, index) => setStationStyle('KS', index, getKoreaSeismometerColor(value), getKoreaSeismometerIntensity(value)));
    snapshot.or.forEach((value, index) => setStationStyle('OR', index, getKoreaSeismometerColor(value), getKoreaSeismometerIntensity(value)));

    const japanKeys = kyoshinReplayCatalogs.get(snapshot.japanCatalogId) || [];
    snapshot.japanShindo.forEach((value, index) => {
        const stationKey = japanKeys[index];
        if (!stationKey) return;
        const color = snapshot.japanIgnored[index] === 1
            ? 'transparent'
            : getJapanSeismometerColor(value);
        setJapanStationStyleByKey(stationKey, color, snapshot.japanIgnored[index] === 1 ? NaN : value);
    });
}

function stopStationReplayPlayback() {
    if (kyoshinReplayAnimationId !== null) window.cancelAnimationFrame(kyoshinReplayAnimationId);
    kyoshinReplayAnimationId = null;
}

function viewKyoshinReplaySnapshot(index) {
    const snapshot = kyoshinReplaySnapshots[index];
    if (!snapshot) return;

    stopStationReplayPlayback();
    isKyoshinReplaying = true;
    kyoshinReplayActiveIndex = index;
    applyReplaySnapshot(snapshot);
    updateStationReplayUi();
}

function restoreLiveKyoshinView() {
    stopStationReplayPlayback();
    isKyoshinReplaying = false;
    kyoshinReplayActiveIndex = null;
    ['KS', 'OR'].forEach(group => kyoshinReadings[group].forEach((_, index) => refreshKoreanStation(group, index)));
    kyoshinJapanStationKeyBySourceIndex.forEach((_, index) => refreshJapanStation(index));
    updateStationReplayUi();
}

function playKyoshinReplay() {
    if (kyoshinReplaySnapshots.length < 2) return;
    if (kyoshinReplayAnimationId !== null) {
        stopStationReplayPlayback();
        updateStationReplayUi();
        return;
    }

    const scrubber = document.getElementById('station-replay-scrubber');
    const firstIndex = Number(scrubber.min);
    const lastIndex = Number(scrubber.max);
    let index = isKyoshinReplaying && Number.isInteger(kyoshinReplayActiveIndex)
        ? kyoshinReplayActiveIndex
        : firstIndex;
    if (index >= lastIndex) index = firstIndex;
    viewKyoshinReplaySnapshot(index);

    const startedAt = performance.now();
    const startTimestamp = kyoshinReplaySnapshots[index].timestamp;
    const frame = now => {
        const targetTimestamp = startTimestamp + ((now - startedAt) * STATION_REPLAY_PLAYBACK_RATE);
        while (index < lastIndex && kyoshinReplaySnapshots[index + 1].timestamp <= targetTimestamp) index += 1;
        if (index !== kyoshinReplayActiveIndex) {
            kyoshinReplayActiveIndex = index;
            applyReplaySnapshot(kyoshinReplaySnapshots[index]);
            updateStationReplayUi();
        }
        if (index >= lastIndex) {
            restoreLiveKyoshinView();
            return;
        }
        kyoshinReplayAnimationId = window.requestAnimationFrame(frame);
    };
    kyoshinReplayAnimationId = window.requestAnimationFrame(frame);
    updateStationReplayUi();
}

function handleKyoshinMessage(event) {
    const parseMessage = text => {
        let data;
        try {
            data = JSON.parse(text);
        } catch (error) {
            console.warn('지진계 WebSocket 메시지를 해석하지 못했습니다.', error);
            return;
        }

        kyoshinLastMessageAt = Date.now();
        if (data.KS && (Array.isArray(data.KS.mmi) || Array.isArray(data.KS.patch?.mmi))) {
            kyoshinLastKoreaAt = kyoshinLastMessageAt;
        }
        if (data.type === 'meta' && data.STATIONS) buildKyoshinStations(data.STATIONS);
        applyKoreanReadings('KS', data.KS);
        applyKoreanReadings('OR', data.OR);
    };

    if (typeof event.data === 'string') {
        parseMessage(event.data);
    } else if (event.data instanceof Blob) {
        event.data.text().then(parseMessage).catch(error => {
            console.warn('지진계 WebSocket 바이너리 메시지를 읽지 못했습니다.', error);
        });
    } else if (event.data instanceof ArrayBuffer) {
        parseMessage(new TextDecoder().decode(event.data));
    }
}

// 연결은 열려 있는데 데이터가 오지 않는 "반쯤 끊긴" 소켓을 감지해 강제로 재접속한다.
const KYOSHIN_SILENCE_LIMIT_MS = 30_000;
const KYOSHIN_KOREA_SILENCE_LIMIT_MS = 90_000;
let kyoshinLastMessageAt = 0;
let kyoshinLastKoreaAt = 0;
let kyoshinWatchdogTimer = null;

function forceKyoshinReconnect(reason) {
    console.warn('지진계 연결을 다시 시작합니다:', reason);
    const socket = kyoshinSocket;
    kyoshinSocket = null;
    if (socket) {
        try { socket.close(); } catch (error) { /* 이미 닫힘 */ }
    }
    kyoshinReconnectAttempt = 0;
    cancelKyoshinReconnect();
    openKyoshinSocket();
}

function checkKyoshinWatchdog() {
    if (!isKyoshinEnabled || !kyoshinSocket) return;
    if (kyoshinSocket.readyState === WebSocket.CONNECTING) return;
    const now = Date.now();
    if (now - kyoshinLastMessageAt > KYOSHIN_SILENCE_LIMIT_MS) {
        forceKyoshinReconnect('메시지 없음');
    } else if (now - kyoshinLastKoreaAt > KYOSHIN_KOREA_SILENCE_LIMIT_MS) {
        forceKyoshinReconnect('한국 지진계 데이터 없음');
        kyoshinLastKoreaAt = now;
    }
}

function startKyoshinWatchdog() {
    if (kyoshinWatchdogTimer) return;
    kyoshinWatchdogTimer = window.setInterval(checkKyoshinWatchdog, 5_000);
}

function stopKyoshinWatchdog() {
    if (kyoshinWatchdogTimer) window.clearInterval(kyoshinWatchdogTimer);
    kyoshinWatchdogTimer = null;
}

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isKyoshinEnabled) checkKyoshinWatchdog();
});
window.addEventListener('online', () => {
    if (isKyoshinEnabled) forceKyoshinReconnect('네트워크 복구');
});

function cancelKyoshinReconnect() {
    if (kyoshinReconnectTimer) window.clearTimeout(kyoshinReconnectTimer);
    kyoshinReconnectTimer = null;
}

function scheduleKyoshinReconnect() {
    if (!isKyoshinEnabled || kyoshinReconnectTimer) return;

    kyoshinReconnectAttempt += 1;
    const delay = Math.min(10_000, 1_000 * kyoshinReconnectAttempt);
    kyoshinReconnectTimer = window.setTimeout(() => {
        kyoshinReconnectTimer = null;
        openKyoshinSocket();
    }, delay);
}

function openKyoshinSocket() {
    if (!isKyoshinEnabled) return;
    if (kyoshinSocket && (kyoshinSocket.readyState === WebSocket.OPEN || kyoshinSocket.readyState === WebSocket.CONNECTING)) return;

    cancelKyoshinReconnect();
    const toggle = document.getElementById('kyoshin-toggle');
    toggle.title = '한국·일본 지진계 서버에 연결 중입니다.';

    try {
        const socket = new WebSocket(kyoshinUseRelay ? KSH_SEISMOMETER_RELAY_URL : KSH_SEISMOMETER_WS_URL);
        let gotData = false;
        const openedAt = Date.now();
        kyoshinSocket = socket;
        kyoshinLastMessageAt = Date.now();
        kyoshinLastKoreaAt = Date.now();
        startKyoshinWatchdog();

        socket.addEventListener('open', () => {
            if (kyoshinSocket !== socket) return;
            kyoshinReconnectAttempt = 0;
            toggle.title = '한국·일본 지진계가 실시간으로 연결되었습니다.';
        });

        socket.addEventListener('message', event => { gotData = true; kyoshinDirectFailures = 0; handleKyoshinMessage(event); });

        socket.addEventListener('error', () => {
            if (kyoshinSocket === socket) {
                toggle.title = '한국·일본 지진계 연결 오류: 자동으로 재시도합니다.';
            }
        });

        socket.addEventListener('close', () => {
            if (kyoshinSocket !== socket) return;
            kyoshinSocket = null;
            // 직접 연결이 데이터 없이 5초 안에 두 번 끊기면 중계로 바꾼다. 중계도 안 되면 직접 연결로 되돌려 번갈아 시도한다.
            if (!gotData && Date.now() - openedAt < 5000) {
                kyoshinDirectFailures += 1;
                if (kyoshinDirectFailures >= 2) { kyoshinUseRelay = !kyoshinUseRelay; kyoshinDirectFailures = 0; }
            }
            if (isKyoshinEnabled) {
                toggle.title = '한국·일본 지진계 연결이 끊겼습니다. 자동으로 재접속합니다.';
                scheduleKyoshinReconnect();
            }
        });
    } catch (error) {
        console.error('지진계 WebSocket을 열지 못했습니다.', error);
        scheduleKyoshinReconnect();
    }
}

function closeKyoshinSocket() {
    cancelKyoshinReconnect();
    stopKyoshinWatchdog();
    if (!kyoshinSocket) return;

    const socket = kyoshinSocket;
    kyoshinSocket = null;
    socket.close(1000, '지진계 레이어를 사용자가 끔');
}

document.getElementById('kyoshin-toggle').addEventListener('click', function() {
    isKyoshinEnabled = !isKyoshinEnabled;
    setStationLegendVisible(isKyoshinEnabled);
    if (isKyoshinEnabled) {
        this.innerText = '지진계 켜짐';
        this.dataset.on = 'true';

        map.addLayer(kyoshinLayerGroup);
        updateKyoshinMarkerSize();
        openKyoshinSocket();
        startJapanSeismometers();
    } else {
        this.innerText = '지진계 꺼짐';
        this.dataset.on = 'false';

        map.removeLayer(kyoshinLayerGroup);
        // Pending old points belong to the same layer group and their timers
        // will discard them shortly. Keep the current points intact so the
        // next toggle does not need to recreate the whole network.
        kyoshinRetiredMarkerSets.clear();
        if (kyoshinReplayCaptureTimer) window.clearTimeout(kyoshinReplayCaptureTimer);
        kyoshinReplayCaptureTimer = null;
        restoreLiveKyoshinView();
        closeKyoshinSocket();
        closeJapanSocket();
    }

});

// ============================================
// 실시간 지진계 처리 파트 끝
// ============================================

// EEW 화면(eew-board.js)이 부르는 "지금 흔들리는 관측점" 공급자. 진도 0.5(표시 1) 이상만 돌려준다.
(window.KSH_LIVE = window.KSH_LIVE || { providers: [] }).providers.push(function kyoshinLiveStations(members) {
    const out = [];
    const bo = kyoshinReadings.BO;
    if (Array.isArray(bo.shindo)) {
        bo.shindo.forEach((shindo, index) => {
            const key = kyoshinJapanStationKeyBySourceIndex[index];
            if (!(shindo >= 0.5 || (members && members.has(key))) || (bo.ignored && bo.ignored[index])) return;
            const meta = key && kyoshinStationMetadata.BO.get(key);
            if (!meta) return;
            out.push({ key, country: 'JP', system: 'jma', value: shindo, label: seismometerIntensityLabel(shindo) || '0', color: getJapanSeismometerColor(shindo), region: koRegionName(meta.region), name: koStationName(meta.name) });
        });
    }
    kyoshinReadings.KS.forEach((mmi, index) => {
        const value = getKoreaSeismometerIntensity(mmi);
        if (!(value >= 0.5 || (members && members.has(`KS${index}`)))) return;
        const meta = kyoshinStationMetadata.KS[index];
        if (!meta) return;
        out.push({ key: `KS${index}`, country: 'KR', mmi: (value / 0.72) + 1, system: 'kma', value, label: seismometerIntensityLabel(value) || '0', color: getKoreaSeismometerColor(mmi), region: meta.region || '', name: meta.name || '' });
    });
    return out;
});

// ─────────────────────────────────────────────────────────────
// 대만 지진계 (구 tw.js · exptech-rts.js를 이 파일로 합침)
// ─────────────────────────────────────────────────────────────

// 대만 관측점 상세 창: 열려 있는 동안 1초마다 값과 갱신 시각을 최신으로 바꾼다. build()가 { place, value, updated(Date|null), rows }를 돌려준다.
let liveDetailState = null;
let liveDetailTimer = null;
function paintLiveDetail(first) {
    const data = liveDetailState.build();
    const updated = data.updated instanceof Date ? `${Math.max(0, Math.round((Date.now() - data.updated.getTime()) / 1000))}초 전` : '정보 없음';
    if (!first) {
        const value = document.getElementById('live-detail-value');
        const stamp = document.getElementById('live-detail-updated');
        if (value) value.textContent = data.value;
        if (stamp) stamp.textContent = `갱신 ${updated}`;
        return;
    }
    openDetailPanel('지진계 관측소', `
        <div class="detail-place" data-live-station="${escapeHtml(liveDetailState.token)}">${escapeHtml(data.place)}</div>
        <div class="detail-primary"><span id="live-detail-value">${escapeHtml(data.value)}</span><span id="live-detail-updated">갱신 ${updated}</span></div>
        <dl class="detail-grid">${data.rows.map(([name, text]) => `<div><dt>${escapeHtml(name)}</dt><dd>${escapeHtml(text)}</dd></div>`).join('')}</dl>
    `);
}
function showLiveStationDetail(token, build) {
    if (typeof openDetailPanel !== 'function') return;
    liveDetailState = { token, build };
    paintLiveDetail(true);
    if (!liveDetailTimer) {
        liveDetailTimer = window.setInterval(() => {
            const open = liveDetailState && document.querySelector(`[data-live-station="${CSS.escape(liveDetailState.token)}"]`);
            if (!open) { liveDetailState = null; window.clearInterval(liveDetailTimer); liveDetailTimer = null; return; }
            paintLiveDetail(false);
        }, 1000);
    }
}

// v0.51.0 때의 대만 CWA 지진계 색(PGA gal 임계값 표). "기존 방식"에서 그대로 쓴다.
const LEGACY_TAIWAN_PGA_COLORS = [
    [0.001, '#0006D2'], [0.2, '#0064E1'], [0.35, '#00A4AD'], [0.5, '#00C096'], [0.66, '#99FE16'], [0.8, '#E9FF03'],
    [1.0, '#FCFF00'], [1.5, '#FFF000'], [2.5, '#FFE000'], [4.0, '#ffd900'], [8.0, '#ffa600'], [11.0, '#ff9900'],
    [25.0, '#ff7300'], [75.0, '#ff4800'], [80.0, '#FC3100'], [140.0, '#F60500'], [340.0, '#CD0000'], [600.0, '#B20000']
];
function legacyTaiwanPgaColor(pga) {
    let picked = 'transparent';
    LEGACY_TAIWAN_PGA_COLORS.forEach(([limit, color]) => { if (pga >= limit) picked = color; });
    return picked;
}

// 대만 지진계 색: 일본과 따로 정한다. 새 방식은 PGA 0gal을 일본 -3, 0.8gal(대만 0급 끝)을 일본 0으로 맞춰
// 0급 구간 안에서도 어두운 남색→청록으로 변하고, 그 위는 대만 계급 경계에 맞춘 진도로 칠한다.
function getTaiwanSeismometerColor(pga) {
    if (stationColorMode !== 'new') return Number.isFinite(pga) ? legacyTaiwanPgaColor(pga) : 'transparent';
    if (!Number.isFinite(pga)) return 'transparent';
    if (stationColorMode === 'new') {
        const intensity = pga <= 0.8 ? -3 + (3 * Math.max(0, pga)) / 0.8 : taiwanPgaToIntensity(pga);
        return colourForIntensity(intensity, JAPAN_DIM_ANCHORS);
    }
}

// ── ExpTech TREM 실시간 관측점 ──
// ExpTech(대만 TREM) 실시간 관측점을 지도에 표시한다. 약 0.5초마다 관측점별 연속 진도(i)가 들어온다.
// 설정창 체크박스로 켜고 끄며 선택은 기억한다. 켠 동안만 SSE에 연결한다.
// 데이터는 비상업 사용 조건이다(출처 표기 필수, 공식 정보 아님). 설정창과 툴팁에 그렇게 밝힌다.
(() => {
    'use strict';

    const STORAGE_KEY = 'ksh-exptech-rts';
    const STREAM_URL = 'https://api.lb.exptech.dev/api/v1/trem/sse/rts?mode=live';
    const STATION_URL = 'https://static.core-tnn1.exptech.dev/resource/station';
    const STALE_MS = 30_000;
    const RENDER_MS = 1500;
    const QUIET = 0.5;

    // 순수 함수(테스트 대상): 관측점 목록(CSV 텍스트)에서 id별 좌표를 뽑는다. 작동 중(work=1)이고 좌표가 있는 것만.
    function parseStationCsv(text) {
        const map = new Map();
        const [header, ...lines] = String(text || '').trim().split('\n');
        if (!header) return map;
        const cols = header.trim().split(',');
        lines.forEach(line => {
            const values = line.trim().split(',');
            const row = Object.fromEntries(cols.map((col, index) => [col, values[index]]));
            const lat = Number(row.lat);
            const lng = Number(row.lon);
            if (!row.id || row.lat === '' || row.lon === '' || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
            if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || (Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01)) return;
            if (row.work !== undefined && row.work !== '1') return;
            map.set(row.id, { lat, lng });
        });
        return map;
    }

    // 순수 함수: RTS 한 건(JSON 텍스트)을 관측값 목록으로 바꾼다. 좌표를 모르는 관측점과 신호 없음(i ≤ -3)은 뺀다.
    function parseSnapshot(text, stations) {
        let data;
        try { data = JSON.parse(text); } catch (error) { return []; }
        const source = data && typeof data === 'object' ? data.stations : null;
        if (!source || typeof source !== 'object') return [];
        const out = [];
        Object.entries(source).forEach(([id, entry]) => {
            const known = stations && stations.get(id);
            const intensity = Number(entry && entry.i);
            if (!known || !Number.isFinite(intensity) || intensity <= -3) return;
            const pga = Number(entry.pga);
            out.push({ id, lat: known.lat, lng: known.lng, intensity, pga: entry.pga !== undefined && Number.isFinite(pga) ? pga : null, alert: entry.alert === 1 });
        });
        return out;
    }

    const api = { parseStationCsv, parseSnapshot };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_EXPTECH_RTS = api;

    // NYJquake WSS(palert·exptech)의 대만 관측점 값을 같은 지도 층에 넣는다. 값은 서버가 준 진도(s)를 그대로 쓰고 색도 일본식 연속 팔레트로 칠한다.
    api.isWanted = () => wanted;
    api.ingest = (list, at) => {
        if (!wanted || !Array.isArray(list) || !list.length) return;
        list.forEach(item => {
            stations.set(item.id, { lat: item.lat, lng: item.lng });
            readings.set(item.id, { id: item.id, lat: item.lat, lng: item.lng, intensity: item.intensity, pga: null, shownPga: item.pga, alert: false, at, wss: true, author: item.author });
        });
        if (!renderTimer) renderTimer = setInterval(render, RENDER_MS);
        if (window.KSH_SHAKE) window.KSH_SHAKE.feed('nyj-tw', list.map(item => ({ id: item.id, lat: item.lat, lng: item.lng, value: item.intensity })), at);
    };
    // WSS 연결이 끝났고 TREM SSE를 쓰지 않을 때 대만 층을 치운다.
    api.release = () => { if (!wanted) stop(); };

    const getMapInstance = () => (typeof map !== 'undefined' ? map : null);
    const readings = new Map();
    const markers = new Map();
    let layer = null;
    let source = null;
    let renderTimer = null;
    let retryTimer = null;
    let watchdog = null;
    let retry = 0;
    let wanted = false;
    let stations = new Map();
    let stationsLoaded = false;

    async function loadStations() {
        if (stationsLoaded) return;
        stationsLoaded = true;
        try {
            const response = await fetch(STATION_URL);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            stations = parseStationCsv(await response.text());
        } catch (error) {
            stationsLoaded = false;
            console.warn('ExpTech 관측점 목록 수신 실패:', error);
        }
    }

    // 각 이벤트의 data는 gzip 압축 후 base64로 온다.
    async function decodeData(b64) {
        const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
        return new Response(stream).text();
    }

    (window.KSH_LIVE = window.KSH_LIVE || { providers: [] }).providers.push(members => {
        const now = Date.now();
        const out = [];
        readings.forEach((reading, id) => {
            const effective = effectiveIntensity(reading);
            if (now - reading.at > 10_000 || !(effective >= 0.5 || (members && members.has(id)))) return;
            out.push({ key: id, country: 'TW', system: 'jma', value: effective, label: (typeof seismometerIntensityLabel === 'function' ? seismometerIntensityLabel(effective) : String(Math.round(effective))) || '0', color: reading.pga !== null && reading.pga !== undefined && stationColorMode === 'new' ? getTaiwanSeismometerColor(reading.pga) : colorFor(reading.intensity), region: '대만 TREM', name: id });
        });
        return out;
    });

    function readPreference() { try { return localStorage.getItem(STORAGE_KEY) === '1'; } catch (error) { return false; } }
    function savePreference(on) { try { localStorage.setItem(STORAGE_KEY, on ? '1' : '0'); } catch (error) { /* 저장 불가 */ } }

    // 대만 진도는 0급(0.8gal 미만)부터 시작하므로, PGA가 있으면 대만 계급 경계로 바꾼 값을 쓴다(없으면 TREM 연속 진도 그대로).
    function effectiveIntensity(reading) {
        return reading.pga !== null && reading.pga !== undefined && typeof taiwanPgaToIntensity === 'function' ? taiwanPgaToIntensity(reading.pga) : reading.intensity;
    }

    function colorFor(intensity) {
        if (intensity < QUIET) return '#6b7785';
        if (typeof getJapanSeismometerColor === 'function') return getJapanSeismometerColor(intensity);
        return intensity >= 4 ? '#e5383b' : intensity >= 2 ? '#ffd23f' : '#4dabf7';
    }

    function render() {
        const instance = getMapInstance();
        if (!instance || !window.L) return;
        if (!layer) layer = L.layerGroup().addTo(instance);
        const now = Date.now();
        readings.forEach((reading, id) => {
            if (now - reading.at > STALE_MS) {
                (markers.get(id) || []).forEach(marker => layer.removeLayer(marker));
                markers.delete(id);
                readings.delete(id);
                return;
            }
            const effective = effectiveIntensity(reading);
            const quiet = effective < QUIET;
            const wssPga = reading.wss && reading.shownPga !== null && reading.shownPga !== undefined ? reading.shownPga : null;
            const style = reading.wss
                // NYJquake 값은 원래 대만 지진계와 같은 모양(테두리 없음, 확대 단계별 크기, PGA 색)으로 그린다.
                ? { fillColor: wssPga !== null ? getTaiwanSeismometerColor(wssPga) : getJapanSeismometerColor(reading.intensity), radius: Math.max(1.0, (map.getZoom() * 0.8) - 1.5), fillOpacity: 1.0, color: 'transparent', weight: 0 }
                : { fillColor: reading.pga !== null && reading.pga !== undefined && stationColorMode === 'new' ? getTaiwanSeismometerColor(reading.pga) : colorFor(reading.intensity), radius: quiet ? 3 : 6, fillOpacity: quiet ? 0.6 : 0.95 };
            const tip = reading.wss
                ? `대만 관측점 ${id.replace(/^[a-z]+:/, '')}<br>계측진도 ${reading.intensity.toFixed(1)}${reading.shownPga !== null && reading.shownPga !== undefined ? ` · PGA ${reading.shownPga.toFixed(2)} gal` : ''}<br><small>출처: NYJquake (${reading.author}) · 비공식</small>`
                : `대만 TREM 관측점 ${id}<br>연속 진도 ${reading.intensity.toFixed(1)}`
                + (reading.pga === null ? '' : ` · PGA ${reading.pga.toFixed(2)} gal`)
                + '<br><small>출처: ExpTech Studio TREM · 비상업 · 비공식</small>';
            const set = markers.get(id);
            if (!set) {
                markers.set(id, [-360, 0, 360].map(offset => L.circleMarker([reading.lat, reading.lng + offset], {
                    ...style, ...(reading.wss ? {} : { color: '#0b0f14', weight: 0.8 })
                }).bindTooltip(tip, { direction: 'top' }).on('click', () => showDetail(id)).addTo(layer)));
            } else {
                set.forEach(marker => { marker.setStyle(style); marker.setTooltipContent(tip); });
            }
        });
    }

    // 관측점을 누르면 상세 창을 열고, 창이 열려 있는 동안 값과 갱신 시각을 계속 바꾼다.
    function showDetail(id) {
        const known = stations.get(id);
        if (!known) return;
        showLiveStationDetail(`TW:TREM:${id}`, () => {
            const reading = readings.get(id);
            const intensity = reading ? effectiveIntensity(reading) : NaN;
            return {
                place: `🇹🇼 대만 지진계 · ${id}`,
                value: reading ? `계측진도 ${intensity.toFixed(2)}${seismometerIntensityLabel(intensity) ? ` · 진도 ${seismometerIntensityLabel(intensity)}` : ''}` : '수신 대기',
                updated: reading ? new Date(reading.at) : null,
                rows: [['관측소 코드', id], ['관측망', reading && reading.wss ? `NYJquake (${reading.author})` : 'TREM (ExpTech)'], ['PGA', reading && reading.pga !== null ? `${reading.pga.toFixed(2)} gal` : (reading && reading.shownPga !== null && reading.shownPga !== undefined ? `${reading.shownPga.toFixed(2)} gal` : '정보 없음')], ['위도', `${known.lat.toFixed(4)}°`], ['경도', `${known.lng.toFixed(4)}°`]]
            };
        });
    }

    function scheduleRetry() {
        if (!wanted || retryTimer) return;
        retry += 1;
        // 문서 권장: 3초에서 시작해 두 배씩 늘려 최대 60초(+무작위 지연).
        const wait = Math.min(60_000, 3_000 * 2 ** (retry - 1)) + Math.random() * 1_000;
        retryTimer = setTimeout(() => { retryTimer = null; connect(); }, wait);
    }

    function closeSource() {
        clearInterval(watchdog); watchdog = null;
        if (source) { source.onerror = null; source.close(); source = null; }
    }

    function connect() {
        if (!wanted || source) return;
        let lastByte = Date.now();
        try { source = new EventSource(STREAM_URL); } catch (error) { source = null; scheduleRetry(); return; }
        source.addEventListener('info', () => { retry = 0; lastByte = Date.now(); });
        source.addEventListener('trem.rts.v1', async event => {
            lastByte = Date.now();
            try {
                const text = await decodeData(event.data);
                const at = Date.now();
                const parsed = parseSnapshot(text, stations);
                parsed.forEach(reading => readings.set(reading.id, { ...reading, at }));
                // 약한 흔들림 감지에도 넘긴다(대만 관측점은 0.5초마다 오므로 감지기가 1초 간격으로만 판정한다).
                if (window.KSH_SHAKE) window.KSH_SHAKE.feed('trem', parsed.map(reading => ({ id: reading.id, lat: reading.lat, lng: reading.lng, value: reading.intensity })), at);
            } catch (error) { /* 깨진 한 건은 건너뜀 */ }
        });
        source.addEventListener('close', () => { closeSource(); scheduleRetry(); });
        // 서버는 30초마다 ping(주석 줄)을 보내 EventSource에는 보이지 않으므로, 90초 동안 아무 이벤트가 없으면 끊긴 것으로 본다.
        watchdog = setInterval(() => { if (Date.now() - lastByte > 90_000) { closeSource(); scheduleRetry(); } }, 10_000);
        source.onerror = () => {
            // 200이 아닌 응답이면 EventSource가 스스로 닫히므로 직접 다시 연결한다.
            if (source && source.readyState === 2) { closeSource(); scheduleRetry(); }
        };
    }

    function start() {
        wanted = true;
        loadStations().finally(() => connect());
        if (!renderTimer) renderTimer = setInterval(render, RENDER_MS);
    }

    function stop() {
        wanted = false;
        clearTimeout(retryTimer); retryTimer = null;
        clearInterval(renderTimer); renderTimer = null;
        closeSource();
        const instance = getMapInstance();
        if (layer && instance) instance.removeLayer(layer);
        layer = null;
        markers.clear();
        readings.clear();
        retry = 0;
    }

    function init() {
        const checkbox = document.getElementById('exptech-rts-toggle');
        if (!checkbox) return;
        checkbox.checked = readPreference();
        checkbox.addEventListener('change', () => {
            savePreference(checkbox.checked);
            if (checkbox.checked) start(); else stop();
        });
        if (checkbox.checked) setTimeout(start, 900);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();

// 대만 PGA(gal)를 일본식 연속 진도(0.5=진도 1 경계)로 바꾼다. 계급 경계(0.8, 2.5, 8, 25, 80, 140, 250, 440, 800gal) 사이는 로그로 이어 붙인다.
const TAIWAN_PGA_STEPS = [[0.8, 0.5], [2.5, 1.5], [8, 2.5], [25, 3.5], [80, 4.5], [140, 5.0], [250, 5.5], [440, 6.0], [800, 6.5]];
function taiwanPgaToIntensity(pga) {
    if (!(pga > 0)) return -3;
    const steps = TAIWAN_PGA_STEPS;
    if (pga <= steps[0][0]) return Math.max(-3, steps[0][1] + Math.log10(pga / steps[0][0]) / Math.log10(steps[1][0] / steps[0][0]));
    for (let i = 1; i < steps.length; i += 1) {
        if (pga <= steps[i][0]) {
            const [p0, v0] = steps[i - 1]; const [p1, v1] = steps[i];
            return v0 + ((Math.log10(pga / p0) / Math.log10(p1 / p0)) * (v1 - v0));
        }
    }
    return Math.min(7, 6.5 + Math.log10(pga / 800) / Math.log10(2) * 0.5);
}

// ── 대만 CWA PGA 지진계 ('지진계' 켜기 버튼에 연동) ──
document.addEventListener('DOMContentLoaded', () => {
    if (typeof map === 'undefined' || !map || !window.L) return;
        // 대만 지진계 레이어는 유지하되, 별도 상태창은 표시하지 않는다.
        // 1. 대만 지진계용 전역 변수 설정
        let ttsMarkers = {};
        const ttsStationInfo = {};
        const ttsLatest = {};
        let ttsLayerGroup = L.layerGroup();
        // 진도 1 이상(CWA 가속도 기준 0.8gal 이상)인 관측소는 숫자 마커로 보여준다.
        const ttsBadgeSet = createStationBadgeSet(ttsLayerGroup, { interactive: false });
        function taiwanPgaLabel(pga) {
            if (!Number.isFinite(pga) || pga < 0.8) return null;
            if (pga < 2.5) return '1';
            if (pga < 8) return '2';
            if (pga < 25) return '3';
            if (pga < 80) return '4';
            if (pga < 140) return '5-';
            if (pga < 250) return '5+';
            if (pga < 440) return '6-';
            if (pga < 800) return '6+';
            return '7';
        }
        let isTtsLoaded = false;
        let ttsTimeoutId = null;
        let isTtsEnabled = false;
        let ttsEmptyCount = 0;
        // 대만 서버가 빈 응답을 3번 연속 주면 버튼에 "대만 응답 없음"을 표시한다(점검·장애 구분용).
        const markTtsStatus = down => { const button = document.getElementById('kyoshin-toggle'); if (!button) return; if (down) button.dataset.twStatus = 'down'; else delete button.dataset.twStatus; };

        window.addEventListener('ksh-src-change', event => {
            if (!event.detail || event.detail.name !== 'smalldust' || !isTtsEnabled || !isTtsLoaded) return;
            clearTimeout(ttsTimeoutId);
            ttsTimeoutId = null;
            if (event.detail.on) fetchTTSRealTime(); else { ttsEmptyCount = 0; markTtsStatus(false); }
        });

        // 2. 기존 "지진계 끄기/켜기" 버튼에 대만 기능 연동 (이중 리스너 방식)
        const ttsToggle = document.getElementById('kyoshin-toggle');
        if (ttsToggle) ttsToggle.addEventListener('click', function() {
            // 기존 일본 지진계 이벤트가 버튼 글자를 바꿀 시간을 살짝(50ms) 기다림
            setTimeout(() => {
                isTtsEnabled = this.innerText.includes('켜짐');
            
                if (isTtsEnabled) {
                    map.addLayer(ttsLayerGroup);
                    // 최초 1회만 CSV 로드, 이후엔 실시간 통신만 재개
                    if (!isTtsLoaded) {
                        loadTTSCSV();
                    } else {
                        fetchTTSRealTime();
                    }
                } else {
                    map.removeLayer(ttsLayerGroup);
                    clearTimeout(ttsTimeoutId); // 통신 중단
                    ttsEmptyCount = 0; markTtsStatus(false);
                }
            }, 50);
        });

        function showTaiwanPgaDetail(stationId) {
            const info = ttsStationInfo[stationId];
            if (!info) return;
            showLiveStationDetail(`TW:CWA:${stationId}`, () => {
                const latest = ttsLatest[stationId];
                const label = latest ? taiwanPgaLabel(latest.pga) : null;
                return {
                    place: `🇹🇼 대만 지진계 · ${stationId}`,
                    value: latest ? `PGA ${latest.pga.toFixed(2)} gal${label ? ` · 진도 ${label}` : ''}` : '수신 대기',
                    updated: latest ? new Date(latest.at) : null,
                    rows: [['관측소 코드', stationId], ['관측망', 'CWA (대만 중앙기상서)'], ['위도', `${info.lat.toFixed(4)}°`], ['경도', `${info.lon.toFixed(4)}°`]]
                };
            });
        }

        // 3. 지도 줌(Zoom) 변경 시 대만 마커 크기 조절
        function getDynamicTtsRadius() {
            const zoom = map.getZoom();
            return Math.max(1.0, (zoom * 0.8) - 1.5);
        }

        map.on('zoomend', function() {
            if (isTtsEnabled && isTtsLoaded) {
                const newRadius = getDynamicTtsRadius();
                for (let id in ttsMarkers) {
                    ttsMarkers[id].forEach(m => m.setRadius(newRadius));
                }
            }
        });

        // 4. FFF.csv 파싱 및 초기 마커 생성 함수
        function loadTTSCSV() {
            fetch('public/FFF.csv')
                .then(res => res.text())
                .then(csvText => {
                    Papa.parse(csvText, {
                        header: true, skipEmptyLines: true,
                        complete: function(results) {
                            let count = 0;
                            results.data.forEach(row => {
                                const lat = parseFloat(row.lat || row.LAT);
                                const lon = parseFloat(row.lon || row.lng || row.LON);
                                const stationId = (row.station || row.STATION || "").trim().toUpperCase();
                                const endAt = String(row.end_at || row.END_AT || "");

                                if (!isNaN(lat) && !isNaN(lon) && stationId && endAt.startsWith('9999')) {
                                    const markersForPoint = [];
                                    // 무한 스크롤 맵 대응 (-360, 0, 360)
                                    [-360, 0, 360].forEach(offset => {
                                        const m = L.circleMarker([lat, lon + offset], {
                                            radius: getDynamicTtsRadius(),
                                            fillColor: "transparent", color: "transparent", weight: 0, fillOpacity: 1.0, interactive: true
                                        }).on('click', () => showTaiwanPgaDetail(stationId));
                                        ttsLayerGroup.addLayer(m);
                                        markersForPoint.push(m);
                                    });
                                    ttsMarkers[stationId] = markersForPoint;
                                    ttsStationInfo[stationId] = { lat, lon };
                                    count++;
                                }
                            });
                        
                            if(count > 0) {
                                isTtsLoaded = true;
                                fetchTTSRealTime(); // 파싱 직후 실시간 모니터링 즉시 시작
                            }
                        }
                    });
                }).catch(() => console.error('대만 지진계 관측소 목록을 불러오지 못했습니다.'));
        }

        // 관측점 하나의 PGA를 원래 대만 지진계 모양 그대로 반영한다(PGA → 계급 경계에 맞춘 색, 진도 1 이상은 숫자 마커).
        function applyTaiwanPga(rawId, pga) {
            const station_id = String(rawId).trim().toUpperCase();
            if (!ttsMarkers[station_id] || !Number.isFinite(pga)) return false;
            ttsLatest[station_id] = { pga, at: Date.now() };
            const pickedColor = getTaiwanSeismometerColor(pga);
            ttsMarkers[station_id].forEach(marker => marker.setStyle({ fillColor: pickedColor }));
            const center = ttsMarkers[station_id][1].getLatLng();
            ttsBadgeSet.set(station_id, center.lat, center.lng, taiwanPgaLabel(pga));
            return true;
        }
        // NYJquake WSS(palert)가 같은 관측점의 PGA를 주면 여기로 넣는다. 대만 지진계 층이 아직 안 켜졌으면 false.
        window.KSH_TW_PGA = {
            apply(list) {
                if (!isTtsEnabled || !isTtsLoaded) return false;
                list.forEach(item => applyTaiwanPga(item.id, item.pga));
                ttsEmptyCount = 0; markTtsStatus(false);
                return true;
            }
        };

        // 5. 실시간 대만 PGA 데이터 수신 및 색상 업데이트 함수
        function fetchTTSRealTime() {
            // 버튼이 꺼졌다면 로직 즉시 중단
            if (!isTtsEnabled || !isTtsLoaded) return;
            // 설정창에서 small-dust(CWA 중계)를 켠 경우에만 대만 서버를 직접 조회한다. 기본은 NYJquake의 palert만 쓴다.
            if (!kshSourceOn('smalldust')) { clearTimeout(ttsTimeoutId); ttsTimeoutId = null; return; }
            // palert 값이 WSS로 오고 있으면 대만 서버에는 요청하지 않는다.
            if (window.KSH_NYJ && window.KSH_NYJ.isPalertFresh && window.KSH_NYJ.isPalertFresh()) {
                ttsTimeoutId = setTimeout(fetchTTSRealTime, 3000);
                return;
            }
        
            const proxyUrl = "https://small-dust-3884.jaikon-kimi.workers.dev";
            const payload = {
                "query": "query ($recordTime: Float, $type: Int, $token: String) {\n  realtimePGA(recordTime: $recordTime, type: $type, token: $token) {\n    dataVals\n    timestamp\n  }\n}",
                "variables": { "recordTime": 0, "token": "", "type": 0 }
            };

            fetch(proxyUrl, {
                method: 'POST',
                body: JSON.stringify(payload)
            }).then(res => res.json())
              .then(result => {
                  let pgaData = result.data.realtimePGA.dataVals;
                  if (typeof pgaData === 'string') pgaData = JSON.parse(pgaData);
                  if (!pgaData || Object.keys(pgaData).length === 0) { ttsEmptyCount += 1; if (ttsEmptyCount >= 3) markTtsStatus(true); } else { ttsEmptyCount = 0; markTtsStatus(false); }

                  for (let raw_id in pgaData) applyTaiwanPga(String(raw_id), parseFloat(pgaData[raw_id]));
              }).catch(err => {
                  console.error("대만 지진계 통신 지연:", err);
                  ttsEmptyCount += 1; if (ttsEmptyCount >= 3) markTtsStatus(true);
              }).finally(() => {
                  if (isTtsEnabled) {
                      ttsTimeoutId = setTimeout(fetchTTSRealTime, 1500); 
                  }
              });
        }
});
