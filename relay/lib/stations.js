'use strict';
// FDSN station 서비스(level=channel, format=text) 출력에서 관측소·채널 정보를 뽑는다.
// 열: Network | Station | Location | Channel | Latitude | Longitude | Elevation | Depth | Azimuth | Dip |
//     SensorDescription | Scale | ScaleFreq | ScaleUnits | SampleRate | StartTime | EndTime

function parseChannelText(text, now = Date.now()) {
  const channels = [];
  String(text || '').split(/\r?\n/).forEach(line => {
    if (!line || line.startsWith('#')) return;
    const c = line.split('|').map(part => part.trim());
    if (c.length < 15) return;
    const lat = Number(c[4]); const lng = Number(c[5]); const scale = Number(c[11]); const rate = Number(c[14]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !(scale > 0) || !(rate > 0)) return;
    if (c[16] && Number.isFinite(Date.parse(c[16])) && Date.parse(c[16]) < now) return;
    const units = c[13].toUpperCase();
    const kind = units.startsWith('M/S**2') || units === 'M/S2' ? 'acc' : (units.startsWith('M/S') ? 'vel' : null);
    if (!kind) return;
    channels.push({ network: c[0], station: c[1], location: c[2], channel: c[3], lat, lng, scale, units, kind, rate });
  });
  return channels;
}

// 관측소마다 수직(Z) 채널 하나를 고른다. 강진계(HN?/EN?)가 있으면 가속도, 없으면 광대역·단주기(HH?/BH?/EH?) 속도를 쓴다.
const PREFERENCE = ['HNZ', 'ENZ', 'HHZ', 'EHZ', 'BHZ', 'SHZ'];

function pickChannels(channels) {
  const byStation = new Map();
  channels.forEach(ch => {
    const rank = PREFERENCE.indexOf(ch.channel);
    if (rank < 0) return;
    const key = `${ch.network}.${ch.station}`;
    const known = byStation.get(key);
    if (!known || rank < known.rank) byStation.set(key, { rank, ch });
  });
  return [...byStation.values()].map(item => item.ch);
}

module.exports = { parseChannelText, pickChannels };
