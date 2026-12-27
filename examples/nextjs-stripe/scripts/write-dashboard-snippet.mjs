// Puts the code shown in the dashboard behind two more routes, so the build and the test check it too.
// Does nothing when this folder has been copied out of the Signal repository.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';

const source = new URL('../../../src/lib/snippets.js', import.meta.url);
if (existsSync(source)) {
  const { ROUTE_SNIPPETS, SNIPPETS } = await import(source);
  for (const [name, code] of [['dashboard-snippet', SNIPPETS.vercel.code], ['dashboard-route-snippet', ROUTE_SNIPPETS.vercel.code]]) {
    const folder = new URL(`../app/api/${name}/`, import.meta.url);
    mkdirSync(folder, { recursive: true });
    writeFileSync(new URL('route.ts', folder), `${code}\n`);
  }
}
