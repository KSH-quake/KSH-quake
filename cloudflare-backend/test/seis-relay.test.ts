import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seisRelayResponse } from '../src/seis-relay.ts';

test('the seismometer relay refuses plain HTTP requests', async () => {
  const response = await seisRelayResponse(new Request('https://example.test/api/seis-relay'), {} as never);
  assert.equal(response.status, 426);
});
