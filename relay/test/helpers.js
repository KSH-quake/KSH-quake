'use strict';
// 테스트용 miniSEED 2 레코드 생성기(512바이트, 빅엔디안).
function buildRecord({ net = 'IV', sta = 'ACATE', loc = '', cha = 'HNZ', start = Date.UTC(2026, 11, 22, 12, 0, 0), rate = 100, encoding = 3, samples = [], dataWords = null }) {
  const buf = Buffer.alloc(512);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  buf.write('000001D', 0, 'latin1');
  buf.write(sta.padEnd(5), 8, 'latin1'); buf.write(loc.padEnd(2), 13, 'latin1'); buf.write(cha.padEnd(3), 15, 'latin1'); buf.write(net.padEnd(2), 18, 'latin1');
  const d = new Date(start);
  const doy = Math.floor((start - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000) + 1;
  view.setUint16(20, d.getUTCFullYear()); view.setUint16(22, doy); view.setUint8(24, d.getUTCHours()); view.setUint8(25, d.getUTCMinutes()); view.setUint8(26, d.getUTCSeconds());
  view.setUint16(28, (d.getUTCMilliseconds() * 10));
  view.setUint16(30, samples.length);
  view.setInt16(32, rate); view.setInt16(34, 1);
  view.setUint8(39, 1); view.setUint16(44, 64); view.setUint16(46, 48);
  view.setUint16(48, 1000); view.setUint16(50, 0); view.setUint8(52, encoding); view.setUint8(53, 1); view.setUint8(54, 9);
  if (encoding === 3) samples.forEach((v, i) => view.setInt32(64 + i * 4, v));
  else if (dataWords) dataWords.forEach((w, i) => view.setUint32(64 + i * 4, w >>> 0));
  return buf;
}
module.exports = { buildRecord };
