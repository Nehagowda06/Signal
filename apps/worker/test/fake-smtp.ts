import { createServer, type Socket } from 'node:net';

// Minimal local SMTP server for tests (no TLS: tests run with SMTP_TLS=none, or prove STARTTLS is REQUIRED by NOT
// advertising it). Records what the client sent; replies are scriptable. Never reachable beyond 127.0.0.1.

export interface SmtpReplies {
  /** Reply to the AUTH command. Default 235. */
  auth?: string;
  /** Reply to each RCPT TO. Default 250. */
  rcpt?: string;
  /** Reply to the end of DATA. Default 250. */
  data?: string;
  /** Accept the connection but never send the greeting. */
  silent?: boolean;
}

export interface SmtpCapture {
  auth: { user: string; pass: string }[];
  mailFrom: string[];
  rcpt: string[];
  data: string[];
  connections: number;
}

export interface FakeSmtp {
  port: number;
  replies: SmtpReplies;
  got: SmtpCapture;
  close(): Promise<void>;
}

export async function startFakeSmtp(replies: SmtpReplies = {}): Promise<FakeSmtp> {
  const got: SmtpCapture = { auth: [], mailFrom: [], rcpt: [], data: [], connections: 0 };
  const sockets = new Set<Socket>();
  const fake: FakeSmtp = { port: 0, replies, got, close: () => Promise.resolve() };

  const server = createServer((sock) => {
    got.connections += 1;
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    sock.on('error', () => sock.destroy());
    if (fake.replies.silent) return;
    sock.write('220 fake.test ESMTP\r\n');
    let buf = '';
    let inData = false;
    let data = '';
    let awaitingAuth = false;
    sock.on('data', (chunk: Buffer) => {
      buf += chunk.toString('latin1');
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          data += buf.slice(0, end);
          buf = buf.slice(end + 5);
          inData = false;
          got.data.push(data);
          data = '';
          sock.write(`${fake.replies.data ?? '250 2.0.0 queued as 1'}\r\n`);
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const up = line.toUpperCase();
        if (awaitingAuth) {
          awaitingAuth = false;
          recordAuth(line);
          sock.write(`${fake.replies.auth ?? '235 2.7.0 ok'}\r\n`);
        } else if (up.startsWith('EHLO') || up.startsWith('HELO')) {
          sock.write('250-fake.test\r\n250-AUTH PLAIN\r\n250 8BITMIME\r\n');
        } else if (up.startsWith('AUTH PLAIN')) {
          const rest = line.slice('AUTH PLAIN'.length).trim();
          if (rest === '') {
            awaitingAuth = true;
            sock.write('334 \r\n');
          } else {
            recordAuth(rest);
            sock.write(`${fake.replies.auth ?? '235 2.7.0 ok'}\r\n`);
          }
        } else if (up.startsWith('MAIL FROM:')) {
          got.mailFrom.push(line.slice('MAIL FROM:'.length).trim());
          sock.write('250 ok\r\n');
        } else if (up.startsWith('RCPT TO:')) {
          got.rcpt.push(line.slice('RCPT TO:'.length).trim());
          sock.write(`${fake.replies.rcpt ?? '250 ok'}\r\n`);
        } else if (up === 'DATA') {
          inData = true;
          sock.write('354 go\r\n');
        } else if (up === 'QUIT') {
          sock.end('221 bye\r\n');
        } else {
          sock.write('250 ok\r\n');
        }
      }
    });
  });

  function recordAuth(b64: string): void {
    const [, user = '', pass = ''] = Buffer.from(b64, 'base64').toString('utf8').split('\0');
    got.auth.push({ user, pass });
  }

  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  fake.port = (server.address() as { port: number }).port;
  fake.close = () => new Promise<void>((ok) => {
    for (const s of sockets) s.destroy();
    server.close(() => { ok(); });
  });
  return fake;
}

/** Header value of a captured DATA section (unfolded; first match). */
export function header(data: string, name: string): string | undefined {
  const head = data.split('\r\n\r\n')[0] ?? '';
  const unfolded = head.replace(/\r\n[ \t]+/g, ' ');
  const re = new RegExp(`^${name}:\\s*(.*)$`, 'im');
  return re.exec(unfolded)?.[1];
}
