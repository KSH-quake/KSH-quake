// 사전(utils.js의 translateRegion)에 없어 한자로 남은 지명을 Wikidata에서 한국어 이름으로 찾아 바꾼다.
//  - 화면에 이미 그려진 지명 텍스트에서 한자 덩어리를 찾아, 한국어 이름을 받으면 그 자리에서 바꾼다(결과는 브라우저에 저장).
//  - 못 찾으면 한자 그대로 둔다. 같은 이름은 다시 묻지 않는다(성공 30일, 실패 3일).
//  - 검색은 이름 앞부분이 같은 항목 중 한국어 이름이 있는 것을 고르므로, 드물게 같은 이름의 다른 곳으로 잘못 나올 수 있다.
(function () {
    const CACHE_KEY = 'ksh-place-translate-v1';
    const OK_TTL_MS = 30 * 24 * 60 * 60 * 1000;
    const FAIL_TTL_MS = 3 * 24 * 60 * 60 * 1000;
    const API = 'https://www.wikidata.org/w/api.php';
    const RUN_PATTERN = /[\u3040-\u30ff\u3400-\u9fff]{2,}/g;
    const SELECTOR = '.lw-place, .eew-st-name, .detail-place, .eq-place, .int-place, .regional-areas, .alert-area, .toast, .agency-report dd, .alert-hypo';
    const SUFFIXES = '현시구군주향진성도읍촌';
    const MAX_PER_MINUTE = 40;

    let cache = {};
    try { cache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') || {}; } catch (error) { cache = {}; }
    const pending = new Set();
    let sentThisMinute = 0;
    let minuteStart = Date.now();

    const save = () => { try { localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch (error) { /* 저장 못 해도 동작 */ } };
    const fresh = entry => entry && Date.now() - entry.at < (entry.ko ? OK_TTL_MS : FAIL_TTL_MS);

    function findRuns(text) {
        return [...String(text || '').matchAll(RUN_PATTERN)].map(match => match[0]);
    }

    // 검색 결과에서 고를 항목: 이름이 한자 덩어리로 시작하고(행정 구역 접미사 2자까지 더 붙을 수 있음) 한국어 이름이 있는 것.
    function pickKorean(run, results) {
        for (const item of results || []) {
            const matched = String(item?.match?.text || '');
            const label = item?.display?.label;
            const ko = label && label.language === 'ko' ? String(label.value || '') : (item.label && /[가-힣]/.test(item.label) ? String(item.label) : '');
            if (!ko || !/[가-힣]/.test(ko)) continue;
            if (matched.startsWith(run) && matched.length - run.length <= 2) return ko;
        }
        return null;
    }

    // 한자 덩어리를 한국어 이름으로 바꾼다. 바로 뒤에 같은 행정 접미사(현·시…)가 이미 있으면 한국어 이름 끝의 접미사는 뺀다.
    function substitute(text, cacheMap) {
        return String(text).replace(new RegExp(RUN_PATTERN.source, 'g'), (run, offset, whole) => {
            const entry = cacheMap[run];
            if (!entry || !entry.ko) return run;
            const next = whole[offset + run.length] || '';
            let ko = entry.ko;
            if (next && SUFFIXES.includes(next) && ko.endsWith(next)) ko = ko.slice(0, -1);
            return ko;
        });
    }

    async function lookup(run) {
        const kana = /[\u3040-\u30ff]/.test(run);
        const params = new URLSearchParams({
            action: 'wbsearchentities', search: run, language: kana ? 'ja' : 'zh', uselang: 'ko',
            format: 'json', limit: '8', type: 'item', origin: '*'
        });
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
            const response = await fetch(`${API}?${params}`, { signal: controller.signal });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            return pickKorean(run, data.search);
        } finally {
            clearTimeout(timer);
        }
    }

    async function resolveRuns(runs) {
        const todo = runs.filter(run => !fresh(cache[run]) && !pending.has(run));
        for (const run of todo) {
            if (Date.now() - minuteStart > 60000) { minuteStart = Date.now(); sentThisMinute = 0; }
            if (sentThisMinute >= MAX_PER_MINUTE) break;
            sentThisMinute += 1;
            pending.add(run);
            try {
                const ko = await lookup(run);
                cache[run] = { ko: ko || '', at: Date.now() };
            } catch (error) {
                // 네트워크 오류는 저장하지 않아 다음에 다시 시도한다.
            } finally {
                pending.delete(run);
            }
        }
        save();
    }

    function textNodesIn(root) {
        const nodes = [];
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) nodes.push(walker.currentNode);
        return nodes;
    }

    let scanTimer = null;
    async function scan() {
        scanTimer = null;
        const targets = [...document.querySelectorAll(SELECTOR)];
        const nodes = targets.flatMap(textNodesIn).filter(node => findRuns(node.nodeValue).length > 0);
        if (!nodes.length) return;
        const runs = [...new Set(nodes.flatMap(node => findRuns(node.nodeValue)))];
        const apply = () => nodes.forEach(node => {
            const next = substitute(node.nodeValue, cache);
            if (next !== node.nodeValue) node.nodeValue = next;
        });
        apply();
        await resolveRuns(runs);
        apply();
    }

    function schedule() {
        if (scanTimer) return;
        scanTimer = setTimeout(scan, 600);
    }

    window.KSH_PLACE_TRANSLATE = { findRuns, pickKorean, substitute, scan };
    if (typeof MutationObserver === 'function' && document.body) {
        new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true, characterData: true });
        schedule();
    }
})();
