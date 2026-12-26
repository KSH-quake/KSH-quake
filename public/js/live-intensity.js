// "실시간 관측진도" 위젯: 지금 진도 1 이상이 관측되는 나라마다 하나씩, 진도 범례 왼쪽에 보여 준다.
//  - 일본·대만은 진도 1~7(1, 2, 3, 4, 5-, 5+, 6-, 6+, 7), 한국·뉴질랜드는 수정 메르칼리(MMI) Ⅰ~Ⅻ 12단계.
//  - 계급 칸은 왼쪽부터 오름차순. 그 계급에 관측점이 있으면 색이 켜지고 그 아래에 관측점 수를 적는다.
//  - 데이터는 지진계 레이어가 KSH_LIVE.providers로 내주는 값(country, value, mmi)이다. 공식 정보가 아니다.
(() => {
    'use strict';

    const JMA_CLASSES = [
        ['1', '#55a7ff', '#06111f'], ['2', '#62d66b', '#06140a'], ['3', '#d9dc45', '#171a00'],
        ['4', '#ffb347', '#1f1200'], ['5-', '#ff7a45', '#1f0a00'], ['5+', '#f0344f', '#ffffff'],
        ['6-', '#d81b60', '#ffffff'], ['6+', '#a3166f', '#ffffff'], ['7', '#7b2cbf', '#ffffff']
    ];
    const MMI_CLASSES = [
        ['Ⅰ', '#f4f4f4', '#222222'], ['Ⅱ', '#9de4f5', '#06202a'], ['Ⅲ', '#8fcf4a', '#0f1f00'],
        ['Ⅳ', '#f6f21a', '#1f1f00'], ['Ⅴ', '#f2a31b', '#1f1200'], ['Ⅵ', '#e02020', '#ffffff'],
        ['Ⅶ', '#a33b84', '#ffffff'], ['Ⅷ', '#6b1f2a', '#ffffff'], ['Ⅸ', '#5a3a1a', '#ffffff'],
        ['Ⅹ', '#0d0d0d', '#ffffff'], ['Ⅺ', '#0d0d0d', '#ffffff'], ['Ⅻ', '#0d0d0d', '#ffffff']
    ];
    const COUNTRIES = {
        JP: { flag: '🇯🇵', name: '일본', scale: 'jma' },
        TW: { flag: '🇹🇼', name: '대만', scale: 'jma' },
        KR: { flag: '🇰🇷', name: '한국', scale: 'mmi' },
        NZ: { flag: '🇳🇿', name: '뉴질랜드', scale: 'mmi' }
    };
    const ORDER = ['KR', 'JP', 'TW', 'NZ'];

    const escape = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

    // 계급 번호(0부터)를 구한다. JMA 계열은 라벨 문자열로, MMI 계열은 반올림한 MMI로.
    function classIndex(item, scale) {
        if (scale === 'mmi') {
            const mmi = Number.isFinite(item.mmi) ? item.mmi : (item.value / 0.72) + 1;
            return Math.min(12, Math.max(1, Math.round(mmi))) - 1;
        }
        return JMA_CLASSES.findIndex(entry => entry[0] === item.label);
    }

    // 순수 함수(테스트 대상): 공급자 값 목록을 나라별 계급 집계로 바꾼다. 진도 1 이상(label 있음)인 관측점만 센다.
    function summarize(items) {
        const byCountry = new Map();
        (items || []).forEach(item => {
            const info = COUNTRIES[item && item.country];
            if (!info || !item.label || item.label === '0' || !Number.isFinite(item.value)) return;
            const index = classIndex(item, info.scale);
            if (index < 0) return;
            let entry = byCountry.get(item.country);
            if (!entry) {
                entry = { country: item.country, scale: info.scale, counts: new Array(info.scale === 'mmi' ? 12 : 9).fill(0), total: 0, top: null };
                byCountry.set(item.country, entry);
            }
            entry.counts[index] += 1;
            entry.total += 1;
            if (!entry.top || item.value > entry.top.value) entry.top = item;
        });
        return ORDER.filter(code => byCountry.has(code)).map(code => {
            const entry = byCountry.get(code);
            entry.maxIndex = entry.counts.reduce((max, count, index) => (count ? index : max), 0);
            return entry;
        });
    }

    const api = { summarize, classIndex, JMA_CLASSES, MMI_CLASSES };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_LIVE_INTENSITY = api;

    let host = null;
    let lastHtml = '';

    // 디자인: 왼쪽에 최대 진도를 큰 숫자 고리로, 오른쪽에 계급별 관측점 수를 "막대 그래프"로 보여 준다.
    // 막대 높이는 그 계급의 관측점 수(가장 많은 계급이 가득 찬 높이)이고, 관측점이 없는 계급은 가는 눈금만 남는다.
    function render(entries) {
        return entries.map(entry => {
            const info = COUNTRIES[entry.country];
            const classes = entry.scale === 'mmi' ? MMI_CLASSES : JMA_CLASSES;
            const [maxLabel, maxColor, maxText] = classes[entry.maxIndex];
            const top = entry.top || {};
            const place = [top.region, top.name].filter(Boolean).join(' ');
            const peak = Math.max(...entry.counts);
            const bars = classes.map(([label, color, text], index) => {
                const count = entry.counts[index];
                const height = count ? Math.round(6 + (28 * count) / peak) : 2;
                return `<span class="lw-col${count ? ' on' : ''}" style="--c:${color};--t:${text};--h:${height}px"><em>${count || ''}</em><s></s><i>${label}</i></span>`;
            }).join('');
            return `<div class="lw lw-${entry.scale}" role="group" aria-label="${info.name} 실시간 관측진도" style="--c:${maxColor}">`
                + `<div class="lw-badge" style="--c:${maxColor};--t:${maxText}"><b>${maxLabel}</b><small>${entry.scale === 'mmi' ? 'MMI' : '최대'}</small></div>`
                + `<div class="lw-body"><div class="lw-line"><span class="lw-country">${info.flag} ${info.name}</span><span class="lw-total">${entry.total}곳 관측</span></div>`
                + `<div class="lw-place">${escape(place) || '&nbsp;'}</div>`
                + `<div class="lw-bars">${bars}</div></div></div>`;
        }).join('');
    }

    // 진도 범례 바로 왼쪽, 범례 아래 모서리에 맞춰 둔다(범례가 접히거나 펼쳐져도 따라간다).
    function place() {
        if (!host) return;
        const container = typeof map !== 'undefined' && map ? map.getContainer() : host.parentElement;
        const legend = document.querySelector('.intensity-legend');
        const box = container.getBoundingClientRect();
        let right = 10;
        let bottom = 24;
        if (legend) {
            const rect = legend.getBoundingClientRect();
            if (rect.width) {
                right = Math.max(10, box.right - rect.left + 8);
                bottom = Math.max(4, box.bottom - rect.bottom);
            }
        }
        host.style.right = `${right}px`;
        host.style.bottom = `${bottom}px`;
        host.style.maxWidth = `${Math.max(120, box.width - right - 8)}px`;
    }

    function tick() {
        if (!host) {
            if (typeof map === 'undefined' || !map) return;
            host = document.createElement('div');
            host.id = 'live-intensity';
            map.getContainer().appendChild(host);
            if (window.L && L.DomEvent) { L.DomEvent.disableClickPropagation(host); L.DomEvent.disableScrollPropagation(host); }
        }
        const providers = (window.KSH_LIVE && window.KSH_LIVE.providers) || [];
        const items = [];
        providers.forEach(provider => { try { items.push(...provider(new Set())); } catch (error) { /* 한 공급자 오류는 건너뜀 */ } });
        const html = render(summarize(items));
        if (html !== lastHtml) { host.innerHTML = html; lastHtml = html; }
        host.hidden = !html;
        if (html) place();
    }

    function init() { window.setInterval(tick, 1000); }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
