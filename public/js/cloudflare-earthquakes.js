// Cloudflare-backed earthquake feed for the existing KSH QUAKE UI.
// Station data remains a separate, browser-direct jpkreq WebSocket connection.
(() => {
    if (window.KSH_USE_CLOUDFLARE_EARTHQUAKES !== true) return;
    const base = String(window.KSH_API_BASE_URL || '').replace(/\/$/, '');
    if (!base) return;
    const browserFetchUnifiedData = window.fetchUnifiedData;

    let events = [];
    let initialized = false;
    let loading = false;
    let stream = null;
    let liveSocket = null;
    let liveSocketRetryTimer = null;
    let liveSocketConnectTimer = null;
    let streamCursor = 0;
    let degraded = false;
    let lastSourceRefreshAt = 0;
    let renderedFingerprint = '';
    let sourceStatus = {};
    let emptyResultRetryTimer = null;
    let emptyResultAttempts = 0;
    let hasAutoSelectedInitialEvent = false;
    let directFallbackTimer = null;
    let compatibilityFallbackTimer = null;
    let recoveryTimer = null;

    // Older Worker deployments do not yet know the CWA/CENC sources.  These
    // two public feeds allow CORS, so keep them visible in the browser until
    // the Worker reports that it is receiving them itself.
    const COMPATIBILITY_FALLBACK_SOURCES = ['CWA', 'CENC'];

    const limitEventsFairly = sourceEvents => {
        const ordered = [...sourceEvents].sort((left, right) => right.time - left.time);
        const sources = [...new Set(ordered.flatMap(event => event.sources.map(source => source.toUpperCase())))];
        if (sources.length === 0) return ordered.slice(0, 600);

        const quota = Math.max(1, Math.floor(600 / sources.length));
        const selected = new Map();
        sources.forEach(source => {
            ordered.filter(event => event.sources.some(value => value.toUpperCase() === source))
                .slice(0, quota)
                .forEach(event => selected.set(event.eventKey, event));
        });
        ordered.forEach(event => {
            if (selected.size < 600) selected.set(event.eventKey, event);
        });
        return [...selected.values()].sort((left, right) => right.time - left.time).slice(0, 600);
    };

    const addBrowserSourceFallback = async sourceCode => {
        let reports;
        try {
            reports = await window.fetchEarthquakeSourceDirect(sourceCode);
        } catch (error) {
            sourceStatus[sourceCode] = { ok: false, count: 0, via: 'browser fallback', error: String(error) };
            return false;
        }
        if (!Array.isArray(reports) || reports.length === 0) {
            sourceStatus[sourceCode] = { ok: false, count: 0, via: 'browser fallback', error: '최근 보고 없음' };
            return false;
        }

        sourceStatus[sourceCode] = { ok: true, count: reports.length, via: 'browser fallback' };

        const keyByReportId = new Map();
        const existingReports = events.flatMap(event => event.reports);
        events.forEach(event => event.reports.forEach(report => keyByReportId.set(report.id, event.eventKey)));
        const knownReportIds = new Set(existingReports.map(report => report.id));
        const newReports = reports.filter(report => !knownReportIds.has(report.id));
        if (!newReports.length) return false;

        const merged = mergeEarthquakes([...existingReports, ...newReports]
            .sort((left, right) => right.time - left.time));
        events = limitEventsFairly(merged.map(event => {
            const existingKey = event.reports
                .map(report => keyByReportId.get(report.id))
                .find(Boolean);
            const eventKey = existingKey
                || `eq_${String(event.reports[0].id).replace(/[^a-zA-Z0-9_.-]/g, '_')}`;
            return toUiEvent({ ...event, eventKey });
        }).filter(Boolean));
        return true;
    };

    const needsCompatibilityFallback = sourceCode => {
        const status = sourceStatus[sourceCode];
        return !status?.ok || status.via === 'browser fallback';
    };

    const refreshCompatibilityFallbacks = async () => {
        if (typeof window.fetchEarthquakeSourceDirect !== 'function') return false;
        const missing = COMPATIBILITY_FALLBACK_SOURCES.filter(needsCompatibilityFallback);
        if (!missing.length) return false;
        const results = await Promise.all(missing.map(addBrowserSourceFallback));
        return results.some(Boolean);
    };

    const startCompatibilityFallback = () => {
        if (compatibilityFallbackTimer) return;
        compatibilityFallbackTimer = window.setInterval(async () => {
            if (degraded || document.visibilityState === 'hidden') return;
            const changed = await refreshCompatibilityFallbacks();
            if (!changed) return;
            const nextFingerprint = fingerprint(events);
            if (nextFingerprint !== renderedFingerprint) {
                renderedFingerprint = nextFingerprint;
                render();
            }
        }, 30_000);
    };

    const stopCompatibilityFallback = () => {
        if (compatibilityFallbackTimer) window.clearInterval(compatibilityFallbackTimer);
        compatibilityFallbackTimer = null;
    };

    const fingerprint = sourceEvents => sourceEvents
        .map(event => [
            event.eventKey,
            event.sources.join(','),
            event.time.getTime(),
            event.lat,
            event.lng,
            event.mag,
            event.depth,
            event.place,
            event.reports.map(report =>
                `${report.id}:${report.time.getTime()}:${report.mag}:${report.depth}:${JSON.stringify(report.rawIntensity)}:${JSON.stringify(report.regionalIntensity)}`
            ).join(',')
        ].join(':'))
        .join('|');

    const toUiEvent = raw => {
        const event = safeEvent({ ...raw, source: raw.source || raw.sources?.[0] || 'UNKNOWN' });
        if (!event) return null;
        event.eventKey = raw.eventKey || raw.id;
        event.sources = Array.isArray(raw.sources) && raw.sources.length ? raw.sources : [event.source];
        event.reports = (Array.isArray(raw.reports) ? raw.reports : [raw])
            .map(report => safeEvent(report))
            .filter(Boolean);
        return event;
    };

    const mergeEventSnapshots = incomingEvents => {
        const merged = new Map();
        const keyByReportId = new Map();
        events.forEach(event => {
            merged.set(event.eventKey, event);
            event.reports.forEach(report => keyByReportId.set(report.id, event.eventKey));
        });

        incomingEvents.forEach(incoming => {
            const matchingKey = incoming.reports
                .map(report => keyByReportId.get(report.id))
                .find(Boolean);
            const eventKey = matchingKey || incoming.eventKey;
            const previous = merged.get(eventKey);
            const reportsById = new Map((previous?.reports || []).map(report => [report.id, report]));
            incoming.reports.forEach(report => reportsById.set(report.id, report));
            const reports = [...reportsById.values()].sort((left, right) => right.time - left.time);
            const primary = reports[0] || incoming;
            const combined = {
                ...previous,
                ...incoming,
                ...primary,
                eventKey,
                sources: [...new Set(reports.map(report => report.source))],
                reports
            };
            merged.set(eventKey, combined);
            reports.forEach(report => keyByReportId.set(report.id, eventKey));
        });

        events = limitEventsFairly([...merged.values()]);
    };

    const render = ({ newEvent = null } = {}) => {
        events.sort((left, right) => right.time - left.time);
        events = events.slice(0, 600);
        const selected = getSelectedFilterSources();
        const filtered = events.filter(matchesSelectedFilters);
        const visible = filtered
            .map(event => {
                if (!selected.length) return event;
                const selectedReports = event.reports.filter(report => selected.includes(report.source));
                const primaryReport = selectedReports.sort((left, right) => right.time - left.time)[0];
                return primaryReport
                    ? { ...event, ...primaryReport, eventKey: event.eventKey, sources: event.sources, reports: event.reports }
                    : event;
            });
        renderListAndMap(visible);
        const eventToSelect = newEvent
            ? visible.find(event => event.eventKey === newEvent.eventKey)
            : !hasAutoSelectedInitialEvent
                ? visible[0]
                : null;
        if (eventToSelect) {
            const item = [...document.querySelectorAll('.eq-item')]
                .find(element => element.dataset.eventKey === eventToSelect.eventKey);
            if (item) {
                activateEarthquake(eventToSelect, item, { forceExpand: true, scroll: false });
                hasAutoSelectedInitialEvent = true;
            }
        }
        if (visible.length === 0) {
            const unavailable = selected.filter(source => sourceStatus[source]?.ok === false);
            const noData = document.getElementById('no-data');
            if (unavailable.length && noData) {
                const detail = document.createElement('small');
                detail.textContent = `기관 서버 수신 실패: ${unavailable.join(', ')}`;
                noData.append(document.createElement('br'), detail);
            }
        }
        const status = document.getElementById('conn-status');
        if (status) status.innerHTML = degraded
            ? `<span style="color:#ffbb33;">● Cloudflare 임시 직접 수신 · ${events.length}건</span>`
            : `<span style="color:#00C851;">● Cloudflare 실시간 수신 · ${events.length}건</span>`;

        const shouldShowNewEvent = newEvent && matchesSelectedFilters(newEvent);
        if (shouldShowNewEvent && shouldNotifyEarthquake(newEvent)) {
            showToast(newEvent);
            if (isSoundEnabled) {
                alertSound.currentTime = 0;
                alertSound.play().catch(() => {});
            }
        }
    };

    const addEvent = (raw, notify) => {
        const event = toUiEvent(raw);
        if (!event) return;
        const index = events.findIndex(item => item.eventKey === event.eventKey);
        if (index >= 0) events[index] = event;
        else {
            events.push(event);
            events.sort((left, right) => right.time - left.time);
            events = events.slice(0, 600);
        }
        render({ newEvent: notify && index < 0 ? event : null });
    };

    const closeLiveConnections = () => {
        if (liveSocketRetryTimer) window.clearTimeout(liveSocketRetryTimer);
        liveSocketRetryTimer = null;
        if (liveSocketConnectTimer) window.clearTimeout(liveSocketConnectTimer);
        liveSocketConnectTimer = null;
        if (stream) stream.close();
        stream = null;
        if (liveSocket) {
            const socket = liveSocket;
            liveSocket = null;
            socket.close();
        }
    };

    const startDirectFallback = () => {
        if (directFallbackTimer) return;
        if (typeof browserFetchUnifiedData !== 'function') {
            console.error('Cloudflare 한도 초과 시 브라우저 직접 수신 기능을 사용할 수 없습니다.');
            const status = document.getElementById('conn-status');
            if (status) status.innerHTML = '<span style="color:#ff4444;">● 저장 한도 초과 · 직접 수신을 사용할 수 없음</span>';
            return;
        }
        window.KSH_DIRECT_EARTHQUAKE_FALLBACK = true;
        browserFetchUnifiedData({ force: true });
        const status = document.getElementById('conn-status');
        if (status) status.innerHTML = '<span style="color:#ffbb33;">● Cloudflare 제한/격리 · 기관 직접 수신 중 (20초 갱신)</span>';
        directFallbackTimer = window.setInterval(() => {
            browserFetchUnifiedData({ force: true });
        }, 20_000);
        startCloudflareRecoveryProbe();
    };

    const stopDirectFallback = () => {
        if (directFallbackTimer) window.clearInterval(directFallbackTimer);
        directFallbackTimer = null;
        window.KSH_DIRECT_EARTHQUAKE_FALLBACK = false;
        if (recoveryTimer) window.clearInterval(recoveryTimer);
        recoveryTimer = null;
    };

    const recoverCloudflare = async () => {
        if (!degraded) return false;
        try {
            const response = await fetch(`${base}/api/earthquakes?limit=600`, { cache: 'no-store' });
            if (!response.ok) return false;
            const payload = await response.json();
            if (payload.degraded) return false;

            degraded = false;
            stopCompatibilityFallback();
            stopDirectFallback();
            sourceStatus = payload.sourceStatus || {};
            mergeEventSnapshots((Array.isArray(payload.events) ? payload.events : []).map(toUiEvent).filter(Boolean));
            initialized = true;
            lastSourceRefreshAt = Date.now();
            const nextFingerprint = fingerprint(events);
            if (nextFingerprint !== renderedFingerprint) {
                renderedFingerprint = nextFingerprint;
                render();
            }
            startCompatibilityFallback();
            openStream(payload.cursor || 0);
            return true;
        } catch {
            return false;
        }
    };

    const startCloudflareRecoveryProbe = () => {
        if (recoveryTimer) return;
        recoveryTimer = window.setInterval(recoverCloudflare, 60_000);
        window.setTimeout(recoverCloudflare, 20_000);
    };

    const openSseFallback = () => {
        if (degraded || stream || !window.EventSource) return;
        stream = new EventSource(`${base}/api/stream?after=${encodeURIComponent(streamCursor)}`);
        stream.addEventListener('earthquake', message => {
            const sequence = Number(message.lastEventId);
            if (Number.isFinite(sequence)) streamCursor = Math.max(streamCursor, sequence);
            try { addEvent(JSON.parse(message.data), initialized); }
            catch (error) { console.warn('Cloudflare 지진 메시지 해석 실패:', error); }
        });
        stream.onerror = () => {
            const status = document.getElementById('conn-status');
            if (status) status.innerHTML = '<span style="color:#ffbb33;">● 실시간 재연결 중…</span>';
        };
    };

    const scheduleLiveSocketRetry = () => {
        if (liveSocketRetryTimer) return;
        liveSocketRetryTimer = window.setTimeout(() => {
            liveSocketRetryTimer = null;
            connectLiveSocket();
        }, 30_000);
    };

    function connectLiveSocket() {
        if (!window.WebSocket) {
            openSseFallback();
            return;
        }
        const socketUrl = new URL(`${base}/api/live`);
        socketUrl.protocol = socketUrl.protocol === 'https:' ? 'wss:' : 'ws:';
        // Older Workers replay announcements after this cursor. The current
        // Worker sends a fresh snapshot regardless, but still accepts the
        // parameter for deploys where the backend update has not landed yet.
        socketUrl.searchParams.set('after', String(streamCursor));
        let socket;
        try {
            socket = new WebSocket(socketUrl);
        } catch (error) {
            console.warn('Cloudflare WebSocket 연결을 시작하지 못했습니다. SSE로 전환합니다.', error);
            openSseFallback();
            scheduleLiveSocketRetry();
            return;
        }
        liveSocket = socket;
        liveSocketConnectTimer = window.setTimeout(() => {
            if (socket.readyState === WebSocket.CONNECTING) {
                openSseFallback();
                socket.close();
            }
        }, 8_000);
        socket.addEventListener('open', () => {
            if (liveSocketConnectTimer) window.clearTimeout(liveSocketConnectTimer);
            liveSocketConnectTimer = null;
            if (stream) {
                stream.close();
                stream = null;
            }
            if (liveSocketRetryTimer) window.clearTimeout(liveSocketRetryTimer);
            liveSocketRetryTimer = null;
        });
        socket.addEventListener('message', message => {
            try {
                const payload = JSON.parse(message.data);
                if (payload.type === 'snapshot' && Array.isArray(payload.events)) {
                    mergeEventSnapshots(payload.events.map(toUiEvent).filter(Boolean));
                    sourceStatus = payload.sourceStatus || {};
                    const sequence = Number(payload.cursor);
                    if (Number.isFinite(sequence)) streamCursor = Math.max(streamCursor, sequence);
                    initialized = true;
                    const nextFingerprint = fingerprint(events);
                    if (nextFingerprint !== renderedFingerprint) {
                        renderedFingerprint = nextFingerprint;
                        render();
                    }
                    return;
                }
                if (payload.type !== 'earthquake' || !payload.event) return;
                const sequence = Number(payload.sequence);
                if (Number.isFinite(sequence)) streamCursor = Math.max(streamCursor, sequence);
                addEvent(payload.event, initialized);
            } catch (error) {
                console.warn('Cloudflare WebSocket 지진 메시지 해석 실패:', error);
            }
        });
        socket.addEventListener('error', () => {
            if (!degraded) openSseFallback();
            try { socket.close(); } catch { /* connection may already be closed */ }
        });
        socket.addEventListener('close', () => {
            if (liveSocket !== socket) return;
            if (liveSocketConnectTimer) window.clearTimeout(liveSocketConnectTimer);
            liveSocketConnectTimer = null;
            liveSocket = null;
            if (degraded) return;
            openSseFallback();
            scheduleLiveSocketRetry();
        });
    }

    const openStream = cursor => {
        streamCursor = Number.isFinite(Number(cursor)) ? Math.max(0, Number(cursor)) : 0;
        connectLiveSocket();
    };

    window.fetchUnifiedData = async options => {
        // Filter changes redraw the in-memory feed only; never refetch per filter.
        if (initialized && options?.force) {
            if (degraded && typeof window.renderCachedEarthquakeData === 'function') {
                window.renderCachedEarthquakeData();
            } else {
                render();
            }
            return;
        }
        if (loading) return;
        // main.js calls this every 15 seconds. Rebuilding hundreds of cards
        // and Leaflet markers when the Worker data has not changed is the main
        // source of UI jank, so revalidate only once a minute.
        if (initialized && Date.now() - lastSourceRefreshAt < 60_000) {
            return;
        }
        loading = true;
        try {
            const query = new URLSearchParams({ limit: '600' });
            const response = await fetch(`${base}/api/earthquakes?${query}`, { cache: 'no-store' });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const first = await response.json();
            const receivedEvents = (Array.isArray(first.events) ? first.events : []).map(toUiEvent).filter(Boolean);
            degraded = Boolean(first.degraded);
            sourceStatus = first.sourceStatus || {};
            mergeEventSnapshots(receivedEvents);
            // CWA/CENC 직접 수신은 느릴 수 있으므로 첫 화면을 막지 않고 뒤에서 채운다.
            refreshCompatibilityFallbacks().then(changed => {
                if (!changed || degraded) return;
                const nextFingerprint = fingerprint(events);
                if (nextFingerprint !== renderedFingerprint) {
                    renderedFingerprint = nextFingerprint;
                    render();
                }
            }).catch(error => console.warn('CWA/CENC 직접 수신 실패:', error));
            initialized = true;
            lastSourceRefreshAt = Date.now();
            const nextFingerprint = fingerprint(events);
            if (nextFingerprint !== renderedFingerprint) {
                renderedFingerprint = nextFingerprint;
                render(); // Initial history must never produce alert notifications.
            }
            if (events.length > 0) {
                emptyResultAttempts = 0;
                if (emptyResultRetryTimer) window.clearTimeout(emptyResultRetryTimer);
                emptyResultRetryTimer = null;
            } else if (emptyResultAttempts < 3) {
                // A just-started Worker may still be collecting a slow selected
                // provider. Retry briefly without making the UI poll forever.
                emptyResultAttempts += 1;
                if (emptyResultRetryTimer) window.clearTimeout(emptyResultRetryTimer);
                emptyResultRetryTimer = window.setTimeout(() => {
                    lastSourceRefreshAt = 0;
                    window.fetchUnifiedData();
                }, 8_000);
            }
            if (degraded) {
                stopCompatibilityFallback();
                closeLiveConnections();
                startDirectFallback();
            } else {
                stopDirectFallback();
                startCompatibilityFallback();
                if (!stream) openStream(first.cursor || 0);
            }
        } catch (error) {
            console.error('Cloudflare 지진 초기 수신 실패:', error);
            degraded = true;
            lastSourceRefreshAt = Date.now();
            stopCompatibilityFallback();
            closeLiveConnections();
            startDirectFallback();
        } finally {
            loading = false;
        }
    };
})();
