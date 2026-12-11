import { deleteAccount, listOwnAudit, withUserTx, type Pool } from '@signal/db';
import { PermanentError } from '@signal/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authOf } from '../auth/plugin';
import { pageQuery } from '../page';

export const auditQuery = z.object({ ...pageQuery }).strict();

// Cursor = the last audit id, opaque to clients. ≤18 digits keeps it inside bigint; tampering only moves a
// position within the caller's own rows.
const encodeAuditCursor = (id: string): string => Buffer.from(id, 'utf8').toString('base64url');
function decodeAuditCursor(raw: string): string {
  const id = Buffer.from(raw, 'base64url').toString('utf8');
  if (!/^\d{1,18}$/.test(id)) throw new PermanentError('invalid_request');
  return id;
}

export function meRoutes(scope: FastifyInstance, deps: { pool: Pool }): void {
  // Identity of the verified caller (own record only; nothing taken from query/body).
  scope.get('/v1/me', { config: { authz: 'dashboard' } }, (req) => {
    const a = authOf(req);
    return { id: a.userId, email: a.email };
  });

  // Delete own account: access ends at once; data purge and removal of the sign-in record follow in the worker.
  scope.delete('/v1/me', { config: { authz: 'dashboard' } }, async (req, reply) => {
    await withUserTx(deps.pool, authOf(req).userId, (tx) => deleteAccount(tx, req.id));
    return reply.status(202).send({ status: 'scheduled' });
  });

  // Own audit read: actions by the caller only. Newest first.
  scope.get('/v1/me/audit-log', { config: { authz: 'dashboard' } }, async (req) => {
    const q = auditQuery.safeParse(req.query);
    if (!q.success) throw new PermanentError('invalid_request');
    const before = q.data.cursor === undefined ? undefined : decodeAuditCursor(q.data.cursor);
    const page = await withUserTx(deps.pool, authOf(req).userId, (tx) => listOwnAudit(tx, { before, limit: q.data.limit }));
    return { items: page.items, nextCursor: page.next === null ? null : encodeAuditCursor(page.next) };
  });
}
