// 지진 카드 상세의 "지역별 최대진도"를 만든다. 선택한 지진에 대해서만 받는다.
//  - 일본(JMA): 관측점 진도를 기상청 세분구역으로 묶은 최대진도(jma-intensity.js의 loadAreaSummary)
//  - 한국(KMA): 기상청 진도 상세 페이지(/w/XML/INTENSITY/i_3_발생시각.html)의 시·도별 최대진도
//  - 대만(CWA): ExpTech 보고서 상세(/api/v2/eq/report/{id})의 현·시별 최대진도
//  - 중국(CENC): 최대진도만 발표하므로 지역별 정보 없음
// Cloudflare 모드와 직접수신 모드가 같은 경로를 쓴다: 먼저 Worker 중계(/api/...)를 쓰고,
// 안 되면 공개 프록시/원본에 직접 요청한다. 어느 모드든 결과는 같다.
(() => {
    'use strict';

    const KMA_INTENSITY_BASE = 'https://www.weather.go.kr/w/XML/INTENSITY/';
    const CWA_REPORT_BASE = 'https://api.core.exptech.dev/api/v2/eq/report/';
    const CACHE_TTL_MS = 60 * 1000;
    const FAILURE_TTL_MS = 15 * 1000;
    const KMA_PROVINCES = new Set([
        '서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종', '경기', '강원',
        '충북', '충남', '전북', '전남', '전남광주', '경북', '경남', '제주'
    ]);

    // ---------------------------------------------------------------- 순수 함수(테스트 대상)
    const stripTags = value => String(value ?? '')
        .replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();

    // 기상청 진도 상세 페이지에서 시·도별 최대진도를 읽는다. 진도는 roma_N.png 이미지 이름에 들어 있다.
    // 시·도 행이 하나도 없으면(페이지 구조가 바뀐 경우) 모든 행을 그대로 쓴다.
    function parseKmaIntensityPage(html) {
        const rows = String(html ?? '').match(/<tr\b[\s\S]*?<\/tr>/gi) || [];
        const all = new Map();
        const provinces = new Map();
        rows.forEach(row => {
            const image = row.match(/roma_(\d+)\.png/i);
            if (!image) return;
            const level = Number(image[1]);
            if (!(level >= 1)) return;
            const firstCell = (row.match(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/i) || [])[1] || '';
            const name = stripTags(firstCell).replace(/\s*\+\s*$/, '').trim();
            if (!name) return;
            const target = KMA_PROVINCES.has(name) ? provinces : null;
            [all, target].forEach(map => {
                if (map && (!map.has(name) || level > map.get(name))) map.set(name, level);
            });
        });
        const chosen = provinces.size ? provinces : all;
        return [...chosen].map(([name, level]) => ({ name, level }));
    }

    // 기상청 발생시각(한국 표준시)을 상세 페이지 주소에 쓰는 14자리 숫자로 바꾼다.
    function kmaDetailStamp(time) {
        const ms = time instanceof Date ? time.getTime() : new Date(time).getTime();
        if (!Number.isFinite(ms)) return null;
        return new Date(ms + 9 * 60 * 60 * 1000).toISOString().slice(0, 19).replace(/\D/g, '');
    }

    // ExpTech 보고서 상세의 list(현·시 → int)를 읽는다.
    function parseCwaReportDetail(data) {
        const list = data && typeof data === 'object' ? data.list : null;
        if (!list || typeof list !== 'object') return [];
        return Object.entries(list)
            .map(([name, value]) => ({ name, level: Number(value && value.int) }))
            .filter(item => Number.isFinite(item.level));
    }

    // [{name, level}] → 진도가 높은 순의 묶음 [{text, rank, color, textColor, areas}]
    function groupAreas(items, describe) {
        const groups = new Map();
        items.forEach(item => {
            const info = describe(item.level);
            if (!info) return;
            const key = info.rank;
            if (!groups.has(key)) groups.set(key, { text: info.text, rank: info.rank, color: info.color, textColor: info.textColor, areas: [] });
            groups.get(key).areas.push(item.name);
        });
        return [...groups.values()]
            .sort((left, right) => right.rank - left.rank)
            .map(group => ({ ...group, areas: [...new Set(group.areas)].sort((a, b) => a.localeCompare(b, 'ko')) }));
    }

    const api = { parseKmaIntensityPage, kmaDetailStamp, parseCwaReportDetail, groupAreas, KMA_PROVINCES };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_REGIONAL_INTENSITY = api;

    // ================================================================ 브라우저 전용
    async function fetchWithTimeout(url, timeoutMs, parse) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return await parse(response);
        } finally {
            clearTimeout(timer);
        }
    }

    const apiBase = () => String(window.KSH_API_BASE_URL || '').replace(/\/$/, '');

    async function firstSuccess(attempts) {
        let lastError = null;
        for (const attempt of attempts) {
            try { return await attempt(); } catch (error) { lastError = error; }
        }
        throw lastError || new Error('수신 실패');
    }

    function loadKmaItems(stamp) {
        const attempts = [];
        if (apiBase()) {
            attempts.push(async () => parseKmaIntensityPage(
                await fetchWithTimeout(`${apiBase()}/api/kma/intensity?t=${stamp}`, 12000, response => response.text())));
        }
        if (typeof window.KSH_fetchTextAny === 'function') {
            attempts.push(async () => parseKmaIntensityPage(await window.KSH_fetchTextAny(`${KMA_INTENSITY_BASE}i_3_${stamp}.html`, {
                skipDirect: true, cacheBust: true, accept: 'text/html,application/xhtml+xml,*/*'
            })));
        }
        return firstSuccess(attempts).then(items => {
            if (!items.length) throw new Error('진도 상세 표가 비어 있습니다.');
            return items;
        });
    }

    function loadCwaItems(reportId) {
        const attempts = [];
        if (apiBase()) {
            attempts.push(async () => parseCwaReportDetail(
                await fetchWithTimeout(`${apiBase()}/api/cwa/report?id=${encodeURIComponent(reportId)}`, 12000, response => response.json())));
        }
        attempts.push(async () => parseCwaReportDetail(
            await fetchWithTimeout(`${CWA_REPORT_BASE}${encodeURIComponent(reportId)}`, 12000, response => response.json())));
        return firstSuccess(attempts).then(items => {
            if (!items.length) throw new Error('지역별 진도가 비어 있습니다.');
            return items;
        });
    }

    const translate = name => (typeof translateRegion === 'function' ? translateRegion(name) || name : name);

    const reportOf = (eq, source) => (Array.isArray(eq.reports) ? eq.reports : []).find(report => report.source === source)
        || (eq.source === source ? eq : null);

    // 반환: { agency, title, groups: [...], count } 또는 { agency, title, empty: '이유' } 또는 null(해당 없음)
    async function compute(eq) {
        const estimator = window.KSH_INTENSITY_ESTIMATE;
        const sources = Array.isArray(eq.sources) ? eq.sources : [eq.source];

        if (sources.includes('JMA') && window.KSH_JMA_INTENSITY && window.KSH_JMA_INTENSITY.loadAreaSummary) {
            const title = '지역별 관측진도 (JMA)';
            const summary = await window.KSH_JMA_INTENSITY.loadAreaSummary(eq);
            const groups = groupAreas(
                summary.items.map(item => ({ name: translate(item.name), level: item.level })),
                level => (level ? { text: level.korean, rank: level.rank, color: level.color, textColor: level.text } : null));
            return groups.length
                ? { agency: 'JMA', title, groups, count: summary.items.length }
                : { agency: 'JMA', title, empty: summary.error ? '지역별 진도를 불러오지 못했습니다.' : '이 지진의 지역별 진도 정보가 아직 없습니다.' };
        }

        const cwa = sources.includes('CWA') ? reportOf(eq, 'CWA') : null;
        if (cwa && String(cwa.id || '').startsWith('CWA_')) {
            const title = '지역별 관측진도 (CWA)';
            try {
                const items = await loadCwaItems(String(cwa.id).slice(4));
                const groups = groupAreas(items, level => estimator.describeLevel('cwa', level));
                if (groups.length) return { agency: 'CWA', title, groups, count: items.length };
            } catch (error) {
                console.warn('CWA 지역별 진도 수신 실패:', error);
                return { agency: 'CWA', title, empty: '지역별 진도를 불러오지 못했습니다.' };
            }
            return { agency: 'CWA', title, empty: '이 지진의 지역별 진도 정보가 아직 없습니다.' };
        }

        const kma = sources.includes('KMA') ? reportOf(eq, 'KMA') : null;
        if (kma) {
            const title = '시·도별 관측진도 (KMA)';
            const stamp = kmaDetailStamp(kma.time);
            if (!stamp) return { agency: 'KMA', title, empty: '발생 시각을 알 수 없어 지역별 진도를 찾지 못했습니다.' };
            try {
                const items = await loadKmaItems(stamp);
                const groups = groupAreas(items, level => estimator.describeLevel('kma', level));
                if (groups.length) return { agency: 'KMA', title, groups, count: items.length };
            } catch (error) {
                console.warn('KMA 시·도별 진도 수신 실패:', error);
                return { agency: 'KMA', title, empty: '시·도별 진도 상세정보가 없습니다. (규모 2.0 미만이거나 아직 발표 전)' };
            }
            return { agency: 'KMA', title, empty: '시·도별 진도 상세정보가 없습니다.' };
        }

        if (sources.includes('CENC')) {
            return { agency: 'CENC', title: '지역별 관측진도 (CENC)', empty: '중국지진대망센터는 최대진도만 발표하며 지역별 진도는 제공하지 않습니다.' };
        }
        return null;
    }

    const cache = new Map();
    function load(eq) {
        const key = eq.eventKey || eq.id;
        const hit = cache.get(key);
        if (hit && hit.expires > Date.now()) return hit.promise;
        const promise = compute(eq).then(result => {
            const entry = cache.get(key);
            if (entry && entry.promise === promise) entry.expires = Date.now() + (result && result.empty ? FAILURE_TTL_MS : CACHE_TTL_MS);
            return result;
        }, error => {
            console.warn('지역별 진도 계산 실패:', error);
            const entry = cache.get(key);
            if (entry && entry.promise === promise) entry.expires = Date.now() + FAILURE_TTL_MS;
            return { agency: '', title: '지역별 관측진도', empty: '지역별 진도를 불러오지 못했습니다.' };
        });
        cache.set(key, { promise, expires: Date.now() + CACHE_TTL_MS });
        if (cache.size > 60) cache.delete(cache.keys().next().value);
        return promise;
    }

    window.KSH_REGIONAL_INTENSITY.load = load;
})();
