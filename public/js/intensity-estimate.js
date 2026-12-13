// 지진 목록의 "규모 옆 최대진도"를 정한다.
//  - 일본(JMA): 기관이 발표한 최대진도를 그대로 쓴다.
//  - 한국(KMA): 기상청 표에 진도(Ⅰ~Ⅸ)가 있으면 그 값, 없으면 규모·깊이로 추정한다.
//  - 대만: 진도를 발표하는 출처가 목록에 없으므로 규모·깊이로 추정한다(CWA 0~7 눈금, 5약/5강/6약/6강 포함).
//
// 추정 방법(진앙 바로 위, 가장 센 곳을 가정한 근사치이며 실제 발표값과 다를 수 있다)
//  1) 최대지반속도(PGV): Si & Midorikawa(1999/2000) 거리감쇠식(기반암, 지진 유형 보정 없음)
//       log PGV = 0.58·Mw + 0.0038·D − log(X + 0.0028·10^(0.5·Mw)) − 0.002·X − 1.29   [cm/s]
//     X는 진원 바로 위 지표에서 단층면까지의 거리(깊이에서 단층 폭의 일부를 뺀 값, 최소 3km)로 두고,
//     표층 지반 증폭을 1.4배로 가정한다.
//     원 식은 Mw 5.8~8.2 자료로 만들어져 작은 지진에서는 정확도가 더 떨어진다.
//  2) 한국: Worden 외(2012)의 PGV→MMI 식
//       MMI = 3.78 + 1.47·log PGV            (log PGV ≤ 0.53)
//       MMI = 2.89 + 3.16·log PGV            (log PGV > 0.53)
//  3) 대만: 중앙기상서(CWA) 진도 분급표의 PGV 구간(cm/s)
//       0.2 / 0.7 / 1.9 / 5.7 / 15 / 30 / 50 / 80 / 140 이 각각 1, 2, 3, 4, 5약, 5강, 6약, 6강, 7의 하한
(() => {
    'use strict';

    const SITE_AMPLIFICATION = 1.4;
    const DEFAULT_DEPTH_KM = 10;
    const MIN_DISTANCE_KM = 3;

    const CWA_PGV_THRESHOLDS = [0.2, 0.7, 1.9, 5.7, 15, 30, 50, 80, 140];
    const CWA_KEYS = ['0', '1', '2', '3', '4', '5-', '5+', '6-', '6+', '7'];
    const CWA_TEXT = { '0': '0', '1': '1', '2': '2', '3': '3', '4': '4', '5-': '5약', '5+': '5강', '6-': '6약', '6+': '6강', '7': '7' };

    const MMI_NUMERALS = ['Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅴ', 'Ⅵ', 'Ⅶ', 'Ⅷ', 'Ⅸ'];
    const MMI_COLORS = ['#e6edf3', '#bfccff', '#a0e6ff', '#7aff93', '#ffff00', '#ffc800', '#ff9100', '#ff3b30', '#c80000'];
    const MMI_TEXT_COLORS = ['#0b1220', '#0b1220', '#0b1220', '#0b1220', '#0b1220', '#0b1220', '#0b1220', '#ffffff', '#ffffff'];

    // 지역 판정용 사각형(남위·북위, 서경·동경). 일본은 JMA 발표값이 있으므로 따로 판정하지 않는다.
    const KOREA_BOX = { south: 33.0, north: 38.7, west: 124.5, east: 130.5 };
    const TAIWAN_BOX = { south: 21.5, north: 26.0, west: 119.0, east: 123.5 };

    const jma = typeof module !== 'undefined' && module.exports
        ? require('./jma-intensity.js')
        : (typeof window !== 'undefined' ? window.KSH_JMA_INTENSITY : null);

    const inBox = (box, lat, lng) => lat >= box.south && lat <= box.north && lng >= box.west && lng <= box.east;

    function regionOf(lat, lng) {
        const latitude = Number(lat);
        const longitude = Number(lng);
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
        if (inBox(TAIWAN_BOX, latitude, longitude)) return 'taiwan';
        if (inBox(KOREA_BOX, latitude, longitude)) return 'korea';
        return null;
    }

    // 진앙 바로 위 지표의 최대지반속도(cm/s)
    function estimatePgv(magnitude, depthKm) {
        if (magnitude === null || magnitude === undefined || magnitude === '') return null;
        const mw = Number(magnitude);
        if (!Number.isFinite(mw)) return null;
        const depth = Number.isFinite(Number(depthKm)) ? Math.max(0, Number(depthKm)) : DEFAULT_DEPTH_KM;
        // 큰 지진은 단층이 진원보다 얕은 곳까지 뻗으므로 단층 폭(Wells & Coppersmith 1994, log W = -1.01 + 0.32·M)의
        // 윗부분만큼 지표에 가까워진다고 보고, 평균 경사를 45°로 가정해 폭의 0.35배를 깊이에서 뺀다.
        const faultWidth = Math.pow(10, -1.01 + 0.32 * mw);
        const distance = Math.max(MIN_DISTANCE_KM, depth - 0.35 * faultWidth);
        const logPgv = 0.58 * mw + 0.0038 * depth
            - Math.log10(distance + 0.0028 * Math.pow(10, 0.5 * mw))
            - 0.002 * distance - 1.29;
        return Math.pow(10, logPgv) * SITE_AMPLIFICATION;
    }

    function pgvToMmi(pgv) {
        if (!(pgv > 0)) return 1;
        const logPgv = Math.log10(pgv);
        const mmi = logPgv <= 0.53 ? 3.78 + 1.47 * logPgv : 2.89 + 3.16 * logPgv;
        return Math.min(12, Math.max(1, mmi));
    }

    function pgvToCwaKey(pgv) {
        let index = 0;
        while (index < CWA_PGV_THRESHOLDS.length && pgv >= CWA_PGV_THRESHOLDS[index]) index += 1;
        return CWA_KEYS[index];
    }

    const levelByKey = key => ((jma && jma.LEVELS) || []).find(level => level.key === key) || null;

    function taiwanIntensity(key, estimated) {
        const level = levelByKey(key);
        return {
            system: 'cwa', country: '🇹🇼', agency: 'CWA', estimated,
            text: CWA_TEXT[key], rank: level ? level.rank : 0,
            color: level ? level.color : '#cbd5df', textColor: level ? level.text : '#0b1220'
        };
    }

    function koreaIntensity(mmiLevel, estimated) {
        const index = Math.max(1, Math.min(MMI_NUMERALS.length, Math.round(mmiLevel))) - 1;
        return {
            system: 'kma', country: '🇰🇷', agency: 'KMA', estimated,
            text: MMI_NUMERALS[index], rank: index + 1,
            color: MMI_COLORS[index], textColor: MMI_TEXT_COLORS[index]
        };
    }

    function japanIntensity(scale) {
        const level = jma ? jma.levelFromScale(scale) : null;
        if (!level) return null;
        return {
            system: 'jma', country: '🇯🇵', agency: 'JMA', estimated: false,
            text: level.korean, rank: level.rank, color: level.color, textColor: level.text
        };
    }

    function chinaIntensity(raw) {
        const cencText = parseCencIntensity(raw);
        if (cencText) return cencText;
        const level = Number(raw);
        if (!Number.isFinite(level) || level < 1) return null;
        const rank = Math.max(1, Math.min(12, Math.round(level)));
        return {
            system: 'cenc', country: '🇨🇳', agency: 'CENC', estimated: false,
            text: String(rank), rank, color: rank >= 8 ? '#c80000' : rank >= 6 ? '#ff9100' : '#ffff00',
            textColor: rank >= 8 ? '#ffffff' : '#0b1220'
        };
    }

    function cwaIntensity(raw) {
        if (raw === null || raw === undefined || raw === '') return null;
        const text = String(raw).trim();
        const key = text === '5-' || text === '5弱' ? '5-' :
            text === '5+' || text === '5強' ? '5+' :
            text === '6-' || text === '6弱' ? '6-' :
            text === '6+' || text === '6強' ? '6+' :
            (/^[0-9]$/.test(text) && CWA_KEYS[Number(text)] ? CWA_KEYS[Number(text)] : null);
        if (!key) return null;
        const level = levelByKey(key);
        if (!level) return taiwanIntensity(key, false);
        return {
            system: 'cwa', country: '🇹🇼', agency: 'CWA', estimated: false,
            text: CWA_TEXT[key], rank: level.rank, color: level.color, textColor: level.text
        };
    }

    function parseCencIntensity(raw) {
        if (raw === null || raw === undefined || raw === '') return null;
        const text = String(raw).trim();
        const normalized = text.toUpperCase().replace(/\s/g, '');
        let key = null;
        if (/^(?:Ⅵ|VI|6)[+]$/.test(normalized) || text.includes('6強') || text.includes('6强')) key = '6+';
        else if (/^(?:Ⅵ|VI|6)[-]$/.test(normalized) || text.includes('6弱') || text.includes('6약')) key = '6-';
        else if (/^(?:[1-9]|1[0-2])$/.test(normalized)) key = normalized;
        if (!key) return null;
        const rank = key === '6+' ? 11 : key === '6-' ? 10 : Number(key);
        if (!Number.isFinite(rank)) return null;
        const label = key === '6+' ? '6+' : key === '6-' ? '6-' : String(rank);
        return {
            system: 'cenc', country: '🇨🇳', agency: 'CENC', estimated: false,
            text: label, rank, color: rank >= 10 ? '#ff9100' : rank >= 8 ? '#ffc800' : rank >= 6 ? '#ffff00' : '#7aff93',
            textColor: rank >= 10 ? '#0b1220' : '#0b1220'
        };
    }

    function regionalLevels(report) {
        if (!report) return [];
        const values = Array.isArray(report.regionalIntensity)
            ? report.regionalIntensity
            : (Array.isArray(report.points) ? report.points : []);
        const source = report.source || '';
        return values.map(value => {
            const name = value.name || value.addr || value.area || value.region || value.pref || value.location || '';
            let level = null;
            if (source === 'CWA') {
                level = cwaIntensity(value.intensity ?? value.int ?? value.scale ?? value.value);
            } else if (source === 'CENC') {
                level = parseCencIntensity(value.intensity ?? value.int ?? value.scale ?? value.value);
            } else if (source === 'KMA') {
                const raw = value.intensity ?? value.int ?? value.scale ?? value.value;
                const rawText = String(raw).trim();
                const latinToRoman = { I: 'Ⅰ', II: 'Ⅱ', III: 'Ⅲ', IV: 'Ⅳ', V: 'Ⅴ', VI: 'Ⅵ', VII: 'Ⅶ', VIII: 'Ⅷ', IX: 'Ⅸ' };
                const romanText = latinToRoman[rawText.toUpperCase()] || rawText;
                const roman = MMI_NUMERALS.indexOf(romanText);
                const numeric = Number(raw);
                level = roman >= 0 ? koreaIntensity(roman + 1, false) : (Number.isFinite(numeric) && numeric >= 1 && numeric <= 9 ? koreaIntensity(numeric, false) : null);
            } else if (jma) {
                level = jma.parseLevel ? jma.parseLevel(value) : jma.levelFromScale(value.scale ?? value.maxScale);
            }
            if (!level && value.intensity !== undefined) level = jma ? jma.levelFromText(String(value.intensity)) : null;
            return name && level ? { name: String(name), level } : null;
        }).filter(Boolean);
    }

    function getRegionalIntensity(eq) {
        const reports = Array.isArray(eq?.reports) && eq.reports.length ? eq.reports : [eq];
        const regions = [];
        reports.forEach(report => regionalLevels(report).forEach(region => regions.push(region)));
        return regions;
    }

    // 지진 한 건(병합된 항목)의 규모 옆에 보여줄 최대진도. 표시할 수 없으면 null.
    function getHeadlineIntensity(eq) {
        if (!eq) return null;
        const reports = Array.isArray(eq.reports) && eq.reports.length ? eq.reports : [eq];
        const sourceOf = report => report.source || eq.source;

        const jmaReport = reports.find(report => sourceOf(report) === 'JMA');
        if (jmaReport) {
            const scale = Number(jmaReport.rawIntensity);
            if (Number.isFinite(scale) && scale >= 10) return japanIntensity(scale);
            const regional = regionalLevels(jmaReport).sort((left, right) => right.level.rank - left.level.rank);
            if (regional.length) {
                const level = regional[0].level;
                return { system: 'jma', country: '🇯🇵', agency: 'JMA', estimated: false,
                    text: level.korean, rank: level.rank, color: level.color, textColor: level.text };
            }
            return null;
        }

        const cwaReport = reports.find(report => sourceOf(report) === 'CWA');
        if (cwaReport) {
            const raw = cwaReport.rawIntensity;
            const scale = raw === null || raw === undefined || raw === '' ? NaN : Math.round(Number(raw));
            // 발표값이 있으면(0 포함) 추정값으로 덮어쓰지 않는다. 0은 표시할 진도가 없다는 뜻이다.
            if (Number.isFinite(scale)) {
                return scale >= 1 && scale < CWA_KEYS.length ? taiwanIntensity(CWA_KEYS[scale], false) : null;
            }
            const regional = regionalLevels(cwaReport).sort((left, right) => right.level.rank - left.level.rank);
            if (regional.length) return regional[0].level;
        }

        const kmaReport = reports.find(report => sourceOf(report) === 'KMA');
        if (kmaReport) {
            const official = Number(kmaReport.rawIntensity);
            if (Number.isFinite(official) && official >= 1) return koreaIntensity(official, false);
        }

        const cencReport = reports.find(report => sourceOf(report) === 'CENC');
        if (cencReport) {
            const regional = regionalLevels(cencReport).sort((left, right) => right.level.rank - left.level.rank);
            const official = chinaIntensity(cencReport.rawIntensity);
            if (official) return official;
            if (regional.length) {
                const level = regional[0].level;
                return chinaIntensity(level.rank);
            }
        }

        const region = kmaReport ? 'korea' : regionOf(eq.lat, eq.lng);
        if (!region) return null;
        const pgv = estimatePgv(eq.mag, eq.depth === '-' ? DEFAULT_DEPTH_KM : eq.depth);
        if (pgv === null) return null;
        return region === 'taiwan'
            ? taiwanIntensity(pgvToCwaKey(pgv), true)
            : koreaIntensity(pgvToMmi(pgv), true);
    }

    const api = {
        regionOf, estimatePgv, pgvToMmi, pgvToCwaKey, getHeadlineIntensity, getRegionalIntensity,
        SITE_AMPLIFICATION, KOREA_BOX, TAIWAN_BOX
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window !== 'undefined') window.KSH_INTENSITY_ESTIMATE = api;
})();
