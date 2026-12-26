// 내 위치까지 지진파 도착 카운트다운. EEW(긴급지진속보)가 오면 내 위치에서 진앙까지의 거리로 S파·P파가 도착하기까지 남은 시간을 보여 준다.
//  - 내 위치는 설정의 "내 위치"(푸시 알림과 같은 값, 약 10km 단위로 반올림)를 쓴다.
//  - 속도는 지각 평균값(P 6.5km/s, S 3.5km/s)으로 잡은 근사이며, 지역 지각 구조에 따라 몇 초 어긋날 수 있다. 공식 정보가 아니다.
(() => {
    'use strict';

    const P_SPEED = 6.5;
    const S_SPEED = 3.5;
    const SHOW_AFTER_MS = 20_000; // S파가 도착한 뒤에도 이만큼은 "도착" 상태로 보여 준다.

    function distanceKm(lat1, lng1, lat2, lng2) {
        const rad = Math.PI / 180;
        const dLat = (lat2 - lat1) * rad;
        const dLng = (lng2 - lng1) * rad;
        const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
        return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
    }

    // 순수 함수(테스트 대상): EEW와 내 위치로 도착 시각을 구한다. 깊이를 모르면(분석중) 10km로 본다.
    function arrivalInfo(eew, loc, now = Date.now()) {
        if (!eew || !loc || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lng)) return null;
        const lat = Number(eew.lat); const lng = Number(eew.lng);
        const origin = eew.time instanceof Date ? eew.time.getTime() : Number(eew.time);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(origin) || (lat === 0 && lng === 0)) return null;
        const depthMatch = String(eew.depth || '').match(/\d+/);
        const depth = depthMatch ? Math.max(0, Number(depthMatch[0])) : 10;
        const surface = distanceKm(loc.lat, loc.lng, lat, lng);
        const hypo = Math.sqrt((surface ** 2) + (depth ** 2));
        const pAt = origin + (hypo / P_SPEED) * 1000;
        const sAt = origin + (hypo / S_SPEED) * 1000;
        return { surfaceKm: surface, hypoKm: hypo, pAt, sAt, pLeft: (pAt - now) / 1000, sLeft: (sAt - now) / 1000 };
    }

    const api = { arrivalInfo, distanceKm, P_SPEED, S_SPEED };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_ARRIVAL = api;

    function readLocation() {
        try {
            const prefs = JSON.parse(localStorage.getItem('ksh-push-prefs'));
            const lat = Number(prefs && prefs.lat); const lng = Number(prefs && prefs.lng);
            return prefs && prefs.lat !== null && prefs.lng !== null && Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
        } catch (error) { return null; }
    }

    let card = null;
    let timer = null;
    let current = null;

    function ensureCard() {
        if (card) return card;
        card = document.createElement('div');
        card.id = 'arrival-card';
        card.setAttribute('role', 'status');
        card.hidden = true;
        document.body.appendChild(card);
        return card;
    }

    function paint() {
        const element = ensureCard();
        if (!current) { element.hidden = true; return; }
        const loc = readLocation();
        const now = Date.now();
        if (!loc) {
            element.hidden = false;
            element.className = 'arrival-hint';
            element.innerHTML = '<strong>내 위치까지 도착 시간</strong><span>설정 → 내 위치를 등록하면 S파가 도착하기까지 남은 시간을 알려 줍니다.</span>';
            return;
        }
        const info = arrivalInfo(current, loc, now);
        if (!info) { element.hidden = true; return; }
        if (now > info.sAt + SHOW_AFTER_MS) { element.hidden = true; return; }
        element.hidden = false;
        const arrived = info.sLeft <= 0;
        const sText = arrived ? '도착' : `${Math.ceil(info.sLeft)}`;
        const near = !arrived && info.sLeft <= 10;
        element.className = arrived ? 'arrival-done' : near ? 'arrival-near' : 'arrival-wait';
        const pLine = info.pLeft > 0 ? `P파 ${Math.ceil(info.pLeft)}초 후` : 'P파는 이미 도착';
        element.innerHTML = `<small>내 위치까지 S파</small>`
            + `<strong>${sText}${arrived ? '' : '<em>초</em>'}</strong>`
            + `<span>진앙에서 약 ${Math.round(info.surfaceKm)}km · ${pLine}</span>`
            + '<span class="arrival-note">근사 계산 · 공식 정보 아님</span>';
    }

    window.addEventListener('ksh:eew', event => {
        current = (event.detail && event.detail.eew) || null;
        if (current && !timer) timer = window.setInterval(paint, 250);
        if (!current && timer) { window.clearInterval(timer); timer = null; }
        paint();
    });
})();
