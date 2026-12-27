import { QuakeHub } from './quake-hub';
import { PushHub } from './push-hub';
import { earthquakeSources, limitEventsAcrossSources, limitReportsPerSource, mergeReportsLikeBrowser } from './sources';
import { buildCorsHeaders, RateLimiter } from './http';
import { cwaReportResponse, jmaAlertsResponse, kmaIntensityResponse } from './relay';
import { geonetStationsResponse, geonetWaveformResponse } from './geonet';
import { nyjRelayResponse, seisRelayResponse } from './seis-relay';
import type { Env } from './types';

export { QuakeHub, PushHub };

const corsHeaders = (request: Request, env: Env) => buildCorsHeaders(request.headers.get('Origin'), env.ALLOWED_ORIGINS);

// 한 클라이언트(IP)가 1분에 보낼 수 있는 요청 수. 화면은 1분에 몇 번만 요청하므로 넉넉하게 잡았다.
const RATE_LIMIT_PER_MINUTE = 240;
const rateLimiter = new RateLimiter(RATE_LIMIT_PER_MINUTE, 60_000);

const json = (payload: unknown, status: number, headers: Headers) => {
  const responseHeaders = new Headers(headers);
  responseHeaders.set('Content-Type', 'application/json; charset=utf-8');
  responseHeaders.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(payload), { status, headers: responseHeaders });
};

const parseLimit = (value: string | null) => {
  if (value === null) return 3000;
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(1, Math.min(3000, Math.floor(number))) : 3000;
};

const DEGRADED_CACHE_SECONDS = 30;

// Observation-point detail for Japanese earthquakes comes from KR_EQK. The
// browser would need KR_EQK to allow this site's origin (CORS); going through
// the Worker avoids that and lets one upstream request serve every visitor.
const JP_QUAKE_URL = 'https://api.earthquake.kr/jp/quake?code=551&limit=60';
const JP_QUAKE_CACHE_SECONDS = 60;

const jpQuakeResponse = async (request: Request, env: Env, ctx: ExecutionContext) => {
  const cors = corsHeaders(request, env);
  const cache = (caches as unknown as { default: Cache }).default;
  const cacheKey = new Request(`${new URL(request.url).origin}/__cache/jp-quake`);
  const hit = await cache.match(cacheKey);
  if (hit) return json(await hit.json(), 200, cors);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const upstream = await fetch(JP_QUAKE_URL, { headers: { Accept: 'application/json' }, signal: controller.signal });
    if (!upstream.ok) return json({ error: `KR_EQK API HTTP ${upstream.status}` }, 502, cors);
    const data: any = await upstream.json();
    if (!Array.isArray(data?.items)) return json({ error: 'KR_EQK response has no items array' }, 502, cors);
    ctx.waitUntil(cache.put(cacheKey, new Response(JSON.stringify(data), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${JP_QUAKE_CACHE_SECONDS}` }
    })));
    return json(data, 200, cors);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : String(error) }, 502, cors);
  } finally {
    clearTimeout(timer);
  }
};

const buildDegradedEarthquakes = async (url: URL) => {
  const requested = (url.searchParams.get('sources') || '')
    .split(',').map(value => value.trim().toUpperCase()).filter(Boolean);
  // The browser collector merges all agencies before filtering. Fetch the
  // same complete set here so an EMSC/USGS primary report is retained when
  // a selected agency published a matching follow-up report.
  const settled = await Promise.allSettled(earthquakeSources.map(source => source.fetcher()));
  const sourceStatus = Object.fromEntries(settled.map((result, index) => [
    earthquakeSources[index].code,
    result.status === 'fulfilled'
      ? { ok: true, count: result.value.length }
      : { ok: false, error: result.reason instanceof Error ? result.reason.message : String(result.reason) }
  ]));
  const reports = limitReportsPerSource(settled.flatMap(result => result.status === 'fulfilled' ? result.value : []));
  const events = mergeReportsLikeBrowser(reports);
  const filtered = requested.length
    ? events.filter(event => event.sources.some(source => requested.includes(source.toUpperCase())))
    : events;
  const limited = limitEventsAcrossSources(filtered, parseLimit(url.searchParams.get('limit')));
  return {
    events: limited,
    count: limited.length,
    cursor: 0,
    generatedAt: new Date().toISOString(),
    sourceStatus,
    degraded: true,
    reason: 'Durable Object storage write allowance is temporarily unavailable'
  };
};

// A free-tier Durable Object can temporarily reject every SQL operation once
// its daily write allowance is exhausted. This read-only fallback keeps the
// dashboard usable in that narrow period without attempting another storage
// write. Normal requests always use QuakeHub first.
const degradedResponse = async (request: Request, env: Env, reason: unknown) => {
  const url = new URL(request.url);
  const cors = corsHeaders(request, env);
  const message = reason instanceof Error ? reason.message : String(reason);

  if (url.pathname === '/api/earthquakes') {
    // While storage is unavailable every request would otherwise fan out to all
    // agencies. Share one upstream fetch per query for DEGRADED_CACHE_SECONDS.
    // The cached copy has no CORS headers; they are added per request below.
    const cache = (caches as unknown as { default: Cache }).default;
    const params = [...url.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
    const cacheKey = new Request(`${url.origin}/__degraded/earthquakes?${new URLSearchParams(params)}`);
    const hit = await cache.match(cacheKey);
    if (hit) return json(await hit.json(), 200, cors);

    const payload = await buildDegradedEarthquakes(url);
    await cache.put(cacheKey, new Response(JSON.stringify(payload), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${DEGRADED_CACHE_SECONDS}` }
    }));
    return json(payload, 200, cors);
  }

  if (url.pathname === '/api/stream') {
    const headers = new Headers(cors);
    headers.set('Content-Type', 'text/event-stream; charset=utf-8');
    headers.set('Cache-Control', 'no-cache, no-transform');
    // Closing this response makes EventSource retry. Once the quota resets,
    // the retry is transparently served by the normal Durable Object stream.
    return new Response('retry: 5000\nevent: degraded\ndata: {"message":"temporary storage quota"}\n\n', { headers });
  }

  if (url.pathname === '/api/live') {
    return json({ error: 'Live WebSocket is temporarily unavailable', degraded: true }, 503, cors);
  }

  if (url.pathname === '/api/stations/latest') {
    return json({
      error: 'Station data is received directly from jpkreq in the browser.',
      websocket: 'wss://jpkreq.com:2053/ws?stationDelta=1'
    }, 410, cors);
  }
  if (url.pathname === '/api/stations/history') {
    return json({
      error: 'Station replay is kept locally by the direct jpkreq browser connection.',
      websocket: 'wss://jpkreq.com:2053/ws?stationDelta=1'
    }, 410, cors);
  }
  if (url.pathname === '/api/sources') return json({ sources: {}, degraded: true, reason: message }, 200, cors);
  if (url.pathname === '/health') return json({ ok: false, degraded: true, reason: message }, 200, cors);
  return json({ error: 'Not found' }, 404, cors);
};

const PUSH_BODY_LIMIT = 4_000;

// 푸시 구독 관리. 구독 정보는 PushHub 하나가 가진다. VAPID 키는 PushHub가 처음 필요할 때 스스로 만들어 저장한다(시크릿으로 직접 넣으면 그 값을 쓴다).
const pushResponse = async (request: Request, env: Env, cors: Headers): Promise<Response> => {
  const url = new URL(request.url);
  const routes: Record<string, string> = { '/api/push/config': '/config', '/api/push/subscribe': '/subscribe', '/api/push/unsubscribe': '/unsubscribe', '/api/push/test': '/test' };
  const target = routes[url.pathname];
  const wantsGet = url.pathname === '/api/push/config';
  if (!target || request.method !== (wantsGet ? 'GET' : 'POST')) return json({ error: 'Not found' }, 404, cors);
  const text = wantsGet ? '' : await request.text();
  if (text.length > PUSH_BODY_LIMIT) return json({ error: 'Body too large' }, 413, cors);
  try {
    const stub = env.PUSH_HUB.get(env.PUSH_HUB.idFromName('push-hub'));
    const response = await stub.fetch(`https://push-hub${target}`, wantsGet ? undefined : { method: 'POST', body: text, headers: { 'Content-Type': 'application/json' } });
    return json(await response.json(), response.status, cors);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : String(error) }, 502, cors);
  }
};

export default {
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil((async () => {
      try { await env.PUSH_HUB.get(env.PUSH_HUB.idFromName('push-hub')).fetch('https://push-hub/tick', { method: 'POST' }); }
      catch (error) { console.warn('push tick failed', error); }
    })());
  },
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!url.pathname.startsWith('/api/') && url.pathname !== '/health') return json({ error: 'Not found' }, 404, cors);
    const limited = rateLimiter.hit(request.headers.get('CF-Connecting-IP') || 'unknown');
    if (!limited.allowed) {
      const headers = new Headers(cors);
      headers.set('Retry-After', String(limited.retryAfterSeconds));
      return json({ error: 'Too many requests', retryAfterSeconds: limited.retryAfterSeconds }, 429, headers);
    }
    // Stateless route: no Durable Object involved, so it also works while storage is unavailable.
    if (url.pathname === '/api/jp/quake' && request.method === 'GET') return jpQuakeResponse(request, env, ctx);
    if (url.pathname === '/api/kma/intensity' && request.method === 'GET') return kmaIntensityResponse(request, ctx, cors);
    if (url.pathname === '/api/cwa/report' && request.method === 'GET') return cwaReportResponse(request, ctx, cors);
    if (url.pathname === '/api/jma-alerts' && request.method === 'GET') return jmaAlertsResponse(request, ctx, cors);
    if (url.pathname === '/api/geonet/stations' && request.method === 'GET') return geonetStationsResponse(request, ctx, cors);
    if (url.pathname === '/api/geonet/waveform' && request.method === 'GET') return geonetWaveformResponse(request, ctx, cors);
    if (url.pathname === '/api/seis-relay') return seisRelayResponse(request, env);
    if (url.pathname === '/api/nyj-relay') return nyjRelayResponse(request, env);
    if (url.pathname.startsWith('/api/push/')) return pushResponse(request, env, cors);
    const id = env.QUAKE_HUB.idFromName('global-ksh-quake-hub');
    try {
      const response = await env.QUAKE_HUB.get(id).fetch(request);
      return response.status >= 500 ? degradedResponse(request, env, `QuakeHub returned HTTP ${response.status}`) : response;
    } catch (error) {
      return degradedResponse(request, env, error);
    }
  }
};
