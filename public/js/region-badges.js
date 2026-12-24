// 진도를 칠한 지역의 한가운데에 진도 숫자 배지를 올린다(한국·일본·대만 공통).
(() => {
    'use strict';

    const MIN_ZOOM = 6; // 이보다 멀리서 보면 겹치므로 배지를 숨긴다.

    const ringArea = ring => {
        let sum = 0;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) sum += (ring[j][0] * ring[i][1]) - (ring[i][0] * ring[j][1]);
        return sum / 2;
    };
    const inRing = (point, ring) => {
        let inside = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [xi, yi] = ring[i];
            const [xj, yj] = ring[j];
            if ((yi > point[1]) !== (yj > point[1]) && point[0] < ((xj - xi) * (point[1] - yi)) / (yj - yi) + xi) inside = !inside;
        }
        return inside;
    };

    // 순수 함수(테스트 대상): 지역(Polygon/MultiPolygon)의 가장 큰 덩어리의 무게중심을 [위도, 경도]로 돌려준다.
    // 오목해서 무게중심이 지역 밖이면 그 덩어리의 꼭짓점 평균 쪽으로 물러난다. 계산할 수 없으면 null.
    function featureCenter(geometry) {
        if (!geometry || !Array.isArray(geometry.coordinates)) return null;
        const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
        let best = null;
        polygons.forEach(polygon => {
            const ring = polygon && polygon[0];
            if (!Array.isArray(ring) || ring.length < 4) return;
            const area = Math.abs(ringArea(ring));
            if (!best || area > best.area) best = { ring, area };
        });
        if (!best) return null;
        const signed = ringArea(best.ring);
        let cx = 0;
        let cy = 0;
        if (Math.abs(signed) > 1e-12) {
            for (let i = 0, j = best.ring.length - 1; i < best.ring.length; j = i++) {
                const cross = (best.ring[j][0] * best.ring[i][1]) - (best.ring[i][0] * best.ring[j][1]);
                cx += (best.ring[j][0] + best.ring[i][0]) * cross;
                cy += (best.ring[j][1] + best.ring[i][1]) * cross;
            }
            cx /= 6 * signed;
            cy /= 6 * signed;
        } else {
            return null;
        }
        if (!inRing([cx, cy], best.ring)) {
            // 안쪽 점 찾기: 무게중심을 지나는 가로선과 테두리가 만나는 구간 중 가장 긴 구간의 가운데.
            const xs = [];
            for (let i = 0, j = best.ring.length - 1; i < best.ring.length; j = i++) {
                const [xi, yi] = best.ring[i];
                const [xj, yj] = best.ring[j];
                if ((yi > cy) !== (yj > cy)) xs.push(xi + ((cy - yi) * (xj - xi)) / (yj - yi));
            }
            xs.sort((a, b) => a - b);
            let span = null;
            for (let k = 0; k + 1 < xs.length; k += 2) if (!span || xs[k + 1] - xs[k] > span[1] - span[0]) span = [xs[k], xs[k + 1]];
            if (!span) return null;
            cx = (span[0] + span[1]) / 2;
        }
        return [cy, cx];
    }

    // 배경색에 맞춰 글자색을 고른다(밝은 색이면 검정, 어두운 색이면 흰색).
    function textColorFor(color) {
        const match = /^#([0-9a-f]{6})$/i.exec(String(color || ''));
        if (!match) return '#fff';
        const n = parseInt(match[1], 16);
        const luminance = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
        return luminance > 0.62 ? '#0b1220' : '#fff';
    }

    const api = { featureCenter, textColorFor, MIN_ZOOM };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window === 'undefined') return;
    window.KSH_REGION_BADGES = api;

    const escape = value => String(value).replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));
    const hooked = new WeakSet();

    function watchZoom(instance) {
        if (hooked.has(instance)) return;
        hooked.add(instance);
        const apply = () => instance.getContainer().classList.toggle('region-badges-hidden', instance.getZoom() < MIN_ZOOM);
        instance.on('zoomend', apply);
        apply();
    }

    // items: [{ geometry, label, color }] — 칠한 지역마다 배지를 group(L.layerGroup)에 더한다.
    api.add = function addBadges(group, items, instance) {
        if (!group || !window.L || !Array.isArray(items)) return 0;
        let count = 0;
        items.forEach(item => {
            const center = featureCenter(item && item.geometry);
            if (!center || item.label === undefined || item.label === null) return;
            const color = /^#[0-9a-f]{6}$/i.test(String(item.color || '')) ? item.color : '#4dabf7';
            const icon = L.divIcon({
                className: 'region-badge-wrap', iconSize: [0, 0],
                html: `<span class="region-badge" style="background:${color};color:${textColorFor(color)}">${escape(item.label)}</span>`
            });
            L.marker(center, { icon, interactive: false, keyboard: false, zIndexOffset: 500 }).addTo(group);
            count += 1;
        });
        if (count && instance) watchZoom(instance);
        return count;
    };
})();
