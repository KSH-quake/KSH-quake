// 지도 자동 이동·줌 도우미. EEW와 약한 흔들림 감지가 "지진파가 퍼지는 만큼 천천히 줌아웃"할 때 함께 쓴다.
// 줌은 0.25 단위로 부드럽게 바꾸고(잠깐만 zoomSnap을 낮춤), 사용자가 지도를 직접 만지면 따라가기를 멈춘다.
(() => {
    'use strict';

    const SNAP = 0.25;
    const MIN_STEP = 0.2; // 이보다 적게 달라지면 다시 맞추지 않는다(자꾸 움직이는 것 방지).

    // 순수 함수(테스트 대상): 현재 줌에서 목표 줌으로 "줌아웃"해야 하는가.
    function shouldZoomOut(current, target, minStep = MIN_STEP) {
        return Number.isFinite(current) && Number.isFinite(target) && target < current - minStep;
    }

    const api = { shouldZoomOut, SNAP, MIN_STEP };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_FOLLOW = api;

    const getMap = () => (typeof map !== 'undefined' ? map : null);
    const interruptHandlers = [];
    api.onInterrupt = handler => { interruptHandlers.push(handler); };

    function withSnap(instance, work) {
        const before = instance.options.zoomSnap;
        instance.options.zoomSnap = SNAP;
        try { return work(); } finally { setTimeout(() => { instance.options.zoomSnap = before; }, 3000); }
    }

    function padding(instance) {
        const size = instance.getSize();
        const left = Math.min(220, Math.round(size.x * 0.28));
        return { left, edge: Math.min(70, Math.round(Math.min(size.x, size.y) * 0.12)) };
    }

    // 처음 한 번: 영역이 보이도록 부드럽게 이동한다(maxZoom 이하로만 확대).
    api.focus = (latLngBounds, maxZoom = 8) => {
        const instance = getMap();
        if (!instance || !latLngBounds || !latLngBounds.isValid()) return;
        const { left, edge } = padding(instance);
        withSnap(instance, () => instance.flyToBounds(latLngBounds, { paddingTopLeft: [left, edge], paddingBottomRight: [edge, edge], maxZoom, duration: 1.2 }));
    };

    // 퍼지는 영역이 화면에 다 들어오도록 줌아웃만 한다(이미 충분히 넓으면 아무것도 안 한다).
    api.zoomOutToFit = (latLngBounds, center) => {
        const instance = getMap();
        if (!instance || !latLngBounds || !latLngBounds.isValid()) return false;
        const { left, edge } = padding(instance);
        const target = withSnap(instance, () => instance.getBoundsZoom(latLngBounds, false, L.point(left + edge, edge * 2)));
        const next = Math.max(3, target);
        if (!shouldZoomOut(instance.getZoom(), next)) return false;
        // 사이드바에 가려지지 않도록 중심을 오른쪽으로 조금 옮겨 맞춘다.
        withSnap(instance, () => instance.setView(center || latLngBounds.getCenter(), next, { animate: true, duration: 1.2 }));
        return true;
    };

    function watchInteraction() {
        const container = document.getElementById('map');
        if (!container) return;
        ['mousedown', 'touchstart', 'wheel'].forEach(name => container.addEventListener(name, () => interruptHandlers.forEach(handler => handler()), { passive: true }));
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchInteraction);
    else watchInteraction();
})();
