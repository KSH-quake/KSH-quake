import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCwaReportId, isKmaStamp } from '../src/relay.ts';

test('relay parameters are validated before anything is fetched', () => {
  assert.equal(isKmaStamp('20261210205826'), true);
  assert.equal(isKmaStamp('2026121020582'), false);
  assert.equal(isKmaStamp('../../etc/passwd'), false);
  assert.equal(isKmaStamp(null), false);
  assert.equal(isCwaReportId('115000-2026-1211-065948'), true);
  assert.equal(isCwaReportId('115000/../x'), false);
  assert.equal(isCwaReportId('a'), false);
  assert.equal(isCwaReportId(null), false);
});
