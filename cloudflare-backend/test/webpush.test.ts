import test from 'node:test';
import assert from 'node:assert/strict';
import { b64urlDecode, b64urlEncode, encryptPayload, isAllowedPushEndpoint, vapidAuthorization } from '../src/webpush.ts';

const subtle = crypto.subtle;
const concat = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let o = 0; parts.forEach(p => { out.set(p, o); o += p.length; }); return out; };
const hkdf = async (salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number) => new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), len * 8));

// 구독자 쪽에서 RFC 8291대로 복호화해 암호화 결과가 규격과 맞는지 확인한다.
test('encrypted payload decrypts with the subscriber keys (RFC 8291 aes128gcm)', async () => {
  const ua = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const uaPublic = new Uint8Array(await subtle.exportKey('raw', ua.publicKey));
  const authSecret = crypto.getRandomValues(new Uint8Array(16));
  const message = new TextEncoder().encode(JSON.stringify({ title: '지진', body: 'M3.1 야마구치현 중부' }));

  const body = await encryptPayload(message, b64urlEncode(uaPublic), b64urlEncode(authSecret));
  const salt = body.slice(0, 16);
  assert.equal(new DataView(body.buffer, body.byteOffset).getUint32(16, false), 4096);
  assert.equal(body[20], 65);
  const asPublic = body.slice(21, 86);
  const cipher = body.slice(86);

  const asKey = await subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: asKey }, ua.privateKey, 256));
  const ikm = await hkdf(authSecret, shared, concat(new TextEncoder().encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, new TextEncoder().encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, new TextEncoder().encode('Content-Encoding: nonce\0'), 12);
  const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), cipher));
  assert.equal(plain[plain.length - 1], 2);
  assert.equal(new TextDecoder().decode(plain.slice(0, -1)), new TextDecoder().decode(message));
});

test('VAPID header carries a valid ES256 JWT for the push service origin', async () => {
  const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const jwk = await subtle.exportKey('jwk', pair.privateKey);
  const raw = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  const header = await vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', 'https://example.com', b64urlEncode(raw), jwk.d as string, 1_700_000_000_000);
  const match = header.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
  assert.ok(match);
  const [, h, c, s, k] = match;
  assert.equal(k, b64urlEncode(raw));
  const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(c)));
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.sub, 'https://example.com');
  assert.equal(claims.exp, 1_700_000_000 + 12 * 3600);
  const ok = await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, b64urlDecode(s), new TextEncoder().encode(`${h}.${c}`));
  assert.equal(ok, true);
});

test('only well-known push services are accepted as endpoints', () => {
  assert.equal(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/x'), true);
  assert.equal(isAllowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x'), true);
  assert.equal(isAllowedPushEndpoint('https://web.push.apple.com/x'), true);
  assert.equal(isAllowedPushEndpoint('https://evil.example.com/x'), false);
  assert.equal(isAllowedPushEndpoint('http://fcm.googleapis.com/x'), false);
  assert.equal(isAllowedPushEndpoint('https://googleapis.com.evil.com/x'), false);
  assert.equal(isAllowedPushEndpoint('not a url'), false);
});
