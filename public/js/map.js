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

        if (baseMapLayer) map.removeLayer(baseMapLayer);
        baseMapIndex = index;
        let tileErrors = 0;
        let firstTileLoaded = false;
        baseMapLayer = L.tileLayer(source.url, {
            ...source.options,
            updateWhenIdle: true,
            keepBuffer: 2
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

    function initMap() {
        if (!window.L) {
            showMapNetworkNotice();
            return;
        }
        map = L.map('map', { 
            center: bounds.all.center, 
            zoom: bounds.all.zoom, 
            zoomControl: false,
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

    function activateEarthquake(eq, itemElement, options = {}) {
        if (earthquakeDetailDisplayMode === 'popup') {
            setEarthquakeCardExpanded(null, false);
            if (itemElement) {
                itemElement.classList.add('active');
                itemElement.setAttribute('aria-expanded', 'true');
                if (options.scroll !== false) {
                    itemElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }
            }
            openDetailPanel(eq.place, buildAgencyReportsHtml(eq));
        } else {
            const wasExpanded = Boolean(itemElement?.classList.contains('expanded'));
            if (itemElement) {
                const shouldExpand = options.forceExpand || !wasExpanded;
                setEarthquakeCardExpanded(itemElement, shouldExpand);
                if (shouldExpand && options.scroll !== false) {
                    itemElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }
                if (!shouldExpand) return;
            }
            closeInfoPanel();
        }
        
        if (eq.lat && eq.lng) {
            const selectedSourceCount = getSelectedFilterSources().length;
            map.flyTo([eq.lat, eq.lng], selectedSourceCount === 1 ? 7 : 6, { duration: 1.2 });
            drawActiveData(eq); 
        }
    }
    function drawActiveData(eq) {
        if (!eq.lat || !eq.lng) return;
        const epiIcon = L.divIcon({ className: 'epi', html: '<div class="epicenter-cross">X</div>', iconSize: [28, 28], iconAnchor: [14, 14] });
        const magnitude = eq.mag !== null && eq.mag !== undefined && Number.isFinite(Number(eq.mag))
            ? Number(eq.mag).toFixed(1)
            : 'N/A';
        const badgeIcon = L.divIcon({ className: 'badge', html: `<div class="intensity-badge" style="background:${eq.scaleInfo.color}; margin-top:35px;">M ${magnitude}</div>`, iconSize: [60, 30], iconAnchor: [30, 15] });

        epicenterMarkers.forEach(m => map.removeLayer(m));
        focusBadgeMarkers.forEach(m => map.removeLayer(m));
        
        epicenterMarkers = [];
        focusBadgeMarkers = [];
        
        [-360, 0, 360].forEach(offset => {
            epicenterMarkers.push(L.marker([eq.lat, eq.lng + offset], { icon: epiIcon, zIndexOffset: 2000 }).addTo(map));
            focusBadgeMarkers.push(L.marker([eq.lat, eq.lng + offset], { icon: badgeIcon, zIndexOffset: 2000 }).addTo(map));
        });

        jmaIntensityMarkers.forEach(m => map.removeLayer(m));
        jmaIntensityMarkers = [];

        if (eq.sources.includes('JMA') && eq.points && eq.points.length > 0) {
            const prefMax = {};
            eq.points.forEach(pt => {
                if (pt.scale < 10) return; 
                for (let pref in prefCoords) {
                    if (pt.addr.includes(pref)) {
                        if (!prefMax[pref] || pt.scale > prefMax[pref].scale) prefMax[pref] = pt;
                        break;
                    }
                }
            });

            for (let pref in prefMax) {
                const pt = prefMax[pref];
                const coords = prefCoords[pref];
                const circleColor = getJmaMarkerColor(pt.scale);
                const prefCircleIcon = L.divIcon({
                    className: 'jma-pref-circle',
                    html: `<div style="width:14px; height:14px; background-color:${circleColor}; border-radius:50%; border:1.5px solid #222;"></div>`,
                    iconSize: [14, 14], iconAnchor: [7, 7]
                });
                
                [-360, 0, 360].forEach(offset => {
                    const marker = L.marker([coords[0], coords[1] + offset], { icon: prefCircleIcon, zIndexOffset: 1500 })
                        .bindTooltip(`${pref} (진도 ${getJmaScaleText(pt.scale)})`).addTo(map);
                    jmaIntensityMarkers.push(marker);
                });
            }
        }
    }
