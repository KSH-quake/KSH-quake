const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class FakeWS {
  static instances = [];
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; this.l = {}; FakeWS.instances.push(this); }
  addEventListener(type, fn) { (this.l[type] ||= []).push(fn); }
  send(data) { this.sent.push(data); }
  close() { this.readyState = 3; }
  emit(type, event = {}) { (this.l[type] || []).forEach(fn => fn(event)); }
  open() { this.readyState = 1; this.emit('open'); }
}
FakeWS.CONNECTING = 0; FakeWS.OPEN = 1;

function load(extra = {}) {
  FakeWS.instances = [];
  const win = { ...extra };
  const sandbox = { window: win, WebSocket: FakeWS, console, setTimeout, clearTimeout, setInterval, clearInterval, Date, Math, JSON, Blob: class {}, fetch: () => new Promise(() => {}) };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(__dirname + '/../public/js/nyj-wss.js', 'utf8'), sandbox);
  return { win, sandbox };
}

test('NYJ flow: connect, greeting, nied reaches applyNiedReadings, unknown messages are counted', () => {
  const { win, sandbox } = load();
  const applied = [];
  sandbox.applyNiedReadings = list => { applied.push(list); return { matched: list.length, unmatched: 0 }; };
  win.KSH_NYJ.start();
  const ws = FakeWS.instances[0];
  assert.equal(ws.url, 'wss://api.nyj36.xyz/');
  ws.open();
  assert.equal(JSON.parse(ws.sent[0]).name, 'NYJquake');
  ws.emit('message', { data: '{"type":"success","message":"Successfully connected."}' });
  const now = Date.now();
  ws.emit('message', { data: JSON.stringify({ type: 'data', kind: 'stn', author: 'nied', originTime: now, stn: [{ c: 'AIC001', t: 0, s: -1.5 }] }) });
  assert.equal(applied.length, 1);
  assert.equal(win.KSH_NYJ.isFresh(), true);
  const status = win.KSH_NYJ.status();
  assert.equal(status.nied, 1);
  assert.equal(status.ignored, 1);
  assert.match(status.lastIgnored, /Successfully/);
  win.KSH_NYJ.stop();
});

test('NYJ flow: exptech author is dropped unless the ExpTech setting is on', () => {
  let wanted = false; const ingested = [];
  const { win } = load({ KSH_EXPTECH_RTS: { isWanted: () => wanted, ingest: list => ingested.push(list) } });
  win.KSH_NYJ.start();
  const ws = FakeWS.instances[0]; ws.open();
  const msg = t => JSON.stringify({ author: 'exptech', kind: 'stn', originTime: t, stn: [{ c: '1', p: 1, s: 0.2, lat: 23.5, long: 121 }] });
  ws.emit('message', { data: msg(Date.now()) });
  assert.equal(ingested.length, 0);
  wanted = true;
  ws.emit('message', { data: msg(Date.now() + 1000) });
  assert.equal(ingested.length, 1);
  win.KSH_NYJ.stop();
});
