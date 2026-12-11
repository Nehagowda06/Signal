// Single-file builds (no imports in output: pasteable where a bundler cannot add deps) + type declarations.
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
// Optional argument: build somewhere else, so a second build never wipes `dist` under a running test.
const outDir = process.argv[2] === undefined ? `${root}dist` : resolve(process.argv[2]) + sep + 'dist';
rmSync(outDir, { recursive: true, force: true });

const variants = [
  { format: 'es', file: 'signal-sdk.mjs', minify: false },
  { format: 'es', file: 'signal-sdk.min.mjs', minify: true },
  { format: 'iife', file: 'signal-sdk.iife.js', minify: false }, // runtime-matrix harness (vm / script tag-less eval)
];
for (const v of variants) {
  await build({
    root,
    configFile: false,
    logLevel: 'warn',
    build: {
      target: 'es2022',
      minify: v.minify,
      outDir,
      emptyOutDir: false,
      sourcemap: false,
      lib: { entry: 'src/index.ts', formats: [v.format], name: 'SignalSDK', fileName: () => v.file },
    },
  });
}
// shell: true — pnpm is a .cmd shim on Windows, which execFileSync cannot exec directly (EINVAL).
// Command has no untrusted input (outDir comes from our own scripts and tests), given as one string so args aren't left unescaped under the shell.
execFileSync(`pnpm exec tsc -p tsconfig.build.json --outDir "${outDir}"`, { cwd: root, stdio: 'inherit', shell: true });
