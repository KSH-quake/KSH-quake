const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const load = (files, extra = {}) => {
    const context = vm.createContext({ console, Date, Set, Number, Array, localStorage: { getItem: () => null, setItem() {} }, ...extra });
    files.forEach(file => vm.runInContext(fs.readFileSync(`${__dirname}/../public/js/${file}`, 'utf8'), context));
    return context;
};
const mk = (id, source, lat, lng, extra = {}) => ({ id, source, lat, lng, time: new Date(), place: `${source} 장소`, mag: 4, ...extra });

test('presentEvent: 일본 지진은 USGS가 먼저여도 JMA 발표가 대표', () => {
    const ctx = load(['utils.js']);
    const usgs = mk('u1', 'USGS', 35.6, 139.7), jma = mk('j1', 'JMA', 35.7, 139.8, { mag: 5.1 });
    const event = { ...usgs, sources: ['USGS', 'JMA'], reports: [usgs, jma] };
    const shown = ctx.presentEvent(event, []);
    assert.deepEqual([shown.source, shown.id, shown.mag, shown.homeAgency], ['JMA', 'j1', 5.1, 'JMA']);
    assert.deepEqual([...shown.sources], ['USGS', 'JMA']);
});

test('presentEvent: 한국·대만·중국은 각자의 기관, 그 나라 기관이 없으면 그대로', () => {
    const ctx = load(['utils.js']);
    const pick = (lat, lng, home) => {
        const a = mk('e1', 'EMSC', lat, lng), b = mk('h1', home, lat, lng);
        return ctx.presentEvent({ ...a, sources: ['EMSC', home], reports: [a, b] }, []).source;
    };
    assert.equal(pick(36.0, 129.3, 'KMA'), 'KMA');
    assert.equal(pick(23.8, 121.5, 'CWA'), 'CWA');
    assert.equal(pick(30.5, 103.0, 'CENC'), 'CENC');
    const a = mk('e1', 'EMSC', 38.2, 22.7), b = mk('c1', 'CENC', 38.2, 22.7);
    assert.equal(ctx.presentEvent({ ...a, sources: ['EMSC', 'CENC'], reports: [a, b] }, []).source, 'EMSC');
    // 필터로 고른 기관이 있으면 그 기관 발표
    const c = mk('g1', 'USGS', 38.2, 22.7);
    assert.equal(ctx.presentEvent({ ...a, sources: ['EMSC', 'USGS'], reports: [a, c] }, ['USGS']).source, 'USGS');
});

test('알림: 꺼져 있거나 필터 밖이거나 오래됐거나 이미 알린 지진은 울리지 않는다', () => {
    let selectedAll = true;
    const ctx = load(['settings.js'], { matchesSelectedFilters: () => selectedAll });
    const quake = (id, extra = {}) => ({ id, time: new Date(), reports: [], ...extra });
    vm.runInContext('isSoundEnabled = false', ctx);
    assert.equal(ctx.shouldNotifyEarthquake(quake('a')), false);   // 알림 꺼짐
    vm.runInContext('isSoundEnabled = true', ctx);
    assert.equal(ctx.shouldNotifyEarthquake(quake('a')), false);   // 꺼져 있을 때 이미 본 지진
    selectedAll = false;
    assert.equal(ctx.shouldNotifyEarthquake(quake('b')), false);   // 필터 밖
    selectedAll = true;
    assert.equal(ctx.shouldNotifyEarthquake(quake('c', { time: new Date(Date.now() - 3600_000) })), false); // 1시간 전
    assert.equal(ctx.shouldNotifyEarthquake(quake('d')), true);
    assert.equal(ctx.shouldNotifyEarthquake(quake('d')), false);   // 두 번째는 안 울림
    assert.equal(ctx.shouldNotifyEarthquake(quake('e', { id: 'x', reports: [{ id: 'd' }] })), false); // 합쳐진 보고
});

test('번역: 중국·대만 지명을 한국어로', () => {
    const ctx = load(['utils.js']);
    assert.match(ctx.translateRegion('山东淄博市高青县'), /^산둥/);
    assert.match(ctx.translateRegion('花蓮縣卓溪鄉'), /^화롄현/);
});
