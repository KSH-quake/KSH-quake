    document.getElementById('sound-toggle').addEventListener('click', function() {
        isSoundEnabled = !isSoundEnabled;
        if (isSoundEnabled) {
            this.innerText = '🔔 알림 켜짐';
            this.style.color = '#00C851';
            this.style.borderColor = '#00C851';
            alertSound.play().catch(e => console.log("알림음 활성화 대기"));
        } else {
            this.innerText = '🔕 알림 꺼짐';
            this.style.color = '#888';
            this.style.borderColor = 'var(--border)';
        }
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
    function switchTab(tabName) {
        document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
        document.querySelectorAll('.content-area').forEach(tab => tab.classList.remove('active'));
        
        if (tabName === 'history') {
            document.querySelector('.tab-btn:nth-child(1)').classList.add('active');
            document.getElementById('history-tab').classList.add('active');
        } else {
            document.querySelector('.tab-btn:nth-child(2)').classList.add('active');
            document.getElementById('sources-tab').classList.add('active');
        }
    }

    document.querySelectorAll('.tab-btn[data-tab]').forEach(button => {
        button.addEventListener('click', () => switchTab(button.dataset.tab));
    });

    // Space toggles a clean monitoring view. Do not intercept Space while a
    // user is operating a native control, where it has its normal behaviour.
    let isMinimalMonitorMode = false;
    let tabBeforeMinimalMonitorMode = 'history';

    function setMinimalMonitorMode(enabled) {
        if (isMinimalMonitorMode === enabled) return;
        isMinimalMonitorMode = enabled;

        if (enabled) {
            tabBeforeMinimalMonitorMode = document.getElementById('sources-tab').classList.contains('active')
                ? 'sources'
                : 'history';
            switchTab('history');
        } else {
            switchTab(tabBeforeMinimalMonitorMode);
        }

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

    function showToast(eq) {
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
        if (eq.source === 'CENC' && Number.isFinite(Number(eq.rawIntensity))) {
            return `🇨🇳 중국 최대진도 <strong>${Math.round(Number(eq.rawIntensity))}</strong>`;
        }
        const regional = window.KSH_INTENSITY_ESTIMATE?.getRegionalIntensity
            ? window.KSH_INTENSITY_ESTIMATE.getRegionalIntensity({ reports: [eq] })
            : [];
        if (regional.length) {
            const highest = regional.sort((left, right) => right.level.rank - left.level.rank)[0];
            const country = eq.source === 'JMA' ? '🇯🇵 일본' : eq.source === 'CWA' ? '🇹🇼 대만' : eq.source === 'CENC' ? '🇨🇳 중국' : eq.source === 'KMA' ? '🇰🇷 한국' : '지역';
            return `${country} 최대진도 <strong>${escapeHtml(highest.level.korean || highest.level.label)}</strong>`;
        }
        return '진도 정보 없음';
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
        const reports = Array.isArray(eq.reports) && eq.reports.length > 0
            ? eq.reports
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
            <div class="record-detail-title">기관별 발표 내역 <span>${reports.length}개 기관</span></div>
            ${estimateNote}
            <div class="agency-report-list">${reportHtml}</div>
        `;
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

    function updateLatestEarthquakeSummary(data) {
        const summary = document.getElementById('latest-earthquake-summary');
        if (!summary) return;
        const latest = data[0];
        if (!latest) {
            summary.hidden = true;
            summary.innerHTML = '';
            return;
        }
        const depth = latest.depth === '-' ? '-' : `${latest.depth} km`;
        const time = `${latest.time.getFullYear()}/${String(latest.time.getMonth() + 1).padStart(2, '0')}/${String(latest.time.getDate()).padStart(2, '0')} ${String(latest.time.getHours()).padStart(2, '0')}:${String(latest.time.getMinutes()).padStart(2, '0')}`;
        const sources = (latest.sources || [latest.source]).map(source =>
            `<span class="eq-source src-${String(source).toLowerCase()}">${escapeHtml(source)}</span>`
        ).join('');
        summary.hidden = false;
        summary.innerHTML = `
            <div class="latest-summary-magnitude"><span>규모</span><strong>M${formatMagnitude(latest.mag, 'N/A')}</strong></div>
            <div class="latest-summary-main">
                <strong title="${escapeHtml(latest.place)}">${escapeHtml(latest.place)}</strong>
                <div class="latest-summary-meta"><time>${time}</time><span>${sources}</span></div>
            </div>
            <div class="latest-summary-depth"><span>깊이</span><strong>${depth}</strong></div>
        `;
    }

    function renderListAndMap(data) {
        updateLatestEarthquakeSummary(data);
        const listEl = document.getElementById('history-list');
        const listFragment = document.createDocumentFragment();
        const visibleData = data.slice(0, visibleEarthquakeCount);
        const previouslySelectedId = listEl.querySelector('.eq-item.active')?.dataset.eventKey;
        listEl.innerHTML = '';
        activeMarkers.forEach(m => map.removeLayer(m));
        activeMarkers = [];

        if (data.length === 0) {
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
                ? `<div class="record-intensity-box${headline.estimated ? ' estimated' : ''}" style="--int-bg:${headline.color};--int-fg:${headline.textColor}" aria-label="${headline.estimated ? '추정 ' : ''}${headline.agency} 최대진도 ${escapeHtml(headline.text)}" title="${headline.estimated ? '규모·깊이로 계산한 추정 진도입니다' : headline.agency + ' 발표 최대진도'}">
                    <span>${headline.country} ${headline.estimated ? '추정' : '진도'}</span><strong>${escapeHtml(headline.text)}</strong>
                </div>`
                : `<div class="record-intensity-box no-intensity" aria-label="진도 정보 없음" title="기관 보고에 진도 정보가 없습니다">
                    <strong>진도 정보 없음</strong>
                </div>`;

            const item = document.createElement('div');
            item.className = `eq-item sc-${eq.scaleInfo.class}${headline ? ' has-intensity' : ' has-no-intensity'}`;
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
                <div class="record-depth" aria-label="깊이 ${depthDisplay} 킬로미터">
                    <span>깊이</span><strong>${depthDisplay}</strong><small>km</small>
                </div>
                <div class="record-detail" hidden>${buildAgencyReportsHtml(eq)}</div>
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
        data.forEach((eq, index) => {
            if (!Number.isFinite(Number(eq.lat)) || !Number.isFinite(Number(eq.lng))) return;
            const dotIcon = L.divIcon({
                className: 'intensity-icon',
                html: `<div style="width:10px; height:10px; background-color:${eq.scaleInfo.color}; border-radius:50%; border:1px solid #fff; opacity:0.8;"></div>`,
                iconSize: [10, 10], iconAnchor: [5, 5]
            });

            [-360, 0, 360].forEach(offset => {
                const marker = L.marker([eq.lat, eq.lng + offset], { icon: dotIcon });
                marker.on('click', () => {
                    if (index >= visibleEarthquakeCount) {
                        visibleEarthquakeCount = Math.ceil((index + 1) / earthquakePageSize) * earthquakePageSize;
                        renderListAndMap(data);
                    }
                    const item = listEl.querySelectorAll('.eq-item')[index];
                    activateEarthquake(eq, item, { forceExpand: true });
                });
                activeMarkers.push(marker);
                if (isMarkersVisible) marker.addTo(map);
            });
        });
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
        const latestEarthquakeId = latestEarthquake?.eventKey || latestEarthquake?.id;
        const previouslySelected = previouslySelectedId
            ? visibleData.find(eq => (eq.eventKey || eq.id) === previouslySelectedId)
            : null;
        const latestChanged = latestEarthquakeId && latestEarthquakeId !== lastAutoSelectedEarthquakeId;
        const earthquakeToSelect = latestChanged
            ? latestEarthquake
            : previouslySelected || latestEarthquake;
        if (earthquakeToSelect) {
            const latestItem = [...listEl.querySelectorAll('.eq-item')]
                .find(item => item.dataset.eventKey === (earthquakeToSelect.eventKey || earthquakeToSelect.id));
            if (latestItem) {
                activateEarthquake(earthquakeToSelect, latestItem, { forceExpand: true, scroll: false });
                lastAutoSelectedEarthquakeId = latestEarthquakeId;
            }
        }
    }
