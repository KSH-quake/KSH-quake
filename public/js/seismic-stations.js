// 이탈리아와 세계의 지진 관측소 "위치"를 점으로 표시한다(실시간 흔들림 값은 아님).
// 설정창 체크박스로 켜고 끄며 선택은 기억한다. 관측소 목록은 켤 때 한 번만 받는다.
(() => {
    'use strict';

    const SETS = {
        italy: {
            key: 'ksh-stations-italy', checkbox: 'stations-italy-toggle', color: '#2ecc71', label: '이탈리아',
            // 국가망(IV)은 수백 곳이다. 목록이 너무 짧으면(minCount) 다음 주소로 넘어간다.
            minCount: 50,
            urls: [
                'https://webservices.ingv.it/fdsnws/station/1/query?network=IV&level=station&format=text',
                'https://service.earthscope.org/fdsnws/station/1/query?network=IV&level=station&format=text&nodata=404',
                'https://itaca.mi.ingv.it/fdsnws/station/1/query?network=IT,IV&level=station&format=text'
            ]
        },
        raspishake: {
            key: 'ksh-stations-raspishake', checkbox: 'stations-raspishake-toggle', color: '#ff7a59', label: 'Raspberry Shake', canvas: true,
            // 같이 배포하는 정적 파일(FDSN AM 네트워크의 운영 중 관측소). 시민 관측소라 위치는 대략적이다.
            minCount: 100,
            urls: ['public/data/raspishake-stations.txt?v=' + (typeof window !== 'undefined' && window.KSH_VERSION || '')]
        },
        world: {
            key: 'ksh-stations-world', checkbox: 'stations-world-toggle', color: '#4dabf7', label: '세계(GEOFON·GSN)',
            urls: [
                'https://service.earthscope.org/fdsnws/station/1/query?network=GE,IU,II&level=station&format=text&nodata=404'
            ]
        }
    };

    // 순수 함수(테스트 대상): FDSN station 서비스의 text 출력("|" 구분)을 관측소 목록으로 바꾼다.
    // 열: Network | Station | Latitude | Longitude | Elevation | SiteName | StartTime | EndTime
    function parseStationText(text) {
        const seen = new Set();
        const stations = [];
        String(text || '').split(/\r?\n/).forEach(line => {
            if (!line || line.startsWith('#')) return;
            const cols = line.split('|').map(part => part.trim());
            if (cols.length < 4) return;
            const lat = Number(cols[2]);
            const lng = Number(cols[3]);
            if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return;
            // 종료 시각이 과거인 관측소는 운영이 끝난 것으로 보고 뺀다.
            const end = cols[7];
            if (end && Number.isFinite(Date.parse(end)) && Date.parse(end) < Date.now()) return;
            const id = `${cols[0]}.${cols[1]}`;
            if (seen.has(id)) return;
            seen.add(id);
            stations.push({ id, lat, lng, name: cols[5] || '' });
        });
        return stations;
    }

    const api = { parseStationText };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_SEISMIC_STATIONS = api;

    const getMapInstance = () => (typeof map !== 'undefined' ? map : null);
    const state = {};
    const escape = value => String(value).replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));

    function readPreference(key) { try { return localStorage.getItem(key) === '1'; } catch (error) { return false; } }
    function savePreference(key, on) { try { localStorage.setItem(key, on ? '1' : '0'); } catch (error) { /* 저장 불가 */ } }

    function load(name) {
        const entry = state[name] || (state[name] = { layer: null, promise: null, token: 0 });
        if (!entry.promise) {
            entry.promise = (async () => {
                let lastError = null;
                for (const url of SETS[name].urls) {
                    try {
                        const response = await fetch(url);
                        if (!response.ok) throw new Error(`HTTP ${response.status}`);
                        const stations = parseStationText(await response.text());
                        if (stations.length < (SETS[name].minCount || 1)) throw new Error(`관측소가 ${stations.length}곳뿐입니다.`);
                        return stations;
                    } catch (error) { lastError = error; }
                }
                throw lastError || new Error('관측소 목록 수신 실패');
            })();
            entry.promise.catch(() => { entry.promise = null; });
        }
        return entry;
    }

    function remove(name) {
        const entry = state[name];
        if (!entry) return;
        entry.token += 1;
        const instance = getMapInstance();
        if (entry.layer && instance) instance.removeLayer(entry.layer);
        entry.layer = null;
    }

    async function show(name, control) {
        const instance = getMapInstance();
        if (!instance || !window.L) return false;
        const entry = load(name);
        const mine = ++entry.token;
        let stations;
        try { stations = await entry.promise; } catch (error) {
            console.warn('관측소 목록 수신 실패:', error);
            if (control) control.title = '관측소 목록을 불러오지 못했습니다.';
            return false;
        }
        if (mine !== entry.token) return true;
        if (entry.layer) instance.removeLayer(entry.layer);
        const set = SETS[name];
        const markers = [];
        const renderer = set.canvas ? L.canvas({ padding: 0.5 }) : undefined;
        stations.forEach(station => {
            [-360, 0, 360].forEach(offset => {
                const marker = L.circleMarker([station.lat, station.lng + offset], {
                    radius: 3, color: '#0b0f14', weight: 0.8, fillColor: set.color, fillOpacity: 0.9, renderer
                });
                marker.bindTooltip(`${escape(station.id)}${station.name ? '<br>' + escape(station.name) : ''}`, { direction: 'top' });
                markers.push(marker);
            });
        });
        entry.layer = L.layerGroup(markers).addTo(instance);
        return true;
    }

    function init() {
        Object.keys(SETS).forEach(name => {
            const set = SETS[name];
            const checkbox = document.getElementById(set.checkbox);
            if (!checkbox) return;
            checkbox.checked = readPreference(set.key);
            checkbox.addEventListener('change', async () => {
                savePreference(set.key, checkbox.checked);
                if (!checkbox.checked) { remove(name); return; }
                if (!(await show(name, checkbox))) { checkbox.checked = false; savePreference(set.key, false); }
            });
            if (checkbox.checked) setTimeout(async () => { if (!(await show(name, checkbox))) checkbox.checked = false; }, 900);
        });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
