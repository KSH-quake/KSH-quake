// 앱 설치(PWA)와 오프라인 안내. 서비스 워커는 https 또는 localhost에서만 등록된다.
(() => {
    'use strict';
    if (typeof window === 'undefined') return;

    function toast(text, ms = 4500) {
        const container = document.getElementById('toast-container');
        if (!container) return;
        const node = document.createElement('div');
        node.className = 'toast';
        node.textContent = text;
        container.appendChild(node);
        setTimeout(() => node.remove(), ms);
    }

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('sw.js').catch(error => console.warn('서비스 워커 등록 실패:', error));
        });
    }

    window.addEventListener('offline', () => toast('오프라인입니다. 마지막으로 받은 지진 목록이 보일 수 있으며 실시간 값은 갱신되지 않습니다.', 7000));
    window.addEventListener('online', () => toast('다시 연결되었습니다.'));
})();
