// 선택한 지진을 링크로 공유하거나 PNG 카드 이미지로 저장한다.
// 링크는 주소의 #eq=<지진 키> 로 만들고, 열면 그 지진을 자동으로 선택한다.
(() => {
    'use strict';

    const HASH_PREFIX = 'eq=';
    const GIVE_UP_AFTER = 8; // 목록이 이 횟수만큼 다시 그려져도 지진이 없으면 포기한다.

    // 순수 함수(테스트 대상): 공유 주소를 만든다. base는 현재 주소(해시 제외).
    function buildShareUrl(base, key) {
        return `${String(base).split('#')[0]}#${HASH_PREFIX}${encodeURIComponent(String(key))}`;
    }
    // 순수 함수(테스트 대상): 주소의 해시에서 지진 키를 읽는다. 없으면 null.
    function parseShareKey(hash) {
        const text = String(hash || '').replace(/^#/, '');
        if (!text.startsWith(HASH_PREFIX)) return null;
        try { const key = decodeURIComponent(text.slice(HASH_PREFIX.length)); return key || null; } catch (error) { return null; }
    }
    // 순수 함수(테스트 대상): 이미지 카드에 쓸 글자들.
    function cardInfo(eq, headline, url) {
        const mag = eq && eq.mag !== null && eq.mag !== undefined && Number.isFinite(Number(eq.mag)) ? `M ${Number(eq.mag).toFixed(1)}` : 'M N/A';
        const depthNumber = Number(eq && eq.depth);
        const depth = eq && eq.depth !== null && eq.depth !== undefined && eq.depth !== ''
            ? (Number.isFinite(depthNumber) ? `${depthNumber} km` : String(eq.depth)) : '정보 없음';
        const when = eq && eq.time instanceof Date && !Number.isNaN(eq.time.getTime())
            ? `${eq.time.toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false })} (KST)` : '시각 정보 없음';
        const lat = Number(eq && eq.lat);
        const lng = Number(eq && eq.lng);
        return {
            mag,
            place: String((eq && eq.place) || '진앙 정보 없음'),
            when, depth,
            coords: Number.isFinite(lat) && Number.isFinite(lng) ? `${lat.toFixed(2)}, ${lng.toFixed(2)}` : '정보 없음',
            intensity: headline && headline.text ? `${headline.estimated ? '추정 ' : ''}진도 ${headline.text}` : '',
            source: String((eq && eq.source) || ''),
            url: String(url || '')
        };
    }

    // 순수 함수(테스트 대상): 오늘(한국 시간 0시부터) 지진 중 규모 큰 순으로 최대 count건을 뽑는다. 오늘 지진이 없으면 최근 24시간으로 대신한다.
    function dailySummary(events, now = Date.now(), count = 5) {
        const kstOffset = 9 * 3600 * 1000;
        const dayStart = Math.floor((now + kstOffset) / 86400000) * 86400000 - kstOffset;
        const timeOf = eq => (eq && eq.time instanceof Date ? eq.time.getTime() : NaN);
        const list = (Array.isArray(events) ? events : []).filter(eq => Number.isFinite(timeOf(eq)) && timeOf(eq) <= now);
        let range = 'today';
        let picked = list.filter(eq => timeOf(eq) >= dayStart);
        if (!picked.length) { range = 'last24h'; picked = list.filter(eq => timeOf(eq) >= now - 86400000); }
        const magOf = eq => (Number.isFinite(Number(eq.mag)) && eq.mag !== null && eq.mag !== '' ? Number(eq.mag) : -Infinity);
        const top = [...picked].sort((a, b) => magOf(b) - magOf(a) || timeOf(b) - timeOf(a)).slice(0, count);
        const label = new Date(range === 'today' ? dayStart + kstOffset : now + kstOffset);
        const dateLabel = `${label.getUTCFullYear()}.${String(label.getUTCMonth() + 1).padStart(2, '0')}.${String(label.getUTCDate()).padStart(2, '0')}`;
        return { range, dateLabel, total: picked.length, top };
    }

    const api = { buildShareUrl, parseShareKey, cardInfo, dailySummary };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_SHARE = api;

    let pendingKey = parseShareKey(location.hash);
    let pendingTries = 0;
    let current = null;
    let controlEl = null;

    // ui.js가 목록을 그릴 때마다 부른다. 주소로 받은 지진 키를 한 번 돌려주고, 아직 목록에 없으면 몇 번 더 기다린다.
    api.takePending = function takePending() {
        if (!pendingKey) return null;
        pendingTries += 1;
        if (pendingTries > GIVE_UP_AFTER) { pendingKey = null; return null; }
        return pendingKey;
    };
    api.clearPending = function clearPending() { pendingKey = null; };

    function toast(text) {
        const container = document.getElementById('toast-container');
        if (!container) return;
        const node = document.createElement('div');
        node.className = 'toast';
        node.textContent = text;
        container.appendChild(node);
        setTimeout(() => node.remove(), 3500);
    }

    const keyOf = eq => eq && (eq.eventKey || eq.id);
    const urlFor = eq => buildShareUrl(location.href, keyOf(eq));

    async function shareLink() {
        if (!current) return;
        const url = urlFor(current);
        const info = cardInfo(current, null, url);
        try {
            if (navigator.share) { await navigator.share({ title: `KSH QUAKE ${info.mag}`, text: `${info.place} · ${info.when}`, url }); return; }
        } catch (error) {
            if (error && error.name === 'AbortError') return;
        }
        try { await navigator.clipboard.writeText(url); toast('링크를 복사했습니다.'); }
        catch (error) { window.prompt('이 링크를 복사하세요.', url); }
    }

    function wrapLines(ctx, text, maxWidth, maxLines) {
        const lines = [];
        let line = '';
        for (const char of Array.from(text)) {
            if (ctx.measureText(line + char).width > maxWidth && line) { lines.push(line); line = char; } else line += char;
        }
        if (line) lines.push(line);
        if (lines.length <= maxLines) return lines;
        const kept = lines.slice(0, maxLines);
        kept[maxLines - 1] = kept[maxLines - 1].replace(/.$/, '…');
        return kept;
    }

    async function saveImage() {
        if (!current) return;
        try { if (document.fonts && document.fonts.ready) await document.fonts.ready; } catch (error) { /* 글꼴 대기 실패는 무시 */ }
        const headline = window.KSH_INTENSITY_ESTIMATE ? window.KSH_INTENSITY_ESTIMATE.getHeadlineIntensity(current) : null;
        const info = cardInfo(current, headline, urlFor(current));
        const color = (current.scaleInfo && /^#[0-9a-f]{6}$/i.test(current.scaleInfo.color)) ? current.scaleInfo.color : '#4dabf7';
        const canvas = document.createElement('canvas');
        canvas.width = 1200; canvas.height = 630;
        const ctx = canvas.getContext('2d');
        const sans = '"SUITE", "Pretendard Variable", "Noto Sans JP", "Malgun Gothic", sans-serif';
        const display = '"NanumSquare", "SUITE", "Noto Sans JP", sans-serif';
        ctx.fillStyle = '#0a0f13'; ctx.fillRect(0, 0, 1200, 630);
        ctx.fillStyle = color; ctx.fillRect(0, 0, 18, 630);
        ctx.fillStyle = '#a8dcf0'; ctx.font = `800 34px ${display}`; ctx.textBaseline = 'alphabetic';
        ctx.fillText('KSH QUAKE', 70, 85);
        ctx.fillStyle = '#8a9ba7'; ctx.font = `500 26px ${sans}`; ctx.textAlign = 'right';
        if (info.source) ctx.fillText(info.source, 1130, 85);
        ctx.textAlign = 'left';
        ctx.fillStyle = color; ctx.font = `800 150px ${display}`;
        ctx.fillText(info.mag, 70, 260);
        if (info.intensity) {
            ctx.font = `800 52px ${display}`; ctx.fillStyle = '#e6edf1';
            ctx.fillText(info.intensity, 70, 330);
        }
        ctx.fillStyle = '#e6edf1'; ctx.font = `700 40px ${sans}`;
        wrapLines(ctx, info.place, 1060, 2).forEach((line, index) => ctx.fillText(line, 70, 410 + index * 52));
        ctx.fillStyle = '#8a9ba7'; ctx.font = `500 28px ${sans}`;
        ctx.fillText(`${info.when}  ·  깊이 ${info.depth}  ·  진앙 ${info.coords}`, 70, 535);
        ctx.font = `500 22px ${sans}`;
        ctx.fillText(`${info.url}`.slice(0, 80), 70, 585);
        ctx.textAlign = 'right';
        ctx.fillText('비공식 정보 · 공식 발표를 확인하세요', 1130, 585);
        await new Promise(resolve => canvas.toBlob(blob => {
            if (!blob) { toast('이미지를 만들지 못했습니다.'); resolve(); return; }
            const link = document.createElement('a');
            link.href = URL.createObjectURL(blob);
            link.download = `ksh-quake-${String(keyOf(current)).replace(/[^\w.-]/g, '_')}.png`;
            document.body.appendChild(link); link.click(); link.remove();
            setTimeout(() => URL.revokeObjectURL(link.href), 4000);
            resolve();
        }, 'image/png'));
    }

    async function saveDailyImage() {
        const source = typeof window.KSH_RECENT_QUAKES === 'function' ? window.KSH_RECENT_QUAKES() : [];
        const summary = dailySummary(source);
        if (!summary.total) { toast('요약할 지진이 아직 없습니다.'); return; }
        try { if (document.fonts && document.fonts.ready) await document.fonts.ready; } catch (error) { /* 글꼴 대기 실패는 무시 */ }
        const rowH = 118;
        const canvas = document.createElement('canvas');
        canvas.width = 1200; canvas.height = 290 + rowH * summary.top.length + 90;
        const ctx = canvas.getContext('2d');
        const sans = '"SUITE", "Pretendard Variable", "Noto Sans JP", "Malgun Gothic", sans-serif';
        const display = '"NanumSquare", "SUITE", "Noto Sans JP", sans-serif';
        ctx.fillStyle = '#0a0f13'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#4dabf7'; ctx.fillRect(0, 0, 18, canvas.height);
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = '#a8dcf0'; ctx.font = `800 34px ${display}`; ctx.fillText('KSH QUAKE', 70, 85);
        ctx.fillStyle = '#e6edf1'; ctx.font = `800 64px ${display}`;
        ctx.fillText(summary.range === 'today' ? `${summary.dateLabel} 지진 요약` : '최근 24시간 지진 요약', 70, 175);
        ctx.fillStyle = '#8a9ba7'; ctx.font = `500 28px ${sans}`;
        ctx.fillText(`${summary.range === 'today' ? '오늘' : '최근 24시간'} 수신 ${summary.total}건 중 규모가 큰 ${summary.top.length}건`, 70, 225);
        summary.top.forEach((eq, index) => {
            const info = cardInfo(eq, null, '');
            const y = 290 + index * rowH;
            ctx.fillStyle = '#111a21'; ctx.fillRect(70, y, 1060, rowH - 14);
            ctx.fillStyle = (eq.scaleInfo && /^#[0-9a-f]{6}$/i.test(eq.scaleInfo.color)) ? eq.scaleInfo.color : '#4dabf7';
            ctx.fillRect(70, y, 10, rowH - 14);
            ctx.font = `800 52px ${display}`; ctx.fillText(info.mag, 100, y + 68);
            ctx.fillStyle = '#e6edf1'; ctx.font = `700 30px ${sans}`;
            wrapLines(ctx, info.place, 700, 1).forEach(line => ctx.fillText(line, 350, y + 48));
            ctx.fillStyle = '#8a9ba7'; ctx.font = `500 22px ${sans}`;
            ctx.fillText(`${info.when.replace(' (KST)', '')} · 깊이 ${info.depth}${info.source ? ` · ${info.source}` : ''}`, 350, y + 82);
        });
        ctx.fillStyle = '#8a9ba7'; ctx.font = `500 22px ${sans}`; ctx.textAlign = 'right';
        ctx.fillText('비공식 정보 · 공식 발표를 확인하세요', 1130, canvas.height - 36);
        await new Promise(resolve => canvas.toBlob(blob => {
            if (!blob) { toast('이미지를 만들지 못했습니다.'); resolve(); return; }
            const link = document.createElement('a');
            link.href = URL.createObjectURL(blob);
            link.download = `ksh-quake-summary-${summary.dateLabel.replace(/\./g, '')}.png`;
            document.body.appendChild(link); link.click(); link.remove();
            setTimeout(() => URL.revokeObjectURL(link.href), 4000);
            resolve();
        }, 'image/png'));
    }

    function ensureControl() {
        if (controlEl || typeof map === 'undefined' || !map || !window.L) return;
        const Control = L.Control.extend({
            options: { position: 'topright' },
            onAdd() {
                const box = L.DomUtil.create('div', 'share-control leaflet-bar');
                box.hidden = true;
                box.innerHTML = '<button type="button" data-act="link" title="선택한 지진 링크 공유">공유</button><button type="button" data-act="image" title="선택한 지진을 이미지로 저장">이미지</button><button type="button" data-act="daily" title="오늘 지진 요약을 이미지로 저장">요약</button>';
                L.DomEvent.disableClickPropagation(box);
                box.addEventListener('click', event => {
                    const act = event.target && event.target.dataset && event.target.dataset.act;
                    if (act === 'link') shareLink(); else if (act === 'image') saveImage(); else if (act === 'daily') saveDailyImage();
                });
                controlEl = box;
                return box;
            }
        });
        new Control().addTo(map);
        // 오른쪽 위 시계·토글 버튼 줄(#realtime-clock) 바로 아래로 내려 가려지지 않게 한다. 창 크기가 바뀌어도 따라간다.
        const place = () => {
            const hud = document.getElementById('realtime-clock');
            const rect = hud && hud.offsetParent !== null ? hud.getBoundingClientRect() : null;
            const top = rect ? Math.max(10, rect.bottom - map.getContainer().getBoundingClientRect().top + 8) : 10;
            if (controlEl) controlEl.style.marginTop = `${top}px`;
        };
        place();
        window.addEventListener('resize', place);
        const hudElement = document.getElementById('realtime-clock');
        if (hudElement && typeof ResizeObserver === 'function') new ResizeObserver(place).observe(hudElement);
    }

    // map.js의 activateEarthquake가 지진을 고를 때마다 부른다. auto(자동 선택)는 주소를 바꾸지 않는다.
    api.noteSelection = function noteSelection(eq, auto) {
        current = eq;
        ensureControl();
        if (controlEl) controlEl.hidden = false;
        if (!auto && keyOf(eq)) {
            try { history.replaceState(null, '', buildShareUrl(location.href, keyOf(eq))); } catch (error) { /* 주소 변경 불가 */ }
        }
    };
})();
