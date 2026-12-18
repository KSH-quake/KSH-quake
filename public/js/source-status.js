// 기관별 수신 상태 패널. 상단의 연결 상태 글자를 누르면 열린다.
// 데이터는 window.KSH_sourceStatusProvider()가 준다: { mode, degraded, rows: [{ code, ok, count, lastSuccessAt, error, failures }] }
// Cloudflare 모드는 Worker가 보고한 값을, 직접 수신 모드는 브라우저가 기록한 값을 쓴다.
(function () {
    'use strict';

    function relativeTime(value) {
        const time = typeof value === 'number' ? value : Date.parse(value || '');
        if (!Number.isFinite(time)) return '-';
        const seconds = Math.max(0, Math.round((Date.now() - time) / 1000));
        if (seconds < 60) return '방금';
        if (seconds < 3600) return `${Math.floor(seconds / 60)}분 전`;
        if (seconds < 86400) return `${Math.floor(seconds / 3600)}시간 전`;
        return `${Math.floor(seconds / 86400)}일 전`;
    }

    // 오류 문구는 길고 기술적이라 앞부분만 보여 주고, 전체는 마우스를 올리면 나온다.
    function shortError(message) {
        const text = String(message || '').replace(/\s+/g, ' ').trim();
        return text.length > 150 ? `${text.slice(0, 150)}…` : text;
    }

    function sortRows(rows) {
        return [...rows].sort((left, right) => {
            if (left.ok !== right.ok) return left.ok ? 1 : -1;
            return String(left.code).localeCompare(String(right.code));
        });
    }

    function build(snapshot) {
        const panel = document.getElementById('source-status-panel');
        if (!panel) return;
        const body = panel.querySelector('.source-status-body');
        const summary = panel.querySelector('.source-status-summary');
        body.textContent = '';
        const rows = sortRows(snapshot.rows || []);
        const failing = rows.filter(row => !row.ok).length;
        const modeText = snapshot.mode === 'direct' ? '기관 직접 수신'
            : snapshot.degraded ? 'Cloudflare 한도 초과 · 기관 직접 수신' : 'Cloudflare 실시간 수신';
        summary.textContent = rows.length
            ? `${modeText} · 정상 ${rows.length - failing}/${rows.length}곳${failing ? ` · 실패 ${failing}곳` : ''}`
            : `${modeText} · 아직 받은 상태 정보가 없습니다.`;

        rows.forEach(row => {
            const line = document.createElement('div');
            line.className = `source-status-row ${row.ok ? 'ok' : 'fail'}`;
            const dot = document.createElement('span');
            dot.className = 'source-status-dot';
            dot.setAttribute('aria-label', row.ok ? '정상' : '실패');
            const code = document.createElement('strong');
            code.textContent = row.code;
            const count = document.createElement('span');
            count.className = 'source-status-count';
            count.textContent = Number.isFinite(row.count) ? `${row.count}건` : '-';
            const when = document.createElement('span');
            when.className = 'source-status-when';
            when.textContent = row.lastSuccessAt ? `최근 성공 ${relativeTime(row.lastSuccessAt)}` : '성공 기록 없음';
            line.append(dot, code, count, when);
            if (!row.ok) {
                const error = document.createElement('span');
                error.className = 'source-status-error';
                error.textContent = shortError(row.error) || '원인을 알 수 없습니다.';
                error.title = String(row.error || '');
                line.append(error);
            }
            body.append(line);
        });
    }

    function refresh() {
        const provider = window.KSH_sourceStatusProvider;
        build(typeof provider === 'function' ? provider() : { mode: 'direct', rows: [] });
    }

    function setOpen(open) {
        const panel = document.getElementById('source-status-panel');
        const trigger = document.getElementById('conn-status');
        if (!panel) return;
        panel.hidden = !open;
        if (trigger) trigger.setAttribute('aria-expanded', String(open));
        if (open) {
            refresh();
            panel.querySelector('.source-status-close')?.focus();
        } else if (trigger) {
            trigger.focus();
        }
    }

    function init() {
        const trigger = document.getElementById('conn-status');
        const panel = document.getElementById('source-status-panel');
        if (!trigger || !panel) return;
        trigger.setAttribute('role', 'button');
        trigger.setAttribute('tabindex', '0');
        trigger.setAttribute('aria-expanded', 'false');
        trigger.title = '기관별 수신 상태 보기';
        trigger.addEventListener('click', () => setOpen(panel.hidden));
        trigger.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setOpen(panel.hidden); }
        });
        panel.querySelector('.source-status-close').addEventListener('click', () => setOpen(false));
        document.addEventListener('keydown', event => { if (event.key === 'Escape' && !panel.hidden) setOpen(false); });
        // 열려 있는 동안 10초마다 갱신해 "n분 전" 표시를 맞춘다.
        window.setInterval(() => { if (!panel.hidden) refresh(); }, 10_000);
    }

    window.KSH_sourceStatusUi = { relativeTime, shortError, sortRows };
    if (typeof module !== 'undefined' && module.exports) module.exports = window.KSH_sourceStatusUi;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
