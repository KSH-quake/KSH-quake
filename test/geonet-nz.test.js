const test = require('node:test');
const assert = require('node:assert/strict');
const { parseStationText, decodeMseed, peakGal, intensityFromGal, pgaColor, pgaLabel } = require('../public/js/geonet-nz.js');

const STATIONS = [
    '#Network | Station | Location | Channel | Latitude | Longitude | Elevation | Depth | Azimuth | Dip | SensorDescription | Scale | ScaleFreq | ScaleUnits | SampleRate | StartTime | EndTime',
    'NZ|WEL|10|HNZ|-41.28|174.77|10|0|0|-90|accel|419430|1|M/S**2|200|2010-01-01T00:00:00|',
    'NZ|OLD|10|HNZ|-40.0|175.0|10|0|0|-90|accel|419430|1|M/S**2|200|2000-01-01T00:00:00|2005-01-01T00:00:00',
    'NZ|VEL|10|HNZ|-40.0|175.0|10|0|0|-90|vel|1000|1|M/S|100|2010-01-01T00:00:00|',
    'NZ|WEL|10|HNE|-41.28|174.77|10|0|0|0|accel|419430|1|M/S**2|200|2010-01-01T00:00:00|'
].join('\n');

test('station text keeps only live vertical acceleration channels', () => {
    const map = parseStationText(STATIONS, Date.UTC(2026, 11, 25));
    assert.deepEqual([...map.keys()], ['NZ.WEL.10']);
    assert.equal(map.get('NZ.WEL.10').scale, 419430);
});

// 512바이트 big-endian int32(인코딩 3) miniSEED 레코드 하나를 만든다.
function record(samples, { station = 'WEL', channel = 'HNZ', rate = 100, startSec = 5 } = {}) {
    const buf = new Uint8Array(512);
    const view = new DataView(buf.buffer);
    const put = (text, at, len) => { for (let i = 0; i < len; i += 1) buf[at + i] = i < text.length ? text.charCodeAt(i) : 32; };
    put('000001D ', 0, 8); put(station, 8, 5); put('10', 13, 2); put(channel, 15, 3); put('NZ', 18, 2);
    view.setUint16(20, 2026); view.setUint16(22, 359); view.setUint8(24, 8); view.setUint8(25, 0); view.setUint8(26, startSec);
    view.setUint16(30, samples.length); view.setInt16(32, rate); view.setInt16(34, 1);
    view.setUint8(39, 1); view.setUint16(44, 64); view.setUint16(46, 48);
    view.setUint16(48, 1000); view.setUint16(50, 0); view.setUint8(52, 3); view.setUint8(53, 1); view.setUint8(54, 9);
    samples.forEach((value, i) => view.setInt32(64 + i * 4, value));
    return buf;
}

test('miniSEED records are decoded and grouped per station', () => {
    const a = record([1, 2, 3, 4]);
    const b = record([9, 9], { channel: 'HNN' }); // 수평 성분은 건너뜀
    const joined = new Uint8Array(a.length + b.length); joined.set(a); joined.set(b, a.length);
    const series = decodeMseed(joined);
    assert.deepEqual([...series.keys()], ['NZ.WEL.10']);
    const points = series.get('NZ.WEL.10').points;
    assert.deepEqual(points.map(p => p.v), [1, 2, 3, 4]);
    assert.equal(points[1].t - points[0].t, 10);
    assert.equal(new Date(points[0].t).toISOString(), '2026-12-25T08:00:05.000Z');
});

test('peak acceleration removes the DC offset and converts counts to gal', () => {
    const scale = 1000; // counts per m/s²
    const points = Array.from({ length: 1000 }, (_, i) => ({ t: i * 10, v: 5000 + (i === 500 ? 500 : 0) }));
    const peak = peakGal(points, scale);
    assert.ok(peak.gal > 49 && peak.gal < 51, String(peak.gal)); // 0.5 m/s² ≈ 50 gal
    assert.equal(peakGal(points.slice(0, 20), scale), null);
});

test('instrumental intensity approximation follows 2·log10(gal)+0.94', () => {
    assert.ok(Math.abs(intensityFromGal(100) - 4.94) < 1e-9);
    assert.equal(intensityFromGal(0), -3);
    assert.equal(intensityFromGal(1e9), 7);
});

test('PGA colours and labels follow the Taiwan seismometer table', () => {
    assert.equal(pgaColor(0), 'transparent');
    assert.equal(pgaColor(0.001), '#0006D2');
    assert.equal(pgaColor(0.9), '#E9FF03');
    assert.equal(pgaColor(30), '#ff7300');
    assert.equal(pgaColor(900), '#B20000');
    assert.equal(pgaLabel(0.5), null);
    assert.equal(pgaLabel(0.8), '1');
    assert.equal(pgaLabel(79.9), '4');
    assert.equal(pgaLabel(80), '5-');
    assert.equal(pgaLabel(800), '7');
});
