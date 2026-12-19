// 설정창: 진도 표시 단위(일본·대만 공통), 기관별 수신 상태, 데이터 출처.
(function () {
    'use strict';

    function init() {
        const modal = document.getElementById('settings-modal');
        const openButton = document.getElementById('settings-btn');
        const closeButton = document.getElementById('settings-close');
        if (!modal || !openButton || !closeButton) return;
        const display = window.KSH_INTENSITY_DISPLAY;
        let opener = null;
        const versionLabel = document.getElementById('app-version');
        if (versionLabel && window.KSH_VERSION) versionLabel.textContent = `v${window.KSH_VERSION}`;

        const radios = [...modal.querySelectorAll('input[name="intensity-display"]')];
        const syncRadios = () => radios.forEach(radio => { radio.checked = display ? radio.value === display.get() : radio.value === 'points'; });
        radios.forEach(radio => radio.addEventListener('change', () => { if (radio.checked && display) display.set(radio.value); }));
        if (display) display.subscribe(syncRadios);
        syncRadios();

        function open() {
            opener = document.activeElement;
            modal.hidden = false;
            syncRadios();
            document.dispatchEvent(new CustomEvent('ksh-settings-open'));
            closeButton.focus();
        }

        function close() {
            modal.hidden = true;
            document.dispatchEvent(new CustomEvent('ksh-settings-close'));
            if (opener && typeof opener.focus === 'function') opener.focus();
        }

        openButton.addEventListener('click', open);
        closeButton.addEventListener('click', close);
        // 바깥(어두운 배경)을 눌러도 닫힌다.
        modal.addEventListener('mousedown', event => { if (event.target === modal) close(); });
        document.addEventListener('keydown', event => {
            if (modal.hidden) return;
            if (event.key === 'Escape') { event.preventDefault(); close(); return; }
            if (event.key !== 'Tab') return;
            // 창 안에서만 Tab 이동
            const focusable = [...modal.querySelectorAll('a[href], button, input, select, textarea, summary')].filter(node => !node.disabled && node.offsetParent !== null);
            if (!focusable.length) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
