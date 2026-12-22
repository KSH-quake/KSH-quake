'use strict';
// miniSEED 2 레코드 해독기(의존성 없음). Steim1/Steim2, int16, int32, float32, float64 지원.

function readBtime(view, offset, little) {
  const year = view.getUint16(offset, little);
  const doy = view.getUint16(offset + 2, little);
  const hour = view.getUint8(offset + 4);
  const minute = view.getUint8(offset + 5);
  const second = view.getUint8(offset + 6);
  const fract = view.getUint16(offset + 8, little); // 0.0001초 단위
  const ms = Date.UTC(year, 0, 1) + ((doy - 1) * 86400 + hour * 3600 + minute * 60 + second) * 1000 + fract / 10;
  return { year, ms };
}

function sampleRate(factor, multiplier) {
  if (factor === 0) return 0;
  if (factor > 0 && multiplier > 0) return factor * multiplier;
  if (factor > 0 && multiplier < 0) return -factor / multiplier;
  if (factor < 0 && multiplier > 0) return -multiplier / factor;
  return 1 / (factor * multiplier);
}

function signed(value, bits) {
  const shift = 32 - bits;
  return (value << shift) >> shift;
}

function decodeSteim(view, start, length, version, little, numSamples) {
  const diffs = [];
  let x0 = 0;
  const frames = Math.floor(length / 64);
  for (let frame = 0; frame < frames; frame += 1) {
    const base = start + frame * 64;
    const nibbles = view.getUint32(base, little);
    for (let w = 1; w < 16; w += 1) {
      const word = view.getUint32(base + w * 4, little);
      if (frame === 0 && w === 1) { x0 = view.getInt32(base + w * 4, little); continue; }
      if (frame === 0 && w === 2) continue; // 역방향 적분 상수(Xn)
      const code = (nibbles >>> (30 - 2 * w)) & 3;
      if (code === 0) continue;
      if (version === 1) {
        if (code === 1) for (let k = 3; k >= 0; k -= 1) diffs.push(signed((word >>> (k * 8)) & 0xff, 8));
        else if (code === 2) for (let k = 1; k >= 0; k -= 1) diffs.push(signed((word >>> (k * 16)) & 0xffff, 16));
        else diffs.push(word | 0);
      } else if (code === 1) {
        for (let k = 3; k >= 0; k -= 1) diffs.push(signed((word >>> (k * 8)) & 0xff, 8));
      } else {
        const dnib = word >>> 30;
        const body = word & 0x3fffffff;
        let bits; let count;
        if (code === 2) { if (dnib === 1) { bits = 30; count = 1; } else if (dnib === 2) { bits = 15; count = 2; } else if (dnib === 3) { bits = 10; count = 3; } else continue; }
        else if (dnib === 0) { bits = 6; count = 5; } else if (dnib === 1) { bits = 5; count = 6; } else if (dnib === 2) { bits = 4; count = 7; } else continue;
        for (let k = count - 1; k >= 0; k -= 1) diffs.push(signed((body >>> (k * bits)) & ((1 << bits) - 1), bits));
      }
    }
  }
  const out = new Int32Array(Math.min(numSamples, diffs.length));
  if (out.length) {
    out[0] = x0;
    for (let i = 1; i < out.length; i += 1) out[i] = (out[i - 1] + diffs[i]) | 0;
  }
  return out;
}

function parseRecord(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 48) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // 바이트 순서: 연도가 1900~2100 사이로 읽히는 쪽을 택한다.
  let little = false;
  const yearBig = view.getUint16(20, false);
  if (yearBig < 1900 || yearBig > 2100) {
    const yearLittle = view.getUint16(20, true);
    if (yearLittle < 1900 || yearLittle > 2100) return null;
    little = true;
  }
  const text = (from, to) => buf.toString('latin1', from, to).replace(/[\s\0]+$/g, '').trim();
  const station = text(8, 13);
  const location = text(13, 15);
  const channel = text(15, 18);
  const network = text(18, 20);
  const { ms } = readBtime(view, 20, little);
  const numSamples = view.getUint16(30, little);
  const rate = sampleRate(view.getInt16(32, little), view.getInt16(34, little));
  const numBlockettes = view.getUint8(39);
  const dataOffset = view.getUint16(44, little);
  let blockette = view.getUint16(46, little);
  let encoding = null;
  let wordOrderLittle = little;
  let recordLength = buf.length;
  for (let i = 0; i < numBlockettes && blockette > 0 && blockette + 8 <= buf.length; i += 1) {
    const type = view.getUint16(blockette, little);
    const next = view.getUint16(blockette + 2, little);
    if (type === 1000) {
      encoding = view.getUint8(blockette + 4);
      wordOrderLittle = view.getUint8(blockette + 5) === 0;
      recordLength = 2 ** view.getUint8(blockette + 6);
    }
    blockette = next;
  }
  if (encoding === null || !dataOffset || numSamples === 0 || rate <= 0) return null;
  const length = Math.min(recordLength, buf.length) - dataOffset;
  let samples;
  if (encoding === 10 || encoding === 11) samples = decodeSteim(view, dataOffset, length, encoding === 10 ? 1 : 2, wordOrderLittle, numSamples);
  else if (encoding === 3) { samples = new Int32Array(numSamples); for (let i = 0; i < numSamples; i += 1) samples[i] = view.getInt32(dataOffset + i * 4, wordOrderLittle); }
  else if (encoding === 1) { samples = new Int32Array(numSamples); for (let i = 0; i < numSamples; i += 1) samples[i] = view.getInt16(dataOffset + i * 2, wordOrderLittle); }
  else if (encoding === 4) { samples = new Float32Array(numSamples); for (let i = 0; i < numSamples; i += 1) samples[i] = view.getFloat32(dataOffset + i * 4, wordOrderLittle); }
  else if (encoding === 5) { samples = new Float64Array(numSamples); for (let i = 0; i < numSamples; i += 1) samples[i] = view.getFloat64(dataOffset + i * 8, wordOrderLittle); }
  else return null;
  return { network, station, location, channel, startMs: ms, rate, samples };
}

module.exports = { parseRecord, sampleRate };
