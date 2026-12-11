import type { FastifyInstance } from 'fastify';
import { authOf } from '../auth/plugin';

export function meRoutes(scope: FastifyInstance): void {
  // Identity of the verified caller (own record only; nothing taken from query/body).
  scope.get('/v1/me', { config: { authz: 'dashboard' } }, (req) => {
    const a = authOf(req);
    return { id: a.userId, email: a.email };
  });
}
