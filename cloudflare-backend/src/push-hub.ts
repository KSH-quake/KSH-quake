// 푸시 알림 구독 저장소와 알림 발송. Durable Object 한 개(SQLite)에 구독을 모아 두고,
// Cron(1분마다)이 /tick을 불러 한국·일본·대만 지진 발표를 확인해 새 지진을 구독자에게 보낸다.
// 구독자가 없으면 외부 요청을 하지 않는다.
import { earthquakeSources, limitReportsPerSource, mergeReportsLikeBrowser } from './sources.ts';
import { generateVapidKeys, isAllowedPushEndpoint, sendWebPush, type VapidConfig } from './webpush.ts';
import type { EarthquakeEvent, Env } from './types';

export const PUSH_SOURCES = ['KMA', 'JMA', 'CWA'] as const;
const SOURCE_NAMES: Record<string, string> = { KMA: '한국 기상청', JMA: '일본 기상청', CWA: '대만 중앙기상서' };
const MAX_SUBSCRIBERS = 2_000;
const MAX_PER_TICK = 5;
const RECENT_MS = 3 * 60 * 60 * 1_000;
const SEEN_KEEP_MS = 3 * 24 * 60 * 60 * 1_000;

export const RADIUS_CHOICES = [0, 50, 100, 200, 300, 500, 1000, 2000];
// lat/lng가 null이면 위치 조건 없음. 위치는 소수 첫째 자리(약 10km)로 반올림해 저장한다.
export type PushPrefs = { sources: string[]; minMag: number; lat: number | null; lng: number | null; radiusKm: number };

export const sanitizePrefs = (input: any): PushPrefs => {
  const sources = Array.isArray(input?.sources) ? PUSH_SOURCES.filter(code => input.sources.includes(code)) : [...PUSH_SOURCES];
  const mag = Number(input?.minMag);
  const lat = Number(input?.lat); const lng = Number(input?.lng); const radius = Number(input?.radiusKm);
  const located = input?.lat !== null && input?.lng !== null && input?.lat !== undefined && input?.lng !== undefined
    && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  const radiusKm = RADIUS_CHOICES.includes(radius) ? radius : 0;
  return {
    sources: sources.length ? sources : [...PUSH_SOURCES],
    minMag: Number.isFinite(mag) ? Math.max(0, Math.min(9, mag)) : 0,
    lat: located ? Math.round(lat * 10) / 10 : null, lng: located ? Math.round(lng * 10) / 10 : null,
    radiusKm: located ? radiusKm : 0
  };
};

const toRad = (degree: number) => (degree * Math.PI) / 180;
export const distanceKm = (aLat: number, aLng: number, bLat: number, bLng: number) => {
  const h = Math.sin(toRad(bLat - aLat) / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(toRad(bLng - aLng) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
};

const keyOk = (value: unknown, min: number, max: number): value is string => typeof value === 'string' && value.length >= min && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value);

// 순수 함수(테스트 대상): 이 구독자가 이 지진 알림을 받아야 하는가.
export const matchesPrefs = (event: Pick<EarthquakeEvent, 'sources' | 'mag' | 'lat' | 'lng'>, prefs: PushPrefs): boolean => {
  if (!event.sources.some(code => prefs.sources.includes(code))) return false;
  if (prefs.lat !== null && prefs.lng !== null && prefs.radiusKm > 0) {
    if (!Number.isFinite(event.lat) || !Number.isFinite(event.lng)) return false;
    if (distanceKm(prefs.lat, prefs.lng, event.lat, event.lng) > prefs.radiusKm) return false;
  }
  if (event.mag === null || !Number.isFinite(event.mag)) return prefs.minMag <= 0;
  return event.mag >= prefs.minMag;
};

export const buildNotification = (event: EarthquakeEvent) => {
  const agencies = event.sources.map(code => SOURCE_NAMES[code] || code).join('·');
  const mag = event.mag !== null && Number.isFinite(event.mag) ? `M${event.mag.toFixed(1)}` : '규모 미상';
  const time = new Date(event.timeMs).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return {
    title: `지진 ${mag} · ${event.place}`,
    body: `${time} 발생 · ${agencies} 발표${event.depth !== null && Number.isFinite(event.depth) ? ` · 깊이 ${event.depth}km` : ''}`,
    url: `./#eq=${event.eventKey}`,
    tag: event.eventKey
  };
};

type SubRow = { endpoint: string; p256dh: string; auth: string; prefs: string };

export class PushHub {
  private readonly ctx: DurableObjectState;
  private readonly env: Env;

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
    ctx.blockConcurrencyWhile(async () => {
      const sql = this.ctx.storage.sql;
      sql.exec('CREATE TABLE IF NOT EXISTS subs (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, prefs TEXT NOT NULL, created_at INTEGER NOT NULL)');
      sql.exec('CREATE TABLE IF NOT EXISTS seen (key TEXT PRIMARY KEY, at INTEGER NOT NULL)');
      sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    });
  }

  private rows<T>(query: string, ...bindings: (string | number)[]): T[] {
    return [...this.ctx.storage.sql.exec(query, ...bindings)] as T[];
  }

  // 키는 (1) Cloudflare 시크릿에 직접 넣었으면 그것을, (2) 아니면 이 저장소에 자동 생성해 둔 것을 쓴다.
  private async vapid(): Promise<VapidConfig> {
    const subject = this.env.VAPID_SUBJECT || 'https://github.com/KSH-quake/KSH-quake';
    const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY } = this.env;
    if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) return { publicKey: VAPID_PUBLIC_KEY, privateKey: VAPID_PRIVATE_KEY, subject };
    const stored = this.rows<{ value: string }>("SELECT value FROM meta WHERE key = 'vapid'")[0];
    if (stored) { try { const keys = JSON.parse(stored.value); if (keys.publicKey && keys.privateKey) return { ...keys, subject }; } catch { /* 아래에서 다시 만든다 */ } }
    const keys = await generateVapidKeys();
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO meta (key, value) VALUES ('vapid', ?)", JSON.stringify(keys));
    return { ...keys, subject };
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const ok = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
    try {
      if (path === '/config') return ok({ publicKey: (await this.vapid()).publicKey, sources: PUSH_SOURCES });
      if (path === '/subscribe') {
        const body: any = await request.json();
        const endpoint = body?.subscription?.endpoint;
        const p256dh = body?.subscription?.keys?.p256dh;
        const auth = body?.subscription?.keys?.auth;
        if (typeof endpoint !== 'string' || !isAllowedPushEndpoint(endpoint) || !keyOk(p256dh, 80, 100) || !keyOk(auth, 16, 40)) return ok({ error: 'invalid subscription' }, 400);
        const exists = this.rows<{ n: number }>('SELECT COUNT(*) AS n FROM subs WHERE endpoint = ?', endpoint)[0].n > 0;
        if (!exists && this.rows<{ n: number }>('SELECT COUNT(*) AS n FROM subs')[0].n >= MAX_SUBSCRIBERS) return ok({ error: 'subscriber limit reached' }, 503);
        this.ctx.storage.sql.exec('INSERT INTO subs (endpoint, p256dh, auth, prefs, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, prefs = excluded.prefs',
          endpoint, p256dh, auth, JSON.stringify(sanitizePrefs(body?.prefs)), Date.now());
        return ok({ ok: true });
      }
      if (path === '/unsubscribe') {
        const body: any = await request.json();
        if (typeof body?.endpoint === 'string') this.ctx.storage.sql.exec('DELETE FROM subs WHERE endpoint = ?', body.endpoint);
        return ok({ ok: true });
      }
      if (path === '/test') {
        const body: any = await request.json();
        const vapid = await this.vapid();
        const row = this.rows<SubRow>('SELECT * FROM subs WHERE endpoint = ?', String(body?.endpoint || ''))[0];
        if (!row) return ok({ error: 'not subscribed' }, 404);
        const result = await sendWebPush(row, { title: 'KSH QUAKE 테스트 알림', body: '이 알림이 보이면 푸시 설정이 정상입니다.', url: './', tag: 'ksh-test' }, vapid, { ttl: 300 });
        if (result.gone) this.ctx.storage.sql.exec('DELETE FROM subs WHERE endpoint = ?', row.endpoint);
        return ok({ ok: result.ok, status: result.status });
      }
      if (path === '/tick') return ok(await this.tick());
      return ok({ error: 'not found' }, 404);
    } catch (error) {
      console.warn('PushHub error', error);
      return ok({ error: error instanceof Error ? error.message : String(error) }, 500);
    }
  }

  private async tick() {
    const subs = this.rows<SubRow>('SELECT * FROM subs');
    if (!subs.length) return { skipped: true, subscribers: 0 };
    const vapid = await this.vapid();

    const results = await Promise.allSettled(PUSH_SOURCES.map(code => earthquakeSources.find(source => source.code === code)!.fetcher()));
    const reports = results.flatMap(result => (result.status === 'fulfilled' ? limitReportsPerSource(result.value) : []));
    const now = Date.now();
    const events = mergeReportsLikeBrowser(reports).filter(event => now - event.timeMs <= RECENT_MS);

    const baselineDone = this.rows<{ value: string }>("SELECT value FROM meta WHERE key = 'baseline'").length > 0;
    const seen = new Set(this.rows<{ key: string }>('SELECT key FROM seen').map(row => row.key));
    const fresh = events.filter(event => !seen.has(event.eventKey) && !event.reports.some(report => seen.has(`r:${report.source}:${report.id}`)));
    fresh.forEach(event => {
      this.ctx.storage.sql.exec('INSERT OR IGNORE INTO seen (key, at) VALUES (?, ?)', event.eventKey, now);
      event.reports.forEach(report => this.ctx.storage.sql.exec('INSERT OR IGNORE INTO seen (key, at) VALUES (?, ?)', `r:${report.source}:${report.id}`, now));
    });
    this.ctx.storage.sql.exec('DELETE FROM seen WHERE at < ?', now - SEEN_KEEP_MS);
    // 처음 한 번은 이미 있던 지진을 기준선으로만 기록하고 알리지 않는다.
    if (!baselineDone) { this.ctx.storage.sql.exec("INSERT OR REPLACE INTO meta (key, value) VALUES ('baseline', '1')"); return { baseline: fresh.length }; }

    let sent = 0;
    const queue = fresh.sort((a, b) => a.timeMs - b.timeMs).slice(-MAX_PER_TICK);
    for (const event of queue) {
      const notification = buildNotification(event);
      for (const row of subs) {
        let prefs: PushPrefs;
        try { prefs = sanitizePrefs(JSON.parse(row.prefs)); } catch { prefs = sanitizePrefs(null); }
        if (!matchesPrefs(event, prefs)) continue;
        try {
          const result = await sendWebPush(row, notification, vapid);
          if (result.ok) sent += 1;
          else if (result.gone) this.ctx.storage.sql.exec('DELETE FROM subs WHERE endpoint = ?', row.endpoint);
          else console.warn(`push failed HTTP ${result.status}`);
        } catch (error) { console.warn('push error', error); }
      }
    }
    return { events: fresh.length, sent };
  }
}
