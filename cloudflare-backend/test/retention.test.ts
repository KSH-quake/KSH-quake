import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { buildPruneStatements, eventHistoryDays, historyDaysFor } from '../src/retention.ts';

const DAY = 24 * 60 * 60 * 1000;

test('history windows match the browser: KMA 14 days, BGS/CWA/BMKG/INGV 30, everything else 7', () => {
  assert.equal(historyDaysFor('KMA'), 14);
  assert.equal(historyDaysFor('bgs'), 30);
  assert.equal(historyDaysFor('NIEP'), 7); // no longer collected
  assert.equal(historyDaysFor('USGS'), 7);
  assert.equal(historyDaysFor('CWA'), 30);
  assert.equal(historyDaysFor('BMKG'), 30);
  assert.equal(historyDaysFor('INGV'), 30);
  assert.equal(eventHistoryDays(['USGS', 'KMA']), 14);
  assert.equal(eventHistoryDays([]), 7);
});

test('pruning keeps each event for the longest window among its agencies', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE event_groups (event_key TEXT PRIMARY KEY, time_ms INTEGER NOT NULL, event_json TEXT NOT NULL)');
  const now = Date.UTC(2026, 11, 13);
  const add = (key: string, ageDays: number, sources: string[]) =>
    db.prepare('INSERT INTO event_groups VALUES (?, ?, ?)').run(key, now - ageDays * DAY, JSON.stringify({ sources }));
  add('usgs-6d', 6, ['USGS']);
  add('usgs-8d', 8, ['USGS']);
  add('kma-10d', 10, ['KMA']);
  add('kma-usgs-13d', 13, ['USGS', 'KMA']);
  add('kma-15d', 15, ['KMA']);
  add('bgs-20d', 20, ['BGS']);
  add('bgs-31d', 31, ['BGS']);
  add('bgs-usgs-29d', 29, ['USGS', 'BGS']);

  buildPruneStatements(now).forEach(({ sql, bindings }) => db.prepare(sql).run(...bindings));
  const kept = (db.prepare('SELECT event_key FROM event_groups ORDER BY event_key').all() as Array<{ event_key: string }>)
    .map(row => row.event_key);
  assert.deepEqual(kept, ['bgs-20d', 'bgs-usgs-29d', 'kma-10d', 'kma-usgs-13d', 'usgs-6d']);
});
