'use strict';
// SeedLink v3 클라이언트(다중 관측소 모드). 외부 의존성 없이 net 소켓만 쓴다.
const net = require('node:net');
const { EventEmitter } = require('node:events');

const PACKET = 520; // "SL" + 6자리 16진 순번 + 512바이트 miniSEED

class SeedlinkClient extends EventEmitter {
  // stations: [{ network, station, selectors: ['HNZ'] }]
  constructor({ host, port = 18000, stations, replyTimeoutMs = 8000 }) {
    super();
    Object.assign(this, { host, port, stations, replyTimeoutMs });
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.lines = [];
    this.waiter = null;
    this.streaming = false;
    this.stopped = false;
    this.accepted = 0;
  }

  start() {
    this.stopped = false;
    this.accepted = 0;
    this.streaming = false;
    this.buffer = Buffer.alloc(0);
    this.lines = [];
    this.socket = net.connect({ host: this.host, port: this.port });
    this.socket.setNoDelay(true);
    this.socket.on('data', chunk => this.onData(chunk));
    this.socket.on('error', error => this.emit('error', error));
    this.socket.on('close', () => { if (this.waiter) this.waiter(null); this.emit('close'); });
    this.socket.once('connect', () => { this.handshake().catch(error => { this.emit('error', error); this.stop(); }); });
  }

  stop() {
    this.stopped = true;
    if (this.socket) { this.socket.destroy(); this.socket = null; }
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (!this.streaming) {
      let index;
      while ((index = this.buffer.indexOf('\r\n')) >= 0) {
        this.lines.push(this.buffer.toString('latin1', 0, index));
        this.buffer = this.buffer.subarray(index + 2);
      }
      if (this.waiter && this.lines.length) { const resolve = this.waiter; this.waiter = null; resolve(this.lines.shift()); }
      // 핸드셰이크가 끝난 직후 같은 덩어리로 도착한 패킷도 처리한다.
      return;
    }
    this.drainPackets();
  }

  drainPackets() {
    while (this.buffer.length >= PACKET) {
      if (this.buffer[0] !== 0x53 || this.buffer[1] !== 0x4c) { // "SL"이 아니면 한 바이트씩 건너뛰며 재동기화
        const next = this.buffer.indexOf('SL', 1, 'latin1');
        this.buffer = next < 0 ? Buffer.alloc(0) : this.buffer.subarray(next);
        continue;
      }
      const sequence = parseInt(this.buffer.toString('latin1', 2, 8), 16);
      this.emit('record', this.buffer.subarray(8, PACKET), sequence);
      this.buffer = this.buffer.subarray(PACKET);
    }
  }

  nextLine(timeoutMs = this.replyTimeoutMs) {
    if (this.lines.length) return Promise.resolve(this.lines.shift());
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.waiter = null; resolve(undefined); }, timeoutMs);
      this.waiter = line => { clearTimeout(timer); resolve(line); };
    });
  }

  async command(text, { expectLines = 1, optional = false } = {}) {
    if (!this.socket) throw new Error('연결이 닫혔습니다.');
    this.socket.write(`${text}\r\n`);
    const replies = [];
    for (let i = 0; i < expectLines; i += 1) {
      const line = await this.nextLine(optional ? 3000 : this.replyTimeoutMs);
      if (line === null) throw new Error('서버가 연결을 닫았습니다.');
      if (line === undefined) { if (optional) break; throw new Error(`응답 시간 초과: ${text}`); }
      replies.push(line);
    }
    return replies;
  }

  async handshake() {
    await this.command('HELLO', { expectLines: 2 });
    for (const entry of this.stations) {
      if (this.stopped) return;
      const [stationReply] = await this.command(`STATION ${entry.station} ${entry.network}`);
      if (!/^OK/.test(stationReply)) continue;
      let selected = false;
      for (const selector of entry.selectors || []) {
        const [reply] = await this.command(`SELECT ${selector}`);
        if (/^OK/.test(reply)) selected = true;
      }
      if ((entry.selectors || []).length && !selected) continue;
      await this.command('DATA', { optional: true });
      this.accepted += 1;
    }
    this.socket.write('END\r\n');
    this.streaming = true;
    this.emit('ready', this.accepted);
    this.drainPackets();
  }
}

module.exports = { SeedlinkClient, PACKET };
