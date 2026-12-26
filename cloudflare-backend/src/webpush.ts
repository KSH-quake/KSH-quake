// Web Push(RFC 8030) 전송: VAPID(RFC 8292) 서명 + 본문 암호화(RFC 8291, aes128gcm).
// Workers에서 쓸 수 있게 WebCrypto만 사용한다(외부 라이브러리 없음).

export const b64urlEncode = (bytes: ArrayBuffer | Uint8Array): string => {
  const array = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  array.forEach(byte => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export const b64urlDecode = (text: string): Uint8Array => {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
};

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  parts.forEach(part => { out.set(part, offset); offset += part.length; });
  return out;
};

const text = (value: string) => new TextEncoder().encode(value);
const subtle = () => crypto.subtle;

const hkdf = async (salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> => {
  const key = await subtle().importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await subtle().deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
};

// 구독자 공개키(p256dh)와 auth 비밀값으로 payload를 암호화한다. 반환값이 HTTP 본문이다.
export const encryptPayload = async (payload: Uint8Array, p256dh: string, auth: string): Promise<Uint8Array> => {
  const uaPublic = b64urlDecode(p256dh);
  const authSecret = b64urlDecode(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('invalid p256dh key');
  if (authSecret.length < 16) throw new Error('invalid auth secret');

  const pair = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const asPublic = new Uint8Array(await subtle().exportKey('raw', pair.publicKey));
  const uaKey = await subtle().importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await subtle().deriveBits({ name: 'ECDH', public: uaKey }, pair.privateKey, 256));

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const ikm = await hkdf(authSecret, shared, concat(text('WebPush: info\0'), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, text('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, text('Content-Encoding: nonce\0'), 12);

  // 한 레코드: 본문 뒤에 마지막 레코드 표시(0x02)를 붙인다. 패딩은 쓰지 않는다.
  const plain = concat(payload, new Uint8Array([2]));
  const key = await subtle().importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: nonce }, key, plain));
  const header = new Uint8Array(21 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096, false);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, cipher);
};

// VAPID JWT(ES256). privateKey는 32바이트 d 값의 base64url, publicKey는 65바이트 비압축 점의 base64url.
export const vapidAuthorization = async (endpoint: string, subject: string, publicKey: string, privateKey: string, now = Date.now()): Promise<string> => {
  const pub = b64urlDecode(publicKey);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error('invalid VAPID public key');
  const key = await subtle().importKey('jwk', {
    kty: 'EC', crv: 'P-256', d: privateKey, x: b64urlEncode(pub.slice(1, 33)), y: b64urlEncode(pub.slice(33, 65)), ext: true
  }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const header = b64urlEncode(text(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64urlEncode(text(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const signature = new Uint8Array(await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, key, text(`${header}.${claims}`)));
  return `vapid t=${header}.${claims}.${b64urlEncode(signature)}, k=${publicKey}`;
};

export type PushSubscriptionInput = { endpoint: string; p256dh: string; auth: string };
export type VapidConfig = { subject: string; publicKey: string; privateKey: string };

// 브라우저가 쓰는 대표 푸시 서비스만 허용한다(임의 주소로 서버가 POST하게 만들지 못하도록).
export const isAllowedPushEndpoint = (endpoint: string): boolean => {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || endpoint.length > 1000) return false;
    const host = url.hostname.toLowerCase();
    return ['googleapis.com', 'mozilla.com', 'push.apple.com', 'windows.com', 'microsoft.com'].some(suffix => host === suffix || host.endsWith(`.${suffix}`));
  } catch { return false; }
};

export type PushResult = { ok: boolean; status: number; gone: boolean };

export const sendWebPush = async (sub: PushSubscriptionInput, payload: unknown, vapid: VapidConfig, options: { ttl?: number; urgency?: 'normal' | 'high' } = {}): Promise<PushResult> => {
  const body = await encryptPayload(text(JSON.stringify(payload)), sub.p256dh, sub.auth);
  const authorization = await vapidAuthorization(sub.endpoint, vapid.subject, vapid.publicKey, vapid.privateKey);
  const response = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: authorization, 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
      TTL: String(options.ttl ?? 3600), Urgency: options.urgency ?? 'high'
    },
    body
  });
  return { ok: response.ok, status: response.status, gone: response.status === 404 || response.status === 410 };
};

// 서버가 스스로 VAPID 키 쌍을 만든다(사용자가 키를 만들어 넣을 필요가 없도록). 개인키는 Durable Object 저장소 밖으로 나가지 않는다.
export const generateVapidKeys = async (): Promise<{ publicKey: string; privateKey: string }> => {
  const pair = await subtle().generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const jwk = await subtle().exportKey('jwk', pair.privateKey);
  const raw = new Uint8Array(await subtle().exportKey('raw', pair.publicKey));
  return { publicKey: b64urlEncode(raw), privateKey: jwk.d as string };
};
