// GeoNet(뉴질랜드) 강진계 파형 중계. 상태가 없는 경로라 Durable Object를 쓰지 않는다.
// 브라우저가 이 경로를 부를 때만 Worker가 일하고(접속자가 없으면 요청도 없다), 같은 시간 창은 엣지 캐시를 나눠 쓴다.
// 파형 해독(miniSEED)은 브라우저가 한다. 무료 플랜 CPU(호출당 10ms)로는 많은 관측점을 풀 수 없기 때문이다.

const STATION_URL = 'https://service.geonet.org.nz/fdsnws/station/1/query?network=NZ&channel=HNZ&level=channel&format=text';
const WAVEFORM_BASE = 'https://service-nrt.geonet.org.nz/fdsnws/dataselect/1/query';
export const WINDOW_STEP_MS = 5_000;
export const WINDOW_LENGTH_MS = 10_000;
// 근실시간 서비스의 고주파 채널 지연은 1분 미만으로 안내된다. 그 안에서 20초 뒤처진 구간을 받는다.
export const WINDOW_LAG_MS = 20_000;
const STATION_TTL = 24 * 60 * 60;
const WAVEFORM_TTL = 4;
const UPSTREAM_TIMEOUT_MS = 8_000;

// 순수 함수(테스트 대상): 모든 방문자가 같은 시간 창을 요청하도록 5초 단위로 맞춘다.
export const waveformWindow = (now: number) => {
  const end = Math.floor((now - WINDOW_LAG_MS) / WINDOW_STEP_MS) * WINDOW_STEP_MS;
  return { start: end - WINDOW_LENGTH_MS, end };
};

const isoNoZone = (ms: number) => new Date(ms).toISOString().replace('Z', '').replace(/\.\d+$/, '');

export const waveformUrl = (window: { start: number; end: number }) =>
  `${WAVEFORM_BASE}?network=NZ&channel=HNZ&starttime=${isoNoZone(window.start)}&endtime=${isoNoZone(window.end)}`;

const failure = (message: string, status: number, cors: Headers) => {
  const headers = new Headers(cors);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify({ error: message }), { status, headers });
};

const withTimeout = async (url: string, accept: string) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try { return await fetch(url, { headers: { Accept: accept }, signal: controller.signal }); }
  finally { clearTimeout(timer); }
};

const cacheOf = () => (caches as unknown as { default: Cache }).default;

const serve = (body: BodyInit | null, contentType: string, ttl: number, cors: Headers, status = 200) => {
  const headers = new Headers(cors);
  headers.set('Content-Type', contentType);
  headers.set('Cache-Control', `public, max-age=${ttl}`);
  return new Response(body, { status, headers });
};

export const geonetStationsResponse = async (request: Request, ctx: ExecutionContext, cors: Headers): Promise<Response> => {
  const cache = cacheOf();
  const key = new Request(`${new URL(request.url).origin}/__cache/geonet-stations`);
  const hit = await cache.match(key);
  if (hit) return serve(await hit.text(), 'text/plain; charset=utf-8', STATION_TTL, cors);
  try {
    const upstream = await withTimeout(STATION_URL, 'text/plain');
    if (!upstream.ok) return failure(`GeoNet station service HTTP ${upstream.status}`, 502, cors);
    const text = await upstream.text();
    if (!text.includes('|')) return failure('GeoNet station service returned no stations', 502, cors);
    ctx.waitUntil(cache.put(key, new Response(text, { headers: { 'Content-Type': 'text/plain', 'Cache-Control': `public, max-age=${STATION_TTL}` } })));
    return serve(text, 'text/plain; charset=utf-8', STATION_TTL, cors);
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error), 502, cors);
  }
};

export const geonetWaveformResponse = async (request: Request, ctx: ExecutionContext, cors: Headers, now = Date.now()): Promise<Response> => {
  const window = waveformWindow(now);
  const cache = cacheOf();
  const key = new Request(`${new URL(request.url).origin}/__cache/geonet-waveform-${window.end}`);
  const hit = await cache.match(key);
  if (hit) {
    return serve(await hit.arrayBuffer(), 'application/vnd.fdsn.mseed', WAVEFORM_TTL, cors);
  }
  try {
    const upstream = await withTimeout(waveformUrl(window), 'application/vnd.fdsn.mseed');
    // 204/404는 FDSN에서 "그 구간에 자료 없음"이다.
    if (upstream.status === 204 || upstream.status === 404) return serve(null, 'application/vnd.fdsn.mseed', WAVEFORM_TTL, cors, 204);
    if (!upstream.ok) return failure(`GeoNet dataselect HTTP ${upstream.status}`, 502, cors);
    const body = await upstream.arrayBuffer();
    ctx.waitUntil(cache.put(key, new Response(body.slice(0), { headers: { 'Content-Type': 'application/vnd.fdsn.mseed', 'Cache-Control': `public, max-age=${WAVEFORM_TTL}` } })));
    return serve(body, 'application/vnd.fdsn.mseed', WAVEFORM_TTL, cors);
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error), 502, cors);
  }
};
