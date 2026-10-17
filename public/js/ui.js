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
    function showToast(eq) {
        const container = document.getElementById('toast-container');
        const toast = document.createElement('div');
        toast.className = 'toast';
        toast.style.borderLeftColor = eq.scaleInfo.color;
        
        const magDisplay = eq.mag > 0 ? eq.mag.toFixed(1) : "N/A";
        toast.innerHTML = `
            <div style="font-weight:bold; margin-bottom:6px; color:${eq.scaleInfo.color};">🔔 새로운 지진 정보 (${eq.source})</div>
            <div style="color:#ddd; margin-bottom:4px; font-size:0.95rem;">${eq.place}</div>
            <div style="font-size:0.8rem; color:#aaa;">규모 M${magDisplay} | 깊이 ${eq.depth}km</div>
        `;
        container.appendChild(toast);
        
        setTimeout(() => { if(container.contains(toast)) toast.remove(); }, 5000);
    }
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
            ? '통합(최근 500개)'
            : selectedLabels.length <= 2
                ? selectedLabels.join(' + ')
                : `${selectedLabels.slice(0, 2).join(' + ')} 외 ${selectedLabels.length - 2}개`;
        document.getElementById('current-filter-label').innerHTML = `🌍 지진 필터: ${label} <span style="font-size: 0.7rem;">▼</span>`;
    }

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
    updateFilterControls();
    function renderListAndMap(data, shouldAutoActivateFirst) {
        const listEl = document.getElementById('history-list');
        listEl.innerHTML = '';
        activeMarkers.forEach(m => map.removeLayer(m));
        activeMarkers = [];

        if (data.length === 0) {
            listEl.innerHTML = `<div id="no-data"><strong style="color:#fff;">데이터 없음</strong></div>`;
            return;
        }

        const escapeRecordText = value => String(value ?? '').replace(/[&<>'"]/g, character => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
        }[character]));
        const twoDigits = value => String(value).padStart(2, '0');
        const formatRecordTime = time => `${time.getFullYear()}/${twoDigits(time.getMonth() + 1)}/${twoDigits(time.getDate())} ${twoDigits(time.getHours())}:${twoDigits(time.getMinutes())}`;
        const getRecordIntensity = eq => {
            if (eq.source === 'JMA' && Number.isFinite(Number(eq.rawIntensity))) {
                return { country: '🇯🇵', label: '일본 진도', value: getJmaScaleText(Number(eq.rawIntensity)), className: 'japan' };
            }
            if (eq.source === 'KMA' && Number.isFinite(Number(eq.rawIntensity))) {
                const koreanNumerals = ['Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅴ', 'Ⅵ', 'Ⅶ', 'Ⅷ', 'Ⅸ'];
                const level = Math.max(1, Math.min(koreanNumerals.length, Math.round(Number(eq.rawIntensity))));
                return { country: '🇰🇷', label: '한국 진도', value: koreanNumerals[level - 1], className: 'korea' };
            }
            return null;
        };

        data.forEach((eq, index) => {
            const timeStr = formatRecordTime(eq.time);
            const sourceBadges = eq.sources.map(src => `<div class="eq-source src-${src.toLowerCase()}">${src}</div>`).join('');
            const magDisplay = eq.mag > 0 ? eq.mag.toFixed(1) : "N/A";
            const depthDisplay = (eq.depth === "-") ? "-" : `${eq.depth}`;
            const intensity = getRecordIntensity(eq);
            const intensityHtml = intensity
                ? `<span class="record-intensity record-intensity-${intensity.className}" aria-label="${intensity.label} ${intensity.value}"><span>${intensity.country}</span> ${intensity.label} <strong>${intensity.value}</strong></span>`
                : '';

            const item = document.createElement('div');
            item.className = `eq-item sc-${eq.scaleInfo.class}`;
            item.style.setProperty('--record-scale', eq.scaleInfo.color);
            item.innerHTML = `
                <div class="record-magnitude" aria-label="규모 ${magDisplay}">
                    <span>M</span><strong>${magDisplay}</strong>
                </div>
                <div class="record-main">
                    <div class="eq-place">${escapeRecordText(eq.place)}</div>
                    <div class="record-subline">
                        <time class="eq-time">${timeStr}</time>
                        <span class="eq-sources-wrap">${sourceBadges}</span>
                        ${intensityHtml}
                    </div>
                </div>
                <div class="record-depth" aria-label="깊이 ${depthDisplay} 킬로미터">
                    <span>깊이</span><strong>${depthDisplay}</strong><small>km</small>
                </div>
            `;
            
            item.onclick = () => activateEarthquake(eq, item);
            listEl.appendChild(item);

            if (eq.lat && eq.lng) {
                const dotIcon = L.divIcon({
                    className: 'intensity-icon',
                    html: `<div style="width:10px; height:10px; background-color:${eq.scaleInfo.color}; border-radius:50%; border:1px solid #fff; opacity:0.8;"></div>`,
                    iconSize: [10, 10], iconAnchor: [5, 5]
                });
                
                [-360, 0, 360].forEach(offset => {
                    const marker = L.marker([eq.lat, eq.lng + offset], { icon: dotIcon });
                    marker.on('click', () => activateEarthquake(eq, item));
                    activeMarkers.push(marker);
                    
                    if (isMarkersVisible) {
                        marker.addTo(map);
                    }
                });
            }

            if(index === 0 && shouldAutoActivateFirst) activateEarthquake(eq, item);
        });
    }
