import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GITHUB_PART_MARK, GITHUB_SNIPPET, SNIPPETS } from '../src/lib/snippets';

/** Parses the code as an ES module without running it: imports are not resolved, redeclared names are errors. */
function syntaxErrors(code) {
  const dir = mkdtempSync(join(tmpdir(), 'signal-snippet-'));
  try {
    const file = join(dir, 'server.mjs');
    writeFileSync(file, code);
    const run = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    return run.status === 0 ? '' : run.stderr;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const part = GITHUB_SNIPPET.code.slice(GITHUB_SNIPPET.code.indexOf(GITHUB_PART_MARK));

describe('GitHub code next to the Stripe code', () => {
  it('has one marked part', () => {
    expect(GITHUB_SNIPPET.code.split(GITHUB_PART_MARK)).toHaveLength(2);
  });

  it('can be pasted under the Stripe server without a name clash', () => {
    expect(syntaxErrors(`${SNIPPETS.custom.code}\n\n${part}\n`)).toBe('');
  });

  it('is also a whole server on its own', () => {
    expect(syntaxErrors(`${GITHUB_SNIPPET.code}\n`)).toBe('');
  });

  it('would notice a clash', () => {
    expect(syntaxErrors(`${SNIPPETS.custom.code}\n\n${GITHUB_SNIPPET.code}\n`)).toContain('SyntaxError');
  });
});
