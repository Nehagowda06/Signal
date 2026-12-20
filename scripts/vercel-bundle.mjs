// Build step of the three Vercel projects (docs/hosting-vercel.md). Bundles one entry into a single file and writes
// Vercel's Build Output folder, so the repo's extensionless TypeScript imports need no rewrite.
// Usage (cwd = the project's Root Directory): node <repo>/scripts/vercel-bundle.mjs api|worker|monitor
// Safe to re-run: the output folder is rebuilt from scratch each time.
import { createRequire } from 'node:module';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TARGETS = {
  api: { pkg: 'apps/api', entry: 'apps/api/src/vercel.ts', maxDuration: 30 },
  worker: { pkg: 'apps/worker', entry: 'apps/worker/src/vercel-core.ts', maxDuration: 60 },
  monitor: { pkg: 'apps/worker', entry: 'apps/worker/src/vercel-monitor.ts', maxDuration: 60 },
};

const name = process.argv[2];
const target = Object.hasOwn(TARGETS, name) ? TARGETS[name] : undefined;
if (!target) {
  console.error(`usage: vercel-bundle.mjs ${Object.keys(TARGETS).join('|')}`);
  process.exit(2);
}

const repo = resolve(fileURLToPath(import.meta.url), '..', '..');
// esbuild is a dev dependency of the package the entry lives in, so resolve it from there.
const esbuild = createRequire(resolve(repo, target.pkg, 'package.json'))('esbuild');

// The readiness check compares applied migrations with this list; the bundle has no migrations folder to read.
const migrationNames = readdirSync(resolve(repo, 'packages/db/migrations'))
  .filter((f) => f.endsWith('.sql'))
  .map((f) => f.slice(0, -4))
  .sort();
if (migrationNames.length === 0) throw new Error('no migrations found: refusing to build a bundle that cannot check readiness');

const out = resolve(process.cwd(), '.vercel', 'output');
const func = resolve(out, 'functions', 'index.func');
rmSync(out, { recursive: true, force: true });
mkdirSync(func, { recursive: true });

await esbuild.build({
  entryPoints: [resolve(repo, target.entry)],
  outfile: resolve(func, 'index.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  define: { __SIGNAL_MIGRATION_NAMES__: JSON.stringify(migrationNames) },
  tsconfig: resolve(repo, target.pkg, 'tsconfig.json'),
  // Some bundled CommonJS packages call require(); give them one.
  banner: { js: "import{createRequire as __signalRequire}from'node:module';const require=__signalRequire(import.meta.url);" },
  logLevel: 'warning',
});

writeFileSync(
  resolve(func, '.vc-config.json'),
  // Run next to the database (ADR 005, Singapore): the default US region made every query cross the Pacific.
  JSON.stringify({ runtime: 'nodejs22.x', handler: 'index.mjs', launcherType: 'Nodejs', maxDuration: target.maxDuration, regions: [process.env.SIGNAL_FUNCTION_REGION || 'sin1'] }),
);
// Every path goes to the one function (the tick address and the API's own routes alike).
writeFileSync(resolve(out, 'config.json'), JSON.stringify({ version: 3, routes: [{ src: '/(.*)', dest: '/index' }] }));
console.log(`bundled ${target.entry} -> ${func}`);
