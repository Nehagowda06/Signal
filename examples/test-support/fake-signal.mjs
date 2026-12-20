// Stand-in for Signal's ingest address, for the example tests: keeps what the SDK sends, answers 202.
import { createServer } from 'node:http';

export async function fakeSignal() {
  const records = [];
  const raw = [];
  const auth = new Set();
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      raw.push(body);
      auth.add(req.headers.authorization);
      records.push(...JSON.parse(body).records);
      res.writeHead(202, { 'content-type': 'application/json' }).end('{}');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    records,
    raw,
    auth,
    ofKind: (kind) => records.filter((record) => record.kind === kind),
    async until(predicate, ms = 8000) {
      const end = Date.now() + ms;
      while (!predicate(records)) {
        if (Date.now() > end) throw new Error(`fake Signal: still waiting after ${ms} ms, got ${records.map((r) => r.kind).join(',')}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Made at run time so no key-shaped text sits in the repository. */
export const testSettings = (ingestUrl) => ({
  SIGNAL_API_KEY: `sig_test_${'a'.repeat(43)}`,
  SIGNAL_INGEST_URL: ingestUrl,
  STRIPE_SECRET_KEY: `sk_test_${'b'.repeat(24)}`,
  STRIPE_WEBHOOK_SECRET: `whsec_${'c'.repeat(32)}`,
});

export async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export async function waitForHttp(url, ms = 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      await fetch(url);
      return;
    } catch (error) {
      if (Date.now() > end) throw new Error(`no server at ${url}`, { cause: error });
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
}
