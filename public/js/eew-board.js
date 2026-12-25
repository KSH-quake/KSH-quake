// 긴급지진속보(EEW)가 나오면 왼쪽 지진 목록 자리를 EEW 전용 판으로 바꾼다.
// 위쪽에는 EEW 카드(eew.js)가 있고, 이 판은 그 아래에 "지금 흔들리는 관측점"(진도 1 이상)을 큰 순서로 보여 준다.
// 관측점 값은 지진계 레이어(kyoshin.js, TREM)가 KSH_LIVE.providers로 내준다.
(() => {
    'use strict';

    const MAX_ROWS = 80;
    const escape = value => String(value).replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));

    // 순수 함수(테스트 대상): 공급자들이 돌려준 관측점을 큰 값 순으로 모으고 요약한다.
    function summarize(stations, maxRows = MAX_ROWS) {
        const list = (Array.isArray(stations) ? stations : [])
            .filter(item => item && Number.isFinite(item.value) && item.label)
            .sort((a, b) => b.value - a.value);
        return { total: list.length, top: list[0] || null, rows: list.slice(0, maxRows), hidden: Math.max(0, list.length - maxRows) };
    }
    function elapsedText(from, now) {
        const seconds = Math.max(0, Math.floor((now - from) / 1000));
        return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    }

    const api = { summarize, elapsedText };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_EEW_BOARD = api;

    let timer = null;
    let currentEew = null;

    function collect() {
        const providers = (window.KSH_LIVE && window.KSH_LIVE.providers) || [];
        const all = [];
        providers.forEach(provider => { try { all.push(...provider()); } catch (error) { /* 한 공급자 오류는 건너뜀 */ } });
        return all;
    }

    function render() {
        const board = document.getElementById('eew-board');
        if (!board || !currentEew) return;
        const kyoshinOn = document.getElementById('kyoshin-toggle')?.dataset.on === 'true';
        const summary = summarize(collect());
        const rows = summary.rows.map(item => `<li class="eew-st-row"><span class="eew-st-badge" style="background:${/^#[0-9a-f]{3,8}$/i.test(item.color) ? item.color : '#4dabf7'}">${escape(item.label)}</span>`
            + `<span class="eew-st-name">${escape(item.region)}${item.region && item.name ? ' ' : ''}${escape(item.name)}</span>`
            + `<span class="eew-st-val">${item.value.toFixed(1)}</span></li>`).join('');
        const empty = kyoshinOn
            ? '<p class="eew-st-empty">지금 진도 1 이상으로 흔들리는 관측점이 없습니다. 지진파가 도달하면 여기에 나타납니다.</p>'
            : '<p class="eew-st-empty">지진계가 꺼져 있어 관측점 진도를 받지 못하고 있습니다.</p><button type="button" class="eew-st-action" data-act="kyoshin">지진계 켜기</button>';
        board.innerHTML = `
            <div class="eew-board-head">
                <strong>관측점별 실시간 진도</strong>
                <span class="eew-board-elapsed">발표 후 ${elapsedText(currentEew.time.getTime(), Date.now())}</span>
                <button type="button" class="eew-st-action" data-act="peek">지진 목록 보기</button>
            </div>
            <div class="eew-board-sub">${summary.total ? `진도 1 이상 ${summary.total}곳 · 최대 ${escape(summary.top.label)}` : '진도 1 이상 관측점 없음'}</div>
            ${summary.total ? `<ul class="eew-st-list">${rows}</ul>${summary.hidden ? `<p class="eew-st-more">외 ${summary.hidden}곳</p>` : ''}` : empty}`;
    }

    function setActive(eew) {
        currentEew = eew;
        const board = document.getElementById('eew-board');
        if (!board) return;
        if (!eew) { board.hidden = true; board.innerHTML = ''; clearInterval(timer); timer = null; return; }
        board.hidden = false;
        render();
        if (!timer) timer = setInterval(render, 1000);
    }

    window.addEventListener('ksh:eew', event => setActive(event.detail && event.detail.eew));
    document.addEventListener('click', event => {
        const act = event.target && event.target.dataset && event.target.dataset.act;
        if (act === 'peek') document.body.classList.add('eew-peek');
        if (act === 'kyoshin') document.getElementById('kyoshin-toggle')?.click();
        if (act === 'unpeek') document.body.classList.remove('eew-peek');
    });
})();
