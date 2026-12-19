// 모바일(폭 820px 이하) 하단 바: 1 최근/선택 지진 · 2 지진 목록 · 3 설정.
// 데스크톱에서는 CSS가 바와 요약 카드를 숨기므로 아무 영향이 없다.
(function () {
    'use strict';

    const TABS = [
        { id: 'quake', icon: '◉', label: '지진' },
        { id: 'list', icon: '☰', label: '목록' },
        { id: 'settings', icon: '⚙', label: '설정' }
    ];

    function init() {
        const layout = document.getElementById('layout');
        const list = document.getElementById('history-list');
        if (!layout || !list) return;

        const nav = document.createElement('nav');
        nav.id = 'mobile-nav';
        nav.setAttribute('aria-label', '화면 전환');
        nav.innerHTML = TABS.map(tab => `<button type="button" data-tab="${tab.id}" aria-label="${tab.label}"><span class="mnav-icon" aria-hidden="true">${tab.icon}</span><span>${tab.label}</span></button>`).join('');
        document.body.appendChild(nav);

        const card = document.createElement('div');
        card.id = 'mobile-quake-card';
        card.hidden = true;
        layout.appendChild(card);

        let current = 'quake';
        const settingsModal = document.getElementById('settings-modal');
        const settingsOpen = document.getElementById('settings-btn');
        const settingsClose = document.getElementById('settings-close');

        function apply(tab) {
            current = tab;
            document.body.dataset.mtab = tab;
            nav.querySelectorAll('button').forEach(button => {
                const on = button.dataset.tab === tab;
                button.classList.toggle('active', on);
                if (on) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
            });
            // 숨겨져 있던 지도는 크기가 바뀌므로 다시 계산한다.
            setTimeout(() => { try { if (typeof map !== 'undefined' && map) map.invalidateSize(); } catch (e) { /* 지도 없음 */ } }, 60);
        }

        function setTab(tab) {
            if (tab === current) return;
            const settingsShown = settingsModal && !settingsModal.hidden;
            if (tab === 'settings') {
                apply('settings');
                if (!settingsShown && settingsOpen) settingsOpen.click();
                return;
            }
            apply(tab);
            if (settingsShown && settingsClose) settingsClose.click();
            if (tab === 'list') {
                const active = list.querySelector('.eq-item.active');
                if (active) setTimeout(() => active.scrollIntoView({ block: 'center' }), 30);
            }
        }

        nav.addEventListener('click', event => {
            const button = event.target.closest('button[data-tab]');
            if (button) setTab(button.dataset.tab);
        });
        // 설정창을 닫으면(×·Esc) 첫 화면으로 돌아간다.
        document.addEventListener('ksh-settings-close', () => { if (current === 'settings') apply('quake'); });
        document.addEventListener('ksh-settings-open', () => { if (window.matchMedia('(max-width: 820px)').matches) apply('settings'); });

        // 1번 화면의 요약 카드: 선택된 지진(없으면 목록 맨 위 = 가장 최근).
        let queued = false;
        function refreshCard() {
            queued = false;
            const source = list.querySelector('.eq-item.active') || list.querySelector('.eq-item');
            if (!source) { card.hidden = true; card.innerHTML = ''; return; }
            const item = document.createElement('div');
            item.className = source.className.replace(/\b(expanded|active)\b/g, '').trim();
            const scale = source.style.getPropertyValue('--record-scale');
            if (scale) item.style.setProperty('--record-scale', scale);
            ['.record-magnitude', '.record-intensity-box', '.record-main', '.record-depth'].forEach(selector => {
                const part = source.querySelector(selector);
                if (part) item.appendChild(part.cloneNode(true));
            });
            const label = document.createElement('div');
            label.className = 'mqc-label';
            label.textContent = source.classList.contains('active') ? '선택한 지진' : '가장 최근 지진';
            card.replaceChildren(label, item);
            card.dataset.eventKey = source.dataset.eventKey || '';
            card.hidden = false;
        }
        function queueRefresh() {
            if (queued) return;
            queued = true;
            requestAnimationFrame(refreshCard);
        }
        new MutationObserver(queueRefresh).observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
        queueRefresh();

        // 요약 카드를 누르면 목록의 해당 카드로 이동한다.
        card.addEventListener('click', () => {
            setTab('list');
            const key = card.dataset.eventKey;
            const target = key ? [...list.querySelectorAll('.eq-item')].find(node => node.dataset.eventKey === key) : null;
            if (target) setTimeout(() => target.scrollIntoView({ block: 'center' }), 30);
        });

        apply('quake');
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
