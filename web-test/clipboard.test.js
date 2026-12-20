import { describe, expect, it } from 'vitest';
import { copyText } from '../src/lib/clipboard';

function fakeDoc({ accepts = true, throws = false } = {}) {
  const added = [];
  const body = { appendChild: field => added.push(field) };
  return {
    added, body,
    querySelector: () => null,
    createElement: () => ({ style: {}, setAttribute() {}, select() {}, remove() { this.removed = true; } }),
    execCommand: () => { if (throws) throw new Error('blocked'); return accepts; },
  };
}
const refusing = { clipboard: { writeText: () => Promise.reject(new Error('NotAllowedError')) } };

describe('copyText', () => {
  it('uses the clipboard API when it works, without touching the page', async () => {
    const written = [];
    const doc = fakeDoc();
    expect(await copyText('abc', { nav: { clipboard: { writeText: async text => written.push(text) } }, doc })).toBe(true);
    expect(written).toEqual(['abc']);
    expect(doc.added).toEqual([]);
  });

  it('falls back to a selection copy when the API is refused or missing, and removes the text', async () => {
    for (const nav of [refusing, {}]) {
      const doc = fakeDoc();
      expect(await copyText('abc', { nav, doc })).toBe(true);
      expect(doc.added).toHaveLength(1);
      expect(doc.added[0]).toMatchObject({ value: 'abc', removed: true });
    }
  });

  it('says false when both ways fail, and still removes the text', async () => {
    for (const options of [{ accepts: false }, { throws: true }]) {
      const doc = fakeDoc(options);
      expect(await copyText('abc', { nav: refusing, doc })).toBe(false);
      expect(doc.added[0].removed).toBe(true);
    }
  });
});
