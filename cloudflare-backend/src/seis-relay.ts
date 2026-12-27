import type { Env } from './types';

// 한국·일본 지진계(jpkreq)를 Worker가 대신 받아 브라우저로 전달한다.
// jpkreq 서버는 접속한 사이트의 Origin을 확인하는데, 브라우저는 Origin을 바꿀 수 없다.
// 이 서버의 개발자가 "Origin을 https://jpkreq.com 으로 해서 연결하라"고 안내해 준 방식이다(사용자 전달).
// 개발자가 허용을 철회하면 JPKREQ_ORIGIN 변수를 지우거나 이 경로를 제거한다.
const DEFAULT_UPSTREAM = 'wss://jpkreq.com:2053/ws?stationDelta=1';
const DEFAULT_ORIGIN = 'https://jpkreq.com';

const relayWebSocket = async (request: Request, target: string, origin: string): Promise<Response> => {
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return new Response('Expected a WebSocket upgrade', { status: 426 });
  }
  const upstreamUrl = target.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:');
  let upstream: WebSocket | null = null;
  try {
    const response = await fetch(upstreamUrl, {
      headers: { Upgrade: 'websocket', Origin: origin }
    });
    upstream = response.webSocket;
  } catch (error) {
    return new Response(`Upstream connection failed: ${error instanceof Error ? error.message : String(error)}`, { status: 502 });
  }
  if (!upstream) return new Response('Upstream did not accept the WebSocket', { status: 502 });

  const pair = new WebSocketPair();
  const [client, server] = Object.values(pair);
  upstream.accept();
  server.accept();

  const closeBoth = (code = 1000, reason = '') => {
    try { server.close(code === 1005 || code === 1006 ? 1000 : code, reason.slice(0, 120)); } catch { /* 이미 닫힘 */ }
    try { upstream!.close(1000, 'client closed'); } catch { /* 이미 닫힘 */ }
  };
  upstream.addEventListener('message', event => { try { server.send(event.data as string | ArrayBuffer); } catch { closeBoth(); } });
  upstream.addEventListener('close', event => closeBoth(event.code, event.reason));
  upstream.addEventListener('error', () => closeBoth(1011, 'upstream error'));
  server.addEventListener('message', event => { try { upstream!.send(event.data as string | ArrayBuffer); } catch { closeBoth(); } });
  server.addEventListener('close', () => closeBoth());
  server.addEventListener('error', () => closeBoth());

  return new Response(null, { status: 101, webSocket: client });
};

export const seisRelayResponse = (request: Request, env: Env): Promise<Response> =>
  relayWebSocket(request, env.JPKREQ_WS_URL || DEFAULT_UPSTREAM, env.JPKREQ_ORIGIN || DEFAULT_ORIGIN);

// NYJquake(api.nyj36.xyz): 서버 개발자가 Origin을 https://page.nyj36.xyz 로 해서 연결해도 된다고 허락했다(사용자 전달, 2026-12-27).
const NYJ_UPSTREAM = 'wss://api.nyj36.xyz/';
const NYJ_ORIGIN = 'https://page.nyj36.xyz';
export const nyjRelayResponse = (request: Request, env: Env): Promise<Response> =>
  relayWebSocket(request, env.NYJ_WS_URL || NYJ_UPSTREAM, env.NYJ_ORIGIN || NYJ_ORIGIN);
