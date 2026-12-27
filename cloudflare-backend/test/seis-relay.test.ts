import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seisRelayResponse } from '../src/seis-relay.ts';

test('the seismometer relay refuses plain HTTP requests', async () => {
  const response = await seisRelayResponse(new Request('https://example.test/api/seis-relay'), {} as never);
  assert.equal(response.status, 426);
});

test('the NYJquake relay also refuses plain HTTP requests', async () => {
  const { nyjRelayResponse } = await import('../src/seis-relay.ts');
  const response = await nyjRelayResponse(new Request('https://example.test/api/nyj-relay'), {} as never);
  assert.equal(response.status, 426);
});
