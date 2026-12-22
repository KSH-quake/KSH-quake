// 파형 중계 서버(relay/)가 보내는 관측점별 계기진도(MMI 근사)를 지도에 표시한다.
// 서버 주소(wss://…)는 설정창에 직접 입력하며 이 브라우저에만 저장한다. 켠 동안만 연결한다.
(() => {
    'use strict';

    const TOGGLE_KEY = 'ksh-relay';
    const URL_KEY = 'ksh-relay-url';
    const STALE_MS = 15_000;

    // 순수 함수(테스트 대상): wss:// 또는 ws:// 주소만 받는다.
    function normalizeUrl(value) {
        const text = String(value || '').trim();
        return /^wss?:\/\/[^\s]+$/i.test(text) ? text : '';
    }

    // 순수 함수(테스트 대상): 서버 메시지(배열)를 표시용 관측점 목록으로 바꾼다.
    function parseMessage(text) {
        let data;
        try { data = JSON.parse(text); } catch (error) { return []; }
        const items = Array.isArray(data) ? data : [data];
        return items.map(item => {
            if (!item || typeof item !== 'object') return null;
            const lat = Number(item.latitude);
            const lng = Number(item.longitude);
            const mmi = Number(item.mmi);
            const id = String(item.type || '');
            if (!id || !Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(mmi)) return null;
            if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
            const pga = Number(item.pga);
            const pgv = Number(item.pgv);
            return {
                id, lat, lng, mmi,
                region: String(item.region || ''),
                pga: item.pga === null || !Number.isFinite(pga) ? null : pga,
                pgv: item.pgv === null || !Number.isFinite(pgv) ? null : pgv
            };
        }).filter(Boolean);
    }

    // 순수 함수: MMI에 따른 점 색.
    function colorForMmi(mmi) {
        if (mmi < 2) return '#6b7785';
        if (mmi < 3) return '#9ad0f5';
        if (mmi < 4) return '#4dabf7';
        if (mmi < 5) return '#7bd88f';
        if (mmi < 6) return '#ffd23f';
        if (mmi < 7) return '#ff8a3d';
        if (mmi < 8) return '#e5383b';
        return '#a4161a';
    }

    const api = { normalizeUrl, parseMessage, colorForMmi };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_RELAY_STATIONS = api;

    const getMapInstance = () => (typeof map !== 'undefined' ? map : null);
    const readings = new Map();
    const markers = new Map();
    let layer = null;
    let socket = null;
    let renderTimer = null;
    let retryTimer = null;
    let retry = 0;
    let wanted = false;
    let currentUrl = '';

    const escape = value => String(value).replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));
    const read = key => { try { return localStorage.getItem(key) || ''; } catch (error) { return ''; } };
    const write = (key, value) => { try { localStorage.setItem(key, value); } catch (error) { /* 저장 불가 */ } };

    function render() {
        const instance = getMapInstance();
        if (!instance || !window.L) return;
        if (!layer) layer = L.layerGroup().addTo(instance);
        const now = Date.now();
        readings.forEach((reading, id) => {
            if (now - reading.at > STALE_MS) {
                (markers.get(id) || []).forEach(marker => layer.removeLayer(marker));
                markers.delete(id); readings.delete(id);
                return;
            }
            const quiet = reading.mmi < 2;
            const color = colorForMmi(reading.mmi);
            const value = reading.pga !== null ? `PGA ${reading.pga.toFixed(2)} gal` : (reading.pgv !== null ? `PGV ${reading.pgv.toFixed(3)} cm/s` : '');
            const tip = `${escape(reading.region)}<br>MMI ${reading.mmi.toFixed(1)} (추정) · ${escape(value)}`;
            const style = { fillColor: color, radius: quiet ? 3 : 6, fillOpacity: quiet ? 0.6 : 0.95 };
            let set = markers.get(id);
            if (!set) {
                set = [-360, 0, 360].map(offset => L.circleMarker([reading.lat, reading.lng + offset], { color: '#0b0f14', weight: 0.8, ...style })
                    .bindTooltip(tip, { direction: 'top' }).addTo(layer));
                markers.set(id, set);
            } else set.forEach(marker => { marker.setStyle(style); marker.setTooltipContent(tip); });
        });
    }

    function connect() {
        if (!wanted || socket || !currentUrl) return;
        try { socket = new WebSocket(currentUrl); } catch (error) { socket = null; scheduleRetry(); return; }
        socket.onopen = () => { retry = 0; };
        socket.onmessage = event => {
            const at = Date.now();
            parseMessage(typeof event.data === 'string' ? event.data : '').forEach(reading => readings.set(reading.id, { ...reading, at }));
        };
        socket.onclose = () => { socket = null; scheduleRetry(); };
        socket.onerror = () => { try { socket.close(); } catch (error) { /* 이미 닫힘 */ } };
    }

    function scheduleRetry() {
        if (!wanted || retryTimer) return;
        retry += 1;
        retryTimer = setTimeout(() => { retryTimer = null; connect(); }, Math.min(30_000, 2_000 * retry));
    }

    function start() {
        wanted = true;
        currentUrl = normalizeUrl(read(URL_KEY));
        if (!currentUrl) return false;
        connect();
        if (!renderTimer) renderTimer = setInterval(render, 1000);
        return true;
    }

    function stop() {
        wanted = false;
        clearTimeout(retryTimer); retryTimer = null;
        clearInterval(renderTimer); renderTimer = null;
        if (socket) { socket.onclose = null; try { socket.close(); } catch (error) { /* 이미 닫힘 */ } socket = null; }
        const instance = getMapInstance();
        if (layer && instance) instance.removeLayer(layer);
        layer = null; markers.clear(); readings.clear();
    }

    function init() {
        const checkbox = document.getElementById('relay-toggle');
        const input = document.getElementById('relay-url');
        if (!checkbox || !input) return;
        input.value = read(URL_KEY);
        checkbox.checked = read(TOGGLE_KEY) === '1' && !!normalizeUrl(input.value);
        const apply = () => {
            stop();
            if (!checkbox.checked) { write(TOGGLE_KEY, '0'); return; }
            if (!start()) { checkbox.checked = false; write(TOGGLE_KEY, '0'); input.focus(); input.title = 'wss:// 로 시작하는 주소를 먼저 입력하세요.'; return; }
            write(TOGGLE_KEY, '1');
        };
        input.addEventListener('change', () => {
            const url = normalizeUrl(input.value);
            write(URL_KEY, url);
            input.value = url;
            if (checkbox.checked) apply();
        });
        checkbox.addEventListener('change', () => { write(URL_KEY, normalizeUrl(input.value)); apply(); });
        if (checkbox.checked) setTimeout(apply, 900);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
