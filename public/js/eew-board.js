// 지진 목록 자리를 "관측점별 실시간 진도" 판으로 바꾼다. 두 경우에 나타난다.
//  1) 긴급지진속보(EEW)가 발표됐을 때(위쪽에는 EEW 카드가 있다).
//  2) EEW 없이 지진계에서 진도 1 이상이 실제로 관측될 때(관측된 곳이 없어지면 10초 뒤 목록으로 돌아간다).
//     판이 열려 있는 동안에는 진도 1 미만이어도 감지에 참여한 관측점을 진도 0으로 함께 보여 준다.
//     감지만 되고 관측된 곳이 없는 약한 흔들림은 판을 열지 않고 지도의 점선 원과 알림으로만 알린다.
// 관측점 값은 지진계 레이어(kyoshin.js, TREM, GeoNet)가 KSH_LIVE.providers로 내준다. 공급자는 감지에 참여한 관측점 키 집합을 인자로 받는다.
(() => {
    'use strict';

    const MAX_ROWS = 80;
    const MIN_STATIONS = 1;      // 진도 1 이상 관측점이 이만큼 있거나, 약한 흔들림이 감지되면 판을 연다.
    const HOLD_MS = 2_000;       // 관측이 사라지면 곧바로(깜빡임 방지로 2초만 기다렸다가) 지진 목록으로 돌아간다.
    const escape = value => String(value).replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));

    // 순수 함수(테스트 대상): 공급자들이 돌려준 관측점을 큰 값 순으로 모으고 요약한다. strong은 진도 1 이상(값 0.5 이상) 관측점 수.
    function summarize(stations, maxRows = MAX_ROWS) {
        const list = (Array.isArray(stations) ? stations : [])
            .filter(item => item && Number.isFinite(item.value) && item.label)
            .sort((a, b) => b.value - a.value);
        return {
            total: list.length, strong: list.filter(item => item.value >= 0.5).length, top: list[0] || null,
            rows: list.slice(0, maxRows), hidden: Math.max(0, list.length - maxRows)
        };
    }
    function elapsedText(from, now) {
        const seconds = Math.max(0, Math.floor((now - from) / 1000));
        return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    }

    // 순수 함수(테스트 대상): EEW 없이 판을 열지 말지. 조건을 만족하면 유지 시간을 늘리고, 조건이 사라진 뒤 HOLD_MS가 지나면 닫는다.
    function nextShakeState(state, now, { strong = 0, detected = false } = {}) {
        if (strong >= MIN_STATIONS || detected) return { active: true, since: state.active ? state.since : now, until: now + HOLD_MS };
        if (state.active && now > state.until) return { active: false, since: 0, until: 0 };
        return state;
    }

    // 순수 함수(테스트 대상): 관측점을 감지 이벤트별 묶음과 "감지 밖 진도 1 이상 관측"으로 나눈다. 묶음 안은 큰 값 순.
    function partition(items, groups) {
        const list = (Array.isArray(items) ? items : []).filter(item => item && Number.isFinite(item.value) && item.label);
        const taken = new Set();
        const detected = (Array.isArray(groups) ? groups : []).map(group => {
            const ids = new Set(group.memberIds || []);
            const rows = list.filter(item => item.key !== undefined && ids.has(item.key)).sort((a, b) => b.value - a.value);
            rows.forEach(item => taken.add(item));
            return { group, rows };
        }).filter(entry => entry.rows.length);
        const observed = list.filter(item => !taken.has(item) && item.value >= 0.5).sort((a, b) => b.value - a.value);
        return { detected, observed };
    }

    const api = { summarize, partition, elapsedText, nextShakeState, MIN_STATIONS, HOLD_MS };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_EEW_BOARD = api;

    let currentEew = null;
    let shake = { active: false, since: 0, until: 0 };
    let lastMode = null;

    function collect(members) {
        const providers = (window.KSH_LIVE && window.KSH_LIVE.providers) || [];
        const all = [];
        providers.forEach(provider => { try { all.push(...provider(members)); } catch (error) { /* 한 공급자 오류는 건너뜀 */ } });
        return all;
    }

    function rowHtml(item) {
        const name = item.name || item.region || '';
        const sub = item.name && item.region ? `<small>${escape(item.region)}</small>` : '';
        return `<li class="eew-st-row"><span class="eew-st-badge" style="background:${/^#[0-9a-f]{3,8}$/i.test(item.color) ? item.color : '#4dabf7'}">${escape(item.label)}</span>`
            + `<span class="eew-st-name"><b>${escape(name)}</b> ${sub}</span>`
            + `<span class="eew-st-val">${item.value.toFixed(1)}</span></li>`;
    }

    function section(title, note, rows, limit) {
        const shown = rows.slice(0, limit);
        return `<section class="eew-st-group"><h4>${title}<small>${note}</small></h4><ul class="eew-st-list">${shown.map(rowHtml).join('')}</ul>${rows.length > shown.length ? `<p class="eew-st-more">외 ${rows.length - shown.length}곳</p>` : ''}</section>`;
    }

    // 일본 기상청 진도속보·지진정보(최근 20분, 최대진도 있음): EEW 중에도 목록 대신 판 아래에 보여 준다.
    const SCALE_LABELS = { 10: '1', 20: '2', 30: '3', 40: '4', 45: '5-', 50: '5+', 55: '6-', 60: '6+', 70: '7' };
    function sokuhoHtml() {
        const list = typeof window.KSH_RECENT_QUAKES === 'function' ? window.KSH_RECENT_QUAKES() : [];
        const now = Date.now();
        const rows = (Array.isArray(list) ? list : []).filter(eq => eq && eq.source === 'JMA' && SCALE_LABELS[eq.rawIntensity] && eq.time instanceof Date && now - eq.time.getTime() < 20 * 60_000).slice(0, 6);
        if (!rows.length) return '';
        const items = rows.map(eq => `<li class="eew-st-row"><span class="eew-st-badge" style="background:#55a7ff">${escape(SCALE_LABELS[eq.rawIntensity])}</span><span class="eew-st-name"><b>${escape(eq.place || '일본 인근')}</b> <small>${escape(elapsedText(eq.time.getTime(), now))} 전${Number.isFinite(Number(eq.mag)) && eq.mag ? ` · M${Number(eq.mag).toFixed(1)}` : ''}</small></span></li>`).join('');
        return `<section class="eew-st-group"><h4>일본 진도속보·지진정보<small> 최근 20분</small></h4><ul class="eew-st-list">${items}</ul></section>`;
    }

    function render(board, mode, summary, items) {
        const kyoshinOn = document.getElementById('kyoshin-toggle')?.dataset.on === 'true';
        const groups = (window.KSH_SHAKE && window.KSH_SHAKE.groups) ? window.KSH_SHAKE.groups() : [];
        const { detected, observed } = partition(items, groups);
        const blocks = detected.map((entry, index) => section(
            `감지 ${index + 1} · ${escape(entry.group.label || '지진파 감지')} 부근`,
            ` ${entry.rows.length}곳 · ${elapsedText(entry.group.startedAt, Date.now())} 경과 · 진도 0 포함`, entry.rows, 40));
        if (observed.length) blocks.push(section('관측 진도 1 이상', ` ${observed.length}곳${detected.length ? ' · 감지 지역 밖' : ''}`, observed, MAX_ROWS));
        const empty = kyoshinOn
            ? '<p class="eew-st-empty">지금 진도 1 이상으로 흔들리는 관측점이 없습니다. 지진파가 도달하면 여기에 나타납니다.</p>'
            : '<p class="eew-st-empty">지진계가 꺼져 있어 관측점 진도를 받지 못하고 있습니다.</p><button type="button" class="eew-st-action" data-act="kyoshin">지진계 켜기</button>';
        const timer = mode === 'eew' ? `발표 후 ${elapsedText(currentEew.time.getTime(), Date.now())}` : `감지 후 ${elapsedText(shake.since, Date.now())}`;
        const note = mode === 'shake' ? '<div class="eew-board-note">긴급지진속보 없이 지진계가 감지한 흔들림입니다. 자동 감지라 오탐일 수 있습니다.</div>' : '';
        const zeros = summary.total - summary.strong;
        board.innerHTML = `
            <div class="eew-board-head">
                <strong>관측점별 실시간 진도</strong>
                <span class="eew-board-elapsed">${timer}</span>
                <button type="button" class="eew-st-action" data-act="${mode === 'eew' ? 'peek' : 'peek-obs'}">지진 목록 보기</button>
            </div>
            ${note}
            <div class="eew-board-sub">${summary.total ? `진도 1 이상 ${summary.strong}곳${detected.length ? ` · 감지 ${detected.length}건` : ''}${zeros ? ` · 진도 0 감지 ${zeros}곳` : ''}${summary.strong ? ` · 최대 ${escape(summary.top.label)}` : ''}` : '진도 1 이상 관측점 없음'}</div>
            ${blocks.length ? blocks.join('') : empty}${mode === 'eew' ? sokuhoHtml() : ''}`;
    }

    function tick() {
        const board = document.getElementById('eew-board');
        if (!board) return;
        const now = Date.now();
        const members = (window.KSH_SHAKE && window.KSH_SHAKE.memberKeys) ? window.KSH_SHAKE.memberKeys() : new Set();
        const items = collect(members);
        const summary = summarize(items);
        const detectedGroups = (window.KSH_SHAKE && window.KSH_SHAKE.groups) ? window.KSH_SHAKE.groups().length > 0 : false;
        shake = nextShakeState(shake, now, { strong: summary.strong, detected: detectedGroups });
        const mode = currentEew ? 'eew' : shake.active ? 'shake' : null;
        document.body.classList.toggle('obs-active', mode === 'shake');
        if (mode !== 'shake') document.body.classList.remove('obs-peek');
        if (!mode) { board.hidden = true; board.innerHTML = ''; lastMode = null; return; }
        board.hidden = false;
        lastMode = mode;
        render(board, mode, summary, items);
    }

    window.addEventListener('ksh:eew', event => { currentEew = event.detail && event.detail.eew; tick(); });
    setInterval(tick, 1000);
    document.addEventListener('click', event => {
        const act = event.target && event.target.dataset && event.target.dataset.act;
        if (act === 'peek') document.body.classList.add('eew-peek');
        if (act === 'peek-obs') document.body.classList.add('obs-peek');
        if (act === 'kyoshin') document.getElementById('kyoshin-toggle')?.click();
        if (act === 'unpeek') document.body.classList.remove('eew-peek');
        if (act === 'unpeek-obs') document.body.classList.remove('obs-peek');
    });
})();
