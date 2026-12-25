// KSH QUAKE 서비스 워커: 앱 화면과 정적 자원을 캐시해 오프라인에서도 열리게 하고,
// 지진 "목록" 피드만 마지막 응답을 보관해 네트워크가 끊겼을 때 대신 보여 준다.
// 긴급지진속보(EEW)·실시간 지진계는 오래된 값이 현재처럼 보이면 위험하므로 절대 캐시하지 않는다.
'use strict';

const VERSION = '0.45.0';
const SHELL_CACHE = `ksh-shell-${VERSION}`;
const STATIC_CACHE = 'ksh-static-cdn';
const FEED_CACHE = 'ksh-feeds';
const SHELL_URLS = ['./', 'index.html', 'manifest.webmanifest', 'public/favicon.svg', 'public/icon-192.png'];

// 바뀌지 않는 정적 자원(글꼴·라이브러리·경계 데이터)을 받는 곳.
const STATIC_HOSTS = ['cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com', 'raw.githubusercontent.com'];
// 오프라인 대체용으로 마지막 응답을 보관하는 "지진 목록" 피드(허용 목록에 있는 곳만). EEW(wolfx 등)·지도 타일은 목록에 없어 캐시되지 않는다.
const FEED_HOSTS = ['earthquake.usgs.gov', 'www.seismicportal.eu', 'webservices.ingv.it', 'api.p2pquake.net', 'api.geonet.org.nz', 'earthquakescanada.nrcan.gc.ca', 'earthquakes.ga.gov.au', 'earthquakes.bgs.ac.uk', 'geofon.gfz-potsdam.de', 'api.core.exptech.dev', 'api.earthquake.kr'];

self.addEventListener('install', event => {
    event.waitUntil(caches.open(SHELL_CACHE).then(cache => cache.addAll(SHELL_URLS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        const keep = new Set([SHELL_CACHE, STATIC_CACHE, FEED_CACHE]);
        await Promise.all((await caches.keys()).filter(key => !keep.has(key)).map(key => caches.delete(key)));
        await self.clients.claim();
    })());
});

async function networkFirst(request, cacheName, fallbackKey) {
    const cache = await caches.open(cacheName);
    try {
        const response = await fetch(request);
        if (response && response.ok) cache.put(fallbackKey || request, response.clone());
        return response;
    } catch (error) {
        const cached = await cache.match(fallbackKey || request);
        if (cached) return cached;
        throw error;
    }
}

async function staleWhileRevalidate(request, cacheName) {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(request);
    const refresh = fetch(request).then(response => {
        if (response && response.ok) cache.put(request, response.clone());
        return response;
    }).catch(() => null);
    return cached || (await refresh) || Response.error();
}

self.addEventListener('fetch', event => {
    const request = event.request;
    if (request.method !== 'GET') return;
    const url = new URL(request.url);

    if (request.mode === 'navigate') {
        // 화면은 항상 최신을 먼저 받고, 끊기면 저장된 index.html을 연다.
        event.respondWith(networkFirst(request, SHELL_CACHE, 'index.html'));
        return;
    }
    if (url.origin === self.location.origin) {
        event.respondWith(staleWhileRevalidate(request, SHELL_CACHE));
        return;
    }
    if (STATIC_HOSTS.includes(url.hostname)) {
        event.respondWith(staleWhileRevalidate(request, STATIC_CACHE));
        return;
    }
    if (FEED_HOSTS.includes(url.hostname)) {
        event.respondWith(networkFirst(request, FEED_CACHE));
    }
});
