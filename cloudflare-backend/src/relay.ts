// Stateless relays for the per-region intensity shown in an earthquake card.
// The browser uses these first (no CORS or proxy trouble, one upstream request
// serves every visitor) and falls back to the upstream sites directly, so
// Cloudflare mode and direct mode end up showing the same data.
import { fetchJson, fetchSsnCatalog, fetchText } from './sources.ts';
import { fetchJmaAlerts } from './jma-alerts.ts';

const KMA_INTENSITY_BASE = 'https://www.weather.go.kr/w/XML/INTENSITY/';
const CWA_REPORT_BASE = 'https://api.core.exptech.dev/api/v2/eq/report/';
const CACHE_SECONDS = 300;

// KMA's detail page is named after the event's origin time in Korea Standard Time.
export const isKmaStamp = (value: string | null): value is string => /^\d{14}$/.test(value || '');
export const isCwaReportId = (value: string | null): value is string => /^[0-9A-Za-z][0-9A-Za-z-]{5,39}$/.test(value || '');

type RelayBody = { body: string; contentType: string };

const respond = (payload: RelayBody, cors: Headers, status = 200, ttl = CACHE_SECONDS) => {
  const headers = new Headers(cors);
  headers.set('Content-Type', payload.contentType);
  headers.set('Cache-Control', `public, max-age=${ttl}`);
  return new Response(payload.body, { status, headers });
};

const fail = (message: string, status: number, cors: Headers) => {
  const headers = new Headers(cors);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify({ error: message }), { status, headers });
};

const cached = async (
  request: Request, ctx: ExecutionContext, cors: Headers, name: string, load: () => Promise<RelayBody>, ttl = CACHE_SECONDS
): Promise<Response> => {
  const cache = (caches as unknown as { default: Cache }).default;
  const cacheKey = new Request(`${new URL(request.url).origin}/__cache/${name}`);
  const hit = await cache.match(cacheKey);
  if (hit) return respond({ body: await hit.text(), contentType: hit.headers.get('Content-Type') || 'text/plain' }, cors, 200, ttl);
  try {
    const payload = await load();
    ctx.waitUntil(cache.put(cacheKey, new Response(payload.body, {
      headers: { 'Content-Type': payload.contentType, 'Cache-Control': `public, max-age=${ttl}` }
    })));
    return respond(payload, cors, 200, ttl);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error), 502, cors);
  }
};

export const kmaIntensityResponse = (request: Request, ctx: ExecutionContext, cors: Headers): Promise<Response> | Response => {
  const stamp = new URL(request.url).searchParams.get('t');
  if (!isKmaStamp(stamp)) return fail('t must be the 14-digit KST origin time', 400, cors);
  return cached(request, ctx, cors, `kma-intensity-${stamp}`, async () => ({
    // weather.go.kr refuses cloud IPs, so this goes through the same public proxies the list fetch uses.
    body: await fetchText(`${KMA_INTENSITY_BASE}i_3_${stamp}.html`, {
      skipDirect: true, cacheBust: true, accept: 'text/html,application/xhtml+xml,*/*',
      validate: text => /roma_\d+\.png/i.test(text)
    }),
    contentType: 'text/html; charset=utf-8'
  }));
};

export const cwaReportResponse = (request: Request, ctx: ExecutionContext, cors: Headers): Promise<Response> | Response => {
  const id = new URL(request.url).searchParams.get('id');
  if (!isCwaReportId(id)) return fail('id must be a CWA report id', 400, cors);
  return cached(request, ctx, cors, `cwa-report-${id}`, async () => {
    const data = await fetchJson(`${CWA_REPORT_BASE}${encodeURIComponent(id)}`);
    if (!data || typeof data !== 'object' || !data.list) throw new Error('report has no regional intensity');
    return { body: JSON.stringify(data), contentType: 'application/json; charset=utf-8' };
  });
};

// SSN's catalog is a ~700 kB page+file pair on http:8080 that public CORS proxies often refuse,
// so browsers get the already-parsed newest reports from here instead.
export const ssnReportsResponse = (request: Request, ctx: ExecutionContext, cors: Headers): Promise<Response> | Response =>
  cached(request, ctx, cors, 'ssn-reports', async () => ({
    body: JSON.stringify({ reports: await fetchSsnCatalog() }),
    contentType: 'application/json; charset=utf-8'
  }));

// Tsunami information and long-period ground motion for the Japan alert panel. Short cache: warnings must not lag.
export const jmaAlertsResponse = (request: Request, ctx: ExecutionContext, cors: Headers): Promise<Response> | Response =>
  cached(request, ctx, cors, 'jma-alerts', async () => ({
    body: JSON.stringify(await fetchJmaAlerts()),
    contentType: 'application/json; charset=utf-8'
  }), 30);
