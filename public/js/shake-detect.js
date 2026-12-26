// 약한 흔들림 감지: 실시간 지진계(강진모니터·한국 지진계·대만 TREM)의 값이 올라가는 모습으로
// 긴급지진속보가 나오지 않는 약한 지진을 찾는다. 알고리즘은 KyoshinEewViewer(ingen084)의 흔들림 검지 해설을 따른다.
//  1) 관측점마다 최근 10초 값을 쌓아 "10초 안에서 얼마나 올랐는지"를 본다.
//  2) 기준 이상 올랐고 주변 관측점도 함께 올랐으면 그 관측점이 "흔들림"이다.
//  3) 서로 이웃한 흔들림 관측점을 "이벤트"로 묶고(겹치면 더 오래된 이벤트로 합침), 관측점마다 끝나는 시각을 두어 지나면 해제한다.
//  4) 흔들리지 않는데도 늘 높은 값을 내는 관측점은 이상값으로 뺀다.
// 기준값은 실제 데이터로 충분히 조정한 것이 아니므로 SOURCES에서 고칠 수 있게 모아 두었다.
(() => {
    'use strict';

    const WINDOW_MS = 10_000;
    const EVAL_EVERY_MS = 1_000;
    // 지진파가 "퍼져 나가는지" 확인한다: 이벤트에 새 관측점이 이만큼 들어오지 않으면 오탐으로 보고 감지를 끈다.
    // 다만 이미 진도 1 이상(잡음으로는 나오지 않는 값)이 나온 이벤트는 퍼짐과 상관없이 유지한다.
    const SPREAD_TIMEOUT_MS = 5_000;
    const SPREAD_KEEP_VALUE = 1.0;
    const SUPPRESS_MS = 30_000;

    // riseMin: 10초 상승폭 기준, radiusKm/neighbors: 확인할 이웃 범위와 최소 수(1이면 이웃 1곳과 함께 모두 2곳이 오를 때 감지),
// confirm: 이 횟수(약 1초 간격)만큼 연속으로 조건을 만족해야 흔들림으로 인정(오탐 줄이기), notifyMin: 알림을 내는 최소 값
    const SOURCES = {
        kmoni: { label: '일본 강진모니터', riseMin: 1.0, radiusKm: 25, neighbors: 1, confirm: 3, notifyMin: -1.0, outlierMin: 3 },
        trem: { label: '대만 TREM', riseMin: 1.0, radiusKm: 25, neighbors: 1, confirm: 3, notifyMin: -1.0, outlierMin: 3 },
        korea: { label: '한국 지진계', riseMin: 0.6, radiusKm: 40, neighbors: 1, confirm: 3, notifyMin: 0.5, outlierMin: 3 }
    };

    // 이벤트의 최대값으로 정하는 강도 단계(아래부터). 올라갈 때만 다시 알린다.
    const LEVELS = [
        { key: 'weaker', min: -1.5, text: '매우 약함' },
        { key: 'weak', min: -1.0, text: '약함' },
        { key: 'medium', min: 1.0, text: '보통' },
        { key: 'strong', min: 3.0, text: '강함' },
        { key: 'stronger', min: 5.0, text: '매우 강함' }
    ];
    function levelOf(value) {
        let found = -1;
        LEVELS.forEach((level, index) => { if (value >= level.min) found = index; });
        return found;
    }

    const toRad = degree => (degree * Math.PI) / 180;
    function distanceKm(aLat, aLng, bLat, bLng) {
        const dLat = toRad(bLat - aLat);
        const dLng = toRad(bLng - aLng);
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
        return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
    }

    // 관측점이 흔들림으로 남아 있을 시간: 값이 클수록 길다(15초 ~ 90초).
    const holdMs = value => Math.min(90_000, Math.max(15_000, 15_000 + (value + 2) * 10_000));

    class ShakeDetector {
        constructor(config, onEvent) {
            this.config = config;
            this.onEvent = onEvent || (() => {});
            this.stations = new Map(); // id -> { id, lat, lng, label, history: [{t,v}], event: null|id, endAt, excluded }
            this.neighborCache = null;
            this.events = new Map();
            this.nextEventId = 1;
            this.lastEval = 0;
        }

        // readings: [{ id, lat, lng, value, label? }]. 좌표가 없거나 값이 숫자가 아닌 건 건너뛴다.
        feed(readings, now) {
            let added = false;
            readings.forEach(reading => {
                const value = Number(reading && reading.value);
                const lat = Number(reading && reading.lat);
                const lng = Number(reading && reading.lng);
                if (!reading || reading.id === undefined || !Number.isFinite(value) || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
                let station = this.stations.get(reading.id);
                if (!station) {
                    station = { id: reading.id, lat, lng, label: reading.label || '', history: [], event: null, endAt: 0, excluded: false };
                    this.stations.set(reading.id, station);
                    added = true;
                }
                if (reading.label) station.label = reading.label;
                station.history.push({ t: now, v: value });
            });
            if (added) this.neighborCache = null;
            if (now - this.lastEval >= EVAL_EVERY_MS) { this.lastEval = now; this.evaluate(now); }
        }

        neighborsOf(station) {
            if (!this.neighborCache) this.neighborCache = new Map();
            let list = this.neighborCache.get(station.id);
            if (!list) {
                list = [];
                const cell = 1; // 위도·경도 1도 격자로 후보를 줄인다.
                this.stations.forEach(other => {
                    if (other === station) return;
                    if (Math.abs(other.lat - station.lat) > cell || Math.abs(other.lng - station.lng) > cell * 1.6) return;
                    if (distanceKm(station.lat, station.lng, other.lat, other.lng) <= this.config.radiusKm) list.push(other);
                });
                this.neighborCache.set(station.id, list);
            }
            return list;
        }

        // 최근 10초(창 직전 값 포함)에서의 [현재값, 최솟값, 최댓값].
        stats(station, now) {
            const cutoff = now - WINDOW_MS;
            const history = station.history;
            while (history.length > 1 && history[1].t < cutoff) history.shift();
            if (!history.length) return null;
            let min = Infinity;
            let max = -Infinity;
            history.forEach(entry => { min = Math.min(min, entry.v); max = Math.max(max, entry.v); });
            return { current: history[history.length - 1].v, min, max, at: history[history.length - 1].t };
        }

        evaluate(now) {
            const stats = new Map();
            this.stations.forEach(station => { const s = this.stats(station, now); if (s && now - s.at <= 15_000) stats.set(station.id, s); });
            const rising = id => { const s = stats.get(id); return s && s.current - s.min >= this.config.riseMin; };

            // 흔들림 후보 판정
            const candidates = new Set();
            this.stations.forEach(station => {
                const s = stats.get(station.id);
                if (!s) return;
                // 이상값: 흔들림이 아닌데 값이 계속 높고 10초 변화가 작다.
                if (!station.event) {
                    if (s.max - s.min < 1 && s.current >= this.config.outlierMin) { station.excluded = true; return; }
                    if (station.excluded && s.current < this.config.outlierMin) station.excluded = false;
                }
                if (station.excluded || !rising(station.id) || now < (station.suppressUntil || 0)) return;
                const neighbors = this.neighborsOf(station).filter(other => !other.excluded);
                if (!neighbors.length) return; // 이웃이 없으면 확인할 수 없다.
                const need = Math.min(this.config.neighbors, neighbors.length);
                if (neighbors.filter(other => rising(other.id)).length >= need) candidates.add(station.id);
            });

            // 조건을 연속으로 confirm번 만족한 관측점만 흔들림으로 인정한다(이미 이벤트에 속한 관측점은 바로 유지).
            const shakingNow = new Set();
            const confirm = this.config.confirm || 1;
            this.stations.forEach(station => {
                if (candidates.has(station.id)) {
                    station.streak = (station.streak || 0) + 1;
                    if (station.streak >= confirm || station.event) shakingNow.add(station.id);
                } else station.streak = 0;
            });

            // 이벤트에 묶기(이웃이 속한 이벤트 중 가장 오래된 것으로 합친다)
            shakingNow.forEach(id => {
                const station = this.stations.get(id);
                const s = stats.get(id);
                const neighborEvents = this.neighborsOf(station).map(other => other.event).filter(Boolean);
                const ids = [...new Set([station.event, ...neighborEvents].filter(Boolean))].sort((a, b) => this.events.get(a).startedAt - this.events.get(b).startedAt || a - b);
                let eventId = ids[0];
                if (!eventId) {
                    eventId = this.nextEventId++;
                    this.events.set(eventId, { id: eventId, startedAt: now, lastGrowthAt: now, stations: new Set(), maxValue: -Infinity, level: -1, notifiedLevel: -1 });
                }
                ids.slice(1).forEach(otherId => this.mergeInto(eventId, otherId));
                const event = this.events.get(eventId);
                if (!event.stations.has(id)) event.lastGrowthAt = now; // 새 관측점이 들어옴 = 지진파가 퍼짐
                station.event = eventId;
                event.stations.add(id);
                station.endAt = now + holdMs(s.current);
            });

            // 끝난 관측점 해제 → 관측점이 없어진 이벤트 종료
            this.stations.forEach(station => {
                if (station.event && !shakingNow.has(station.id) && now >= station.endAt) {
                    const event = this.events.get(station.event);
                    if (event) event.stations.delete(station.id);
                    station.event = null;
                }
            });
            this.events.forEach((event, id) => {
                // 5초 넘게 퍼지지 않고 진도 1 미만이면 오탐으로 보고 감지를 끈다. 관측점은 잠시 후보에서 뺀다.
                if (event.stations.size && now - (event.lastGrowthAt || event.startedAt) >= (this.config.spreadMs || SPREAD_TIMEOUT_MS) && event.maxValue < SPREAD_KEEP_VALUE) {
                    event.stations.forEach(sid => { const st = this.stations.get(sid); if (st) { st.event = null; st.suppressUntil = now + SUPPRESS_MS; st.streak = 0; } });
                    event.stations.clear();
                    this.events.delete(id);
                    this.onEvent({ type: 'end', event: this.snapshot(event, stats) });
                    return;
                }
                if (!event.stations.size) { this.events.delete(id); this.onEvent({ type: 'end', event: this.snapshot(event, stats) }); return; }
                let maxValue = -Infinity;
                event.stations.forEach(sid => { const s = stats.get(sid); if (s) maxValue = Math.max(maxValue, s.current); });
                if (Number.isFinite(maxValue)) event.maxValue = Math.max(event.maxValue, maxValue);
                event.level = Math.max(event.level, levelOf(event.maxValue)); // 강도는 이벤트가 끝날 때까지 내려가지 않는다.
                const eligible = event.maxValue >= this.config.notifyMin;
                if (eligible && event.level > event.notifiedLevel) {
                    const first = event.notifiedLevel < 0;
                    event.notifiedLevel = event.level;
                    this.onEvent({ type: first ? 'start' : 'upgrade', event: this.snapshot(event, stats) });
                } else if (event.notifiedLevel >= 0) {
                    this.onEvent({ type: 'update', event: this.snapshot(event, stats) });
                }
            });
        }

        // 알림 단계에 이른 이벤트별 묶음(관측점 판에서 감지 지역을 나눠 보여 주는 데 쓴다).
        groups() {
            const out = [];
            this.events.forEach(event => {
                if (event.notifiedLevel < 0) return;
                const members = [...event.stations].map(id => this.stations.get(id)).filter(Boolean);
                if (!members.length) return;
                const lat = members.reduce((sum, st) => sum + st.lat, 0) / members.length;
                const lng = members.reduce((sum, st) => sum + st.lng, 0) / members.length;
                out.push({ id: event.id, startedAt: event.startedAt, count: members.length, maxValue: event.maxValue, levelText: event.level >= 0 ? LEVELS[event.level].text : '', lat, lng, memberIds: members.map(st => st.id), label: members[0].label || '' });
            });
            return out;
        }

        // 알림 단계에 이른 이벤트에 참여 중인 관측점 id들(지진파가 퍼져 나가는 것으로 감지된 관측점).
        memberIds() {
            const ids = new Set();
            this.events.forEach(event => { if (event.notifiedLevel >= 0) event.stations.forEach(id => ids.add(id)); });
            return ids;
        }

        mergeInto(keepId, dropId) {
            const keep = this.events.get(keepId);
            const drop = this.events.get(dropId);
            if (!keep || !drop || keepId === dropId) return;
            drop.stations.forEach(sid => { keep.stations.add(sid); const st = this.stations.get(sid); if (st) st.event = keepId; });
            keep.maxValue = Math.max(keep.maxValue, drop.maxValue);
            keep.lastGrowthAt = Math.max(keep.lastGrowthAt || 0, drop.lastGrowthAt || 0);
            keep.level = Math.max(keep.level, drop.level);
            keep.notifiedLevel = Math.max(keep.notifiedLevel, drop.notifiedLevel);
            this.events.delete(dropId);
        }

        snapshot(event, stats) {
            const members = [...event.stations].map(id => this.stations.get(id)).filter(Boolean);
            let top = null;
            members.forEach(station => { const s = stats.get(station.id); if (s && (!top || s.current > top.value)) top = { station, value: s.current }; });
            const lat = members.reduce((sum, st) => sum + st.lat, 0) / (members.length || 1);
            const lng = members.reduce((sum, st) => sum + st.lng, 0) / (members.length || 1);
            const radiusKm = members.reduce((max, st) => Math.max(max, distanceKm(lat, lng, st.lat, st.lng)), 0);
            return {
                id: event.id, startedAt: event.startedAt, count: members.length, maxValue: event.maxValue, level: event.level,
                levelText: event.level >= 0 ? LEVELS[event.level].text : '', lat, lng, radiusKm,
                topLabel: top ? top.station.label : '', members: members.map(st => ({ id: st.id, lat: st.lat, lng: st.lng }))
            };
        }
    }

    const api = { ShakeDetector, SOURCES, LEVELS, levelOf, distanceKm, holdMs };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;

    // ---- 화면 연결: 알림 토스트와 지도 위 원 ----
    const STORAGE_KEY = 'ksh-shake-detect';
    const detectors = {};
    const circles = new Map();
    let enabled = true;
    try { enabled = localStorage.getItem(STORAGE_KEY) !== '0'; } catch (error) { /* 기본 켜짐 */ }

    const getMapInstance = () => (typeof map !== 'undefined' ? map : null);
    const escape = value => String(value).replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));

    function toast(source, event, upgraded) {
        const container = document.getElementById('toast-container');
        if (!container) return;
        const node = document.createElement('div');
        node.className = 'toast';
        node.style.borderLeftColor = '#ffb703';
        node.innerHTML = `<div style="font-weight:bold;margin-bottom:5px;color:#ffb703;">〰 ${upgraded ? '흔들림 강해짐' : '약한 흔들림 감지'} · ${escape(event.levelText)}</div>`
            + `<div style="color:#ddd;font-size:0.9rem;margin-bottom:3px;">${escape(SOURCES[source].label)} 관측점 ${event.count}곳${event.topLabel ? ' · ' + escape(event.topLabel) + ' 부근' : ''}</div>`
            + `<div style="font-size:0.78rem;color:#aaa;">최대 실시간 값 ${event.maxValue.toFixed(1)} · 지진 발표 전의 자동 감지로 오탐일 수 있습니다.</div>`;
        container.appendChild(node);
        setTimeout(() => node.remove(), 9000);
    }

    function drawCircle(source, event) {
        const instance = getMapInstance();
        if (!instance || !window.L) return;
        const key = `${source}:${event.id}`;
        const radius = Math.max(15, event.radiusKm + 12) * 1000;
        let circle = circles.get(key);
        if (!circle) {
            circle = L.circle([event.lat, event.lng], { radius, color: '#ffb703', weight: 2, dashArray: '6 5', fillColor: '#ffb703', fillOpacity: 0.08, interactive: false }).addTo(instance);
            circles.set(key, circle);
        } else { circle.setLatLng([event.lat, event.lng]); circle.setRadius(radius); }
    }
    function dropCircle(source, event) {
        const key = `${source}:${event.id}`;
        const circle = circles.get(key);
        if (circle && getMapInstance()) getMapInstance().removeLayer(circle);
        circles.delete(key);
    }

    // 감지 지역으로 한 번 이동하고, 감지 영역이 퍼지는 만큼 줌아웃한다(EEW 중이거나 사용자가 지도를 만지면 하지 않는다).
    let follow = null; // { key, interrupted }
    function followDetection(source, event, started) {
        const instance = getMapInstance();
        if (!instance || !window.L || !window.KSH_FOLLOW || document.body.classList.contains('eew-active')) return;
        const key = `${source}:${event.id}`;
        const points = (event.members || []).map(member => [member.lat, member.lng]);
        if (!points.length) return;
        const bounds = L.latLngBounds(points).pad(0.6);
        if (started && (!follow || follow.key !== key)) {
            follow = { key, interrupted: false, last: Date.now() };
            window.KSH_FOLLOW.focus(bounds, 7);
        } else if (follow && follow.key === key && !follow.interrupted && Date.now() - follow.last >= 1500) {
            follow.last = Date.now();
            window.KSH_FOLLOW.zoomOutToFit(bounds, bounds.getCenter());
        }
    }
    if (window.KSH_FOLLOW) window.KSH_FOLLOW.onInterrupt(() => { if (follow) follow.interrupted = true; });

    function detectorFor(source) {
        if (!detectors[source]) {
            detectors[source] = new ShakeDetector(SOURCES[source], ({ type, event }) => {
                if (type === 'start' || type === 'upgrade') { toast(source, event, type === 'upgrade'); drawCircle(source, event); followDetection(source, event, type === 'start'); }
                else if (type === 'update') { drawCircle(source, event); followDetection(source, event, false); }
                else if (type === 'end') {
                    dropCircle(source, event);
                    if (follow && follow.key === `${source}:${event.id}`) {
                        const released = !follow.interrupted;
                        follow = null;
                        // 감지 따라가기가 끝나면 가장 최근 지진 위치로 돌아간다(자동 줌이 켜져 있을 때만).
                        if (released && window.KSH_AUTOZOOM && !document.body.classList.contains('eew-active')) window.KSH_AUTOZOOM.returnToLatest();
                    }
                }
            });
        }
        return detectors[source];
    }

    // 각 지진계 코드가 부른다: source는 'kmoni' | 'trem' | 'korea'.
    api.feed = function feed(source, readings, now = Date.now()) {
        if (!enabled || !SOURCES[source] || !Array.isArray(readings) || !readings.length) return;
        try { detectorFor(source).feed(readings, now); } catch (error) { console.warn('흔들림 감지 오류:', error); }
    };
    api.isEnabled = () => enabled;
    // 현재 감지 이벤트 묶음 목록(지진계 종류별 감지기를 합친다).
    api.groups = () => {
        const out = [];
        if (enabled) Object.keys(detectors).forEach(source => detectors[source].groups().forEach(group => out.push({ ...group, source, key: `${source}:${group.id}` })));
        return out.sort((a, b) => a.startedAt - b.startedAt);
    };
    // 모든 지진계 감지기의 참여 관측점 id 합집합(지진 목록 대신 보이는 관측점 판이 진도 0 관측점까지 보여 주는 데 쓴다).
    api.memberKeys = () => {
        const ids = new Set();
        if (enabled) Object.keys(detectors).forEach(key => detectors[key].memberIds().forEach(id => ids.add(id)));
        return ids;
    };
    api.setEnabled = on => {
        enabled = Boolean(on);
        try { localStorage.setItem(STORAGE_KEY, enabled ? '1' : '0'); } catch (error) { /* 저장 불가 */ }
        if (!enabled) { circles.forEach(circle => { if (getMapInstance()) getMapInstance().removeLayer(circle); }); circles.clear(); Object.keys(detectors).forEach(key => delete detectors[key]); }
    };
    window.KSH_SHAKE = api;

    function init() {
        const checkbox = document.getElementById('shake-detect-toggle');
        if (!checkbox) return;
        checkbox.checked = enabled;
        checkbox.addEventListener('change', () => api.setEnabled(checkbox.checked));
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
