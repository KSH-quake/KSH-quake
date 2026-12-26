// 푸시 알림용 VAPID 키 한 쌍을 만든다. 로컬 PC에서 실행하세요: node tools/generate-vapid.mjs
// 출력된 두 값을 Cloudflare Workers(ksh-quake-api) > Settings > Variables and Secrets 에 "Secret"으로 넣습니다.
//   VAPID_PUBLIC_KEY  = 공개키
//   VAPID_PRIVATE_KEY = 개인키   ← 비밀입니다. 저장소·채팅에 붙여 넣지 마세요.
// 또는 터미널에서: cd cloudflare-backend && npx wrangler secret put VAPID_PUBLIC_KEY (개인키도 같은 방식)
import { webcrypto as crypto } from 'node:crypto';

const b64url = bytes => Buffer.from(bytes).toString('base64url');
const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
console.log(`VAPID_PUBLIC_KEY=${b64url(publicKey)}`);
console.log(`VAPID_PRIVATE_KEY=${jwk.d}`);
