// 일본 쓰나미 정보(대쓰나미경보·쓰나미경보·주의보·예보)는 목록 위 패널에, 장주기지진동 계급은 해당 지진 카드에 보여 준다.
// 둘 다 기상청 XML 피드(eqvol_l.xml)가 원본이다.
//  - 직접 수신(기본): 브라우저가 공개 프록시를 거쳐 기상청 XML을 읽는다. 쓰나미는 실패하면 P2P지진정보로 대체한다.
//  - Cloudflare 모드: Worker의 /api/jma-alerts가 같은 일을 하고 30초 동안 캐시한다.
(() => {
    'use strict';

    const JMA_FEED_URL = 'https://www.data.jma.go.jp/developer/xml/feed/eqvol_l.xml';
    const LONG_PERIOD_MAX_AGE_MS = 24 * 60 * 60 * 1000;
    const P2P_TSUNAMI_URL = 'https://api.p2pquake.net/v2/history?codes=552&limit=10';
    const POLL_MS = 90 * 1000;
    const POLL_ACTIVE_MS = 45 * 1000;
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

    // ---------------------------------------------------------------- 기상청 XML 해석 (Worker의 jma-alerts.ts와 같은 규칙)
    const tag = (xml, name) => {
        const match = new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`).exec(xml);
        return match ? match[1].trim() : null;
    };

    function parseFeedEntries(xml, titlePrefix) {
        return [...String(xml).matchAll(/<entry>([\s\S]*?)<\/entry>/g)]
            .filter(entry => (tag(entry[1], 'title') || '').startsWith(titlePrefix))
            .map(entry => {
                const link = /<link[^>]*href="([^"]+)"/.exec(entry[1]);
                return { url: (link && link[1]) || tag(entry[1], 'id') || '', updated: tag(entry[1], 'updated') };
            })
            .filter(entry => /^https?:\/\//.test(entry.url));
    }

    function parseTsunamiXml(xml, now = Date.now()) {
        const headMatch = /<Head>([\s\S]*?)<\/Head>/.exec(xml);
        const head = headMatch ? headMatch[1] : '';
        const title = tag(head, 'Title') || '';
        const reportedAt = tag(head, 'ReportDateTime');
        if (/解除|取消/.test(title) || tag(head, 'InfoType') === '取消') return null;
        const time = Date.parse(reportedAt || '');
        if (!Number.isFinite(time) || now - time > TSUNAMI_MAX_AGE_MS) return null;
        const areas = [...String(xml).matchAll(/<Item>([\s\S]*?)<\/Item>/g)].flatMap(item => {
            const body = item[1];
            const areaMatch = /<Area>([\s\S]*?)<\/Area>/.exec(body);
            const name = tag(areaMatch ? areaMatch[1] : '', 'Name');
            const kindMatch = /<Kind>\s*<Name>([^<]*)<\/Name>/.exec(body);
            const kind = kindMatch ? kindMatch[1] : '';
            const grade = kind.includes('大津波警報') ? 'MajorWarning' : kind.includes('津波警報') ? 'Warning'
                : kind.includes('津波注意報') ? 'Watch' : kind.includes('津波予報') ? 'Unknown' : null;
            if (!name || !grade) return [];
            const condition = tag(body, 'Condition');
            const height = /<(?:[\w-]+:)?TsunamiHeight[^>]*description="([^"]*)"/.exec(body);
            return [{
                name, grade,
                immediate: Boolean(condition && condition.includes('ただちに')),
                arrival: tag(body, 'ArrivalTime'),
                condition,
                maxHeight: height ? height[1] : null
            }];
        }).sort((left, right) => GRADES[right.grade].rank - GRADES[left.grade].rank);
        if (!areas.length) return null;
        const maxGrade = areas.reduce((top, area) => (GRADES[area.grade].rank > GRADES[top].rank ? area.grade : top), 'Unknown');
        return { issuedAt: reportedAt || '', areas, maxGrade };
    }

    function parseLongPeriodXml(xml, id) {
        const intensityMatch = /<Intensity>([\s\S]*?)<\/Intensity>/.exec(xml);
        if (!intensityMatch) return null;
        const intensity = intensityMatch[1];
        const maxLgInt = Number.parseInt(tag(intensity, 'MaxLgInt') || '', 10);
        const areas = [...intensity.matchAll(/<Area>([\s\S]*?)<\/Area>/g)]
            .map(area => ({ name: tag(area[1], 'Name') || '', lgInt: Number.parseInt(tag(area[1], 'MaxLgInt') || '', 10) }))
            .filter(area => area.name && Number.isFinite(area.lgInt) && area.lgInt >= 1)
            .sort((left, right) => right.lgInt - left.lgInt);
        const top = Number.isFinite(maxLgInt) ? maxLgInt : (areas.length ? areas[0].lgInt : NaN);
        if (!Number.isFinite(top) || top < 1) return null;
        const earthquakeMatch = /<Earthquake>([\s\S]*?)<\/Earthquake>/.exec(xml);
        const earthquake = earthquakeMatch ? earthquakeMatch[1] : '';
        const magnitude = Number.parseFloat(tag(earthquake, 'Magnitude') || '');
        const coordinate = /^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/.exec(tag(earthquake, 'Coordinate') || '');
        const hypocenterMatch = /<Hypocenter>([\s\S]*?)<\/Hypocenter>/.exec(earthquake);
        return {
            id,
            lat: coordinate ? Number.parseFloat(coordinate[1]) : null,
            lng: coordinate ? Number.parseFloat(coordinate[2]) : null,
            reportedAt: tag(xml, 'ReportDateTime'),
            originTime: tag(earthquake, 'OriginTime'),
            hypocenter: tag(hypocenterMatch ? hypocenterMatch[1] : '', 'Name'),
            magnitude: Number.isFinite(magnitude) ? magnitude : null,
            maxLgInt: top,
            areas
        };
    }

    // ---------------------------------------------------------------- 지진 카드에 붙이기
    let latestLongPeriod = [];
    const MATCH_WINDOW_MS = 3 * 60 * 1000;
    const MATCH_DISTANCE_DEGREES = 1.5;

    // JMA 지진(원 보고) 하나에 맞는 장주기지진동 관측 정보를 찾는다. 발생 시각 ±3분, 좌표가 있으면 1.5° 이내.
    function longPeriodFor(eq) {
        if (!eq || !latestLongPeriod.length) return null;
        const sources = Array.isArray(eq.sources) ? eq.sources : [eq.source];
        if (!sources.includes('JMA')) return null;
        const report = (Array.isArray(eq.reports) ? eq.reports : []).find(item => item.source === 'JMA') || eq;
        const time = new Date(report.time).getTime();
        if (!Number.isFinite(time)) return null;
        const lat = Number(report.lat);
        const lng = Number(report.lng);
        let best = null;
        let bestDiff = Infinity;
        latestLongPeriod.forEach(info => {
            const diff = Math.abs(Date.parse(info.originTime || '') - time);
            if (!Number.isFinite(diff) || diff > MATCH_WINDOW_MS) return;
            if (info.lat !== null && info.lng !== null && Number.isFinite(lat) && Number.isFinite(lng)
                && Math.hypot(info.lat - lat, info.lng - lng) > MATCH_DISTANCE_DEGREES) return;
            if (diff < bestDiff) { best = info; bestDiff = diff; }
        });
        return best;
    }

    const longPeriodLevel = value => LG_LEVELS[Math.min(4, Math.max(1, value))];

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
        if (typeof translateRegion === 'function') text = translateRegion(text) || text;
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

    function render(panel, data) {
        const parts = [];
        if (data.tsunami) parts.push(tsunamiHtml(data.tsunami));
        panel.innerHTML = parts.join('');
        panel.hidden = parts.length === 0;
        panel.classList.toggle('has-tsunami', Boolean(data.tsunami));
        // 해당 예보구의 해안선을 등급색으로 칠한다(쓰나미 정보가 없으면 지운다).
        if (window.KSH_TSUNAMI_COAST && typeof window.KSH_TSUNAMI_COAST.update === 'function') window.KSH_TSUNAMI_COAST.update(data.tsunami);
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
        return loadDirect();
    }

    // 기상청 피드 한 번으로 쓰나미와 장주기지진동을 함께 읽는다. 프록시가 막히면 쓰나미는 P2P지진정보로 대체한다.
    async function loadDirect() {
        const errors = {};
        const fetchText = window.KSH_fetchTextAny;
        const now = Date.now();
        let tsunami = null;
        let longPeriod = [];
        try {
            if (typeof fetchText !== 'function') throw new Error('수신 함수를 찾지 못했습니다.');
            const options = { accept: 'application/xml,text/xml,*/*', timeoutMs: 12000, deadlineMs: 30000 };
            const feed = await fetchText(JMA_FEED_URL, options);
            const tsunamiEntry = parseFeedEntries(feed, '津波警報・注意報・予報')[0];
            const longEntries = parseFeedEntries(feed, '長周期地震動に関する観測情報')
                .filter(entry => !entry.updated || now - Date.parse(entry.updated) <= LONG_PERIOD_MAX_AGE_MS).slice(0, 3);
            const [tsunamiResult, longResults] = await Promise.all([
                tsunamiEntry ? fetchText(tsunamiEntry.url, options).then(xml => parseTsunamiXml(xml, now)) : Promise.resolve(null),
                Promise.allSettled(longEntries.map(async entry => parseLongPeriodXml(await fetchText(entry.url, options), entry.url)))
            ]);
            tsunami = tsunamiResult;
            longPeriod = longResults.flatMap(result => (result.status === 'fulfilled' && result.value ? [result.value] : []));
        } catch (error) {
            errors.longPeriod = error.message || String(error);
            try {
                tsunami = parseTsunamiHistory(await fetchJsonWithTimeout(P2P_TSUNAMI_URL, 12000), now);
            } catch (fallbackError) {
                errors.tsunami = fallbackError.message || String(fallbackError);
            }
        }
        return { tsunami, longPeriod, errors };
    }

    function start() {
        const panel = document.getElementById('jma-alert-panel');
        if (!panel) return;
        let stopped = false;
        const cycle = async () => {
            let next = POLL_MS;
            try {
                const data = await load();
                const changed = JSON.stringify(data.longPeriod.map(item => item.id)) !== JSON.stringify(latestLongPeriod.map(item => item.id));
                latestLongPeriod = data.longPeriod;
                render(panel, data);
                if (changed && typeof window.renderCachedEarthquakeData === 'function') window.renderCachedEarthquakeData();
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

    window.KSH_JMA_ALERTS = {
        parseTsunamiHistory, parseTsunamiXml, parseLongPeriodXml, parseFeedEntries, longPeriodFor, longPeriodLevel,
        koreanArea, koreanHeight, koreanCondition, setLongPeriodForTest: items => { latestLongPeriod = items; }
    };
    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
        else start();
    }
})();
