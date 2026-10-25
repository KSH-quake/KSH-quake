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
};

export interface Env {
  QUAKE_HUB: DurableObjectNamespace;
  ALLOWED_ORIGINS?: string;
  JPKREQ_WS_URL?: string;
}
