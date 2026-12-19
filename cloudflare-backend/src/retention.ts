// How long each source's earthquakes are kept. The browser's direct-receive
// mode (api.js getSourceHistoryDays) and mergeReportsLikeBrowser use the same
// windows, so Cloudflare mode and direct mode show the same list.
const DAY_MS = 24 * 60 * 60 * 1_000;

export const HISTORY_DAYS_DEFAULT = 7;
// Agencies that are no longer collected: events reported only by them are deleted.
export const REMOVED_SOURCES = ['ETHZ', 'NIEP', 'KNMI', 'SSN', 'IRSC'];

export const HISTORY_DAYS_BY_SOURCE: Record<string, number> = { KMA: 14, BGS: 30, CWA: 30, BMKG: 30, INGV: 30, CNRST: 30, CRAAG: 30, INMT: 30, NRIAG: 30, SASN: 30, IOGA: 30, DJI: 30 };

export const historyDaysFor = (source: string): number =>
  HISTORY_DAYS_BY_SOURCE[source.toUpperCase()] ?? HISTORY_DAYS_DEFAULT;

// A merged event is kept for as long as the most generous window among the
// agencies that reported it, so a KMA report merged with a USGS one is not
// dropped at seven days while the KMA window is still open.
export const eventHistoryDays = (sources: string[]): number =>
  sources.reduce((days, source) => Math.max(days, historyDaysFor(source)), 0) || HISTORY_DAYS_DEFAULT;

const sourcesWithDays = (days: number) =>
  Object.entries(HISTORY_DAYS_BY_SOURCE).filter(([, value]) => value >= days).map(([source]) => source);

// SQL (and its bindings) that deletes events older than their window. Windows
// are applied from the longest to the shortest; each statement spares events
// reported by an agency whose window is still open.
export const buildPruneStatements = (now: number): Array<{ sql: string; bindings: Array<string | number> }> => {
  const windows = [...new Set([HISTORY_DAYS_DEFAULT, ...Object.values(HISTORY_DAYS_BY_SOURCE)])].sort((a, b) => b - a);
  return windows.map((days, index) => {
    const longer = windows.slice(0, index);
    const protectedSources = longer.length ? sourcesWithDays(Math.min(...longer)) : [];
    const guard = protectedSources.length
      ? ` AND NOT EXISTS (SELECT 1 FROM json_each(event_groups.event_json, '$.sources') WHERE value IN (${protectedSources.map(() => '?').join(',')}))`
      : '';
    return {
      sql: `DELETE FROM event_groups WHERE time_ms < ?${guard}`,
      bindings: [now - days * DAY_MS, ...protectedSources]
    };
  });
};

// Deletes events reported only by agencies that are no longer collected. Run once, not on every cycle.
export const buildRemovedSourcesStatement = (): { sql: string; bindings: string[] } => ({
  sql: `DELETE FROM event_groups WHERE json_array_length(event_json, '$.sources') > 0 AND NOT EXISTS (SELECT 1 FROM json_each(event_groups.event_json, '$.sources') WHERE value NOT IN (${REMOVED_SOURCES.map(() => '?').join(',')}))`,
  bindings: [...REMOVED_SOURCES]
});

