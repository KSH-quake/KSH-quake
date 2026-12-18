// 일본 쓰나미 정보(대쓰나미경보·쓰나미경보·주의보·예보)와 장주기지진동 관측 정보를 목록 위 패널에 보여 준다.
//  - Cloudflare 모드: Worker의 /api/jma-alerts (쓰나미는 P2P지진정보, 장주기지진동은 기상청 XML)
//  - 직접 수신 모드: 쓰나미는 P2P지진정보를 브라우저에서 바로 받는다. 장주기지진동은 기상청 XML을 읽을 수 있는
//    곳이 Worker뿐이라 직접 수신에서는 받지 못한다(패널에 그렇게 알린다).
(() => {
    'use strict';

    const P2P_TSUNAMI_URL = 'https://api.p2pquake.net/v2/history?codes=552&limit=10';
    const POLL_MS = 60 * 1000;
    const POLL_ACTIVE_MS = 30 * 1000;
    const TSUNAMI_MAX_AGE_MS = 24 * 60 * 60 * 1000;

    const GRADES = {
        MajorWarning: { rank: 4, label: '대형 쓰나미 경보', short: '대형 경보', color: '#7b2cbf', text: '#ffffff' },
        Warning: { rank: 3, label: '쓰나미 경보', short: '경보', color: '#e5383b', text: '#ffffff' },
        Watch: { rank: 2, label: '쓰나미 주의보', short: '주의보', color: '#ffc233', text: '#1f1500' },
        Unknown: { rank: 1, label: '쓰나미 예보', short: '예보', color: '#4dabf7', text: '#06111f' }
    };
    const LG_LEVELS = {
        1: { label: '계급 1', note: '약간 큰 흔들림', color: '#6fb7ff', text: '#06111f' },
        2: { label: '계급 2', note: '큰 흔들림', color: '#ffd23f', text: '#1f1700' },
        3: { label: '계급 3', note: '매우 큰 흔들림', color: '#ff8a3d', text: '#1f0e00' },
        4: { label: '계급 4', note: '극히 큰 흔들림', color: '#e5383b', text: '#ffffff' }
    };

    const escapeText = typeof escapeHtml === 'function' ? escapeHtml : value => String(value ?? '').replace(/[&<>'"]/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[character]));

    // ---------------------------------------------------------------- 해석 (Worker의 jma-alerts.ts와 같은 규칙)
    const normalizeGrade = value => (value === 'MajorWarning' || value === 'Warning' || value === 'Watch' ? value : 'Unknown');
    const jstToMs = value => {
        const match = /^(\d{4})[/-](\d{2})[/-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(value ?? ''));
        return match ? Date.parse(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}+09:00`) : NaN;
    };

    function parseTsunamiHistory(history, now = Date.now()) {
        const list = Array.isArray(history) ? history.filter(item => item && item.code === 552) : [];
        const latest = list[0];
        if (!latest || latest.cancelled === true) return null;
        const issuedAt = String(latest.issue?.time ?? latest.time ?? '');
        const time = jstToMs(issuedAt);
        if (!Number.isFinite(time) || now - time > TSUNAMI_MAX_AGE_MS) return null;
        const areas = (Array.isArray(latest.areas) ? latest.areas : [])
            .filter(area => area && typeof area.name === 'string')
            .map(area => ({
                name: area.name,
                grade: normalizeGrade(area.grade),
                immediate: area.immediate === true,
                arrival: area.firstHeight?.arrivalTime || null,
                condition: area.firstHeight?.condition || null,
                maxHeight: area.maxHeight?.description || null
            }))
            .sort((left, right) => GRADES[right.grade].rank - GRADES[left.grade].rank);
        if (!areas.length) return null;
        const maxGrade = areas.reduce((top, area) => (GRADES[area.grade].rank > GRADES[top].rank ? area.grade : top), 'Unknown');
        return { issuedAt, areas, maxGrade };
    }

    // ---------------------------------------------------------------- 표시용 한국어
    const AREA_TOKENS = [
        ['太平洋', '태평양'], ['日本海', '일본해'], ['瀬戸内海', '세토내해'], ['オホーツク海', '오호츠크해'], ['有明・八代海', '아리아케·야쓰시로해'],
        ['沿岸', ' 연안'], ['外海', ' 외해'], ['内海', ' 내해'], ['内陸', ' 내륙'], ['東部', ' 동부'], ['西部', ' 서부'], ['南部', ' 남부'], ['北部', ' 북부'],
        ['中部', ' 중부'], ['諸島', ' 제도'], ['地方', ' 지방']
    ];

    function koreanArea(name) {
        let text = String(name ?? '').normalize('NFKC');
        const jma = window.KSH_JMA_INTENSITY;
        let prefix = '';
        const resolved = jma && typeof jma.prefectureKorean === 'function' ? jma.prefectureKorean(text) : null;
        if (resolved) { prefix = resolved.korean; text = text.slice(resolved.consumed); }
        AREA_TOKENS.forEach(([from, to]) => { text = text.split(from).join(to); });
        return `${prefix}${prefix && text ? ' ' : ''}${text}`.replace(/\s+/g, ' ').trim();
    }

    function koreanHeight(description) {
        if (!description) return '';
        return String(description).normalize('NFKC').replace('巨大', '거대(10m 초과)').replace('高い', '높음(5m 초과)')
            .replace('超', ' 초과').replace('未満', ' 미만').replace(/\s+/g, ' ').trim();
    }

    function koreanCondition(condition) {
        const text = String(condition ?? '').normalize('NFKC');
        if (!text) return '';
        if (text.includes('ただちに')) return '즉시 도달 예상';
        if (text.includes('到達中')) return '도달 중으로 추정';
        if (text.includes('到達を確認') || text.includes('到達')) return '제1파 도달';
        return text;
    }

    const clock = value => {
        const match = /(\d{2}):(\d{2})/.exec(String(value ?? '').replace(/^\d{4}[/-]\d{2}[/-]\d{2}[ T]/, ''));
        return match ? `${match[1]}:${match[2]}` : '';
    };

    // ---------------------------------------------------------------- 화면
    function tsunamiHtml(info) {
        const top = GRADES[info.maxGrade];
        const rows = info.areas.map(area => {
            const grade = GRADES[area.grade];
            const arrival = area.immediate ? '즉시' : clock(area.arrival);
            const detail = [koreanHeight(area.maxHeight) && `예상 ${koreanHeight(area.maxHeight)}`, arrival && `도달 ${arrival}`, koreanCondition(area.condition)]
                .filter(Boolean).join(' · ');
            return `<li class="alert-row"><span class="alert-chip" style="background:${grade.color};color:${grade.text}">${escapeText(grade.short)}</span>
                <span class="alert-area">${escapeText(koreanArea(area.name))}</span>
                <small class="alert-detail">${escapeText(detail)}</small></li>`;
        });
        const head = rows.slice(0, 8).join('');
        const rest = rows.slice(8).join('');
        return `<div class="alert-block alert-tsunami" style="--alert-color:${top.color}">
            <div class="alert-head" style="background:${top.color};color:${top.text}">
                <strong>🌊 ${escapeText(top.label)}</strong>
                <span>${escapeText(clock(info.issuedAt))} 발표 · ${info.areas.length}곳</span>
            </div>
            <ul class="alert-list">${head}</ul>
            ${rest ? `<details class="alert-more"><summary>나머지 ${rows.length - 8}곳 보기</summary><ul class="alert-list">${rest}</ul></details>` : ''}
        </div>`;
    }

    function longPeriodHtml(items) {
        const info = items[0];
        const level = LG_LEVELS[Math.min(4, Math.max(1, info.maxLgInt))];
        const areaRows = info.areas.map(area => {
            const item = LG_LEVELS[Math.min(4, Math.max(1, area.lgInt))];
            return `<li class="alert-row"><span class="alert-chip" style="background:${item.color};color:${item.text}">${area.lgInt}</span>
                <span class="alert-area">${escapeText(koreanArea(area.name))}</span><small class="alert-detail">${escapeText(item.note)}</small></li>`;
        });
        const meta = [clock(info.originTime) && `${clock(info.originTime)} 발생`, info.hypocenter && koreanArea(info.hypocenter), info.magnitude !== null && `M${info.magnitude.toFixed(1)}`]
            .filter(Boolean).join(' · ');
        return `<div class="alert-block alert-longperiod" style="--alert-color:${level.color}">
            <div class="alert-head" style="background:${level.color};color:${level.text}">
                <strong>〰 장주기지진동 ${escapeText(level.label)}</strong>
                <span>${escapeText(level.note)}</span>
            </div>
            <p class="alert-meta">${escapeText(meta)}</p>
            <ul class="alert-list">${areaRows.slice(0, 6).join('')}</ul>
            ${areaRows.length > 6 ? `<details class="alert-more"><summary>나머지 ${areaRows.length - 6}곳 보기</summary><ul class="alert-list">${areaRows.slice(6).join('')}</ul></details>` : ''}
        </div>`;
    }

    function render(panel, data) {
        const parts = [];
        if (data.tsunami) parts.push(tsunamiHtml(data.tsunami));
        if (Array.isArray(data.longPeriod) && data.longPeriod.length) parts.push(longPeriodHtml(data.longPeriod));
        panel.innerHTML = parts.join('');
        panel.hidden = parts.length === 0;
        panel.classList.toggle('has-tsunami', Boolean(data.tsunami));
    }

    // ---------------------------------------------------------------- 수신
    async function fetchJsonWithTimeout(url, timeoutMs) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return await response.json();
        } finally {
            clearTimeout(timer);
        }
    }

    async function load() {
        const base = String(window.KSH_API_BASE_URL || '').replace(/\/$/, '');
        if (base) {
            try {
                const data = await fetchJsonWithTimeout(`${base}/api/jma-alerts`, 15000);
                return { tsunami: data.tsunami || null, longPeriod: data.longPeriod || [], errors: data.errors || {} };
            } catch (error) {
                console.warn('일본 특보 중계 수신 실패, 직접 수신으로 전환:', error);
            }
        }
        const errors = { longPeriod: '직접 수신에서는 장주기지진동을 받을 수 없습니다.' };
        let tsunami = null;
        try {
            tsunami = parseTsunamiHistory(await fetchJsonWithTimeout(P2P_TSUNAMI_URL, 12000));
        } catch (error) {
            errors.tsunami = error.message || String(error);
        }
        return { tsunami, longPeriod: [], errors };
    }

    function start() {
        const panel = document.getElementById('jma-alert-panel');
        if (!panel) return;
        let stopped = false;
        const cycle = async () => {
            let next = POLL_MS;
            try {
                const data = await load();
                render(panel, data);
                if (data.tsunami) next = POLL_ACTIVE_MS;
                window.KSH_jmaAlertErrors = data.errors;
            } catch (error) {
                console.warn('일본 특보 수신 실패:', error);
            }
            if (!stopped) setTimeout(cycle, next);
        };
        cycle();
        window.addEventListener('pagehide', () => { stopped = true; }, { once: true });
    }

    window.KSH_JMA_ALERTS = { parseTsunamiHistory, koreanArea, koreanHeight, koreanCondition };
    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
        else start();
    }
})();
