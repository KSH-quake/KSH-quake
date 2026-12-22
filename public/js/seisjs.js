// Wolfx SeisJS 시민 지진계(스마트폰·가속도 센서)를 지도에 표시한다. 약 1초마다 관측점별 진도(JMA 계측진도)가 들어온다.
// 설정창 체크박스로 켜고 끄며 선택은 기억한다. 켠 동안만 WebSocket에 연결한다.
(() => {
    'use strict';

    const STORAGE_KEY = 'ksh-seisjs';
    const WS_URL = 'wss://seisjs.wolfx.jp/all_seis';
    const STALE_MS = 90_000;
    const RENDER_MS = 1500;

    // 순수 함수(테스트 대상): 메시지 한 건을 표시용 관측값으로 바꾼다. 쓸 수 없으면 null.
    function normalizeReading(message) {
        if (!message || typeof message !== 'object') return null;
        const lat = Number(message.latitude);
        const lng = Number(message.longitude);
        const id = String(message.type || '');
        if (!id || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
        if (Array.isArray(message.error_code) && message.error_code.length) return null;
        const shindo = Number(message.CalcShindo);
        if (!Number.isFinite(shindo)) return null;
        const pga = Number(message.PGA);
        return {
            id, lat, lng, shindo,
            label: String(message.Shindo || ''),
            pga: Number.isFinite(pga) ? pga : null,
            region: String(message.region || '')
        };
    }

    // 순수 함수: WebSocket 한 메시지(객체 하나 또는 배열)를 관측값 목록으로 바꾼다.
    function parsePayload(text) {
        let data;
        try { data = JSON.parse(text); } catch (error) { return []; }
        const items = Array.isArray(data) ? data : [data];
        return items.map(normalizeReading).filter(Boolean);
    }

    const api = { normalizeReading, parsePayload };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_SEISJS = api;

    const getMapInstance = () => (typeof map !== 'undefined' ? map : null);
    const readings = new Map();
    const markers = new Map();
    let layer = null;
    let socket = null;
    let renderTimer = null;
    let retryTimer = null;
    let retry = 0;
    let wanted = false;

    const escape = value => String(value).replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));
    function readPreference() { try { return localStorage.getItem(STORAGE_KEY) === '1'; } catch (error) { return false; } }
    function savePreference(on) { try { localStorage.setItem(STORAGE_KEY, on ? '1' : '0'); } catch (error) { /* 저장 불가 */ } }

    // 진도 0.5 미만(흔들림 없음)은 회색의 작은 점으로, 그 이상일 때만 색과 크기로 눈에 띄게 한다.
    const QUIET = 0.5;
    function colorFor(shindo) {
        if (shindo < QUIET) return '#6b7785';
        if (typeof getJapanSeismometerColor === 'function') return getJapanSeismometerColor(shindo);
        return shindo >= 4 ? '#e5383b' : shindo >= 2 ? '#ffd23f' : '#4dabf7';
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
            const color = colorFor(reading.shindo);
            const tip = `${escape(reading.region || '시민 지진계')}<br>진도 ${escape(reading.label || '0')} (계산값 ${reading.shindo.toFixed(1)})`
                + (reading.pga === null ? '' : ` · PGA ${reading.pga.toFixed(1)} gal`);
            let set = markers.get(id);
            if (!set) {
                set = [-360, 0, 360].map(offset => {
                    const marker = L.circleMarker([reading.lat, reading.lng + offset], {
                        radius: reading.shindo < QUIET ? 3 : 6, color: '#0b0f14', weight: 0.8, fillColor: color, fillOpacity: reading.shindo < QUIET ? 0.6 : 0.95
                    }).bindTooltip(tip, { direction: 'top' });
                    marker.addTo(layer);
                    return marker;
                });
                markers.set(id, set);
            } else {
                set.forEach(marker => { marker.setStyle({ fillColor: color, radius: reading.shindo < QUIET ? 3 : 6, fillOpacity: reading.shindo < QUIET ? 0.6 : 0.95 }); marker.setTooltipContent(tip); });
            }
        });
    }

    function connect() {
        if (!wanted || socket) return;
        try { socket = new WebSocket(WS_URL); } catch (error) { socket = null; scheduleRetry(); return; }
        socket.onopen = () => { retry = 0; };
        socket.onmessage = event => {
            const at = Date.now();
            parsePayload(typeof event.data === 'string' ? event.data : '').forEach(reading => {
                readings.set(reading.id, { ...reading, at });
            });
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
        connect();
        if (!renderTimer) renderTimer = setInterval(render, RENDER_MS);
    }

    function stop() {
        wanted = false;
        clearTimeout(retryTimer); retryTimer = null;
        clearInterval(renderTimer); renderTimer = null;
        if (socket) { socket.onclose = null; try { socket.close(); } catch (error) { /* 이미 닫힘 */ } socket = null; }
        const instance = getMapInstance();
        if (layer && instance) instance.removeLayer(layer);
        layer = null;
        markers.clear();
        readings.clear();
    }

    function init() {
        const checkbox = document.getElementById('seisjs-toggle');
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
