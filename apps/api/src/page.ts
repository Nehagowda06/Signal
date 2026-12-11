import type { PageCursor } from '@signal/db';
import { PermanentError } from '@signal/shared';
import { z } from 'zod';

// Keyset paging helpers. The cursor is opaque to clients (base64url JSON) but NOT trusted: it is re-validated here on every
// request (exact shape, real timestamp, uuid). It only ever moves a position inside the caller's own tenant-scoped query, so
// tampering can at worst show other rows of the same project/environment (never another tenant's).

export const PAGE = { defaultLimit: 25, maxLimit: 100 } as const;

const MICROS_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const cursorShape = z
  .object({ at: z.string().regex(MICROS_UTC).refine((v) => !Number.isNaN(Date.parse(v))), id: z.uuid() })
  .strict();

export function encodeCursor(c: PageCursor): string {
  return Buffer.from(JSON.stringify({ at: c.at, id: c.id }), 'utf8').toString('base64url');
}

/** Malformed, oversized or tampered cursor → 400 invalid_request (one answer: no oracle). */
export function decodeCursor(raw: string): PageCursor {
  if (raw.length > 200) throw new PermanentError('invalid_request');
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw new PermanentError('invalid_request');
  }
  const r = cursorShape.safeParse(json);
  if (!r.success) throw new PermanentError('invalid_request');
  return r.data;
}

/** Query fragment every list shares. */
export const pageQuery = {
  limit: z.coerce.number().int().min(1).max(PAGE.maxLimit).default(PAGE.defaultLimit),
  cursor: z.string().min(1).max(200).optional(),
};

/** 'true'|'false' only (a typo is a 400, never a silently ignored filter). */
export const boolQuery = z.enum(['true', 'false']).transform((v) => v === 'true');

/** Keyset window from a validated list query. */
export const windowOf = (q: { limit: number; cursor?: string | undefined }): { after: PageCursor | undefined; limit: number } => ({
  after: q.cursor === undefined ? undefined : decodeCursor(q.cursor),
  limit: q.limit,
});

/** Query of a list with no filters. `.strict()`: an unknown parameter is a 400. */
export const listQuery = z.object({ ...pageQuery }).strict();

export function parseListQuery(input: unknown): z.infer<typeof listQuery> {
  const r = listQuery.safeParse(input);
  if (!r.success) throw new PermanentError('invalid_request');
  return r.data;
}

export const pageOf = <T, V>(p: { items: T[]; next: PageCursor | null }, view: (t: T) => V): { items: V[]; nextCursor: string | null } => ({
  items: p.items.map(view),
  nextCursor: p.next === null ? null : encodeCursor(p.next),
});
