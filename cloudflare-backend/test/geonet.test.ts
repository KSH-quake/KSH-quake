import test from 'node:test';
import assert from 'node:assert/strict';
import { waveformWindow, waveformUrl, WINDOW_LAG_MS, WINDOW_LENGTH_MS, WINDOW_STEP_MS } from '../src/geonet.ts';

test('waveform window is aligned to the step so every visitor shares one cache entry', () => {
  const a = waveformWindow(1_700_000_000_000);
  const b = waveformWindow(1_700_000_000_000 + 4_000);
  assert.equal(a.end % WINDOW_STEP_MS, 0);
  assert.equal(a.end - a.start, WINDOW_LENGTH_MS);
  assert.ok(a.end <= 1_700_000_000_000 - WINDOW_LAG_MS);
  assert.ok(b.end - a.end <= WINDOW_STEP_MS);
});

test('waveform URL asks the near-real-time dataselect for the vertical strong-motion channels', () => {
  const url = waveformUrl({ start: Date.UTC(2026, 11, 25, 8, 0, 0), end: Date.UTC(2026, 11, 25, 8, 0, 10) });
  assert.equal(url, 'https://service-nrt.geonet.org.nz/fdsnws/dataselect/1/query?network=NZ&channel=HNZ&starttime=2026-12-25T08:00:00&endtime=2026-12-25T08:00:10');
});
