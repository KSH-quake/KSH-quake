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
// 한국(KS)·대만 등(OR)은 jpkreq, 일본(BO)은 api.earthquake.kr 의 kmoni(NIED 강진모니터) 웹소켓과 고정 관측점 목록을 쓴다.
const KSH_STATION_GROUPS = ['KS', 'OR'];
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

// 지진계 색상 방식: 'new'는 범례(intensity-display.js)와 같은 계급색, 'classic'은 기존 연속 색상.
const STATION_COLOR_MODE_KEY = 'ksh-station-color-mode';
let stationColorMode = 'new';
try { if (localStorage.getItem(STATION_COLOR_MODE_KEY) === 'classic') stationColorMode = 'classic'; } catch (error) { /* 기본값 */ }
// 범례의 일본·대만(JMA·CWA) 열과 같은 색. 범례 색을 바꾸면 여기도 함께 바꿔야 한다.
const LEGEND_STATION_COLORS = { '0': '#5b6772', '1': '#55a7ff', '2': '#62d66b', '3': '#d9dc45', '4': '#ffb347', '5-': '#ff7a45', '5+': '#f0344f', '6-': '#d81b60', '6+': '#a3166f', '7': '#7b2cbf' };
function legendColorForIntensity(intensity) {
    if (!Number.isFinite(intensity)) return 'transparent';
    return LEGEND_STATION_COLORS[seismometerIntensityLabel(intensity) || '0'];
}

function getKoreaSeismometerColor(rawMmi) {
    if (stationColorMode === 'new') return legendColorForIntensity(getKoreaSeismometerIntensity(rawMmi));
    return colourForIntensity(getKoreaSeismometerIntensity(rawMmi), KOREA_INTENSITY_ANCHORS);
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
    if (stationColorMode === 'new') return legendColorForIntensity(Number(rawShindo));
    return colourForIntensity(Number(rawShindo), JAPAN_INTENSITY_ANCHORS);
}

// 색상 방식을 바꾸면 모든 지진계 점을 새 색으로 다시 칠한다.
function setStationColorMode(mode) {
    stationColorMode = mode === 'classic' ? 'classic' : 'new';
    try { localStorage.setItem(STATION_COLOR_MODE_KEY, stationColorMode); } catch (error) { /* 저장 불가 */ }
    kyoshinJapanMarkerColorsByKey.clear();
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
    const stationName = metadata.name || metadata.code || '관측소';
    const descriptor = metadata.region || metadata.code || group;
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
        if (Object.is(kyoshinReadings[group][index], mmi)) return;
        kyoshinReadings[group][index] = mmi;
        kyoshinStationLastUpdatedAt[group][index] = new Date();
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
function applyJapanKmoni(data) {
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
        if (reading.shindo[index] === shindo && reading.ignored[index] === missing) continue;
        reading.shindo[index] = shindo;
        reading.ignored[index] = missing;
        if (!missing) {
            const key = kyoshinJapanStationKeyBySourceIndex[index];
            if (key) kyoshinStationLastUpdatedAt.BO.set(key, now);
        }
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
    if (!isKyoshinEnabled) return;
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
    if (japanReconnectTimer) window.clearTimeout(japanReconnectTimer);
    japanReconnectTimer = null;
    if (japanWatchdogTimer) window.clearInterval(japanWatchdogTimer);
    japanWatchdogTimer = null;
    const socket = japanSocket;
    japanSocket = null;
    if (socket) socket.close(1000, '지진계 레이어를 사용자가 끔');
}

function startJapanSeismometers() {
    loadJapanStations().then(openJapanSocket).catch(() => {});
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
        const socket = new WebSocket(KSH_SEISMOMETER_WS_URL);
        kyoshinSocket = socket;
        kyoshinLastMessageAt = Date.now();
        kyoshinLastKoreaAt = Date.now();
        startKyoshinWatchdog();

        socket.addEventListener('open', () => {
            if (kyoshinSocket !== socket) return;
            kyoshinReconnectAttempt = 0;
            toggle.title = '한국·일본 지진계가 실시간으로 연결되었습니다.';
        });

        socket.addEventListener('message', handleKyoshinMessage);

        socket.addEventListener('error', () => {
            if (kyoshinSocket === socket) {
                toggle.title = '한국·일본 지진계 연결 오류: 자동으로 재시도합니다.';
            }
        });

        socket.addEventListener('close', () => {
            if (kyoshinSocket !== socket) return;
            kyoshinSocket = null;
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
            out.push({ key, system: 'jma', value: shindo, label: seismometerIntensityLabel(shindo) || '0', color: getJapanSeismometerColor(shindo), region: meta.region || '', name: meta.name || '' });
        });
    }
    kyoshinReadings.KS.forEach((mmi, index) => {
        const value = getKoreaSeismometerIntensity(mmi);
        if (!(value >= 0.5 || (members && members.has(`KS${index}`)))) return;
        const meta = kyoshinStationMetadata.KS[index];
        if (!meta) return;
        out.push({ key: `KS${index}`, system: 'kma', value, label: seismometerIntensityLabel(value) || '0', color: getKoreaSeismometerColor(mmi), region: meta.region || '', name: meta.name || '' });
    });
    return out;
});
