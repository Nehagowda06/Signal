import { assertProjectAccess, withUserTx, type Pool, type ProjectRecord } from '@signal/db';
import { PermanentError } from '@signal/shared';
import type { FastifyRequest, RouteOptions } from 'fastify';
import { z } from 'zod';
import type { App } from './app';
import { authOf } from './auth/plugin';

/**
 * Every route MUST declare config.authz. Missing → app refuses to boot (onReady) and CI test fails.
 *   public            no credentials (health only)
 *   dashboard         Supabase JWT (authn); no resource id
 *   ingest            API key (Bearer sig_…) on the ingest scope; never a JWT, never dashboard data
 *   dashboard:project JWT + :projectId ownership via assertProjectAccess (hook attached HERE, not per handler)
 *   internal          operator bearer token (METRICS_TOKEN); counts only, no tenant data
 */
export type Authz = 'public' | 'ingest' | 'dashboard' | 'dashboard:project' | 'internal';

declare module 'fastify' {
  interface FastifyContextConfig {
    authz?: Authz;
  }
}

export interface RouteDecl {
  method: string;
  url: string;
  authz: Authz | undefined;
}

const tables = new WeakMap<object, RouteDecl[]>();
const projects = new WeakMap<FastifyRequest, ProjectRecord>();

/** Routes registered so far (test/CI introspection). */
export function routeTable(app: object): readonly RouteDecl[] {
  return tables.get(app) ?? [];
}

/** Project the caller owns (set by the choke-point hook). Throws if route is not 'dashboard:project'. */
export function projectOf(req: FastifyRequest): ProjectRecord {
  const p = projects.get(req);
  if (!p) throw new PermanentError('internal_error', { message: 'route missing project access check' });
  return p;
}

const projectIdSchema = z.uuid();

export function installAuthz(app: App, pool: Pool): void {
  const decls: RouteDecl[] = [];
  tables.set(app, decls);

  const projectAccess = async (req: FastifyRequest): Promise<void> => {
    const id = projectIdSchema.safeParse((req.params as { projectId?: unknown }).projectId);
    if (!id.success) throw new PermanentError('not_found'); // malformed id looks like unknown id
    const { userId } = authOf(req);
    projects.set(req, await withUserTx(pool, userId, (tx) => assertProjectAccess(tx, id.data)));
  };

  app.addHook('onRoute', (route: RouteOptions) => {
    const authz = route.config?.authz;
    decls.push({ method: String(route.method), url: route.url, authz });
    if (authz === 'dashboard:project') {
      const existing = route.preHandler === undefined ? [] : Array.isArray(route.preHandler) ? route.preHandler : [route.preHandler];
      route.preHandler = [projectAccess, ...existing];
    }
  });

  app.addHook('onReady', () => {
    const missing = decls.filter((d) => d.authz === undefined).map((d) => `${d.method} ${d.url}`);
    if (missing.length > 0) throw new Error(`routes without authz declaration: ${missing.join(', ')}`);
  });
}
