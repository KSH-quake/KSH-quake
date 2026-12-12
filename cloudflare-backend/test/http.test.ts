import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCorsHeaders, parseAllowedOrigins, RateLimiter } from '../src/http.ts';

test('허용 출처: 설정이 없거나 비어 있으면 *', () => {
  assert.deepEqual(parseAllowedOrigins(undefined), ['*']);
  assert.deepEqual(parseAllowedOrigins(' , '), ['*']);
  assert.deepEqual(parseAllowedOrigins('https://a.example, https://b.example'), ['https://a.example', 'https://b.example']);
});

test('CORS: * 이면 모두 허용, 목록이면 목록에 있는 출처만 그대로 돌려준다', () => {
  assert.equal(buildCorsHeaders('https://x.example', '*').get('Access-Control-Allow-Origin'), '*');
  assert.equal(buildCorsHeaders(null, 'https://a.example').get('Access-Control-Allow-Origin'), '*');
  assert.equal(buildCorsHeaders('https://a.example', 'https://a.example,https://b.example').get('Access-Control-Allow-Origin'), 'https://a.example');
  assert.equal(buildCorsHeaders('https://evil.example', 'https://a.example').get('Access-Control-Allow-Origin'), null);
  assert.equal(buildCorsHeaders('https://a.example', 'https://a.example').get('Vary'), 'Origin');
});

test('요청 제한: 한도까지 허용하고 넘으면 남은 시간과 함께 거절, 창이 지나면 다시 허용', () => {
  const limiter = new RateLimiter(3, 60_000);
  const start = 1_000_000;
  for (let index = 0; index < 3; index += 1) assert.equal(limiter.hit('ip', start + index).allowed, true);
  const blocked = limiter.hit('ip', start + 10_000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 50);
  assert.equal(limiter.hit('other', start + 10_000).allowed, true, '다른 클라이언트는 영향 없음');
  assert.equal(limiter.hit('ip', start + 60_000).allowed, true);
});

test('요청 제한: 키가 너무 많아도 메모리를 묶어 둔다', () => {
  const limiter = new RateLimiter(1, 60_000, 10);
  for (let index = 0; index < 100; index += 1) limiter.hit(`ip-${index}`, 1_000 + index);
  assert.ok((limiter as unknown as { windows: Map<string, unknown> }).windows.size <= 10);
});
