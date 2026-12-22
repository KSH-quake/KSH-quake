'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { SeedlinkClient } = require('../lib/seedlink');
const { parseRecord } = require('../lib/mseed');
const { buildRecord } = require('./helpers');

test('모의 SeedLink 서버와 핸드셰이크하고 레코드를 받는다', async () => {
  const log = [];
  const server = net.createServer(socket => {
    let pending = '';
    socket.on('data', chunk => {
      pending += chunk.toString('latin1');
      let i;
      while ((i = pending.indexOf('\r\n')) >= 0) {
        const line = pending.slice(0, i); pending = pending.slice(i + 2); log.push(line);
        if (line === 'HELLO') socket.write('SeedLink v3.1\r\nTest Org\r\n');
        else if (line.startsWith('STATION BAD')) socket.write('ERROR\r\n');
        else if (line.startsWith('STATION') || line.startsWith('SELECT') || line === 'DATA') socket.write('OK\r\n');
        else if (line === 'END') {
          const rec = buildRecord({ samples: [5, 6, 7] });
          socket.write(Buffer.concat([Buffer.from('SL00000A', 'latin1'), rec]));
        }
      }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const client = new SeedlinkClient({ host: '127.0.0.1', port: server.address().port, replyTimeoutMs: 2000,
    stations: [{ network: 'IV', station: 'BAD', selectors: ['HNZ'] }, { network: 'IV', station: 'ACATE', selectors: ['HNZ'] }] });
  const received = await new Promise((resolve, reject) => {
    client.on('error', reject);
    client.on('record', (buffer, seq) => resolve({ buffer: Buffer.from(buffer), seq }));
    client.start();
  });
  client.stop(); server.close();
  assert.equal(received.seq, 10);
  assert.equal(client.accepted, 1);
  assert.deepEqual([...parseRecord(received.buffer).samples], [5, 6, 7]);
  assert.ok(log.includes('STATION ACATE IV') && log.includes('SELECT HNZ') && log.includes('END'));
});
