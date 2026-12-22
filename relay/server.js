'use strict';
// KSH QUAKE 실시간 파형 중계 서버.
// SeedLink에서 이탈리아 등 관측소 파형을 받아 관측점별 계기진도(MMI 근사)를 계산하고, WebSocket으로 1초마다 내보낸다.
const fs = require('node:fs');
const path = require('node:path');
const { WebSocketServer } = require('ws');
const { SeedlinkClient } = require('./lib/seedlink');
const { parseRecord } = require('./lib/mseed');
const { PeakTracker, mmiFromPga, mmiFromPgv } = require('./lib/intensity');
const { parseChannelText, pickChannels } = require('./lib/stations');

const config = JSON.parse(fs.readFileSync(path.join(__dirname, process.env.RELAY_CONFIG || 'config.json'), 'utf8'));
const PORT = Number(process.env.PORT || config.port || 8787);
const log = (...args) => console.log(new Date().toISOString(), ...args);

const trackers = new Map(); // "NET.STA" → { meta, tracker }
const clients = new Set();

async function loadStations(source) {
  const response = await fetch(source.stationUrl);
  if (!response.ok) throw new Error(`관측소 목록 HTTP ${response.status}: ${source.stationUrl}`);
  const channels = pickChannels(parseChannelText(await response.text()));
  return channels.slice(0, source.maxStations || 400);
}

async function runSource(source) {
  let channels;
  try { channels = await loadStations(source); } catch (error) { log(`[${source.name}]`, error.message); return setTimeout(() => runSource(source), 60_000); }
  log(`[${source.name}] 관측소 ${channels.length}곳 요청`);
  const byKey = new Map(channels.map(ch => [`${ch.network}.${ch.station}.${ch.channel}`, ch]));
  const client = new SeedlinkClient({
    host: source.host, port: source.port,
    stations: channels.map(ch => ({ network: ch.network, station: ch.station, selectors: [ch.channel] }))
  });
  client.on('ready', count => log(`[${source.name}] 수신 시작: ${count}곳 승인`));
  client.on('error', error => log(`[${source.name}] 오류:`, error.message));
  client.on('record', buffer => {
    const record = parseRecord(buffer);
    if (!record) return;
    const meta = byKey.get(`${record.network}.${record.station}.${record.channel}`);
    if (!meta) return;
    const key = `${meta.network}.${meta.station}`;
    let entry = trackers.get(key);
    if (!entry) { entry = { meta, tracker: new PeakTracker(), source: source.name }; trackers.set(key, entry); }
    // 계수(count) → 물리 단위(m/s 또는 m/s²) → cm 단위.
    entry.tracker.push(record.startMs, record.rate, record.samples, 100 / meta.scale);
  });
  client.on('close', () => { if (!client.stopped) { log(`[${source.name}] 연결 종료, 30초 뒤 재시도`); setTimeout(() => runSource(source), 30_000); } });
  client.start();
}

function snapshot() {
  const now = Date.now();
  const messages = [];
  for (const [key, { meta, tracker, source }] of trackers) {
    if (now - tracker.lastMs > 120_000) { trackers.delete(key); continue; } // 2분 넘게 끊긴 관측소는 뺀다.
    if (!tracker.warmedUp()) continue;
    const peak = tracker.peak();
    const mmi = meta.kind === 'acc' ? mmiFromPga(peak) : mmiFromPgv(peak);
    messages.push({
      type: `relay:${key}`, source, region: key, latitude: meta.lat, longitude: meta.lng,
      kind: meta.kind, mmi: Math.round(mmi * 10) / 10,
      pga: meta.kind === 'acc' ? peak : null, pgv: meta.kind === 'vel' ? peak : null
    });
  }
  return messages;
}

const wss = new WebSocketServer({ port: PORT });
wss.on('connection', socket => { clients.add(socket); socket.on('close', () => clients.delete(socket)); socket.on('error', () => clients.delete(socket)); });
setInterval(() => {
  if (!clients.size) return;
  const payload = JSON.stringify(snapshot());
  clients.forEach(socket => { if (socket.readyState === 1) socket.send(payload); });
}, 1000);

log(`WebSocket 대기: 포트 ${PORT}`);
config.sources.forEach(runSource);
