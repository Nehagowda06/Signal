import { describe, expect, it } from 'vitest';
import { isDeniedHostname, isPublicAddress, parseIPv4, parseIPv6, validateTargetUrl } from '../src/net';

const ports = [80, 443];
const check = (u: string) => validateTargetUrl(u, { allowedPorts: ports });
const rejected = (u: string): string | null => {
  const r = check(u);
  return r.ok ? null : r.reason;
};

describe('IPv4 classification (every blocked range: both edges blocked, neighbours public)', () => {
  const blocked: [string, string][] = [
    ['0.0.0.0', '0.255.255.255'], ['10.0.0.0', '10.255.255.255'], ['100.64.0.0', '100.127.255.255'], ['127.0.0.0', '127.255.255.255'],
    ['169.254.0.0', '169.254.255.255'], ['172.16.0.0', '172.31.255.255'], ['192.0.0.0', '192.0.0.255'], ['192.0.2.0', '192.0.2.255'],
    ['192.88.99.0', '192.88.99.255'], ['192.168.0.0', '192.168.255.255'], ['198.18.0.0', '198.19.255.255'], ['198.51.100.0', '198.51.100.255'],
    ['203.0.113.0', '203.0.113.255'], ['224.0.0.0', '239.255.255.255'], ['240.0.0.0', '255.255.255.255'],
  ];
  for (const [lo, hi] of blocked) {
    it(`${lo} – ${hi}`, () => {
      expect(isPublicAddress(lo)).toBe(false);
      expect(isPublicAddress(hi)).toBe(false);
    });
  }
  it('neighbours of the edges are public', () => {
    for (const a of ['9.255.255.255', '11.0.0.0', '100.63.255.255', '100.128.0.0', '126.255.255.255', '128.0.0.0', '169.253.255.255', '169.255.0.0',
      '172.15.255.255', '172.32.0.0', '192.0.1.0', '192.0.3.0', '192.167.255.255', '192.169.0.0', '198.17.255.255', '198.20.0.0', '223.255.255.255', '8.8.8.8', '1.1.1.1', '93.184.216.34']) {
      expect(isPublicAddress(a), a).toBe(true);
    }
  });
  it('strict parser: leading zeros / octal / hex / short forms are not dotted quads', () => {
    for (const a of ['01.2.3.4', '1.2.3', '1.2.3.4.5', '256.1.1.1', '1.2.3.-4', '0x7f.0.0.1', '1.2.3.4 ', '']) expect(parseIPv4(a), a).toBeNull();
    expect(isPublicAddress('01.2.3.4')).toBe(false); // unparsable → never "public"
  });
});

describe('IPv6 classification (allow-only global unicast 2000::/3 minus specials)', () => {
  const blocked = ['::', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:169.254.169.254', '64:ff9b::7f00:1', '64:ff9b::8.8.8.8', '64:ff9b:1::1',
    '100::1', '2001::1', '2001:1::1', '2001:1ff::1', '2001:db8::1', '2002:7f00:1::1', '2002::', 'fc00::1', 'fd00:ec2::254', 'fe80::1', 'fec0::1', 'ff02::1',
    '3fff::1', '::7f00:1', '1::1', '4000::1', 'fe80::1%eth0', ':::', '1:2:3:4:5:6:7:8:9', '12345::1', 'g::1', ''];
  for (const a of blocked) it(`blocked/invalid: ${a}`, () => { expect(isPublicAddress(a)).toBe(false); });
  for (const a of ['2606:4700:4700::1111', '2001:4860:4860::8888', '2a00:1450:4001:81b::200e', '2001:200::1', '::ffff:8.8.8.8', '::ffff:808:808']) {
    it(`public: ${a}`, () => { expect(isPublicAddress(a)).toBe(true); });
  }
  it('parser: compression + embedded IPv4', () => {
    expect(parseIPv6('::1')).toBe(1n);
    expect(parseIPv6('1::')).toBe(1n << 112n);
    expect(parseIPv6('::ffff:1.2.3.4')).toBe(0xffff01020304n);
    expect(parseIPv6('1:2:3:4:5:6:7:8')).not.toBeNull();
    expect(parseIPv6('1::2::3')).toBeNull();
  });
});

describe('hostname deny list', () => {
  it.each(['localhost', 'LOCALHOST', 'localhost.', 'localhost..', 'a.localhost', 'a.b.localhost.', 'printer.local', 'db.internal', 'metadata.google.internal.',
    'host.localdomain', 'metadata', 'instance-data', 'router.lan', 'x.home.arpa', 'wiki.corp', 'intranet', 'x.intranet', '', 'a'.repeat(254)])('denied: %s', (h) => {
    expect(isDeniedHostname(h)).toBe(true);
  });
  it.each(['example.com', 'api.example.com', 'example.com.', 'xn--nxasmq6b.example', 'localhost.example.com', 'notlocal.com', 'internal.example.com'])('allowed: %s', (h) => {
    expect(isDeniedHostname(h)).toBe(false);
  });
});

describe('validateTargetUrl: SSRF corpus (parse first, judge the normalized host)', () => {
  const bad: [string, string][] = [
    // alternative IPv4 spellings → WHATWG normalizes to 127.0.0.1 / 169.254.169.254 → ip_blocked
    ['http://2130706433/', 'ip_blocked'], ['http://0x7f000001/', 'ip_blocked'], ['http://0x7f.1/', 'ip_blocked'], ['http://017700000001/', 'ip_blocked'],
    ['http://127.1/', 'ip_blocked'], ['http://127.0.1/', 'ip_blocked'], ['http://0/', 'ip_blocked'], ['http://0.0.0.0/', 'ip_blocked'],
    ['http://2852039166/', 'ip_blocked'], ['http://0xa9fea9fe/', 'ip_blocked'], ['http://169.254.169.254/latest/meta-data/', 'ip_blocked'],
    ['http://10.0.0.1/', 'ip_blocked'], ['http://192.168.1.1/', 'ip_blocked'], ['http://172.16.0.1/', 'ip_blocked'], ['http://100.64.0.1/', 'ip_blocked'],
    ['http://127.0.0.1.:80/', 'ip_blocked'], ['https://0177.0.0.1/', 'ip_blocked'],
    // IPv6 literals
    ['http://[::1]/', 'ip_blocked'], ['http://[::]/', 'ip_blocked'], ['http://[::ffff:127.0.0.1]/', 'ip_blocked'], ['http://[::ffff:7f00:1]/', 'ip_blocked'],
    ['http://[0:0:0:0:0:ffff:a00:1]/', 'ip_blocked'], ['http://[fd00:ec2::254]/', 'ip_blocked'], ['http://[fe80::1]/', 'ip_blocked'],
    ['http://[64:ff9b::7f00:1]/', 'ip_blocked'], ['http://[2002:7f00:1::]/', 'ip_blocked'], ['http://[2001:db8::1]/', 'ip_blocked'],
    // names
    ['http://localhost/', 'host_denied'], ['http://LocalHost./', 'host_denied'], ['http://foo.localhost/', 'host_denied'], ['http://printer.local/', 'host_denied'],
    ['http://metadata.google.internal/', 'host_denied'], ['http://metadata/', 'host_denied'], ['http://intranet/', 'host_denied'],
    // userinfo / confusables: judged on the real host
    ['http://user@example.com/', 'userinfo'], ['http://user:pw@example.com/', 'userinfo'], ['http://example.com@127.0.0.1/', 'userinfo'],
    ['http://127.0.0.1\\@example.com/', 'ip_blocked'], ['http://127.0.0.1#@example.com/', 'ip_blocked'], ['http://127.0.0.1?@example.com/', 'ip_blocked'],
    // scheme
    ['file:///etc/passwd', 'scheme'], ['ftp://example.com/', 'scheme'], ['gopher://example.com/', 'scheme'], ['javascript:alert(1)', 'scheme'],
    ['data:text/plain,hi', 'scheme'], ['ws://example.com/', 'scheme'],
    // port
    ['http://example.com:22/', 'port'], ['http://example.com:8080/', 'port'], ['https://example.com:6379/', 'port'], ['http://example.com:0/', 'port'],
    // malformed
    ['', 'invalid_url'], ['not a url', 'invalid_url'], ['http://', 'invalid_url'], ['//example.com', 'invalid_url'], ['http://exa mple.com/', 'invalid_url'],
    [`http://example.com/${'a'.repeat(2100)}`, 'invalid_url'],
  ];
  for (const [u, why] of bad) it(`${u.slice(0, 60)} → ${why}`, () => { expect(rejected(u)).toBe(why); });

  it('accepts public targets; reports the normalized host/port; default ports by scheme', () => {
    const a = check('https://API.Example.com/health?x=1');
    expect(a).toMatchObject({ ok: true, hostname: 'api.example.com', port: 443, literal: null });
    expect(check('http://example.com/')).toMatchObject({ ok: true, port: 80 });
    expect(check('http://example.com./')).toMatchObject({ ok: true, hostname: 'example.com' });
    expect(check('http://8.8.8.8/')).toMatchObject({ ok: true, literal: { family: 4, address: '8.8.8.8' } });
    expect(check('https://[2606:4700:4700::1111]/')).toMatchObject({ ok: true, literal: { family: 6 } });
    expect(check('http://134744072/')).toMatchObject({ ok: true, hostname: '8.8.8.8' }); // decimal form of a PUBLIC ip is fine
  });

  it('test-only override: private literals / names allowed ONLY when allowPrivate is passed', () => {
    expect(validateTargetUrl('http://127.0.0.1:8080/', { allowedPorts: [8080], allowPrivate: true }).ok).toBe(true);
    expect(validateTargetUrl('http://localhost:8080/', { allowedPorts: [8080], allowPrivate: true }).ok).toBe(true);
    expect(validateTargetUrl('http://127.0.0.1:8080/', { allowedPorts: [8080] }).ok).toBe(false);
  });
});
