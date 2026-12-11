// Single-file builds (no imports in output: pasteable where a bundler cannot add deps) + type declarations.
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
rmSync(`${root}dist`, { recursive: true, force: true });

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
      emptyOutDir: false,
      sourcemap: false,
      lib: { entry: 'src/index.ts', formats: [v.format], name: 'SignalSDK', fileName: () => v.file },
    },
  });
}
// shell: true — pnpm is a .cmd shim on Windows, which execFileSync cannot exec directly (EINVAL).
// Static command (no untrusted input), given as one string so args aren't left unescaped under the shell.
execFileSync('pnpm exec tsc -p tsconfig.build.json', { cwd: root, stdio: 'inherit', shell: true });
