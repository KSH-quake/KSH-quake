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
            if (now - reading.at > 10_000 || !(reading.intensity >= 0.5 || (members && members.has(id)))) return;
            out.push({ key: id, system: 'jma', value: reading.intensity, label: (typeof seismometerIntensityLabel === 'function' ? seismometerIntensityLabel(reading.intensity) : String(Math.round(reading.intensity))) || '0', color: colorFor(reading.intensity), region: '대만 TREM', name: id });
        });
        return out;
    });

    function readPreference() { try { return localStorage.getItem(STORAGE_KEY) === '1'; } catch (error) { return false; } }
    function savePreference(on) { try { localStorage.setItem(STORAGE_KEY, on ? '1' : '0'); } catch (error) { /* 저장 불가 */ } }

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
            const quiet = reading.intensity < QUIET;
            const style = { fillColor: colorFor(reading.intensity), radius: quiet ? 3 : 6, fillOpacity: quiet ? 0.6 : 0.95 };
            const tip = `대만 TREM 관측점 ${id}<br>연속 진도 ${reading.intensity.toFixed(1)}`
                + (reading.pga === null ? '' : ` · PGA ${reading.pga.toFixed(2)} gal`)
                + '<br><small>출처: ExpTech Studio TREM · 비상업 · 비공식</small>';
            const set = markers.get(id);
            if (!set) {
                markers.set(id, [-360, 0, 360].map(offset => L.circleMarker([reading.lat, reading.lng + offset], {
                    ...style, color: '#0b0f14', weight: 0.8
                }).bindTooltip(tip, { direction: 'top' }).addTo(layer)));
            } else {
                set.forEach(marker => { marker.setStyle(style); marker.setTooltipContent(tip); });
            }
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
