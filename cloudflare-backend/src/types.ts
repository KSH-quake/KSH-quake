export type EarthquakeReport = {
  id: string;
  source: string;
  time: string;
  timeMs: number;
  lat: number;
  lng: number;
  mag: number | null;
  depth: number | null;
  rawIntensity: unknown;
  place: string;
  collectedAt: string;
};

export type EarthquakeEvent = EarthquakeReport & {
  eventKey: string;
  sources: string[];
  reports: EarthquakeReport[];
};

export type StationState = {
  KS: unknown[];
  OR: unknown[];
  BO: Record<'shindo' | 'pga' | 'ignored' | 'detection', unknown[]>;
};

export type StationDelta = {
  KS: Array<number | unknown>;
  OR: Array<number | unknown>;
  BO: Record<'shindo' | 'pga' | 'ignored' | 'detection', Array<number | unknown>>;
};

export type StationFrame = {
  t: number;
  kind: 'snapshot' | 'delta';
  KS: Array<number | unknown>;
  OR: Array<number | unknown>;
  BO: Record<'shindo' | 'pga' | 'ignored' | 'detection', Array<number | unknown>>;
};

export type SourceStatus = {
  ok: boolean;
  count?: number;
  updatedAt: string;
  error?: string;
  // Last time this source answered successfully, and how many polls in a row
  // have failed since. These make a silently stale source visible in /health.
  lastSuccessAt?: string;
  failures?: number;
};

export interface Env {
  QUAKE_HUB: DurableObjectNamespace;
  PUSH_HUB: DurableObjectNamespace;
  // Web Push(VAPID). 선택 사항: 없으면 PushHub가 키를 자동 생성해 저장한다. 직접 넣을 때는 시크릿으로만 넣는다.
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  ALLOWED_ORIGINS?: string;
  JPKREQ_WS_URL?: string;
  JPKREQ_ORIGIN?: string;
  NYJ_WS_URL?: string;
  NYJ_ORIGIN?: string;
}
