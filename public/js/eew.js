     // ============================================
    // 긴급지진속보(EEW) 처리 파트 시작
    // ============================================
    let eewActiveEvent = null;
    let pWaveCircle = null;
    let sWaveCircle = null;
    let eewAnimationId = null;
    
    // 💡 변경점: id만 추적하던 것을 id+reportNum 으로 추적하도록 변경
    let lastEewKey = null; 
    const eewRevisionHistory = new Map();

    const EEW_APIS = [
        { source: '일본(JMA)', url: 'https://api.wolfx.jp/jma_eew.json' },
        { source: '대만(CWA)', url: 'https://api.wolfx.jp/cwa_eew.json' },
        { source: '중국(SC)', url: 'https://api.wolfx.jp/sc_eew.json' },
        { source: '중국(FJ)', url: 'https://api.wolfx.jp/fj_eew.json' },
        { source: '중국(CENC)', url: 'https://api.wolfx.jp/cenc_eew.json' },
        { source: '중국(충칭)', url: 'https://api.wolfx.jp/cq_eew.json' }
    ];

    function parseEEWTime(timeStr, source) {
        if (!timeStr) return new Date();
        let cleanStr = timeStr.replace(/-/g, '/');
        if (!cleanStr.includes('+') && !cleanStr.includes('Z')) {
            if (source.includes('일본') || source.includes('한국')) cleanStr += '+09:00';
            else cleanStr += '+08:00';
        }
        return new Date(cleanStr);
    }

    function saveEEWRevision(eew) {
        const eventKey = `${eew.source}:${eew.id}`;
        const revisions = eewRevisionHistory.get(eventKey) || [];
        const revision = {
            reportNum: String(eew.reportNum),
            isFinal: Boolean(eew.isFinal),
            mag: eew.mag,
            depth: eew.depth,
            place: eew.place,
            maxInt: eew.maxInt || '',
            receivedAt: new Date()
        };
        const signature = JSON.stringify([revision.reportNum, revision.isFinal, revision.mag, revision.depth, revision.place, revision.maxInt]);
        if (revisions[revisions.length - 1]?.signature !== signature) {
            revisions.push({ ...revision, signature });
            eewRevisionHistory.set(eventKey, revisions);
        }

        // Keep a short history for recent events without letting a long-running
        // tab accumulate stale reports forever.
        while (eewRevisionHistory.size > 12) {
            eewRevisionHistory.delete(eewRevisionHistory.keys().next().value);
        }
        return revisions;
    }

    function escapeEEWText(value) {
        return String(value ?? '').replace(/[&<>'"]/g, character => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
        }[character]));
    }

    async function fetchEEWData() {
        let latestActive = null;
        for (const api of EEW_APIS) {
            try {
                // 💡 변경점: URL 끝에 '?t=현재시간'을 붙여 브라우저 캐싱을 완벽히 방지 (항상 최신 N보 수신)
                const fetchUrl = api.url + '?t=' + new Date().getTime();
                const res = await fetch(fetchUrl, { cache: 'no-store' });
                const data = await res.json();
                
                if (data && !data.isCancel && data.OriginTime) {
                    const originTime = parseEEWTime(data.OriginTime, api.source);
                    const now = new Date();
                    const ageSeconds = (now.getTime() - originTime.getTime()) / 1000;
                    
                    if (ageSeconds >= -10 && ageSeconds < 180) {
                        
                        // 💡 변경점: Mag, Depth 값이 없거나 0일 경우 "분석중" 처리
                        let magVal = parseFloat(data.Mag || data.Magnitude);
                        let depthStr = String(data.Depth || "0").replace(/[^0-9]/g, '');
                        let depthVal = parseInt(depthStr);

                        let parsedMag = (!isNaN(magVal) && magVal > 0) ? `M${magVal.toFixed(1)}` : 'M 분석중';
                        let parsedDepth = (!isNaN(depthVal) && depthVal > 0) ? `${depthVal}km` : '분석중';

                        // 💡 변경점: Wolfx JMA는 발표횟수를 'Serial'로 제공
                        let serialNum = data.Serial || data.ReportNum || data.report_num || "1";

                        latestActive = {
                            id: data.EventID || data.ID || originTime.getTime(),
                            source: api.source,
                            time: originTime,
                            lat: parseFloat(data.Latitude || data.Lat || 0),
                            lng: parseFloat(data.Longitude || data.Lon || 0),
                            mag: parsedMag, 
                            depth: parsedDepth,
                            place: data.Hypocenter || data.HypoCenter || data.Place || "위치 확인 중",
                            reportNum: serialNum,
                            isFinal: data.isFinal || false,
                            maxInt: data.Calcintensity || data.MaxInt || data.MaxIntensity || ""
                        };
                        break; // 가장 최근 활성화된 1개만 찾으면 루프 종료
                    }
                }
            } catch (e) {
                // 패치 에러 발생 시 무시하고 다음 API로 넘어감
            }
        }
        if (!latestActive) latestActive = await fetchKoreaEEW();
        updateEEWUI(latestActive);
    }

    // 한국(KMA): api.earthquake.kr/eqk 의 지진속보·조기경보 발표를 EEW로 쓴다(진앙·규모 추정치, 최근 3분 이내만).
    // 기상청 공식 EEW 직결 피드는 키가 필요해 쓰지 않으므로, 이 목록이 늦으면 늦게 뜬다.
    async function fetchKoreaEEW() {
        try {
            const res = await fetch('https://api.earthquake.kr/eqk?limit=10', { cache: 'no-store' });
            const data = await res.json();
            const now = Date.now();
            for (const item of (data && data.items) || []) {
                const kind = `${item.type || ''} ${item.kind || ''} ${item.typeName || ''}`;
                if (!/quick_report|early|eew|속보|조기경보/i.test(kind)) continue;
                if (item.cancelled || /취소/.test(item.title || '')) continue;
                const lat = Number(item.latitude);
                const lng = Number(item.longitude);
                if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
                const originTime = parseEEWTime(String(item.occurredAt || '').replace('T', ' ').replace(/\.\d+/, ''), '한국(KMA)');
                const age = (now - originTime.getTime()) / 1000;
                if (!(age >= -10 && age < 180)) continue;
                const mag = Number(item.magnitude);
                return {
                    id: item.eqkId || originTime.getTime(),
                    source: '한국(KMA)',
                    time: originTime,
                    lat, lng,
                    mag: mag > 0 ? `M${mag.toFixed(1)}` : 'M 분석중',
                    depth: Number(item.depthKm) > 0 ? `${Math.round(Number(item.depthKm))}km` : '분석중',
                    place: item.location || '위치 확인 중',
                    reportNum: item.renotified ? '2' : '1',
                    isFinal: false,
                    maxInt: item.maxIntensity || ''
                };
            }
        } catch (error) { /* 이번 회차는 건너뜀 */ }
        return null;
    }

    function updateEEWUI(eew) {
        const panel = document.getElementById('eew-panel');
        eewActiveEvent = eew;

        if (!eew) {
            panel.className = '';
            panel.innerHTML = '';
            document.body.classList.remove('eew-active', 'eew-peek');
            window.dispatchEvent(new CustomEvent('ksh:eew', { detail: { eew: null } }));
            clearWaves();
            lastEewKey = null;
            eewFollowing = false;
            return;
        }

        // 💡 변경점: 지진 EventID와 'N보' 숫자를 조합해서 새로운 키 생성
        // 이렇게 하면 1보 -> 2보로 바뀔 때 새로운 정보로 인식해서 소리가 다시 나고 UI가 갱신됩니다.
        const currentEventKey = `${eew.id}-${eew.reportNum}`;
        const revisions = saveEEWRevision(eew);

        if (currentEventKey !== lastEewKey) {
            lastEewKey = currentEventKey;
            
            // 일반 지진과 같은 알림(토스트+소리)은 알림이 켜져 있을 때만, 진앙으로 이동은 새 EEW 때 항상.
            const isNewEvent = eewZoomEventId !== String(eew.id);
            if (typeof isSoundEnabled !== 'undefined' && isSoundEnabled) {
                showEewToast(eew);
                if (typeof alertSound !== 'undefined') {
                    alertSound.currentTime = 0;
                    alertSound.play().catch(e => console.log("알림음 대기"));
                }
            }
            if (isNewEvent) startEewFollow(eew);
            else if (eewFollowing && Number.isFinite(eew.lat) && Number.isFinite(eew.lng) && !(eew.lat === 0 && eew.lng === 0)) {
                // 2보, 3보에서 진앙이 크게(20km 이상) 옮겨졌으면 지도 중심도 새 진앙으로 옮긴다(줌은 건드리지 않는다).
                const center = map.getCenter();
                if (map.distance(center, [eew.lat, eew.lng]) > 20000 && eewLastRevisionCenter !== `${eew.lat},${eew.lng}`) map.panTo([eew.lat, eew.lng], { duration: 1 });
            }
            eewLastRevisionCenter = `${eew.lat},${eew.lng}`;
        }

        panel.className = 'active';
        if (!document.body.classList.contains('eew-active')) document.body.classList.remove('eew-peek');
        document.body.classList.add('eew-active');
        window.dispatchEvent(new CustomEvent('ksh:eew', { detail: { eew } }));

        const magNumber = String(eew.mag).replace(/^M\s*/, '');
        const reportLabel = eew.isFinal ? '최종보' : `제 ${eew.reportNum}보`;
        const revisionsHtml = revisions.map((revision, index) => {
            const label = revision.isFinal ? '최종보' : `제 ${revision.reportNum}보`;
            const latestClass = index === revisions.length - 1 ? ' latest' : '';
            return `<li class="eew-revision${latestClass}"><span>${label}</span><span>${escapeEEWText(revision.mag)} · ${escapeEEWText(revision.depth)}</span><small>${escapeEEWText(revision.place)}</small></li>`;
        }).join('');
        const intensityBox = eew.maxInt
            ? `<div class="record-intensity-box eew-int"><span>예상진도</span><strong>${escapeEEWText(eew.maxInt)}</strong></div>`
            : '';

        // 일반 지진 카드와 같은 구조(규모·진도는 왼쪽, 장소·시각은 가운데).
        panel.innerHTML = `
            <div class="eew-card${eew.maxInt ? ' has-intensity' : ''}">
                <div class="record-magnitude eew-mag"><span>EEW</span><strong>${escapeEEWText(magNumber)}</strong></div>
                ${intensityBox}
                <div class="record-main">
                    <div class="eq-place">${escapeEEWText(eew.place)}</div>
                    <div class="record-subline">
                        <time class="eq-time">${eew.time.toLocaleTimeString('ko-KR', { hour12: false })}</time>
                        <span class="eq-source src-jma">${escapeEEWText(eew.source)}</span>
                        <span class="eew-tag">${reportLabel} · 발령중</span>
                        <span class="eq-time">깊이 ${escapeEEWText(eew.depth)}</span>
                    </div>
                </div>
            </div>
            <details class="eew-revision-wrap">
                <summary>발표 변경 이력 · P파 <i style="color:#4dabf7">●</i> S파 <i style="color:#ff4444">●</i></summary>
                <ol class="eew-revision-list">${revisionsHtml}</ol>
            </details>
        `;

        if (!pWaveCircle) {
            pWaveCircle = L.circle([eew.lat, eew.lng], {
                color: '#4dabf7', fillColor: 'transparent', weight: 2, dashArray: '5, 5', interactive: false
            }).addTo(map);
        }
        if (!sWaveCircle) {
            sWaveCircle = L.circle([eew.lat, eew.lng], {
                color: '#ff4444', fillColor: 'rgba(255, 68, 68, 0.15)', weight: 3, interactive: false
            }).addTo(map);
        }

        pWaveCircle.setLatLng([eew.lat, eew.lng]);
        sWaveCircle.setLatLng([eew.lat, eew.lng]);

        if (!eewAnimationId) {
            animateWaves();
        }
    }

    // ---- 진앙으로 이동하고, 동심원이 커지는 만큼 천천히 줌아웃한다(사용자가 지도를 직접 움직이면 멈춘다).
    let eewLastRevisionCenter = null;
    let eewZoomEventId = null;
    let eewFollowing = false;
    let eewLastFit = 0;

    function showEewToast(eew) {
        const container = document.getElementById('toast-container');
        if (!container) return;
        const toast = document.createElement('div');
        toast.className = 'toast';
        toast.style.borderLeftColor = '#ff4444';
        toast.innerHTML = `
            <div style="font-weight:bold; margin-bottom:6px; color:#ff6b6b;">🚨 긴급지진속보 (${escapeEEWText(eew.source)})</div>
            <div style="color:#ddd; margin-bottom:4px; font-size:0.95rem;">${escapeEEWText(eew.place)}</div>
            <div style="font-size:0.8rem; color:#aaa;">규모 ${escapeEEWText(eew.mag)} | 깊이 ${escapeEEWText(eew.depth)}${eew.maxInt ? ' | 예상진도 ' + escapeEEWText(eew.maxInt) : ''}</div>`;
        container.appendChild(toast);
        setTimeout(() => { if (container.contains(toast)) toast.remove(); }, 8000);
    }

    function startEewFollow(eew) {
        eewZoomEventId = String(eew.id);
        eewFollowing = Number.isFinite(eew.lat) && Number.isFinite(eew.lng) && !(eew.lat === 0 && eew.lng === 0);
        eewLastFit = 0;
        if (eewFollowing) map.flyTo([eew.lat, eew.lng], 7, { duration: 1.2 }); // 처음엔 진앙 가까이, 이후 파가 커지는 만큼 줌아웃
    }

    ['mousedown', 'touchstart', 'wheel'].forEach(name => {
        const container = document.getElementById('map');
        if (container) container.addEventListener(name, () => { eewFollowing = false; }, { passive: true });
    });

    function followWaves() {
        if (!eewFollowing || !pWaveCircle || !eewActiveEvent) return;
        const nowMs = performance.now();
        if (nowMs - eewLastFit < 1000) return; // 1초에 한 번만 맞춘다
        if (pWaveCircle.getRadius() < 15000) return;
        // P파 원이 화면에 들어오도록 0.25 단위로 부드럽게 줌아웃한다(줌인은 하지 않는다).
        eewLastFit = nowMs;
        if (window.KSH_FOLLOW) KSH_FOLLOW.zoomOutToFit(pWaveCircle.getBounds().pad(0.12), [eewActiveEvent.lat, eewActiveEvent.lng]);
    }

    // 진원에서 vt(km) 떨어진 파면이 지표면과 만나는 원의 반지름(m). 깊이보다 멀리 가기 전에는 0.
    function surfaceRadiusMeters(travelKm, depthKm) {
        return travelKm <= depthKm ? 0 : Math.sqrt((travelKm * travelKm) - (depthKm * depthKm)) * 1000;
    }

    function animateWaves() {
        if (!eewActiveEvent) {
            clearWaves();
            return;
        }

        const now = new Date();
        const ageSec = (now.getTime() - eewActiveEvent.time.getTime()) / 1000;

        if (ageSec > 0) {
            // 진원 깊이를 반영해 지표면 위의 원 반지름을 구한다(보 마다 깊이·발생 시각이 바뀌면 그대로 따라간다).
            const depthKm = Math.max(0, parseInt(String(eewActiveEvent.depth || '').replace(/[^0-9]/g, ''), 10) || 0);
            const pRadius = surfaceRadiusMeters(ageSec * 6.5, depthKm);
            const sRadius = surfaceRadiusMeters(ageSec * 3.5, depthKm);

            if (pWaveCircle) pWaveCircle.setRadius(pRadius);
            if (sWaveCircle) sWaveCircle.setRadius(sRadius);
            followWaves();
        }

        eewAnimationId = requestAnimationFrame(animateWaves);
    }

    function clearWaves() {
        if (pWaveCircle) { map.removeLayer(pWaveCircle); pWaveCircle = null; }
        if (sWaveCircle) { map.removeLayer(sWaveCircle); sWaveCircle = null; }
        if (eewAnimationId) { cancelAnimationFrame(eewAnimationId); eewAnimationId = null; }
    }
    // ============================================
    // 긴급지진속보 처리 파트 끝
    // ============================================
