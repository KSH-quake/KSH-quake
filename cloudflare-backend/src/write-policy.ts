// Durable Object SQLite on the free plan allows 100,000 rows written per day (and 5 million read).
// These helpers keep upstream churn (a feed rewording a place name, a magnitude flickering by 0.01)
// from turning into storage writes. They are pure so they can be tested without a Durable Object.
import type { EarthquakeReport } from './types.ts';

export const REPORT_REWRITE_COOLDOWN_MS = 5 * 60 * 1_000;
export const PRUNE_INTERVAL_MS = 10 * 60 * 1_000;
// Rows written per UTC day. Inserting a brand-new earthquake costs about 6 rows (event, its index, the
// report map and its index, the announcement and its index), an update about 1-2.
export const UPDATE_BUDGET_ROWS = 60_000;
export const TOTAL_BUDGET_ROWS = 85_000;

const differs = (left: number | null, right: number | null, tolerance: number) =>
  left === null || right === null ? left !== right : Math.abs(left - right) >= tolerance;

// True when a re-fetched report differs from the stored one in a way worth a write.
// Place text alone, float noise and sub-second time jitter are not.
export const isMaterialChange = (previous: EarthquakeReport, next: EarthquakeReport): boolean =>
  previous.source !== next.source
  || Math.abs(previous.timeMs - next.timeMs) > 5_000
  || Math.abs(previous.lat - next.lat) > 0.02
  || Math.abs(previous.lng - next.lng) > 0.02
  || differs(previous.mag, next.mag, 0.05)
  || differs(previous.depth, next.depth, 1)
  || (previous.rawIntensity ?? null) !== (next.rawIntensity ?? null);

export class WriteBudget {
  private day = '';
  rows = 0;
  private readonly clock: () => number;

  constructor(clock: () => number = Date.now) { this.clock = clock; }

  private roll() {
    const today = new Date(this.clock()).toISOString().slice(0, 10);
    if (today !== this.day) { this.day = today; this.rows = 0; }
  }

  add(rowsWritten: number) { this.roll(); this.rows += rowsWritten; }
  allowsUpdate(): boolean { this.roll(); return this.rows < UPDATE_BUDGET_ROWS; }
  allowsInsert(): boolean { this.roll(); return this.rows < TOTAL_BUDGET_ROWS; }
  snapshot() { this.roll(); return { day: this.day, rows: this.rows, updateBudget: UPDATE_BUDGET_ROWS, totalBudget: TOTAL_BUDGET_ROWS }; }
}
