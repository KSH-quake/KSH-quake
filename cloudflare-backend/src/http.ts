// Worker와 QuakeHub가 함께 쓰는 CORS·요청 제한 도구.

// 허용 출처 목록(쉼표 구분). 비어 있거나 설정이 없으면 공개 읽기 전용 API답게 '*'로 본다.
export const parseAllowedOrigins = (value: string | undefined): string[] => {
  const list = (value || '*').split(',').map(item => item.trim()).filter(Boolean);
  return list.length ? list : ['*'];
};

export const buildCorsHeaders = (origin: string | null, allowedValue: string | undefined): Headers => {
  const allowed = parseAllowedOrigins(allowedValue);
  const headers = new Headers({
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Last-Event-ID',
    'Vary': 'Origin'
  });
  if (!origin || allowed.includes('*')) headers.set('Access-Control-Allow-Origin', '*');
  else if (allowed.includes(origin)) headers.set('Access-Control-Allow-Origin', origin);
  return headers;
};

export type RateLimitResult = { allowed: boolean; retryAfterSeconds: number };

// 고정 창 방식의 간단한 요청 제한. Worker 인스턴스(isolate)마다 따로 세므로
// 전역 한도가 아니라 한 인스턴스를 과하게 두드리는 클라이언트를 막는 용도다.
export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;

  constructor(limit: number, windowMs: number, maxKeys = 5_000) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
  }

  hit(key: string, now: number = Date.now()): RateLimitResult {
    let entry = this.windows.get(key);
    if (!entry || now - entry.start >= this.windowMs) {
      if (this.windows.size >= this.maxKeys) this.prune(now);
      entry = { start: now, count: 0 };
      this.windows.set(key, entry);
    }
    entry.count += 1;
    if (entry.count <= this.limit) return { allowed: true, retryAfterSeconds: 0 };
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((entry.start + this.windowMs - now) / 1000)) };
  }

  private prune(now: number) {
    for (const [key, entry] of this.windows) {
      if (now - entry.start >= this.windowMs) this.windows.delete(key);
    }
    // 만료된 항목이 없는데도 가득 찼다면 가장 오래된 절반을 버려 메모리를 묶어 둔다.
    if (this.windows.size >= this.maxKeys) {
      let toDrop = Math.ceil(this.windows.size / 2);
      for (const key of this.windows.keys()) {
        if (toDrop-- <= 0) break;
        this.windows.delete(key);
      }
    }
  }
}
