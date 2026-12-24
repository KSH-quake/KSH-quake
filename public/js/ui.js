    // 저장된 설정(localStorage)이 켜짐이면 버튼 표시도 처음부터 켜짐으로 맞춘다.
    const soundButton = document.getElementById('sound-toggle');
    function paintSoundButton() {
        soundButton.innerText = isSoundEnabled ? '🔔 알림 켜짐' : '🔕 알림 꺼짐';
        soundButton.style.color = isSoundEnabled ? '#00C851' : '#888';
        soundButton.style.borderColor = isSoundEnabled ? '#00C851' : 'var(--border)';
    }
    paintSoundButton();
    soundButton.addEventListener('click', function() {
        isSoundEnabled = !isSoundEnabled;
        paintSoundButton();
        if (isSoundEnabled) alertSound.play().catch(e => console.log("알림음 활성화 대기"));
        alertSettings.soundEnabled = isSoundEnabled;
        saveAlertSettings();
    });
    document.getElementById('marker-toggle').addEventListener('click', function() {
        isMarkersVisible = !isMarkersVisible;
        if (isMarkersVisible) {
            this.innerText = '🔵 마커 켜짐';
            this.style.color = 'var(--accent)';
            this.style.borderColor = 'var(--accent)';
        } else {
            this.innerText = '⚪ 마커 꺼짐';
            this.style.color = '#888';
            this.style.borderColor = 'var(--border)';
        }
        updateMarkerVisibility();
    });
    // Space toggles a clean monitoring view. Do not intercept Space while a
    // user is operating a native control, where it has its normal behaviour.
    let isMinimalMonitorMode = false;

    function setMinimalMonitorMode(enabled) {
        if (isMinimalMonitorMode === enabled) return;
        isMinimalMonitorMode = enabled;

        document.body.classList.toggle('minimal-monitor-mode', enabled);
        // The sidebar changes width/contents in this mode, so let Leaflet
        // recalculate its tile and control positions on the next frame.
        window.requestAnimationFrame(() => map.invalidateSize());
    }

    document.addEventListener('keydown', event => {
        if (event.code !== 'Space' || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
        if (event.target.closest?.('button, input, textarea, select, [contenteditable="true"]')) return;

        event.preventDefault();
        setMinimalMonitorMode(!isMinimalMonitorMode);
    });

    function updateClock() {
        const now = new Date();
        const hours = String(now.getHours()).padStart(2, '0');
        const minutes = String(now.getMinutes()).padStart(2, '0');
        const seconds = String(now.getSeconds()).padStart(2, '0');
        document.getElementById('clock-text').innerText = `${hours}:${minutes}:${seconds}`;
    }
    setInterval(updateClock, 1000);
    updateClock(); 
    function formatMagnitude(value, unknownLabel) {
        return value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))
            ? Number(value).toFixed(1)
            : unknownLabel;
    }

    // 일본 진도 표기: 5강/5약 → 5+/5-
    const signedIntensity = text => String(text ?? '').replace(/약/g, '-').replace(/강/g, '+');
    window.KSH_signedIntensity = signedIntensity;

    function showToast(rawEq) {
        const eq = presentEvent(rawEq, getSelectedFilterSources());
        const container = document.getElementById('toast-container');
        const toast = document.createElement('div');
        toast.className = 'toast';
        toast.style.borderLeftColor = eq.scaleInfo.color;
        
        const magDisplay = formatMagnitude(eq.mag, 'N/A');
        const depthText = Number.isFinite(Number(eq.depth)) ? `${eq.depth}km` : '-';
        const scaleColor = /^#[0-9a-f]{3,8}$/i.test(eq.scaleInfo.color) ? eq.scaleInfo.color : '#ffffff';
        toast.innerHTML = `
            <div style="font-weight:bold; margin-bottom:6px; color:${scaleColor};">🔔 새로운 지진 정보 (${escapeHtml(eq.source)})</div>
            <div style="color:#ddd; margin-bottom:4px; font-size:0.95rem;">${escapeHtml(eq.place)}</div>
            <div style="font-size:0.8rem; color:#aaa;">규모 M${escapeHtml(magDisplay)} | 깊이 ${escapeHtml(depthText)}</div>
        `;
        container.appendChild(toast);
        
        setTimeout(() => { if(container.contains(toast)) toast.remove(); }, 5000);
    }

    function getHeadlineIntensityFor(eq) {
        const estimator = window.KSH_INTENSITY_ESTIMATE;
        if (!estimator) return null;
        try {
            return estimator.getHeadlineIntensity(eq);
        } catch (error) {
            console.warn('최대진도 계산 실패:', error);
            return null;
        }
    }

    function getDetailIntensity(eq) {
        if (eq.source === 'JMA' && Number.isFinite(Number(eq.rawIntensity))) {
            return `🇯🇵 일본 최대진도 <strong>${getJmaScaleText(Number(eq.rawIntensity))}</strong>`;
        }
        if (eq.source === 'KMA' && Number.isFinite(Number(eq.rawIntensity))) {
            const numerals = ['Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅴ', 'Ⅵ', 'Ⅶ', 'Ⅷ', 'Ⅸ'];
            const level = Math.max(1, Math.min(numerals.length, Math.round(Number(eq.rawIntensity))));
            return `🇰🇷 한국 최대진도 <strong>${numerals[level - 1]}</strong>`;
        }
        if (eq.source === 'CWA' && Number.isFinite(Number(eq.rawIntensity))) {
            const levels = ['0', '1', '2', '3', '4', '5약', '5강', '6약', '6강', '7'];
            const level = Math.max(0, Math.min(levels.length - 1, Math.round(Number(eq.rawIntensity))));
            return `🇹🇼 대만 최대진도 <strong>${levels[level]}</strong>`;
        }
        if (eq.source === 'CENC' && eq.rawIntensity !== null && eq.rawIntensity !== undefined && eq.rawIntensity !== '' && Number(eq.rawIntensity) >= 1) {
            const described = window.KSH_INTENSITY_ESTIMATE ? window.KSH_INTENSITY_ESTIMATE.describeLevel('cenc', Number(eq.rawIntensity)) : null;
            return `🇨🇳 중국 최대진도 <strong>${escapeHtml(described ? described.text : Math.round(Number(eq.rawIntensity)))}</strong>`;
        }
        return '최대진도 정보 없음';
    }

    function openDetailPanel(title, html) {
        const panel = document.getElementById('earthquake-detail-panel');
        const content = document.getElementById('earthquake-detail-content');
        document.querySelector('#earthquake-detail-panel .detail-panel-header strong').textContent = title;
        content.innerHTML = html;
        panel.hidden = false;
    }

    function closeInfoPanel() {
        document.getElementById('earthquake-detail-panel').hidden = true;
    }

    document.getElementById('earthquake-detail-close').addEventListener('click', closeInfoPanel);

    function detailValue(value, fallback = '정보 없음') {
        return value === undefined || value === null || value === '' || value === '-'
            ? fallback
            : escapeHtml(value);
    }

    function buildAgencyReportsHtml(eq) {
        // 그 나라 기관(대표 발표)이 맨 위에 오게 한다.
        const reports = Array.isArray(eq.reports) && eq.reports.length > 0
            ? [...eq.reports].sort((left, right) => (right.source === eq.source) - (left.source === eq.source))
            : [eq];

        const reportHtml = reports.map(report => {
            const magnitude = `M${formatMagnitude(report.mag, '분석 중')}`;
            const depth = report.depth === '-' ? '정보 없음' : `${detailValue(report.depth)} km`;
            const coordinates = Number.isFinite(Number(report.lat)) && Number.isFinite(Number(report.lng))
                ? `${Number(report.lat).toFixed(4)}°, ${Number(report.lng).toFixed(4)}°`
                : '좌표 정보 없음';
            const announcedAt = report.time instanceof Date && !Number.isNaN(report.time.getTime())
                ? report.time.toLocaleString('ko-KR', { hour12: false })
                : '시각 정보 없음';
            const source = escapeHtml(report.source || '기관 미상');

            return `
                <section class="agency-report">
                    <div class="agency-report-heading">
                        <span class="eq-source src-${String(report.source || '').toLowerCase()}">${source}</span>
                        <span>기관 발표</span>
                    </div>
                    <dl class="agency-report-grid">
                        <div><dt>규모</dt><dd>${magnitude}</dd></div>
                        <div><dt>깊이</dt><dd>${depth}</dd></div>
                        <div><dt>최대진도</dt><dd>${getDetailIntensity(report)}</dd></div>
                        <div><dt>발표 시각</dt><dd>${announcedAt}</dd></div>
                        <div class="agency-report-wide"><dt>발표 위치</dt><dd>${detailValue(report.place, '위치 정보 없음')}</dd></div>
                        <div class="agency-report-wide"><dt>진앙 좌표</dt><dd>${coordinates}</dd></div>
                    </dl>
                </section>
            `;
        }).join('');

        const headline = getHeadlineIntensityFor(eq);
        const estimateNote = headline && headline.estimated
            ? `<p class="record-estimate-note">${headline.country} 규모 옆 진도는 기관이 발표한 값이 아니라 규모와 깊이로 계산한 추정치입니다. 진앙 바로 위 지표를 가정한 근사값이라 실제 발표와 다를 수 있습니다.</p>`
            : '';
        return `
            ${buildIntensitySummaryHtml(eq, headline)}
            ${buildRegionalPlaceholderHtml(eq)}
            ${estimateNote}
            <details class="agency-fold">
                <summary class="record-detail-title">기관별 발표 내역 <span>${reports.length}개 기관</span></summary>
                <div class="agency-report-list">${reportHtml}</div>
            </details>
        `;
    }

    // 상세 맨 위: 큰 최대진도 상자 + 위치·규모·깊이. 진도를 알 수 없으면 "진도정보 없음".
    function buildIntensitySummaryHtml(eq, headline) {
        const magnitude = formatMagnitude(eq.mag, 'N/A');
        const depth = Number.isFinite(Number(eq.depth)) && eq.depth !== '-' ? `${eq.depth}km` : '-';
        const box = headline
            ? `<div class="int-box${headline.estimated ? ' estimated' : ''}" style="--int-bg:${headline.color};--int-fg:${headline.textColor}">
                    <span>${headline.estimated ? '추정진도' : '최대진도'}</span><strong>${escapeHtml(signedIntensity(headline.text))}</strong>
               </div>`
            : `<div class="int-box none"><span>최대진도</span><strong>진도정보<br>없음</strong></div>`;
        const caption = headline
            ? `${headline.country} ${escapeHtml(headline.agency)} ${headline.estimated ? '규모·깊이로 계산한 추정값' : '발표'}`
            : '이 지진은 진도를 발표한 기관이 없습니다';
        return `
            <div class="intensity-summary">
                ${box}
                <div class="int-meta">
                    <div class="int-place">${escapeHtml(eq.place)}</div>
                    <div class="int-sub">규모 M${escapeHtml(magnitude)} · 깊이 ${escapeHtml(depth)}</div>
                    <div class="int-caption">${caption}</div>
                    ${longPeriodChipHtml(eq)}
                </div>
            </div>
        `;
    }

    // 지역별 최대진도는 지진을 펼칠 때 받아서 채운다(fillRegionalIntensity). 진도를 발표하는 기관이 없으면 칸을 만들지 않는다.
    function buildRegionalPlaceholderHtml(eq) {
        const sources = Array.isArray(eq.sources) ? eq.sources : [eq.source];
        if (!sources.some(source => ['JMA', 'KMA', 'CWA', 'CENC'].includes(source))) return '';
        return `<section class="regional" data-state="idle">
                <div class="regional-title">지역별 최대진도</div>
                <div class="regional-body"><p class="regional-note">불러오는 중…</p></div>
            </section>`;
    }

    // 이 지진에 맞는 장주기지진동 관측 정보(계급)가 있으면 칩으로 보여 준다.
    function longPeriodChipHtml(eq) {
        const alerts = window.KSH_JMA_ALERTS;
        const info = alerts && alerts.longPeriodFor ? alerts.longPeriodFor(eq) : null;
        if (!info) return '';
        const level = alerts.longPeriodLevel(info.maxLgInt);
        return `<div class="lg-chip" style="--lg-bg:${level.color};--lg-fg:${level.text}"><b>장주기 ${escapeHtml(level.label)}</b><span>${escapeHtml(level.note)}</span></div>`;
    }

    function longPeriodRegionalHtml(eq) {
        const alerts = window.KSH_JMA_ALERTS;
        const info = alerts && alerts.longPeriodFor ? alerts.longPeriodFor(eq) : null;
        if (!info || !info.areas.length) return '';
        const groups = new Map();
        info.areas.forEach(area => {
            if (!groups.has(area.lgInt)) groups.set(area.lgInt, []);
            groups.get(area.lgInt).push(alerts.koreanArea(area.name));
        });
        const rows = [...groups].sort((a, b) => b[0] - a[0]).map(([value, names]) => {
            const level = alerts.longPeriodLevel(value);
            return `<div class="regional-group">
                <div class="regional-group-head"><i class="regional-swatch lg" style="background:${level.color};color:${level.text}">${value}</i>
                <span>장주기 ${escapeHtml(level.label)} · ${escapeHtml(level.note)}</span><small>${names.length}곳</small></div>
                <p class="regional-areas">${names.map(escapeHtml).join(', ')}</p></div>`;
        }).join('');
        return `<div class="regional-title lg-title">장주기지진동 계급 (JMA)</div>${rows}`;
    }

    function renderRegionalResult(section, result, eq) {
        const title = section.querySelector('.regional-title');
        const body = section.querySelector('.regional-body');
        if (!result) { section.remove(); return; }
        if (title) title.textContent = result.title;
        if (result.empty) {
            section.dataset.state = 'empty';
            body.innerHTML = `<p class="regional-note">${escapeHtml(result.empty)}</p>${eq ? longPeriodRegionalHtml(eq) : ''}`;
            return;
        }
        section.dataset.state = 'ready';
        body.innerHTML = result.groups.map(group => {
            const names = group.areas.map(escapeHtml).join(', ');
            const list = group.collapsed
                ? `<details class="regional-fold"><summary>지역 이름 보기</summary><p class="regional-areas">${names}</p></details>`
                : `<p class="regional-areas">${names}</p>`;
            return `
            <div class="regional-group">
                <div class="regional-group-head">
                    <i class="regional-swatch" style="background:${escapeHtml(group.color)};color:${escapeHtml(group.textColor)}">${escapeHtml(signedIntensity(group.text))}</i>
                    <span>진도 ${escapeHtml(signedIntensity(group.text))} 지역</span><small>${group.areas.length}곳</small>
                </div>
                ${list}
            </div>`;
        }).join('') + (eq ? longPeriodRegionalHtml(eq) : '');
    }

    function fillRegionalIntensity(eq, itemElement) {
        const section = itemElement && itemElement.querySelector('.regional');
        const loader = window.KSH_REGIONAL_INTENSITY && window.KSH_REGIONAL_INTENSITY.load;
        if (!section || !loader || section.dataset.state === 'ready') return;
        section.dataset.state = 'loading';
        loader(eq).then(result => {
            if (section.isConnected) renderRegionalResult(section, result, eq);
        }).catch(error => {
            console.warn('지역별 진도 표시 실패:', error);
            if (section.isConnected) renderRegionalResult(section, { title: '지역별 최대진도', empty: '지역별 진도를 불러오지 못했습니다.' });
        });
    }

    function setEarthquakeCardExpanded(itemElement, expanded) {
        document.querySelectorAll('.eq-item').forEach(item => {
            const detail = item.querySelector('.record-detail');
            item.classList.remove('active', 'expanded');
            item.setAttribute('aria-expanded', 'false');
            if (detail) detail.hidden = true;
        });

        if (!itemElement || !expanded) return;
        const detail = itemElement.querySelector('.record-detail');
        itemElement.classList.add('active', 'expanded');
        itemElement.setAttribute('aria-expanded', 'true');
        if (detail) detail.hidden = false;
    }

    function setupSidebarResizer() {
        const sidebar = document.getElementById('sidebar');
        const resizer = document.getElementById('sidebar-resizer');
        const storageKey = 'ksh-quake-sidebar-width-v1';
        const applyWidth = width => {
            const maxWidth = Math.max(300, Math.min(640, window.innerWidth - 280));
            const safeWidth = Math.round(Math.max(300, Math.min(maxWidth, width)));
            document.documentElement.style.setProperty('--sidebar-width', `${safeWidth}px`);
            sidebar.style.width = `${safeWidth}px`;
            return safeWidth;
        };

        try {
            const savedWidth = Number(localStorage.getItem(storageKey));
            if (Number.isFinite(savedWidth) && savedWidth > 0) applyWidth(savedWidth);
        } catch (error) {
            // Resizing remains available even when browser storage is disabled.
        }

        let dragStartX = 0;
        let dragStartWidth = 0;
        resizer.addEventListener('pointerdown', event => {
            if (window.innerWidth <= 820) return;
            dragStartX = event.clientX;
            dragStartWidth = sidebar.getBoundingClientRect().width;
            document.body.classList.add('sidebar-resizing');
            resizer.setPointerCapture(event.pointerId);
        });
        resizer.addEventListener('pointermove', event => {
            if (!resizer.hasPointerCapture(event.pointerId)) return;
            applyWidth(dragStartWidth + event.clientX - dragStartX);
            if (map) map.invalidateSize({ pan: false });
        });
        const finishResize = event => {
            if (!resizer.hasPointerCapture(event.pointerId)) return;
            const endX = Number.isFinite(event.clientX) ? event.clientX : dragStartX;
            const savedWidth = applyWidth(dragStartWidth + endX - dragStartX);
            resizer.releasePointerCapture(event.pointerId);
            document.body.classList.remove('sidebar-resizing');
            try { localStorage.setItem(storageKey, String(savedWidth)); } catch (error) { /* ignore */ }
        };
        resizer.addEventListener('pointerup', finishResize);
        resizer.addEventListener('pointercancel', finishResize);
    }

    setupSidebarResizer();
    function updateFilterControls() {
        const filterButtons = [...document.querySelectorAll('.filter-btn')];
        filterButtons.forEach(button => {
            const key = button.getAttribute('data-filter');
            const isSelected = key === 'all'
                ? selectedFilterKeys.size === 0
                : selectedFilterKeys.has(key);
            button.classList.toggle('active', isSelected);
            button.setAttribute('aria-pressed', String(isSelected));
        });

        const selectedLabels = filterButtons
            .filter(button => selectedFilterKeys.has(button.getAttribute('data-filter')))
            .map(button => button.innerText.trim());
        const label = selectedLabels.length === 0
            ? '최근 지진(전체 기관)'
            : selectedLabels.length <= 2
                ? selectedLabels.join(' + ')
                : `${selectedLabels.slice(0, 2).join(' + ')} 외 ${selectedLabels.length - 2}개`;
        document.getElementById('current-filter-label').innerHTML = `🌍 지진 필터: ${label} <span style="font-size: 0.7rem;">▼</span>`;
    }

    let visibleEarthquakeCount = 200;
    const earthquakePageSize = 200;

    document.querySelectorAll('.filter-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const selectedKey = e.currentTarget.getAttribute('data-filter');
            if (selectedKey === 'all') {
                selectedFilterKeys.clear();
            } else if (selectedFilterKeys.has(selectedKey)) {
                selectedFilterKeys.delete(selectedKey);
            } else {
                selectedFilterKeys.add(selectedKey);
            }

            const selectedKeys = [...selectedFilterKeys];
            visibleEarthquakeCount = earthquakePageSize;
            currentFilter = selectedKeys.length === 0
                ? 'all'
                : selectedKeys.length === 1
                    ? selectedKeys[0]
                    : 'multiple';
            updateFilterControls();

            lastLatestEqId = null; 
            
            if (selectedKeys.length === 1 && bounds[currentFilter]) {
                map.flyTo(bounds[currentFilter].center, bounds[currentFilter].zoom, { duration: 1 });
            }
            
            fetchUnifiedData({ force: true });
        });
    });
    selectedFilterKeys.clear();
    updateFilterControls();

    // 규모·기간 필터: 바뀌면 이미 받은 목록만 다시 그린다.
    function updateQuakeListFilterControls() {
        const magnitudeSelect = document.getElementById('filter-min-magnitude');
        const ageSelect = document.getElementById('filter-max-age');
        const resetButton = document.getElementById('filter-list-reset');
        if (!magnitudeSelect || !ageSelect || !resetButton) return;
        magnitudeSelect.value = String(quakeListFilter.minMagnitude);
        ageSelect.value = String(quakeListFilter.maxAgeHours);
        // 저장된 값이 선택지에 없으면 전체로 되돌린다.
        if (magnitudeSelect.value !== String(quakeListFilter.minMagnitude)) { quakeListFilter.minMagnitude = 0; magnitudeSelect.value = '0'; }
        if (ageSelect.value !== String(quakeListFilter.maxAgeHours)) { quakeListFilter.maxAgeHours = 0; ageSelect.value = '0'; }
        resetButton.hidden = !isQuakeListFilterActive();
    }

    function applyQuakeListFilter() {
        saveQuakeListFilter();
        updateQuakeListFilterControls();
        visibleEarthquakeCount = earthquakePageSize;
        lastLatestEqId = null;
        fetchUnifiedData({ force: true });
    }

    const magnitudeFilterSelect = document.getElementById('filter-min-magnitude');
    const ageFilterSelect = document.getElementById('filter-max-age');
    if (magnitudeFilterSelect && ageFilterSelect) {
        magnitudeFilterSelect.addEventListener('change', () => {
            quakeListFilter.minMagnitude = Number(magnitudeFilterSelect.value) || 0;
            applyQuakeListFilter();
        });
        ageFilterSelect.addEventListener('change', () => {
            quakeListFilter.maxAgeHours = Number(ageFilterSelect.value) || 0;
            applyQuakeListFilter();
        });
        document.getElementById('filter-list-reset').addEventListener('click', () => {
            quakeListFilter.minMagnitude = 0;
            quakeListFilter.maxAgeHours = 0;
            applyQuakeListFilter();
        });
        updateQuakeListFilterControls();
    }
    let lastAutoSelectedEarthquakeId = null;
    // 지금 선택한 지진이 최신이면 새 지진이 올 때 따라가고, 옛 지진을 골라 두었으면 그대로 두고 "새 지진 +N"만 알린다.
    let followLatest = true;
    let pendingNewCount = 0;
    let knownEventKeys = new Set();
    let lastSelectionFilterSignature = '';
    const eventKeyOf = eq => eq.eventKey || eq.id;

    // 사용자가 직접 고르거나 접었을 때 map.js의 activateEarthquake가 알려 준다.
    function noteUserSelection(eq, expanded) {
        const latest = latestRenderedData[0];
        followLatest = !expanded || !latest || eventKeyOf(eq) === eventKeyOf(latest);
        if (followLatest) pendingNewCount = 0;
        renderNewQuakeBanner();
    }

    function renderNewQuakeBanner() {
        const listEl = document.getElementById('history-list');
        if (!listEl) return;
        let banner = listEl.querySelector('.new-quake-banner');
        if (!(pendingNewCount > 0 && !followLatest)) {
            if (banner) banner.remove();
            return;
        }
        if (!banner) {
            banner = document.createElement('button');
            banner.type = 'button';
            banner.className = 'new-quake-banner';
            banner.addEventListener('click', () => {
                const latest = latestRenderedData[0];
                if (!latest) return;
                const item = [...listEl.querySelectorAll('.eq-item')].find(node => node.dataset.eventKey === eventKeyOf(latest));
                listEl.scrollTop = 0;
                if (item) activateEarthquake(latest, item, { forceExpand: true, scroll: false });
            });
            listEl.prepend(banner);
        }
        banner.textContent = `새 지진 +${pendingNewCount} · 눌러서 최신 지진 보기`;
    }

    // 새 지진이 올 때마다 지도 점 수백 개를 지웠다 다시 만들면 버벅이므로, 바뀐 것만 더하고 뺀다.
    let latestRenderedData = [];
    const markerCache = new Map();

    function clearEarthquakeMarkers() {
        markerCache.forEach(entry => entry.markers.forEach(marker => map.removeLayer(marker)));
        markerCache.clear();
        activeMarkers = [];
    }

    function syncEarthquakeMarkers(data, listEl) {
        const wanted = new Map();
        data.forEach(eq => {
            if (!Number.isFinite(Number(eq.lat)) || !Number.isFinite(Number(eq.lng))) return;
            wanted.set(eq.eventKey || eq.id, eq);
        });
        markerCache.forEach((entry, key) => {
            const eq = wanted.get(key);
            if (eq && entry.signature === `${eq.lat},${eq.lng},${eq.scaleInfo.color}`) return;
            entry.markers.forEach(marker => map.removeLayer(marker));
            markerCache.delete(key);
        });
        wanted.forEach((eq, key) => {
            if (markerCache.has(key)) return;
            const dotIcon = L.divIcon({
                className: 'intensity-icon',
                html: `<div style="width:10px; height:10px; background-color:${eq.scaleInfo.color}; border-radius:50%; border:1px solid #fff; opacity:0.8;"></div>`,
                iconSize: [10, 10], iconAnchor: [5, 5]
            });
            const markers = [-360, 0, 360].map(offset => {
                const marker = L.marker([eq.lat, eq.lng + offset], { icon: dotIcon });
                marker.on('click', () => {
                    // 클릭한 시점의 목록에서 다시 찾는다(그 사이 목록이 바뀌었을 수 있다).
                    const index = latestRenderedData.findIndex(item => (item.eventKey || item.id) === key);
                    if (index < 0) return;
                    if (index >= visibleEarthquakeCount) {
                        visibleEarthquakeCount = Math.ceil((index + 1) / earthquakePageSize) * earthquakePageSize;
                        renderListAndMap(latestRenderedData);
                    }
                    const item = [...listEl.querySelectorAll('.eq-item')].find(node => node.dataset.eventKey === key);
                    activateEarthquake(latestRenderedData[index], item, { forceExpand: true });
                });
                if (isMarkersVisible) marker.addTo(map);
                return marker;
            });
            markerCache.set(key, { signature: `${eq.lat},${eq.lng},${eq.scaleInfo.color}`, markers });
        });
        activeMarkers = [...markerCache.values()].flatMap(entry => entry.markers);
    }

    // 상세(기관별 발표 내역)는 처음 펼칠 때만 만든다. 목록 200개를 매번 다 만들 필요가 없다.
    function ensureRecordDetail(eq, itemElement) {
        const detail = itemElement && itemElement.querySelector('.record-detail');
        if (!detail || detail.dataset.ready === '1') return;
        detail.innerHTML = buildAgencyReportsHtml(eq);
        detail.dataset.ready = '1';
    }

    function renderListAndMap(data) {
        const listEl = document.getElementById('history-list');
        const listFragment = document.createDocumentFragment();
        const visibleData = data.slice(0, visibleEarthquakeCount);
        const previouslySelectedId = listEl.querySelector('.eq-item.active')?.dataset.eventKey;
        listEl.innerHTML = '';
        latestRenderedData = data;

        if (data.length === 0) {
            clearEarthquakeMarkers();
            const selectedSources = getSelectedFilterSources();
            const sourceText = selectedSources.length ? `선택 기관(${selectedSources.join(', ')})` : '선택한 기관';
            const filterText = isQuakeListFilterActive() ? '<br><small>규모·기간 필터에 맞는 지진이 없을 수 있습니다. 필터를 초기화해 보세요.</small>' : '';
            listEl.innerHTML = `<div id="no-data"><strong style="color:#fff;">최근 지진 데이터 없음</strong><br><small>${sourceText}의 최근 7일 발표를 수신 중이거나 발표가 없습니다.</small>${filterText}</div>`;
            return;
        }

        const twoDigits = value => String(value).padStart(2, '0');
        const formatRecordTime = time => `${time.getFullYear()}/${twoDigits(time.getMonth() + 1)}/${twoDigits(time.getDate())} ${twoDigits(time.getHours())}:${twoDigits(time.getMinutes())}`;

        visibleData.forEach(eq => {
            const timeStr = formatRecordTime(eq.time);
            const sourceBadges = eq.sources.map(src => `<div class="eq-source src-${src.toLowerCase()}">${src}</div>`).join('');
            const magDisplay = formatMagnitude(eq.mag, 'N/A');
            const depthDisplay = (eq.depth === "-") ? "-" : `${eq.depth}`;
            // 한국·대만·일본은 규모 옆에 최대진도를 크게 보여준다(한국·대만은 발표값이 없으면 추정).
            const headline = getHeadlineIntensityFor(eq);
            const intensityBoxHtml = headline
                ? `<div class="record-intensity-box${headline.estimated ? ' estimated' : ''}" style="--int-bg:${headline.color};--int-fg:${headline.textColor}" aria-label="${headline.estimated ? '추정 ' : ''}${headline.agency} 최대진도 ${escapeHtml(signedIntensity(headline.text))}" title="${headline.estimated ? '규모·깊이로 계산한 추정 진도입니다' : headline.agency + ' 발표 최대진도'}">
                    <span>${headline.country} ${headline.estimated ? '추정' : '진도'}</span><strong>${escapeHtml(signedIntensity(headline.text))}</strong>
                </div>`
                : '';

            const item = document.createElement('div');
            item.className = `eq-item sc-${eq.scaleInfo.class}${headline ? ' has-intensity' : ''}`;
            item.style.setProperty('--record-scale', eq.scaleInfo.color);
            item.dataset.eventKey = eq.eventKey || eq.id;
            item.setAttribute('role', 'button');
            item.setAttribute('tabindex', '0');
            item.setAttribute('aria-expanded', 'false');
            item.innerHTML = `
                <div class="record-magnitude" aria-label="규모 ${magDisplay}">
                    <span>M</span><strong>${magDisplay}</strong>
                </div>
                ${intensityBoxHtml}
                <div class="record-main">
                    <div class="eq-place">${escapeHtml(eq.place)}</div>
                    <div class="record-subline">
                        <time class="eq-time">${timeStr}</time>
                        <span class="eq-sources-wrap">${sourceBadges}</span>
                    </div>
                </div>
                <div class="record-depth" aria-label="깊이 ${depthDisplay} 킬로미터">${depthDisplay === '-' ? '-' : `${depthDisplay}KM`}</div>
                <div class="record-detail" hidden></div>
            `;
            
            item.addEventListener('click', event => {
                if (event.target.closest('.record-detail')) return;
                activateEarthquake(eq, item);
            });
            item.addEventListener('keydown', event => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                activateEarthquake(eq, item);
            });
            listFragment.appendChild(item);

        });
        listEl.appendChild(listFragment);
        syncEarthquakeMarkers(data, listEl);
        if (visibleData.length < data.length) {
            const moreButton = document.createElement('button');
            moreButton.type = 'button';
            moreButton.className = 'load-more-earthquakes';
            moreButton.textContent = `더 보기 (${data.length - visibleData.length}건 남음)`;
            moreButton.addEventListener('click', () => {
                const scrollTop = listEl.scrollTop;
                visibleEarthquakeCount += earthquakePageSize;
                renderListAndMap(data);
                listEl.scrollTop = scrollTop;
            });
            listEl.appendChild(moreButton);
        }
        const latestEarthquake = visibleData[0];
        const latestKey = latestEarthquake ? eventKeyOf(latestEarthquake) : null;
        const itemFor = key => [...listEl.querySelectorAll('.eq-item')].find(node => node.dataset.eventKey === key);

        // 필터가 바뀌면 "새 지진" 기준을 새로 잡고 최신 지진을 따라간다.
        const filterSignature = `${getSelectedFilterSources().join(',')}#${quakeListFilterSignature()}`;
        const filterChanged = filterSignature !== lastSelectionFilterSignature;
        lastSelectionFilterSignature = filterSignature;
        if (filterChanged) { knownEventKeys = new Set(); pendingNewCount = 0; followLatest = true; }
        const selectedEq = previouslySelectedId ? visibleData.find(eq => eventKeyOf(eq) === previouslySelectedId) : null;
        const newcomers = knownEventKeys.size === 0 ? [] : data.filter(eq => !knownEventKeys.has(eventKeyOf(eq)));
        data.forEach(eq => knownEventKeys.add(eventKeyOf(eq)));
        if (knownEventKeys.size > 2000) knownEventKeys = new Set(data.map(eventKeyOf));

        // 선택을 그대로 두는 경우: 지도를 다시 움직이지 않고 카드만 다시 펼친다.
        const restore = eq => {
            const item = itemFor(eventKeyOf(eq));
            if (!item) return false;
            ensureRecordDetail(eq, item);
            setEarthquakeCardExpanded(item, true);
            if (typeof fillRegionalIntensity === 'function') fillRegionalIntensity(eq, item);
            return true;
        };

        if (!followLatest && selectedEq) {
            const selectedTime = selectedEq.time.getTime();
            pendingNewCount += newcomers.filter(eq => eq.time.getTime() > selectedTime).length;
            restore(selectedEq);
        } else if (latestEarthquake) {
            followLatest = true;
            pendingNewCount = 0;
            if (latestKey !== lastAutoSelectedEarthquakeId) {
                const item = itemFor(latestKey);
                if (item) {
                    activateEarthquake(latestEarthquake, item, { forceExpand: true, scroll: false, auto: true });
                    lastAutoSelectedEarthquakeId = latestKey;
                }
            } else if (selectedEq) {
                restore(selectedEq);
            }
        }
        // 공유 링크(#eq=...)로 들어왔으면 그 지진을 골라 준다. 목록에 아직 없으면 다음 갱신 때 다시 시도한다.
        const sharedKey = window.KSH_SHARE ? window.KSH_SHARE.takePending() : null;
        if (sharedKey) {
            const index = data.findIndex(eq => eventKeyOf(eq) === sharedKey);
            if (index >= visibleData.length) {
                visibleEarthquakeCount = index + 1;
                renderListAndMap(data);
                return;
            }
            const item = index >= 0 ? itemFor(sharedKey) : null;
            if (item) {
                window.KSH_SHARE.clearPending();
                activateEarthquake(data[index], item, { forceExpand: true, scroll: true });
            }
        }
        renderNewQuakeBanner();
    }
