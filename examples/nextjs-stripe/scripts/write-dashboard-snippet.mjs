// Puts the code shown in the dashboard behind a second route, so the build and the test check it too.
// Does nothing when this folder has been copied out of the Signal repository.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';

const source = new URL('../../../src/lib/snippets.js', import.meta.url);
if (existsSync(source)) {
  const { SNIPPETS } = await import(source);
  const folder = new URL('../app/api/dashboard-snippet/', import.meta.url);
  mkdirSync(folder, { recursive: true });
  writeFileSync(new URL('route.ts', folder), `${SNIPPETS.vercel.code}\n`);
}
