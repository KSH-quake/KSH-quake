    function updateMarkerVisibility() {
        activeMarkers.forEach(marker => {
            if (isMarkersVisible) {
                if (!map.hasLayer(marker)) marker.addTo(map);
            } else {
                if (map.hasLayer(marker)) map.removeLayer(marker);
            }
        });
    }
    const BASE_MAPS = [
        {
            name: 'Esri Dark Gray',
            url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
            options: {
                maxZoom: 16,
                attribution: 'Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ'
            }
        },
        {
            name: 'OpenStreetMap Darkened',
            url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
            options: {
                maxZoom: 19,
                className: 'ksh-darkened-osm',
                attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            }
        }
    ];
    let baseMapLayer = null;
    let baseMapIndex = 0;

    function loadBaseMap(index) {
        const source = BASE_MAPS[index];
        if (!source) return;
        // '국경만' 모드면 타일 대신 국경선만 그린다(렉이 심할 때 쓰는 가벼운 배경).
        if (window.KSH_BORDERS_MAP && window.KSH_BORDERS_MAP.mode() === 'borders') {
            if (baseMapLayer) { map.removeLayer(baseMapLayer); baseMapLayer = null; }
            window.KSH_BORDERS_MAP.show(map).then(ok => { if (ok === false) { window.KSH_BORDERS_MAP.saveMode('tiles'); loadBaseMap(0); } });
            return;
        }

        if (baseMapLayer) map.removeLayer(baseMapLayer);
        baseMapIndex = index;
        let tileErrors = 0;
        let firstTileLoaded = false;
        baseMapLayer = L.tileLayer(source.url, {
            ...source.options,
            // 이동·확대 중에도 타일을 바로 받는다(updateWhenIdle=true면 움직임이 끝난 뒤에야 받아 지도가 비어 보인다).
            // 확대 애니메이션 중간 단계 타일은 받지 않아 낭비를 줄인다.
            updateWhenIdle: false,
            updateWhenZooming: false,
            keepBuffer: 3
        }).addTo(map);

        baseMapLayer.on('tileload', () => {
            firstTileLoaded = true;
            const notice = document.getElementById('map-network-notice');
            if (notice) notice.remove();
        });

        baseMapLayer.on('tileerror', () => {
            tileErrors += 1;
            if (tileErrors >= 3 && baseMapIndex < BASE_MAPS.length - 1) {
                loadBaseMap(baseMapIndex + 1);
            } else if (tileErrors >= 3 && !firstTileLoaded) {
                showMapNetworkNotice();
            }
        });
    }

    function showMapNetworkNotice() {
        if (document.getElementById('map-network-notice')) return;
        const notice = document.createElement('div');
        notice.id = 'map-network-notice';
        notice.textContent = '지도 타일을 불러오지 못했습니다. 네트워크에서 OpenStreetMap/Esri 접근을 허용한 뒤 새로고침하세요.';
        document.getElementById('map').appendChild(notice);
    }

    // 설정창에서 배경 지도(타일/국경만)를 바꿀 때 호출한다.
    function setBaseMapMode(mode) {
        if (!map || !window.KSH_BORDERS_MAP) return;
        if (mode === 'borders') { loadBaseMap(0); return; }
        window.KSH_BORDERS_MAP.hide(map);
        loadBaseMap(0);
    }

    function initMap() {
        if (!window.L) {
            showMapNetworkNotice();
            return;
        }
        map = L.map('map', { 
            center: bounds.all.center, 
            zoom: bounds.all.zoom, 
            zoomControl: false,
            preferCanvas: true,
            worldCopyJump: true
        });
        
        // Both sources are keyless. The OSM fallback is darkened in CSS to
        // preserve visibility if Esri is unavailable.
        loadBaseMap(0);
        L.control.zoom({ position: 'bottomright' }).addTo(map);

        map.on('zoomend', updateKyoshinMarkerSize);
        window.addEventListener('resize', () => map.invalidateSize());
        setTimeout(() => map.invalidateSize(), 0);
    }

    let initialAutoFocusDone = false;
    // 처음 접속하면 기관별 지진이 시간차를 두고 들어와 자동 줌이 세계를 돌아다닌다.
    // 모든 기관의 첫 수신이 끝날 때까지(최대 15초) 지도는 사용자 위치에 두고, 끝나면 한 번만 최근 지진으로 옮긴다.
    let initialHold = true;
    let userLocationMarker = null;
    function releaseInitialHold() {
        if (!initialHold) return;
        initialHold = false;
        const target = window.KSH_AUTOZOOM && window.KSH_AUTOZOOM.latest;
        if (target && window.KSH_AUTOZOOM.enabled && !initialAutoFocusDone) {
            initialAutoFocusDone = true;
            map.setView([target.lat, target.lng], target.zoom, { animate: false });
        }
    }
    window.addEventListener('ksh-initial-load', releaseInitialHold);
    setTimeout(releaseInitialHold, 15000);
    (function locateUser() {
        if (!navigator.geolocation) return;
        navigator.geolocation.getCurrentPosition(position => {
            const here = [position.coords.latitude, position.coords.longitude];
            if (typeof map === 'undefined' || !map) return;
            // 점(circleMarker)을 markerPane에 올리면 그 칸에 캔버스가 하나 더 생겨 지진계 점의 클릭을 가로챈다. DOM 마커로 그린다.
            userLocationMarker = L.marker(here, { icon: L.divIcon({ className: 'ksh-user-dot', html: '<span></span>', iconSize: [18, 18], iconAnchor: [9, 9] }), keyboard: false, zIndexOffset: -500 })
                .bindTooltip('내 위치', { direction: 'top', offset: [0, -8] }).addTo(map);
            window.KSH_USER_LOCATION = { lat: here[0], lng: here[1] };
            if (initialHold && window.KSH_AUTOZOOM && window.KSH_AUTOZOOM.enabled) map.setView(here, 7, { animate: false });
        }, () => { /* 거부·실패하면 기본 지도 위치를 그대로 둔다 */ }, { enableHighAccuracy: false, timeout: 8000, maximumAge: 600000 });
    })();

    // 자동 줌: 켜져 있으면 가장 최근 지진으로 지도를 옮긴다. 다른 지진을 누르거나 직접 확대·축소하면 꺼지고,
    // 가장 최근 지진을 직접 누르면 다시 켜진다. ui.js의 noteUserSelection이 clickLatest를 알려 준다.
    const autoZoom = window.KSH_AUTOZOOM = { enabled: true, clickLatest: true, latest: null };
    // 약한 흔들림 감지 따라가기가 끝나면 그 전에 보던 지진으로 돌아간다: 자동 줌이 켜져 있으면 가장 최근 지진,
    // 꺼져 있으면(다른 지진을 직접 골랐으면) 마지막으로 직접 고른 지진.
    autoZoom.selected = null;
    autoZoom.returnToLatest = () => {
        if (typeof map === 'undefined' || !map) return;
        const target = autoZoom.enabled ? autoZoom.latest : autoZoom.selected;
        if (!target) return;
        map.flyTo([target.lat, target.lng], target.zoom, { duration: 0.9 });
    };
    (function watchManualZoom() {
        const container = document.getElementById('map');
        if (!container) return;
        const off = () => { autoZoom.enabled = false; };
        container.addEventListener('wheel', off, { passive: true });
        container.addEventListener('dblclick', off);
        container.addEventListener('touchstart', event => { if (event.touches && event.touches.length > 1) off(); }, { passive: true });
        container.addEventListener('keydown', event => { if (['+', '=', '-', '_'].includes(event.key)) off(); });
    })();

    function activateEarthquake(eq, itemElement, options = {}) {
            if (typeof ensureRecordDetail === 'function') ensureRecordDetail(eq, itemElement);
            const wasExpanded = Boolean(itemElement?.classList.contains('expanded'));
            if (itemElement) {
                const shouldExpand = options.forceExpand || !wasExpanded;
                setEarthquakeCardExpanded(itemElement, shouldExpand);
                if (!options.auto && typeof noteUserSelection === 'function') noteUserSelection(eq, shouldExpand);
                if (shouldExpand && options.scroll !== false) {
                    itemElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }
                if (!shouldExpand) return;
                if (typeof fillRegionalIntensity === 'function') fillRegionalIntensity(eq, itemElement);
            }
            closeInfoPanel();
        if (window.KSH_SHARE) KSH_SHARE.noteSelection(eq, Boolean(options.auto));
        
        if (eq.lat && eq.lng) {
            const selectedSourceCount = getSelectedFilterSources().length;
            // 기본 줌은 규모에 비례한다: 클수록 넓게(규모 7 이상 5, 6 이상 6, 5 이상 7, 그 아래 8). 일본 지진은 이어서 관측 범위에 맞춰 다시 조절된다.
            const magnitude = Number(eq.mag);
            const targetZoom = !Number.isFinite(magnitude) ? 7 : magnitude >= 7 ? 5 : magnitude >= 6 ? 6 : magnitude >= 5 ? 7 : 8;
            // 자동 선택은 첫 로딩 때 한 번만 지도를 옮기고(애니메이션 없이 → 타일 요청이 한 번에 끝난다),
            // 그 뒤 새 지진이 올라올 때는 카드만 고르고 지도는 움직이지 않는다. 직접 고르면 부드럽게 이동한다.
            if (options.auto) {
                autoZoom.latest = { lat: eq.lat, lng: eq.lng, zoom: targetZoom };
                if (initialHold) return drawActiveData(eq);
                if (autoZoom.enabled) {
                    if (!initialAutoFocusDone) { initialAutoFocusDone = true; map.setView([eq.lat, eq.lng], targetZoom, { animate: false }); }
                    else map.flyTo([eq.lat, eq.lng], targetZoom, { duration: 0.9 });
                }
            } else {
                // 직접 고름: 가장 최근 지진이면 자동 줌을 다시 켜고, 다른 지진이면 끈다.
                autoZoom.enabled = autoZoom.clickLatest !== false;
                autoZoom.selected = { lat: eq.lat, lng: eq.lng, zoom: targetZoom };
                if (autoZoom.enabled) autoZoom.latest = { lat: eq.lat, lng: eq.lng, zoom: targetZoom };
                map.flyTo([eq.lat, eq.lng], targetZoom, { duration: 0.9 });
            }
            drawActiveData(eq); 
        }
    }
    function drawActiveData(eq) {
        if (!eq.lat || !eq.lng) return;
        const epiIcon = L.divIcon({ className: 'epi', html: '<div class="epicenter-cross">X</div>', iconSize: [28, 28], iconAnchor: [14, 14] });
        const magnitude = eq.mag !== null && eq.mag !== undefined && Number.isFinite(Number(eq.mag))
            ? Number(eq.mag).toFixed(1)
            : 'N/A';
        // 한국·대만·일본은 규모 옆에 최대진도(발표값 또는 추정)를 함께 붙인다.
        const headline = window.KSH_INTENSITY_ESTIMATE ? window.KSH_INTENSITY_ESTIMATE.getHeadlineIntensity(eq) : null;
        const headlineHtml = headline
            ? `<span class="badge-intensity" style="background:${headline.color};color:${headline.textColor}">${headline.estimated ? '추정 ' : ''}진도 ${escapeHtml(window.KSH_signedIntensity ? window.KSH_signedIntensity(headline.text) : headline.text)}</span>`
            : '';
        const badgeIcon = L.divIcon({ className: 'badge', html: `<div class="intensity-badge" style="background:${eq.scaleInfo.color}; margin:35px auto 0; width:max-content;">M ${magnitude}${headlineHtml}</div>`, iconSize: [180, 30], iconAnchor: [90, 15] });

        epicenterMarkers.forEach(m => map.removeLayer(m));
        focusBadgeMarkers.forEach(m => map.removeLayer(m));
        
        epicenterMarkers = [];
        focusBadgeMarkers = [];
        
        [-360, 0, 360].forEach(offset => {
            epicenterMarkers.push(L.marker([eq.lat, eq.lng + offset], { icon: epiIcon, zIndexOffset: 2000 }).addTo(map));
            focusBadgeMarkers.push(L.marker([eq.lat, eq.lng + offset], { icon: badgeIcon, zIndexOffset: 2000 }).addTo(map));
        });

        // 일본(JMA) 지진이면 관측점/도도부현 진도를 그리고, 아니면 이전 표시를 지운다.
        if (typeof window.showJmaIntensity === 'function') window.showJmaIntensity(eq);
        // 대만(CWA) 지진이면 관측소/시·현 진도를 그린다.
        if (typeof window.showTaiwanIntensity === 'function') window.showTaiwanIntensity(eq);
        // 한국(KMA) 지진이 진도 Ⅱ 이상이면 진앙 인근 시·군·구를 진도색으로 칠한다.
        if (typeof window.showKoreaIntensity === 'function') window.showKoreaIntensity(eq);
    }
