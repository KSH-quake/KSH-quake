// 푸시 알림(사이트가 닫혀 있어도 오는 알림). 브라우저 푸시 구독을 만들어 Cloudflare Worker에 등록하면,
// Worker가 1분마다 한국·일본·대만 지진 발표를 확인해 조건에 맞는 새 지진을 보낸다. 알림은 서비스 워커(sw.js)가 보여 준다.
// 설정은 이 기기에 저장되고, 바꿀 때마다 서버의 구독 정보도 갱신한다.
(() => {
    'use strict';

    const STORAGE_KEY = 'ksh-push-prefs';
    const DEFAULT_BASE = 'https://ksh-quake-api.jaikon-kimi.workers.dev';
    const SOURCES = ['KMA', 'JMA', 'CWA'];
    const RADIUS_CHOICES = [0, 50, 100, 200, 300, 500, 1000, 2000];

    // 순수 함수(테스트 대상)
    function sanitizePrefs(input) {
        const value = input && typeof input === 'object' ? input : {};
        const sources = Array.isArray(value.sources) ? SOURCES.filter(code => value.sources.includes(code)) : [...SOURCES];
        const mag = Number(value.minMag);
        const lat = Number(value.lat); const lng = Number(value.lng); const radius = Number(value.radiusKm);
        const located = value.lat !== null && value.lng !== null && value.lat !== undefined && value.lng !== undefined
            && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
        return {
            enabled: value.enabled === true, minMag: Number.isFinite(mag) ? Math.max(0, Math.min(9, mag)) : 0, sources: sources.length ? sources : [...SOURCES],
            lat: located ? Math.round(lat * 10) / 10 : null, lng: located ? Math.round(lng * 10) / 10 : null,
            radiusKm: located && RADIUS_CHOICES.includes(radius) ? radius : 0
        };
    }
    function urlBase64ToUint8Array(text) {
        const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
        const binary = atob(padded);
        const out = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
        return out;
    }

    const api = { sanitizePrefs, urlBase64ToUint8Array };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_PUSH = api;

    const base = () => (window.KSH_PUSH_BASE || window.KSH_API_BASE_URL || DEFAULT_BASE).replace(/\/$/, '');
    const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    let prefs = sanitizePrefs(null);
    try { prefs = sanitizePrefs(JSON.parse(localStorage.getItem(STORAGE_KEY))); } catch (error) { /* 기본값 */ }
    const save = () => { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs)); } catch (error) { /* 저장 불가 */ } };

    const el = id => document.getElementById(id);
    function status(text, bad = false) {
        const node = el('push-status');
        if (!node) return;
        node.textContent = text;
        node.style.color = bad ? '#ffb4b4' : '';
    }

    async function post(path, body) {
        const response = await fetch(`${base()}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
        return data;
    }

    async function registration() {
        const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('서비스 워커가 아직 준비되지 않았습니다. 새로고침 후 다시 시도하세요.')), 6000));
        return Promise.race([navigator.serviceWorker.ready, timeout]);
    }

    async function subscribe() {
        const configResponse = await fetch(`${base()}/api/push/config`);
        if (!configResponse.ok) throw new Error(`푸시 설정을 불러오지 못했습니다(HTTP ${configResponse.status}).`);
        const { publicKey } = await configResponse.json();
        const reg = await registration();
        let subscription = await reg.pushManager.getSubscription();
        if (!subscription) subscription = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
        await post('/api/push/subscribe', { subscription: subscription.toJSON(), prefs: { sources: prefs.sources, minMag: prefs.minMag, lat: prefs.lat, lng: prefs.lng, radiusKm: prefs.radiusKm } });
        return subscription;
    }

    async function unsubscribe() {
        const reg = await registration();
        const subscription = await reg.pushManager.getSubscription();
        if (!subscription) return;
        try { await post('/api/push/unsubscribe', { endpoint: subscription.endpoint }); } catch (error) { /* 서버가 안 받아도 브라우저 구독은 끊는다 */ }
        await subscription.unsubscribe();
    }

    function syncControls() {
        const toggle = el('push-toggle');
        if (!toggle) return;
        toggle.checked = prefs.enabled;
        const minMag = el('push-minmag');
        if (minMag) minMag.value = String(prefs.minMag);
        SOURCES.forEach(code => { const box = el(`push-src-${code}`); if (box) box.checked = prefs.sources.includes(code); });
        const radius = el('push-radius');
        if (radius) { radius.value = String(prefs.radiusKm); radius.disabled = prefs.lat === null; }
        const place = el('push-loc-status');
        if (place) place.textContent = prefs.lat === null
            ? '등록 안 함 · 위치와 상관없이 위 조건의 모든 지진을 받습니다.'
            : `등록됨: 위도 ${prefs.lat}° · 경도 ${prefs.lng}°${prefs.radiusKm ? ` · 반경 ${prefs.radiusKm}km 이내의 지진만 받습니다.` : ' · 반경을 고르면 그 안의 지진만 받습니다.'}`;
        const options = el('push-options');
        if (options) options.hidden = !prefs.enabled;
    }

    async function enable() {
        if (!supported()) throw new Error('이 브라우저는 푸시 알림을 지원하지 않습니다. iPhone·iPad는 Safari의 "홈 화면에 추가"로 설치한 앱에서만 가능합니다.');
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') throw new Error('알림 권한이 허용되지 않았습니다. 브라우저 사이트 설정에서 알림을 허용해 주세요.');
        await subscribe();
        prefs.enabled = true; save(); syncControls();
        status('켜졌습니다. 사이트를 닫아도 조건에 맞는 새 지진이 알림으로 옵니다(최대 1~2분 지연).');
    }

    async function disable() {
        prefs.enabled = false; save(); syncControls();
        try { await unsubscribe(); status('꺼졌습니다.'); } catch (error) { status('꺼졌습니다(구독 해제 중 오류: ' + error.message + ').', true); }
    }

    async function pushChanges() {
        save();
        if (!prefs.enabled) return;
        try { await subscribe(); status('설정을 저장했습니다.'); } catch (error) { status(error.message, true); }
    }

    function init() {
        const toggle = el('push-toggle');
        if (!toggle) return;
        syncControls();
        if (!supported()) status('이 브라우저는 푸시 알림을 지원하지 않습니다. iPhone·iPad는 "홈 화면에 추가"한 앱에서만 가능합니다.', true);
        toggle.addEventListener('change', async () => {
            toggle.disabled = true;
            try {
                if (toggle.checked) await enable(); else await disable();
            } catch (error) {
                prefs.enabled = false; save(); syncControls();
                status(error.message, true);
            } finally { toggle.disabled = false; }
        });
        el('push-minmag')?.addEventListener('change', event => { prefs.minMag = sanitizePrefs({ minMag: event.target.value }).minMag; pushChanges(); });
        SOURCES.forEach(code => el(`push-src-${code}`)?.addEventListener('change', () => {
            prefs.sources = SOURCES.filter(source => el(`push-src-${source}`)?.checked);
            if (!prefs.sources.length) { prefs.sources = [code]; syncControls(); }
            pushChanges();
        }));
        const setPlace = (lat, lng) => {
            prefs.lat = Math.round(lat * 10) / 10; prefs.lng = Math.round(lng * 10) / 10;
            if (!prefs.radiusKm) prefs.radiusKm = 200; // 위치만 등록하고 반경이 없으면 의미가 없으므로 기본 200km
            syncControls(); pushChanges();
        };
        el('push-loc-here')?.addEventListener('click', () => {
            if (!('geolocation' in navigator)) { status('이 브라우저는 위치 조회를 지원하지 않습니다. 도시를 골라 주세요.', true); return; }
            status('위치를 확인하는 중...');
            navigator.geolocation.getCurrentPosition(
                position => setPlace(position.coords.latitude, position.coords.longitude),
                () => status('위치를 가져오지 못했습니다. 권한을 허용하거나 도시를 골라 주세요.', true),
                { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 }
            );
        });
        el('push-loc-preset')?.addEventListener('change', event => {
            const [lat, lng] = String(event.target.value).split(',').map(Number);
            event.target.value = '';
            if (Number.isFinite(lat) && Number.isFinite(lng)) setPlace(lat, lng);
        });
        el('push-loc-clear')?.addEventListener('click', () => { prefs.lat = null; prefs.lng = null; prefs.radiusKm = 0; syncControls(); pushChanges(); });
        el('push-radius')?.addEventListener('change', event => { prefs.radiusKm = sanitizePrefs({ lat: prefs.lat, lng: prefs.lng, radiusKm: event.target.value }).radiusKm; syncControls(); pushChanges(); });
        el('push-test')?.addEventListener('click', async () => {
            try {
                const reg = await registration();
                const subscription = await reg.pushManager.getSubscription();
                if (!subscription) throw new Error('먼저 푸시 알림을 켜 주세요.');
                const result = await post('/api/push/test', { endpoint: subscription.endpoint });
                status(result.ok ? '테스트 알림을 보냈습니다. 잠시 뒤 알림이 오는지 확인하세요.' : `푸시 서비스가 거절했습니다(HTTP ${result.status}).`, !result.ok);
            } catch (error) { status(error.message, true); }
        });
        // 이미 켜 둔 기기는 서버 구독 정보를 조용히 맞춰 둔다(브라우저가 구독을 바꿨을 수 있다).
        if (prefs.enabled && supported() && Notification.permission === 'granted') subscribe().catch(error => status(error.message, true));
        else if (prefs.enabled) { prefs.enabled = false; save(); syncControls(); }
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
