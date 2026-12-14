// MONITOR_DNS_SERVERS: the monitor asks the named server, not whatever the machine suggests.
import { createSocket, type Socket } from 'node:dgram';
import { parseMonitorWorkerConfig } from '@signal/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDnsResolver } from '../src/monitor/safe-fetch';

const base = { APP_ENV: 'test', MONITOR_DATABASE_URL: 'postgres://localhost/x' };
let server: Socket;
let address = '';

/** Answers every question with one A record, 93.184.216.34 (AAAA questions get an empty answer). */
beforeAll(async () => {
  server = createSocket('udp4');
  server.on('message', (query, peer) => {
    let end = 12;
    while (query[end] !== 0) end += (query[end] ?? 0) + 1;
    const question = query.subarray(12, end + 5);
    const isA = query.readUInt16BE(end + 1) === 1;
    const head = Buffer.alloc(12);
    head.writeUInt16BE(query.readUInt16BE(0), 0);
    head.writeUInt16BE(0x8180, 2);
    head.writeUInt16BE(1, 4);
    head.writeUInt16BE(isA ? 1 : 0, 6);
    const record = isA ? Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 93, 184, 216, 34]) : Buffer.alloc(0);
    server.send(Buffer.concat([head, question, record]), peer.port, peer.address);
  });
  await new Promise<void>((done) => { server.bind(0, '127.0.0.1', done); });
  address = `127.0.0.1:${server.address().port}`;
});
afterAll(() => {
  server.close();
});

describe('monitor DNS servers', () => {
  it('the resolver asks the server it was given', async () => {
    expect(await createDnsResolver(2000, [address]).resolve4('only-this-server-knows.test')).toEqual(['93.184.216.34']);
  });

  it('empty by default; IP addresses only', () => {
    expect(parseMonitorWorkerConfig(base).dnsServers).toEqual([]);
    expect(parseMonitorWorkerConfig({ ...base, MONITOR_DNS_SERVERS: '1.1.1.1, 8.8.8.8' }).dnsServers).toEqual(['1.1.1.1', '8.8.8.8']);
    for (const bad of ['dns.google', '1.1.1.1:53', '10.0.0.0/8', '1.1.1.1,1.0.0.1,8.8.8.8,8.8.4.4,9.9.9.9']) {
      expect(() => parseMonitorWorkerConfig({ ...base, MONITOR_DNS_SERVERS: bad }), bad).toThrow();
    }
  });
});
