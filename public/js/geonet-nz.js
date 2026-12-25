// 뉴질랜드 GeoNet 강진계(수직 성분)를 지도에 표시한다. Cloudflare Worker가 파형(miniSEED)을 1초 단위 시간 창으로 중계하고,
// 해독과 진도 근사는 브라우저가 한다. 설정창에서 켠 동안, 그리고 탭이 보이는 동안만 요청한다(접속자가 없으면 Worker도 일하지 않는다).
// 값은 수직 성분 가속도만으로 낸 근사 진도이며 공식 진도가 아니다.
(() => {
    'use strict';

    const STORAGE_KEY = 'ksh-geonet-nz';
    const DEFAULT_BASE = 'https://ksh-quake-api.jaikon-kimi.workers.dev';
    const POLL_MS = 1_000;
    const RENDER_MS = 1_000;
    const STALE_MS = 30_000;
    const WINDOW_SEC = 10;

    // 순수 함수(테스트 대상): FDSN station 서비스(level=channel, format=text)에서 관측점별 수직 가속도 채널을 뽑는다.
    // 열: Network|Station|Location|Channel|Latitude|Longitude|Elevation|Depth|Azimuth|Dip|SensorDescription|Scale|ScaleFreq|ScaleUnits|SampleRate|StartTime|EndTime
    function parseStationText(text, now = Date.now()) {
        const out = new Map();
        String(text || '').split(/\r?\n/).forEach(line => {
            if (!line || line.startsWith('#')) return;
            const c = line.split('|').map(part => part.trim());
            if (c.length < 15 || c[3] !== 'HNZ') return;
            const lat = Number(c[4]); const lng = Number(c[5]); const scale = Number(c[11]);
            if (!Number.isFinite(lat) || !Number.isFinite(lng) || !(scale > 0)) return;
            if (!/^M\/S(\*\*2|2)$/i.test(c[13])) return;
            if (c[16] && Number.isFinite(Date.parse(c[16])) && Date.parse(c[16]) < now) return;
            out.set(`${c[0]}.${c[1]}.${c[2]}`, { id: c[1], lat, lng, scale });
        });
        return out;
    }

    function signed(value, bits) { const shift = 32 - bits; return (value << shift) >> shift; }

    function decodeSteim(view, start, length, version, little, numSamples) {
        const diffs = [];
        let x0 = 0;
        const frames = Math.floor(length / 64);
        for (let frame = 0; frame < frames; frame += 1) {
            const base = start + frame * 64;
            const nibbles = view.getUint32(base, little);
            for (let w = 1; w < 16; w += 1) {
                const word = view.getUint32(base + w * 4, little);
                if (frame === 0 && w === 1) { x0 = view.getInt32(base + w * 4, little); continue; }
                if (frame === 0 && w === 2) continue; // 역방향 적분 상수(Xn)
                const code = (nibbles >>> (30 - 2 * w)) & 3;
                if (code === 0) continue;
                if (version === 1) {
                    if (code === 1) for (let k = 3; k >= 0; k -= 1) diffs.push(signed((word >>> (k * 8)) & 0xff, 8));
                    else if (code === 2) for (let k = 1; k >= 0; k -= 1) diffs.push(signed((word >>> (k * 16)) & 0xffff, 16));
                    else diffs.push(word | 0);
                } else if (code === 1) {
                    for (let k = 3; k >= 0; k -= 1) diffs.push(signed((word >>> (k * 8)) & 0xff, 8));
                } else {
                    const dnib = word >>> 30;
                    const body = word & 0x3fffffff;
                    let bits; let count;
                    if (code === 2) { if (dnib === 1) { bits = 30; count = 1; } else if (dnib === 2) { bits = 15; count = 2; } else if (dnib === 3) { bits = 10; count = 3; } else continue; }
                    else if (dnib === 0) { bits = 6; count = 5; } else if (dnib === 1) { bits = 5; count = 6; } else if (dnib === 2) { bits = 4; count = 7; } else continue;
                    for (let k = count - 1; k >= 0; k -= 1) diffs.push(signed((body >>> (k * bits)) & ((1 << bits) - 1), bits));
                }
            }
        }
        const out = new Int32Array(Math.min(numSamples, diffs.length));
        if (out.length) {
            out[0] = x0;
            for (let i = 1; i < out.length; i += 1) out[i] = (out[i - 1] + diffs[i]) | 0;
        }
        return out;
    }

    function sampleRate(factor, multiplier) {
        if (factor === 0) return 0;
        if (factor > 0 && multiplier > 0) return factor * multiplier;
        if (factor > 0 && multiplier < 0) return -factor / multiplier;
        if (factor < 0 && multiplier > 0) return -multiplier / factor;
        return 1 / (factor * multiplier);
    }

    function latin1(bytes, from, to) {
        let text = '';
        for (let i = from; i < to; i += 1) text += String.fromCharCode(bytes[i]);
        return text.replace(/[\s\0]+$/g, '').trim();
    }

    // 순수 함수(테스트 대상): miniSEED 2 레코드 하나를 해독한다. 모르는 형식이면 null.
    function parseRecord(bytes, offset) {
        if (bytes.length - offset < 48) return null;
        const view = new DataView(bytes.buffer, bytes.byteOffset + offset, bytes.length - offset);
        let little = false;
        const yearBig = view.getUint16(20, false);
        if (yearBig < 1900 || yearBig > 2100) {
            if (view.getUint16(20, true) < 1900 || view.getUint16(20, true) > 2100) return null;
            little = true;
        }
        const year = view.getUint16(20, little);
        const doy = view.getUint16(22, little);
        const startMs = Date.UTC(year, 0, 1)
            + ((doy - 1) * 86400 + view.getUint8(24) * 3600 + view.getUint8(25) * 60 + view.getUint8(26)) * 1000
            + view.getUint16(28, little) / 10;
        const numSamples = view.getUint16(30, little);
        const rate = sampleRate(view.getInt16(32, little), view.getInt16(34, little));
        const numBlockettes = view.getUint8(39);
        const dataOffset = view.getUint16(44, little);
        let blockette = view.getUint16(46, little);
        let encoding = null; let wordLittle = little; let recordLength = 512;
        for (let i = 0; i < numBlockettes && blockette > 0 && blockette + 8 <= view.byteLength; i += 1) {
            const type = view.getUint16(blockette, little);
            const next = view.getUint16(blockette + 2, little);
            if (type === 1000) {
                encoding = view.getUint8(blockette + 4);
                wordLittle = view.getUint8(blockette + 5) === 0;
                recordLength = 2 ** view.getUint8(blockette + 6);
            }
            blockette = next;
        }
        const head = {
            network: latin1(bytes, offset + 18, offset + 20), station: latin1(bytes, offset + 8, offset + 13),
            location: latin1(bytes, offset + 13, offset + 15), channel: latin1(bytes, offset + 15, offset + 18),
            recordLength
        };
        if (encoding === null || !dataOffset || numSamples === 0 || rate <= 0) return { ...head, samples: null };
        const length = Math.min(recordLength, view.byteLength) - dataOffset;
        let samples = null;
        if (encoding === 10 || encoding === 11) samples = decodeSteim(view, dataOffset, length, encoding === 10 ? 1 : 2, wordLittle, numSamples);
        else if (encoding === 3) { samples = new Int32Array(numSamples); for (let i = 0; i < numSamples; i += 1) samples[i] = view.getInt32(dataOffset + i * 4, wordLittle); }
        else if (encoding === 1) { samples = new Int32Array(numSamples); for (let i = 0; i < numSamples; i += 1) samples[i] = view.getInt16(dataOffset + i * 2, wordLittle); }
        return { ...head, startMs, rate, samples };
    }

    // 순수 함수(테스트 대상): 이어 붙은 miniSEED 레코드들을 관측점 키(NET.STA.LOC)별 {t(ms), v} 배열로 모은다.
    function decodeMseed(buffer) {
        const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
        const bySeries = new Map();
        let offset = 0;
        while (offset + 48 <= bytes.length) {
            const record = parseRecord(bytes, offset);
            if (!record) break;
            offset += record.recordLength || 512;
            if (!record.samples || record.channel !== 'HNZ') continue;
            const key = `${record.network}.${record.station}.${record.location}`;
            let series = bySeries.get(key);
            if (!series) bySeries.set(key, series = { rate: record.rate, points: [] });
            const dt = 1000 / record.rate;
            for (let i = 0; i < record.samples.length; i += 1) series.points.push({ t: record.startMs + i * dt, v: record.samples[i] });
        }
        return bySeries;
    }

    // 순수 함수: 최근 windowSec초에서 직류(평균)를 뺀 최대 가속도(gal). 표본이 너무 적으면 null.
    function peakGal(points, scale, windowSec = WINDOW_SEC) {
        if (!points.length || !(scale > 0)) return null;
        let latest = -Infinity;
        points.forEach(p => { if (p.t > latest) latest = p.t; });
        const recent = points.filter(p => p.t > latest - windowSec * 1000);
        if (recent.length < 80 || latest - recent.reduce((min, p) => Math.min(min, p.t), Infinity) < 2000) return null;
        const mean = recent.reduce((sum, p) => sum + p.v, 0) / recent.length;
        const peak = recent.reduce((max, p) => Math.max(max, Math.abs(p.v - mean)), 0);
        return { gal: (peak / scale) * 100, latestMs: latest };
    }

    // 순수 함수: 가속도(gal) → 일본식 계기진도 근사. I ≈ 2·log10(a) + 0.94 (한 성분 가속도 근사, 3성분 필터를 쓰지 않음).
    function intensityFromGal(gal) {
        if (!(gal > 0)) return -3;
        return Math.max(-3, Math.min(7, 2 * Math.log10(gal) + 0.94));
    }

    // 대만 지진계(tw.js)와 같은 PGA(gal) 임계값 색상표. [하한 gal, 색]을 오름차순으로 두고 맞는 마지막 칸을 쓴다.
    const PGA_COLORS = [
        [0.001, '#0006D2'], [0.2, '#0064E1'], [0.35, '#00A4AD'], [0.5, '#00C096'], [0.66, '#99FE16'], [0.8, '#E9FF03'],
        [1.0, '#FCFF00'], [1.5, '#FFF000'], [2.5, '#FFE000'], [4.0, '#ffd900'], [8.0, '#ffa600'], [11.0, '#ff9900'],
        [25.0, '#ff7300'], [75.0, '#ff4800'], [80.0, '#FC3100'], [140.0, '#F60500'], [340.0, '#CD0000'], [600.0, '#B20000']
    ];
    function pgaColor(gal) {
        if (!(gal >= PGA_COLORS[0][0])) return 'transparent';
        let color = PGA_COLORS[0][1];
        PGA_COLORS.forEach(([from, value]) => { if (gal >= from) color = value; });
        return color;
    }

    // 대만 중앙기상서 가속도 계급(진도 1 이상만 숫자 배지).
    function pgaLabel(gal) {
        if (!Number.isFinite(gal) || gal < 0.8) return null;
        if (gal < 2.5) return '1';
        if (gal < 8) return '2';
        if (gal < 25) return '3';
        if (gal < 80) return '4';
        if (gal < 140) return '5-';
        if (gal < 250) return '5+';
        if (gal < 440) return '6-';
        if (gal < 800) return '6+';
        return '7';
    }

    const api = { pgaColor, pgaLabel, parseStationText, parseRecord, decodeMseed, peakGal, intensityFromGal };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_GEONET_NZ = api;

    const getMapInstance = () => (typeof map !== 'undefined' ? map : null);
    const readings = new Map();
    const markers = new Map();
    const buffers = new Map();
    const badgeLayer = L.layerGroup();
    const badges = createStationBadgeSet(badgeLayer, { interactive: true, onClick: key => showDetails(key) });
    let stations = new Map();
    let stationsLoaded = false;
    let layer = null;
    let wanted = false;
    let pollTimer = null;
    let renderTimer = null;
    let failures = 0;

    const base = () => (window.KSH_GEONET_BASE || window.KSH_API_BASE_URL || DEFAULT_BASE).replace(/\/$/, '');
    function readPreference() { try { return localStorage.getItem(STORAGE_KEY) === '1'; } catch (error) { return false; } }
    function savePreference(on) { try { localStorage.setItem(STORAGE_KEY, on ? '1' : '0'); } catch (error) { /* 저장 불가 */ } }

    (window.KSH_LIVE = window.KSH_LIVE || { providers: [] }).providers.push(() => {
        const now = Date.now();
        const out = [];
        readings.forEach((reading, key) => {
            if (now - reading.at > 30_000 || !pgaLabel(reading.gal)) return;
            out.push({ system: 'jma', value: reading.intensity, label: pgaLabel(reading.gal), color: pgaColor(reading.gal), region: '뉴질랜드 GeoNet', name: reading.id || key });
        });
        return out;
    });

    async function loadStations() {
        if (stationsLoaded) return;
        stationsLoaded = true;
        try {
            const response = await fetch(`${base()}/api/geonet/stations`);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            stations = parseStationText(await response.text());
        } catch (error) {
            stationsLoaded = false;
            console.warn('GeoNet 관측점 목록 수신 실패:', error);
        }
    }

    async function pollOnce() {
        const response = await fetch(`${base()}/api/geonet/waveform`);
        if (response.status === 204) return;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const buffer = await response.arrayBuffer();
        const at = Date.now();
        decodeMseed(buffer).forEach((series, key) => {
            const station = stations.get(key);
            if (!station) return;
            // 시간 창이 겹쳐 오므로 이미 가진 시각 이후의 표본만 붙이고, 최근 WINDOW_SEC초만 남긴다.
            const buffer = buffers.get(key) || { points: [], lastT: -Infinity };
            series.points.sort((a, b) => a.t - b.t).forEach(point => { if (point.t > buffer.lastT) { buffer.points.push(point); buffer.lastT = point.t; } });
            const cutoff = buffer.lastT - WINDOW_SEC * 1000;
            while (buffer.points.length && buffer.points[0].t < cutoff) buffer.points.shift();
            buffers.set(key, buffer);
            const peak = peakGal(buffer.points, station.scale);
            if (!peak) return;
            readings.set(key, { id: station.id, lat: station.lat, lng: station.lng, gal: peak.gal, intensity: intensityFromGal(peak.gal), at });
        });
    }

    function schedulePoll(delay) {
        clearTimeout(pollTimer);
        if (!wanted) return;
        pollTimer = setTimeout(async () => {
            // 탭이 숨겨진 동안은 요청하지 않는다. 다시 보이면 visibilitychange에서 이어 간다.
            if (document.hidden) return;
            try {
                await loadStations();
                if (stations.size) await pollOnce();
                failures = stations.size ? 0 : failures + 1;
            } catch (error) {
                failures += 1;
                console.warn('GeoNet 파형 수신 실패:', error);
            }
            schedulePoll(failures ? Math.min(60_000, POLL_MS * 2 ** Math.min(failures, 4)) : POLL_MS);
        }, delay);
    }

    // 일본·한국·대만 지진계와 같은 줌별 점 크기(zoom×0.8−1.5, 최소 1).
    const dotRadius = () => { const instance = getMapInstance(); return Math.max(1.0, ((instance ? instance.getZoom() : 5) * 0.8) - 1.5); };
    function resizeDots() { const radius = dotRadius(); markers.forEach(set => set.forEach(marker => marker.setRadius(radius))); }

    // 일본·한국 지진계와 같은 모양: 줌에 맞춘 점 + 진도 1 이상이면 숫자 배지, 눌러서 관측소 상세.
    function render() {
        const instance = getMapInstance();
        if (!instance || !window.L) return;
        if (!layer) { layer = L.layerGroup().addTo(instance); badgeLayer.addTo(layer); }
        const now = Date.now();
        readings.forEach((reading, key) => {
            if (now - reading.at > STALE_MS) {
                (markers.get(key) || []).forEach(marker => layer.removeLayer(marker));
                markers.delete(key); readings.delete(key); badges.remove(key);
                return;
            }
            const color = pgaColor(reading.gal);
            const set = markers.get(key);
            if (!set) {
                markers.set(key, [-360, 0, 360].map(offset => {
                    const marker = L.circleMarker([reading.lat, reading.lng + offset], { radius: dotRadius(), fillColor: color, color: 'transparent', weight: 0, fillOpacity: 1, interactive: true });
                    marker.on('click', () => showDetails(key));
                    layer.addLayer(marker);
                    return marker;
                }));
            } else if (set.color !== color) {
                set.forEach(marker => marker.setStyle({ fillColor: color }));
            }
            markers.get(key).color = color;
            badges.set(key, reading.lat, reading.lng, pgaLabel(reading.gal));
        });
    }

    function showDetails(key) {
        const reading = readings.get(key);
        if (!reading || typeof openDetailPanel !== 'function') return;
        const escape = typeof escapeHtml === 'function' ? escapeHtml : String;
        openDetailPanel('지진계 관측소', `
            <div class="detail-place">🇳🇿 뉴질랜드 지진계 · ${escape(reading.id)}</div>
            <div class="detail-primary"><span>PGA ${reading.gal.toFixed(2)} gal${pgaLabel(reading.gal) ? ` · 진도 ${pgaLabel(reading.gal)}` : ''}</span><span>갱신 ${new Date(reading.at).toLocaleTimeString('ko-KR', { hour12: false })}</span></div>
            <dl class="detail-grid">
                <div><dt>근사 계측진도(수직 성분)</dt><dd>${reading.intensity.toFixed(1)}</dd></div>
                <div><dt>출처</dt><dd>GeoNet(GNS Science), CC BY 4.0 · 약 20~30초 지연 · 공식 진도 아님</dd></div>
            </dl>`);
    }

    function start() {
        wanted = true;
        failures = 0;
        schedulePoll(300);
        if (!renderTimer) renderTimer = setInterval(render, RENDER_MS);
    }

    function stop() {
        wanted = false;
        clearTimeout(pollTimer); pollTimer = null;
        clearInterval(renderTimer); renderTimer = null;
        const instance = getMapInstance();
        if (layer && instance) instance.removeLayer(layer);
        layer = null;
        markers.clear(); readings.clear(); buffers.clear(); badges.clear();
    }

    function init() {
        const checkbox = document.getElementById('geonet-nz-toggle');
        if (!checkbox) return;
        checkbox.checked = readPreference();
        checkbox.addEventListener('change', () => {
            savePreference(checkbox.checked);
            if (checkbox.checked) start(); else stop();
        });
        document.addEventListener('visibilitychange', () => { if (wanted && !document.hidden) schedulePoll(300); });
        const instance = getMapInstance();
        if (instance) instance.on('zoomend', resizeDots);
        if (checkbox.checked) setTimeout(start, 1200);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
