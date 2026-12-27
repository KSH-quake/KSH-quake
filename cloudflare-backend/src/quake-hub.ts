import { buildCorsHeaders } from './http';
import { buildPruneStatements, buildRemovedSourcesStatement } from './retention.ts';
import { PRUNE_INTERVAL_MS, REPORT_REWRITE_COOLDOWN_MS, WriteBudget, isMaterialChange } from './write-policy.ts';
import { earthquakeSources, limitEventsAcrossSources, limitReportsPerSource, mergeReportsLikeBrowser } from './sources';
import type { EarthquakeEvent, EarthquakeReport, Env, SourceStatus, StationDelta, StationFrame, StationState } from './types';

const STATION_RETENTION_MS = 30 * 60 * 1_000;
const STATION_BASELINE_GRACE_MS = 90 * 1_000;
const STATION_SNAPSHOT_MS = 60 * 1_000;
const STATION_FRAME_MIN_INTERVAL_MS = 3_000;
const FAST_POLL_MS = 30 * 1_000;
const JMA_POLL_MS = 15 * 1_000;
const REGIONAL_POLL_MS = 5 * 60 * 1_000;
const ALARM_MS = 15 * 1_000;
const EARTHQUAKE_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;
const EVENT_TIME_WINDOW_MS = 3 * 60 * 1_000;
const EVENT_DISTANCE_WINDOW_DEGREES = 1.5;

type SqlValue = string | number | null | ArrayBuffer | Uint8Array;
type StreamClient = { controller: ReadableStreamDefaultController<Uint8Array>; closed: boolean };
type SocketClient = { socket: WebSocket; closed: boolean };
type EventRow = { event_key: string; time_ms: number; lat: number; lng: number; json: string };
type FrameRow = { t: number; json: string };
type AnnouncementRow = { sequence: number; event_json: string };
type ReportMapRow = { event_key: string };
type MetadataRow = { value: string };

const encoder = new TextEncoder();

const createStationState = (): StationState => ({
  KS: [],
  OR: [],
  BO: { shindo: [], pga: [], ignored: [], detection: [] }
});

const createStationDelta = (): StationDelta => ({
  KS: [],
  OR: [],
  BO: { shindo: [], pga: [], ignored: [], detection: [] }
});

const hasDelta = (delta: StationDelta) =>
  delta.KS.length > 0 || delta.OR.length > 0 || Object.values(delta.BO).some(values => values.length > 0);

const packSparse = (values: unknown[]): Array<number | unknown> => {
  const packed: Array<number | unknown> = [];
  values.forEach((value, index) => { if (value !== undefined) packed.push(index, value); });
  return packed;
};

const parseLimit = (value: string | null, fallback: number, maximum: number) => {
  if (value === null) return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(1, Math.min(maximum, Math.floor(number))) : fallback;
};

const safeJson = <T>(value: string, fallback: T): T => {
  try { return JSON.parse(value) as T; } catch { return fallback; }
};

export class QuakeHub {
  private readonly ready: Promise<void>;
  private stationState: StationState = createStationState();
  private stationMeta: unknown = null;
  private pendingStationDelta: StationDelta = createStationDelta();
  private lastStationFrameAt = 0;
  private lastStationSnapshotAt = 0;
  private lastFastPollAt = 0;
  private lastJmaPollAt = 0;
  private lastRegionalPollAt = 0;
  private lastPruneAt = 0;
  private readonly budget = new WriteBudget();
  private readonly lastReportWrite = new Map<string, number>();
  private readonly writeStats: Record<string, { inserted: number; updated: number; skipped: number }> = {};
  private readonly sourceStatus = new Map<string, SourceStatus>();
  private dataVersion = 0;
  private mergedCache: { version: number; at: number; events: EarthquakeEvent[] } | null = null;
  private readonly sourcePolling = new Set<string>();
  private sourceBatchPromise: Promise<void> | null = null;
  private readonly streamClients = new Set<StreamClient>();
  private readonly socketClients = new Set<SocketClient>();
  private stationSocket: WebSocket | null = null;
  private stationConnecting: Promise<void> | null = null;
  private stationSocketError: string | null = null;

  constructor(private readonly ctx: DurableObjectState, private readonly env: Env) {
    this.ready = this.ctx.blockConcurrencyWhile(() => this.initialize());
  }

  private rows<T>(query: string, ...bindings: SqlValue[]): T[] {
    return Array.from(this.ctx.storage.sql.exec(query, ...bindings)) as unknown as T[];
  }

  private exec(query: string, ...bindings: SqlValue[]) {
    const cursor = this.ctx.storage.sql.exec(query, ...bindings);
    cursor.toArray(); // finish the statement so rowsWritten is final
    this.budget.add(cursor.rowsWritten);
  }

  private stat(source: string) {
    return this.writeStats[source] ??= { inserted: 0, updated: 0, skipped: 0 };
  }

  private async initialize() {
    // SQL DDL itself consumes a Durable Object write on Cloudflare. Do a
    // read-only schema probe first, then run the setup only for a brand-new
    // Object. This lets an existing database keep serving GET requests after
    // a free-tier write allowance has been exhausted.
    const hasSchema = this.rows<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'metadata' LIMIT 1"
    ).length > 0;
    if (!hasSchema) this.createSchema();

    const stationBundle = this.getMetadata<{ state?: StationState; meta?: unknown }>('station_bundle');
    if (stationBundle?.state?.BO) {
      this.stationState = stationBundle.state;
      this.stationMeta = stationBundle.meta ?? null;
    }
    this.lastStationFrameAt = this.rows<{ t: number }>('SELECT COALESCE(MAX(t), 0) AS t FROM station_frames')[0]?.t || 0;
    this.lastStationSnapshotAt = this.rows<{ t: number }>(
      "SELECT COALESCE(MAX(t), 0) AS t FROM station_frames WHERE json_extract(frame_json, '$.kind') = 'snapshot'"
    )[0]?.t || 0;
    this.lastRegionalPollAt = Number(this.getMetadata<number>('last_regional_poll_at') || 0);
    // No alarm here: a fresh Object has no viewers yet. fetch() wakes the
    // alarm chain when someone connects (see wake()).
  }

  private createSchema() {
    this.exec(`CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    this.exec(`CREATE TABLE event_groups (
      event_key TEXT PRIMARY KEY, time_ms INTEGER NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL,
      event_json TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    )`);
    this.exec(`CREATE INDEX event_groups_time_idx ON event_groups(time_ms DESC)`);
    this.exec(`CREATE TABLE report_map (report_id TEXT PRIMARY KEY, event_key TEXT NOT NULL)`);
    this.exec(`CREATE TABLE announcements (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, event_key TEXT NOT NULL, event_json TEXT NOT NULL, created_at INTEGER NOT NULL
    )`);
    this.exec(`CREATE INDEX announcements_sequence_idx ON announcements(sequence)`);
    // Keep this schema compatible with the first deployed version. Frame kind
    // lives in frame_json, so updating the Worker never needs an ALTER TABLE.
    this.exec(`CREATE TABLE station_frames (t INTEGER PRIMARY KEY, frame_json TEXT NOT NULL)`);
    this.exec(`CREATE INDEX station_frames_time_idx ON station_frames(t)`);
  }

  // Free plan: every alarm counts as a Durable Object request (100k/day), so
  // the polling loop only runs while somebody is connected.
  private hasViewers() {
    return Array.from(this.streamClients).some(client => !client.closed)
      || Array.from(this.socketClients).some(client => !client.closed);
  }

  private async scheduleNextAlarm() {
    if (!this.hasViewers()) return;
    try { await this.ctx.storage.setAlarm(Date.now() + ALARM_MS); }
    catch (error) { console.warn('Next alarm could not be stored', error); }
  }

  // Start the loop if it is not running. Called on every request that implies
  // a viewer; the first alarm fires almost immediately so data is fresh.
  private async wake() {
    try {
      if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 500);
    } catch (error) { console.warn('Alarm wake failed', error); }
  }

  private getMetadata<T>(key: string): T | null {
    const row = this.rows<MetadataRow>('SELECT value FROM metadata WHERE key = ?', key)[0];
    return row ? safeJson<T>(row.value, null as T) : null;
  }

  private setMetadata(key: string, value: unknown) {
    this.exec(
      'INSERT INTO metadata (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      JSON.stringify(value)
    );
  }

  private async ensureBootstrapped() {
    await this.ready;
    if (this.getMetadata<boolean>('earthquake_bootstrap_complete')) return;
    // The first successful result from each source becomes history and is not
    // written to announcements; the initial snapshot carries this baseline.
    try {
      await this.pollSources('fast', false);
      await this.pollSources('regional', false);
      this.setMetadata('earthquake_bootstrap_complete', true);
    } catch (error) {
      // Cloudflare can reject a write after the free Durable Object allowance
      // is exhausted. Existing history remains readable, so do not turn a
      // read request into HTTP 500 merely because a background bootstrap
      // cannot currently be persisted.
      console.warn('Earthquake bootstrap could not be persisted', error);
    }
  }

  private queueCurrentSourceBatch(): Promise<void> {
    // Durable Objects may be evicted between browser visits. Persisted reports
    // remain available, but sourceStatus is intentionally in-memory. Refresh
    // once per fresh Object before serving the first initial-list request so
    // the API does not return yesterday's subset while regional feeds wait for
    // their normal five-minute cadence.
    if (this.sourceStatus.size >= earthquakeSources.length) return Promise.resolve();
    if (this.sourceBatchPromise) return this.sourceBatchPromise;
    const batch = Promise.all([
      this.pollSources('fast', false),
      this.pollSources('regional', false)
    ]).then(() => undefined).catch(error => {
      console.warn('Background source refresh failed', error);
    }).finally(() => {
      this.sourceBatchPromise = null;
    });
    this.sourceBatchPromise = batch;
    this.ctx.waitUntil(batch);
    return batch;
  }

  async alarm() {
    await this.ready;
    const now = Date.now();
    try {
      if (now - this.lastFastPollAt >= FAST_POLL_MS) await this.pollSources('fast', true);
      else if (now - this.lastJmaPollAt >= JMA_POLL_MS) await this.pollSources('fast', true, ['JMA']);
      if (now - this.lastRegionalPollAt >= REGIONAL_POLL_MS) await this.pollSources('regional', true);
      this.prune(now);
      this.sendKeepalive();
    } catch (error) {
      // Most likely a storage write being refused. Log it and keep the alarm
      // chain alive instead of letting the runtime retry this invocation.
      console.warn('Alarm cycle failed', error);
    } finally {
      await this.scheduleNextAlarm();
    }
  }

  async fetch(request: Request): Promise<Response> {
    await this.ready;
    const url = new URL(request.url);
    const cors = this.corsHeaders(request);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'GET') return this.json({ error: 'Method not allowed' }, 405, cors);

    if (url.pathname === '/api/earthquakes') {
      this.ctx.waitUntil(this.wake());
      await this.ensureBootstrapped();
      await this.queueCurrentSourceBatch();
      const limit = parseLimit(url.searchParams.get('limit'), 3000, 3000);
      const requestedSources = (url.searchParams.get('sources') || '')
        .split(',')
        .map(value => value.trim().toUpperCase())
        .filter(Boolean);
      // Mirror api.js exactly: flatten every agency report, sort by occurrence
      // time, merge in that order, then apply the selected-agency filter. In
      // particular, filtering before merging changes the main card report and
      // produces a different list from the browser collector.
      const events = this.currentEvents(limit, requestedSources);
      return this.json({
        events,
        count: events.length,
        cursor: this.latestSequence(),
        generatedAt: new Date().toISOString(),
        sourceStatus: Object.fromEntries(this.sourceStatus)
      }, 200, cors);
    }

    if (url.pathname === '/api/stream') {
      // The client must give the cursor returned by /api/earthquakes. This avoids
      // repeating the initial snapshot on every EventSource connection.
      const queryCursor = Number(url.searchParams.get('after') || '0');
      const retryCursor = Number(request.headers.get('Last-Event-ID') || '0');
      this.ctx.waitUntil(this.wake());
      const cursor = Math.max(Number.isFinite(queryCursor) ? queryCursor : 0, Number.isFinite(retryCursor) ? retryCursor : 0);
      return this.eventStream(Math.max(0, cursor), cors);
    }

    if (url.pathname === '/api/live') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return this.json({ error: 'WebSocket upgrade required' }, 426, cors);
      }
      this.ctx.waitUntil(this.wake());
      await this.ensureBootstrapped();
      await this.queueCurrentSourceBatch();
      return this.liveSocket();
    }

    if (url.pathname === '/api/stations/latest') {
      return this.json({
        error: 'Station data is received directly from jpkreq in the browser.',
        websocket: 'wss://jpkreq.com:2053/ws?stationDelta=1'
      }, 410, cors);
    }

    if (url.pathname === '/api/stations/history') {
      return this.json({
        error: 'Station replay is kept locally by the direct jpkreq browser connection.',
        websocket: 'wss://jpkreq.com:2053/ws?stationDelta=1'
      }, 410, cors);
    }

    if (url.pathname === '/api/sources') return this.json({ sources: Object.fromEntries(this.sourceStatus) }, 200, cors);
    if (url.pathname === '/health') return this.json({
      ok: true,
      stationSocket: 'browser-direct',
      stationWebSocket: this.env.JPKREQ_WS_URL || 'wss://jpkreq.com:2053/ws?stationDelta=1',
      earthquakes: this.rows<{ count: number }>('SELECT COUNT(*) AS count FROM event_groups')[0]?.count || 0,
      lastSequence: this.latestSequence(),
      // Sources whose most recent poll failed, so a stale feed is easy to spot.
      failingSources: [...this.sourceStatus.entries()].filter(([, status]) => !status.ok).map(([code]) => code),
      sourceStatus: Object.fromEntries(this.sourceStatus),
      // Rows written today (this Object's own tally) and per-agency write counts since it started,
      // to spot a feed that churns the database.
      writeBudget: this.budget.snapshot(),
      writeStats: this.writeStats
    }, 200, cors);
    return this.json({ error: 'Not found' }, 404, cors);
  }

  private corsHeaders(request: Request): Headers {
    // This public, credential-free API must remain usable even when a
    // dashboard deployment has not populated an optional environment value.
    return buildCorsHeaders(request.headers.get('Origin'), this.env.ALLOWED_ORIGINS);
  }

  private json(payload: unknown, status: number, cors: Headers) {
    const headers = new Headers(cors);
    headers.set('Content-Type', 'application/json; charset=utf-8');
    headers.set('Cache-Control', 'no-store');
    return new Response(JSON.stringify(payload), { status, headers });
  }

  private currentEvents(limit = 3000, requestedSources: string[] = []) {
    // Parsing every stored event is the expensive part of a request. The merged
    // list only changes when a report is written or pruned, so reuse it until
    // then (with a 3 min ceiling because the merge also depends on today's date).
    let merged: EarthquakeEvent[];
    if (this.mergedCache && this.mergedCache.version === this.dataVersion && Date.now() - this.mergedCache.at < 180_000) {
      merged = this.mergedCache.events;
    } else {
      const reports = this.rows<{ event_json: string }>(
        'SELECT event_json FROM event_groups ORDER BY time_ms DESC LIMIT 20000'
      ).flatMap(row => {
        const event = safeJson<EarthquakeEvent | null>(row.event_json, null);
        return event?.reports || [];
      }).sort((left, right) => right.timeMs - left.timeMs);
      merged = mergeReportsLikeBrowser(reports);
      this.mergedCache = { version: this.dataVersion, at: Date.now(), events: merged };
    }
    const filtered = requestedSources.length
      ? merged.filter(event => event.sources.some(source => requestedSources.includes(source.toUpperCase())))
      : merged;
    return limitEventsAcrossSources(filtered, limit);
  }

  private eventStream(after: number, cors: Headers): Response {
    let client: StreamClient | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start: controller => {
        client = { controller, closed: false };
        this.streamClients.add(client);
        this.writeStream(client, `event: ready\ndata: ${JSON.stringify({ cursor: this.latestSequence(), now: new Date().toISOString() })}\n\n`);
        const missed = this.rows<AnnouncementRow>(
          'SELECT sequence, event_json FROM announcements WHERE sequence > ? ORDER BY sequence ASC LIMIT 500', after
        );
        missed.forEach(item => this.writeStream(client!, `id: ${item.sequence}\nevent: earthquake\ndata: ${item.event_json}\n\n`));
      },
      cancel: () => { if (client) this.streamClients.delete(client); }
    });
    const headers = new Headers(cors);
    headers.set('Content-Type', 'text/event-stream; charset=utf-8');
    headers.set('Cache-Control', 'no-cache, no-transform');
    headers.set('X-Accel-Buffering', 'no');
    return new Response(stream, { headers });
  }

  private liveSocket(): Response {
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const socketClient: SocketClient = { socket: server, closed: false };
    server.accept();
    this.socketClients.add(socketClient);
    const removeClient = () => {
      socketClient.closed = true;
      this.socketClients.delete(socketClient);
    };
    server.addEventListener('close', removeClient);
    server.addEventListener('error', removeClient);
    server.addEventListener('message', () => {
      // The earthquake feed is server-to-browser; ignore client messages.
    });

    const cursor = this.latestSequence();
    this.writeSocket(socketClient, {
      type: 'snapshot',
      cursor,
      events: this.currentEvents(),
      sourceStatus: Object.fromEntries(this.sourceStatus),
      generatedAt: new Date().toISOString()
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  private writeSocket(client: SocketClient, payload: unknown) {
    if (client.closed || client.socket.readyState !== WebSocket.OPEN) return;
    try { client.socket.send(JSON.stringify(payload)); }
    catch {
      client.closed = true;
      this.socketClients.delete(client);
      try { client.socket.close(1011, 'send failed'); } catch { /* already closed */ }
    }
  }

  private writeStream(client: StreamClient, text: string) {
    if (client.closed) return;
    try { client.controller.enqueue(encoder.encode(text)); }
    catch { client.closed = true; this.streamClients.delete(client); }
  }

  private sendKeepalive() {
    this.streamClients.forEach(client => this.writeStream(client, ': keepalive\n\n'));
    const now = new Date().toISOString();
    this.socketClients.forEach(client => this.writeSocket(client, { type: 'keepalive', now }));
  }

  private latestSequence() {
    return this.rows<{ sequence: number }>('SELECT COALESCE(MAX(sequence), 0) AS sequence FROM announcements')[0]?.sequence || 0;
  }

  private async pollSources(cadence: 'fast' | 'regional', announce: boolean, sourceCodes?: string[]) {
    const now = Date.now();
    if (cadence === 'fast') {
      // Poll times of the fast feeds are kept in memory only: persisting them
      // cost one row write every 15-30 seconds, about 9,000 a day.
      if (!sourceCodes) this.lastFastPollAt = now;
      if (!sourceCodes || sourceCodes.includes('JMA')) this.lastJmaPollAt = now;
    }
    else { this.lastRegionalPollAt = now; this.setMetadata('last_regional_poll_at', now); }
    const selected = earthquakeSources.filter(source =>
      source.cadence === cadence
      && (!sourceCodes || sourceCodes.includes(source.code))
      && !this.sourcePolling.has(source.code)
    );
    await Promise.allSettled(selected.map(async source => {
      this.sourcePolling.add(source.code);
      try {
        const reports = limitReportsPerSource(await source.fetcher())
          .filter(report => report.source.toUpperCase() === source.code);
        // A provider that was down at first boot still has its first successful
        // batch treated as history, rather than incorrectly alerting hundreds.
        const sourceReadyKey = `source_baseline_${source.code}`;
        const firstSuccess = !this.getMetadata<boolean>(sourceReadyKey);
        reports.forEach(report => this.upsertReport(report, announce && !firstSuccess));
        // This marker never changes after the initial successful source read.
        // Rewriting it on every 30-second poll needlessly consumes Durable
        // Object storage writes.
        if (firstSuccess) this.setMetadata(sourceReadyKey, true);
        const stamp = new Date().toISOString();
        this.sourceStatus.set(source.code, { ok: true, count: reports.length, updatedAt: stamp, lastSuccessAt: stamp, failures: 0 });
      } catch (error) {
        const previous = this.sourceStatus.get(source.code);
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`Source ${source.code} failed: ${message}`);
        this.sourceStatus.set(source.code, {
          ok: false, error: message, updatedAt: new Date().toISOString(),
          lastSuccessAt: previous?.lastSuccessAt, failures: (previous?.failures || 0) + 1
        });
      } finally {
        this.sourcePolling.delete(source.code);
      }
    }));
  }

  private upsertReport(report: EarthquakeReport, announce: boolean) {
    const existing = this.rows<ReportMapRow>('SELECT event_key FROM report_map WHERE report_id = ?', report.id)[0];
    if (existing) {
      const group = this.rows<{ event_json: string }>('SELECT event_json FROM event_groups WHERE event_key = ?', existing.event_key)[0];
      if (!group) return;
      const event = safeJson<EarthquakeEvent | null>(group.event_json, null);
      if (!event) return;
      const index = event.reports.findIndex(item => item.id === report.id);
      const previous = index >= 0 ? event.reports[index] : null;
      // Polling is frequent, but upstream reports rarely change. Do not write
      // identical (or only trivially different) reports back to SQLite on every poll.
      if (previous && (this.sameReport(previous, report) || !this.mayRewrite(previous, report))) { this.stat(report.source).skipped += 1; return; }
      if (!this.budget.allowsUpdate()) { this.stat(report.source).skipped += 1; return; }
      if (index >= 0) event.reports[index] = report;
      else event.reports.push(report);
      event.reports.sort((left, right) => right.timeMs - left.timeMs);
      event.sources = [...new Set(event.reports.map(item => item.source))];
      Object.assign(event, event.reports[0], { eventKey: event.eventKey, sources: event.sources, reports: event.reports });
      this.exec(
        'UPDATE event_groups SET time_ms = ?, lat = ?, lng = ?, event_json = ?, updated_at = ? WHERE event_key = ?',
        event.timeMs, event.lat, event.lng, JSON.stringify(event), Date.now(), existing.event_key
      );
      this.lastReportWrite.set(report.id, Date.now());
      this.stat(report.source).updated += 1;
      this.dataVersion += 1;
      return;
    }

    const candidates = this.rows<EventRow>(
      'SELECT event_key, time_ms, lat, lng, event_json AS json FROM event_groups WHERE time_ms BETWEEN ? AND ? ORDER BY ABS(time_ms - ?) ASC LIMIT 100',
      report.timeMs - EVENT_TIME_WINDOW_MS, report.timeMs + EVENT_TIME_WINDOW_MS, report.timeMs
    );
    const matched = candidates.find(candidate =>
      Math.hypot(candidate.lat - report.lat, candidate.lng - report.lng) <= EVENT_DISTANCE_WINDOW_DEGREES
    );
    const now = Date.now();
    if (matched) {
      const event = safeJson<EarthquakeEvent | null>(matched.json, null);
      if (!event) return;
      const previous = event.reports.find(item => item.id === report.id);
      if (previous && (this.sameReport(previous, report) || !this.mayRewrite(previous, report))) { this.stat(report.source).skipped += 1; return; }
      if (!this.budget.allowsUpdate()) { this.stat(report.source).skipped += 1; return; }
      event.reports.push(report);
      event.reports.sort((left, right) => right.timeMs - left.timeMs);
      event.sources = [...new Set(event.reports.map(item => item.source))];
      Object.assign(event, event.reports[0], { eventKey: event.eventKey, sources: event.sources, reports: event.reports });
      this.exec(
        'UPDATE event_groups SET time_ms = ?, lat = ?, lng = ?, event_json = ?, updated_at = ? WHERE event_key = ?',
        event.timeMs, event.lat, event.lng, JSON.stringify(event), now, matched.event_key
      );
      this.exec('INSERT INTO report_map (report_id, event_key) VALUES (?, ?)', report.id, matched.event_key);
      this.lastReportWrite.set(report.id, Date.now());
      this.stat(report.source).inserted += 1;
      this.dataVersion += 1;
      return;
    }

    if (!this.budget.allowsInsert()) { this.stat(report.source).skipped += 1; return; }
    const eventKey = `eq_${report.id.replace(/[^a-zA-Z0-9_.-]/g, '_')}`;
    const event: EarthquakeEvent = { ...report, eventKey, sources: [report.source], reports: [report] };
    this.exec(
      'INSERT INTO event_groups (event_key, time_ms, lat, lng, event_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      eventKey, report.timeMs, report.lat, report.lng, JSON.stringify(event), now, now
    );
    this.exec('INSERT INTO report_map (report_id, event_key) VALUES (?, ?)', report.id, eventKey);
    this.lastReportWrite.set(report.id, Date.now());
    this.stat(report.source).inserted += 1;
    this.dataVersion += 1;
    if (!announce) return;
    if (announce) this.publishEvent(event, now);
  }

  private publishEvent(event: EarthquakeEvent, now: number) {
    this.exec('INSERT INTO announcements (event_key, event_json, created_at) VALUES (?, ?, ?)', event.eventKey, JSON.stringify(event), now);
    const sequence = this.latestSequence();
    this.streamClients.forEach(client => this.writeStream(client, `id: ${sequence}\nevent: earthquake\ndata: ${JSON.stringify(event)}\n\n`));
    this.socketClients.forEach(client => this.writeSocket(client, { type: 'earthquake', sequence, event }));
  }

  // A stored report is rewritten only for a material change, and not again within the cooldown.
  private mayRewrite(previous: EarthquakeReport, report: EarthquakeReport) {
    if (!isMaterialChange(previous, report)) return false;
    const last = this.lastReportWrite.get(report.id);
    return last === undefined || Date.now() - last >= REPORT_REWRITE_COOLDOWN_MS;
  }

  private sameReport(left: EarthquakeReport, right: EarthquakeReport) {
    return left.id === right.id
      && left.source === right.source
      && left.time === right.time
      && left.lat === right.lat
      && left.lng === right.lng
      && left.mag === right.mag
      && left.depth === right.depth
      && left.rawIntensity === right.rawIntensity
      && left.place === right.place;
  }

  private async ensureStationSocket() {
    if (this.stationSocket && (this.stationSocket.readyState === WebSocket.OPEN || this.stationSocket.readyState === WebSocket.CONNECTING)) return;
    if (this.stationConnecting) return this.stationConnecting;
    this.stationConnecting = (async () => {
      try {
        // This is an outgoing WebSocket client. Unlike an incoming client
        // connection, it is automatically accepted by the Workers runtime.
        const socket = new WebSocket(this.env.JPKREQ_WS_URL || 'wss://jpkreq.com:2053/ws?stationDelta=1');
        this.stationSocket = socket;
        this.stationSocketError = null;
        socket.addEventListener('message', event => this.ctx.waitUntil(this.handleStationMessage(String(event.data))));
        socket.addEventListener('close', () => {
          if (this.stationSocket === socket) this.stationSocket = null;
          this.stationSocketError = 'jpkreq WebSocket closed';
        });
        socket.addEventListener('error', () => {
          if (this.stationSocket === socket) this.stationSocket = null;
          this.stationSocketError = 'jpkreq WebSocket connection error';
        });
      } catch (error) {
        this.stationSocket = null;
        this.stationSocketError = error instanceof Error ? error.message : String(error);
      } finally {
        this.stationConnecting = null;
      }
    })();
    return this.stationConnecting;
  }

  private async handleStationMessage(text: string) {
    let payload: any;
    try { payload = JSON.parse(text); } catch { return; }
    const delta = createStationDelta();
    if (payload.STATIONS) this.stationMeta = payload.STATIONS;
    for (const group of ['KS', 'OR'] as const) {
      const update = payload[group];
      if (!update || !Array.isArray(update.mmi)) continue;
      this.updateIndexed(this.stationState[group], update.idx, update.mmi, delta[group]);
    }
    const japan = payload.BO;
    if (japan) {
      for (const field of ['shindo', 'pga', 'ignored', 'detection'] as const) {
        if (Array.isArray(japan[field])) this.updateIndexed(this.stationState.BO[field], undefined, japan[field], delta.BO[field]);
        if (Array.isArray(japan.patch?.[field])) {
          const patch = japan.patch[field];
          for (let index = 0; index + 1 < patch.length; index += 2) {
            const position = Number(patch[index]);
            const value = patch[index + 1];
            if (!Number.isInteger(position) || position < 0 || Object.is(this.stationState.BO[field][position], value)) continue;
            this.stationState.BO[field][position] = value;
            delta.BO[field].push(position, value);
          }
        }
      }
    }
    if (hasDelta(delta)) this.mergePendingDelta(delta);
    const needsSnapshot = this.lastStationFrameAt === 0 || Date.now() - this.lastStationSnapshotAt >= STATION_SNAPSHOT_MS;
    if (needsSnapshot || (hasDelta(this.pendingStationDelta) && Date.now() - this.lastStationFrameAt >= STATION_FRAME_MIN_INTERVAL_MS)) {
      this.flushStationFrame(needsSnapshot);
    }
  }

  private updateIndexed(target: unknown[], indexes: unknown, values: unknown[], output: Array<number | unknown>) {
    values.forEach((value, offset) => {
      const position = Number(Array.isArray(indexes) ? indexes[offset] : offset);
      if (!Number.isInteger(position) || position < 0 || Object.is(target[position], value)) return;
      target[position] = value;
      output.push(position, value);
    });
  }

  private mergePendingDelta(delta: StationDelta) {
    const merge = (target: Array<number | unknown>, source: Array<number | unknown>) => {
      const values = new Map<number, unknown>();
      for (let index = 0; index + 1 < target.length; index += 2) values.set(Number(target[index]), target[index + 1]);
      for (let index = 0; index + 1 < source.length; index += 2) values.set(Number(source[index]), source[index + 1]);
      target.splice(0, target.length, ...Array.from(values.entries()).flat());
    };
    merge(this.pendingStationDelta.KS, delta.KS);
    merge(this.pendingStationDelta.OR, delta.OR);
    for (const field of ['shindo', 'pga', 'ignored', 'detection'] as const) merge(this.pendingStationDelta.BO[field], delta.BO[field]);
  }

  private flushStationFrame(snapshot: boolean) {
    const now = Date.now();
    const frame: StationFrame = snapshot ? {
      t: now, kind: 'snapshot', KS: packSparse(this.stationState.KS), OR: packSparse(this.stationState.OR),
      BO: {
        shindo: packSparse(this.stationState.BO.shindo), pga: packSparse(this.stationState.BO.pga),
        ignored: packSparse(this.stationState.BO.ignored), detection: packSparse(this.stationState.BO.detection)
      }
    } : { t: now, kind: 'delta', ...this.pendingStationDelta };
    this.exec('INSERT OR REPLACE INTO station_frames (t, frame_json) VALUES (?, ?)', now, JSON.stringify(frame));
    this.lastStationFrameAt = now;
    if (snapshot) this.lastStationSnapshotAt = now;
    this.pendingStationDelta = createStationDelta();
    // Persist the full current state only alongside the one-minute snapshot.
    // The 3-second delta rows are enough for replay and this avoids three extra
    // SQLite writes for every frame on Cloudflare's free Durable Object tier.
    if (snapshot) this.setMetadata('station_bundle', { state: this.stationState, meta: this.stationMeta });
    this.prune(now);
  }

  private selectFrames(from: number): StationFrame[] {
    const baseline = this.rows<FrameRow>(
      "SELECT t, frame_json AS json FROM station_frames WHERE t < ? AND json_extract(frame_json, '$.kind') = 'snapshot' ORDER BY t DESC LIMIT 1", from
    )[0];
    const frames = this.rows<FrameRow>('SELECT t, frame_json AS json FROM station_frames WHERE t >= ? ORDER BY t ASC', from);
    return [...(baseline ? [baseline] : []), ...frames]
      .map(row => safeJson<StationFrame | null>(row.json, null))
      .filter((frame): frame is StationFrame => frame !== null);
  }

  private prune(now: number) {
    // Retention windows are days long, so checking every 15 s only re-reads the
    // whole table. Once per PRUNE_INTERVAL_MS is plenty.
    if (now - this.lastPruneAt < PRUNE_INTERVAL_MS) return;
    this.lastPruneAt = now;
    let removed = 0;
    const run = (sql: string, bindings: Array<string | number>) => {
      const deletion = this.ctx.storage.sql.exec(sql, ...bindings);
      deletion.toArray(); // finish the statement so rowsWritten is final
      this.budget.add(deletion.rowsWritten);
      removed += deletion.rowsWritten;
    };
    // Agencies that are no longer collected: delete their events once, not on every alarm.
    if (!this.getMetadata<boolean>('removed_sources_purged_v2')) {
      const purge = buildRemovedSourcesStatement();
      run(purge.sql, purge.bindings);
      this.setMetadata('removed_sources_purged_v2', true);
    }
    // Each agency keeps its own history window (see retention.ts), matching the
    // browser's direct-receive mode.
    buildPruneStatements(now).forEach(statement => run(statement.sql, statement.bindings));
    if (removed > 0) this.dataVersion += 1;
    if (removed > 0) this.exec('DELETE FROM report_map WHERE event_key NOT IN (SELECT event_key FROM event_groups)');
    this.exec('DELETE FROM announcements WHERE created_at < ?', now - EARTHQUAKE_RETENTION_MS);
  }
}
