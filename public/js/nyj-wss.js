// NYJquake WSS 수신: 일본 NIED(nied)와 대만 P-Alert(palert)·ExpTech(exptech) 관측점의 실시간 진도(s)를 받아 기존 지진계 지도에 넣는다.
// - nied    → 일본 지진계(kyoshin.js의 applyNiedReadings). 관측소 코드(c)를 기존 일본 관측점 위치와 맞춘다. 맞는 위치가 없으면 표시하지 않는다.
// - palert  → 대만 지진계(KSH_EXPTECH_RTS.ingest). 좌표는 public/data/tw-palert-stations.json(사용자가 준 목록)에서 코드로 찾는다.
// - exptech → 대만 지진계(KSH_EXPTECH_RTS.ingest). 메시지의 lat/long을 쓴다.
// 서버 주소와 Origin 제한: 브라우저는 Origin을 바꿀 수 없어서 이 사이트의 주소로 접속한다. 서버가 허용하지 않으면 연결이 끊긴다(상태는 KSH_NYJ.status()).
(() => {
    'use strict';

    const WSS_URL = 'wss://api.nyj36.xyz/';
    const TW_STATIONS_URL = 'public/data/tw-palert-stations.json?v=1';
    const SILENCE_LIMIT_MS = 30_000;
    // 서버가 접속한 사이트의 Origin을 확인해 직접 연결을 거부하면, 서버 개발자가 허락한 방식(Origin을 https://page.nyj36.xyz 로)으로 Worker가 대신 연결한다.
    const RELAY_URL = 'wss://ksh-quake-api.jaikon-kimi.workers.dev/api/nyj-relay';
    const AUTHORS = new Set(['nied', 'palert', 'exptech']);
    // 연결되면 서버에 먼저 보내는 인사 메시지. 서버는 이걸 받아야 "Successfully connected."를 돌려주고 데이터를 보내기 시작한다.
    const CONNECT_MESSAGE = { type: 'connect', name: 'NYJquake', version: '0.2.7', kinds: ['stn', 'eew', 'eq', 'tsu', 'ntp', 'nyjquake'] };

    // 순수 함수(테스트 대상): originTime은 Unix 밀리초(숫자·숫자 문자열, 초 단위로 보이면 보정) 또는 ISO 문자열로 온다. 못 읽으면 null.
    function toMillis(value) {
        if (typeof value === 'number' && Number.isFinite(value)) return value < 1e11 ? value * 1000 : value;
        if (typeof value === 'string' && value.trim()) {
            const text = value.trim();
            if (/^\d+(\.\d+)?$/.test(text)) return toMillis(Number(text));
            const parsed = Date.parse(text);
            return Number.isNaN(parsed) ? null : parsed;
        }
        return null;
    }

    // 순수 함수(테스트 대상): 수신 문자열 하나를 읽는다. 관측소 메시지(type=data, kind=stn)만 {author, at, stations}로 돌려주고 나머지는 null.
    // 같은 코드가 한 메시지에 두 번 오면 마지막 값을 쓴다. 진도(s)가 숫자가 아닌 관측점은 뺀다.
    function parseMessage(text) {
        let message;
        try { message = JSON.parse(text); } catch (error) { return null; }
        if (!message || typeof message !== 'object') return null;
        // exptech 예시에는 type이 없다. kind가 stn이면 관측소 메시지로 본다.
        if (message.kind !== 'stn' || (message.type !== undefined && message.type !== 'data')) return null;
        const author = String(message.author || '').toLowerCase();
        if (!AUTHORS.has(author) || !Array.isArray(message.stn)) return null;
        const byCode = new Map();
        message.stn.forEach(item => {
            const code = item && item.c !== undefined && item.c !== null ? String(item.c) : '';
            const intensity = Number(item && item.s);
            if (!code || item.s === null || item.s === undefined || item.s === '' || !Number.isFinite(intensity)) return;
            const pga = item.p === undefined || item.p === null || item.p === '' ? null : Number(item.p);
            const lat = Number(item.lat);
            const lng = Number(item.long !== undefined ? item.long : item.lng !== undefined ? item.lng : item.lon);
            byCode.set(code, {
                code, intensity,
                pga: Number.isFinite(pga) ? pga : null,
                lat: Number.isFinite(lat) && item.lat !== null && item.lat !== '' ? lat : null,
                lng: Number.isFinite(lng) && item.long !== null && item.long !== '' ? lng : null
            });
        });
        return { author, at: toMillis(message.originTime), stations: [...byCode.values()] };
    }

    // 순수 함수(테스트 대상): 같은 author의 같은 시각(또는 더 오래된) 메시지는 중복으로 본다. 시각을 못 읽으면 통과시킨다.
    function createDeduper() {
        const lastByAuthor = new Map();
        return function isNew(author, at) {
            if (at === null || at === undefined) return true;
            const last = lastByAuthor.get(author);
            if (last !== undefined && at <= last) return false;
            lastByAuthor.set(author, at);
            return true;
        };
    }

    // 순수 함수(테스트 대상): 대만 관측점 목록(JSON)을 코드별 좌표로 바꾼다.
    function indexTaiwanStations(data) {
        const map = new Map();
        ((data && data.stations) || []).forEach(([code, lat, lon, area, locname]) => {
            if (Number.isFinite(lat) && Number.isFinite(lon)) map.set(String(code), { lat, lng: lon, area, locname });
        });
        return map;
    }

    // 순수 함수(테스트 대상): author별 수신 결과를 지도 입력으로 바꾼다. 좌표를 모르면 그 관측점은 빼고 개수만 센다.
    function toTaiwanReadings(parsed, palertStations) {
        const readings = [];
        let skipped = 0;
        parsed.stations.forEach(item => {
            let lat = item.lat;
            let lng = item.lng;
            if (parsed.author === 'palert') {
                const known = palertStations.get(item.code);
                if (known) { lat = known.lat; lng = known.lng; } else if (lat === null || lng === null) { skipped += 1; return; }
            }
            if (lat === null || lng === null) { skipped += 1; return; }
            readings.push({ id: `${parsed.author}:${item.code}`, lat, lng, intensity: item.intensity, pga: item.pga, author: parsed.author });
        });
        return { readings, skipped };
    }

    const api = { CONNECT_MESSAGE, toMillis, parseMessage, createDeduper, indexTaiwanStations, toTaiwanReadings };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_NYJ = api;

    let socket = null;
    let wanted = false;
    let reconnectTimer = null;
    let watchdogTimer = null;
    let attempt = 0;
    let lastMessageAt = 0;
    let lastPalertAt = 0;
    let useRelay = false;
    let directFailures = 0;
    let isNew = createDeduper();
    let taiwanStations = new Map();
    let taiwanLoading = null;
    const stats = { via: 'direct', connected: false, messages: 0, duplicates: 0, nied: 0, niedUnmatched: 0, palert: 0, exptech: 0, taiwanSkipped: 0, ignored: 0, lastIgnored: '', lastError: '' };

    api.status = () => ({ ...stats, via: useRelay ? 'relay' : 'direct', wanted, lastMessageAt });
    // 일본 값이 최근에 이 연결로 오고 있는지(kyoshin.js가 kmoni 값과 섞이지 않도록 확인한다).
    api.isFresh = () => Date.now() - lastMessageAt < 5_000;
    api.isPalertFresh = () => Date.now() - lastPalertAt < 5_000;

    function loadTaiwanStations() {
        if (!taiwanLoading) {
            taiwanLoading = fetch(TW_STATIONS_URL)
                .then(response => { if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.json(); })
                .then(data => { taiwanStations = indexTaiwanStations(data); })
                .catch(error => { taiwanLoading = null; console.warn('대만 P-Alert 관측점 목록을 불러오지 못했습니다.', error); });
        }
        return taiwanLoading;
    }

    function handle(text) {
        const parsed = parseMessage(text);
        if (!parsed) {
            // 인사·ntp 등 관측값이 아닌 메시지(또는 형식이 달라 못 읽은 메시지)를 세고 마지막 하나를 보관한다(KSH_NYJ.status()로 확인).
            stats.ignored += 1; stats.lastIgnored = String(text).slice(0, 300);
            return;
        }
        stats.messages += 1;
        if (!isNew(parsed.author, parsed.at)) { stats.duplicates += 1; return; }
        lastMessageAt = Date.now();
        const at = parsed.at !== null && Math.abs(Date.now() - parsed.at) < 120_000 ? parsed.at : Date.now();
        if (parsed.author === 'nied') {
            stats.nied = parsed.stations.length;
            if (typeof applyNiedReadings === 'function') {
                const result = applyNiedReadings(parsed.stations);
                stats.niedUnmatched = result.unmatched;
            }
            return;
        }
        if (parsed.author === 'palert') {
            // 원래 대만 지진계(CWA PGA 층)와 같은 관측점·같은 모양으로 그린다. 그 층이 아직 안 켜졌으면 받은 값은 버린다.
            const list = parsed.stations.filter(item => item.pga !== null).map(item => ({ id: item.code, pga: item.pga, intensity: item.intensity }));
            stats.palert = list.length;
            if (window.KSH_TW_PGA && window.KSH_TW_PGA.apply(list)) lastPalertAt = Date.now();
            return;
        }
        // exptech 관측점은 설정창에서 켠 경우에만 쓴다.
        if (!(window.KSH_EXPTECH_RTS && window.KSH_EXPTECH_RTS.isWanted && window.KSH_EXPTECH_RTS.isWanted())) return;
        const ingest = window.KSH_EXPTECH_RTS.ingest;
        if (typeof ingest !== 'function') return;
        const convert = () => {
            const { readings, skipped } = toTaiwanReadings(parsed, taiwanStations);
            stats[parsed.author] = readings.length;
            stats.taiwanSkipped = skipped;
            ingest(readings, at);
        };
        if (parsed.author === 'palert' && taiwanStations.size === 0) loadTaiwanStations().then(convert); else convert();
    }

    function scheduleReconnect() {
        if (!wanted || reconnectTimer) return;
        attempt += 1;
        const wait = Math.min(60_000, 2_000 * 2 ** Math.min(attempt - 1, 5)) + Math.random() * 1_000;
        reconnectTimer = setTimeout(() => { reconnectTimer = null; connect(); }, wait);
    }

    function connect() {
        if (!wanted || (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING))) return;
        let ws;
        try { ws = new WebSocket(useRelay ? RELAY_URL : WSS_URL); } catch (error) { stats.lastError = String(error && error.message || error); scheduleReconnect(); return; }
        socket = ws;
        const openedAt = Date.now();
        let gotData = false;
        ws.addEventListener('open', () => {
            if (socket !== ws) return;
            try { ws.send(JSON.stringify(CONNECT_MESSAGE)); } catch (error) { stats.lastError = '인사 메시지 전송 실패'; }
            attempt = 0; stats.connected = true; stats.lastError = ''; lastMessageAt = Date.now(); });
        ws.addEventListener('message', event => {
            if (socket !== ws) return;
            gotData = true; directFailures = 0;
            if (typeof event.data === 'string') handle(event.data);
            else if (event.data instanceof Blob) event.data.text().then(handle).catch(() => {});
        });
        ws.addEventListener('error', () => { stats.lastError = '연결 오류(서버 거부·네트워크)'; });
        ws.addEventListener('close', () => {
            if (socket !== ws) return;
            socket = null;
            stats.connected = false;
            // 데이터 없이 5초 안에 두 번 끊기면 직접 연결과 중계를 번갈아 시도한다.
            if (!gotData && Date.now() - openedAt < 5_000) {
                directFailures += 1;
                if (directFailures >= 2) { useRelay = !useRelay; directFailures = 0; }
            }
            // 끊기면 새 연결에서 같은 시각의 데이터가 다시 와도 중복으로 걸러지도록 deduper는 유지한다.
            scheduleReconnect();
        });
    }

    api.start = () => {
        if (wanted) return;
        wanted = true;
        attempt = 0;
        loadTaiwanStations();
        connect();
        if (!watchdogTimer) {
            watchdogTimer = setInterval(() => {
                if (!wanted || !socket || socket.readyState !== WebSocket.OPEN) return;
                if (Date.now() - lastMessageAt > SILENCE_LIMIT_MS) {
                    console.warn('NYJquake 데이터가 오지 않아 다시 연결합니다.');
                    const stale = socket;
                    socket = null;
                    stats.connected = false;
                    try { stale.close(); } catch (error) { /* 이미 닫힘 */ }
                    scheduleReconnect();
                }
            }, 5_000);
        }
    };

    api.stop = () => {
        wanted = false;
        clearTimeout(reconnectTimer); reconnectTimer = null;
        clearInterval(watchdogTimer); watchdogTimer = null;
        const current = socket;
        socket = null;
        stats.connected = false;
        isNew = createDeduper();
        if (current) { try { current.close(1000, '지진계 레이어를 사용자가 끔'); } catch (error) { /* 이미 닫힘 */ } }
        if (window.KSH_EXPTECH_RTS && window.KSH_EXPTECH_RTS.release) window.KSH_EXPTECH_RTS.release();
    };
})();
