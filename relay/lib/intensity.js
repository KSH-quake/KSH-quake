'use strict';
// 관측점별 최대 진동을 추적하고 계기진도(MMI)로 근사한다.
// 환산식은 Worden 등(2012)의 PGA/PGV–MMI 관계를 쓴 근사값이며 공식 진도가 아니다.

function mmiFromPga(pgaCms2) {
  if (!(pgaCms2 > 0)) return 1;
  const log = Math.log10(pgaCms2);
  const mmi = log <= 1.57 ? 1.78 + 1.55 * log : -1.60 + 3.70 * log;
  return Math.max(1, Math.min(10, mmi));
}

function mmiFromPgv(pgvCms) {
  if (!(pgvCms > 0)) return 1;
  const log = Math.log10(pgvCms);
  const mmi = log <= 0.53 ? 3.78 + 1.47 * log : 2.89 + 3.16 * log;
  return Math.max(1, Math.min(10, mmi));
}

// 채널 하나의 샘플을 받아 최근 windowSec초 동안의 최대 진폭(물리 단위)을 낸다.
// 느린 이동평균(시정수 meanSec)을 빼서 직류 성분을 제거하고, warmupSec 동안은 값을 내지 않는다.
class PeakTracker {
  constructor({ windowSec = 10, meanSec = 30, warmupSec = 60 } = {}) {
    this.windowSec = windowSec;
    this.meanSec = meanSec;
    this.warmupSec = warmupSec;
    this.mean = null;
    this.firstMs = null;
    this.bins = new Map(); // 초 단위 → 그 초의 최대 |값|
    this.lastMs = 0;
  }

  push(startMs, rate, values, scale) {
    const dt = 1 / rate;
    const alpha = Math.min(1, dt / this.meanSec);
    for (let i = 0; i < values.length; i += 1) {
      const t = startMs + i * dt * 1000;
      const x = values[i] * scale;
      if (this.mean === null) { this.mean = x; this.firstMs = t; }
      this.mean += alpha * (x - this.mean);
      const bin = Math.floor(t / 1000);
      const magnitude = Math.abs(x - this.mean);
      if (magnitude > (this.bins.get(bin) || 0)) this.bins.set(bin, magnitude);
      if (t > this.lastMs) this.lastMs = t;
    }
    const oldest = Math.floor(this.lastMs / 1000) - this.windowSec;
    for (const key of this.bins.keys()) if (key < oldest) this.bins.delete(key);
  }

  warmedUp() { return this.firstMs !== null && this.lastMs - this.firstMs >= this.warmupSec * 1000; }

  peak() {
    let max = 0;
    for (const value of this.bins.values()) if (value > max) max = value;
    return max;
  }
}

module.exports = { mmiFromPga, mmiFromPgv, PeakTracker };
