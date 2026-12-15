import { createHash, timingSafeEqual } from 'node:crypto';
import type { Logger } from '@signal/shared';

// The address a scheduler calls to run one tick. Own check, no session and no API key: the only way in is the bearer secret.
// Fails closed: no secret configured → 503, never open. Answers carry counts only, never data or error text.

export type TickRun = () => Promise<object>;

// The part of Node's request and response this needs (they satisfy it): no http module import, so no client can hide here (I9).
export interface TickRequest {
  method?: string | undefined;
  headers: { authorization?: string | string[] | undefined };
}
export interface TickResponse {
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  end(body: string): unknown;
}

const digest = (s: string): Buffer => createHash('sha256').update(s).digest();

export function tickHandler(o: { secret: string | null; run: TickRun; logger: Logger }): (req: TickRequest, res: TickResponse) => Promise<void> {
  const want = o.secret === null ? null : digest(o.secret);
  return async (req, res) => {
    const send = (status: number, body: object): void => {
      res.statusCode = status;
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      res.end(JSON.stringify(body));
    };
    if (want === null) {
      send(503, { error: 'not_configured' });
      return;
    }
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST');
      send(405, { error: 'method_not_allowed' });
      return;
    }
    const header = req.headers.authorization;
    const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : '';
    // Equal-length digests compared in constant time: neither the secret nor its length leaks.
    if (!timingSafeEqual(digest(token), want)) {
      send(401, { error: 'unauthorized' });
      return;
    }
    try {
      send(200, await o.run());
    } catch (err) {
      o.logger.error({ err }, 'tick failed');
      send(500, { error: 'tick_failed' });
    }
  };
}
