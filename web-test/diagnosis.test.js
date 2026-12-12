import { describe, expect, it } from 'vitest';
import { createApi } from '../src/lib/api-client';
import { PROBE_CLASSES, HYPOTHESIS_CONFIDENCE } from '../packages/shared/src/diagnosis';
import { CONFIDENCE_WORD, observedValue, PROBE_URL_MAX, PROBE_WORD, probeLine, probeUrlError } from '../src/lib/diagnosisForm';

describe('probe URL pre-check', () => {
  it.each(['https://abc.example.com/functions/v1/hook', 'http://example.com:8080/x', '  https://example.com/a  ', 'HTTPS://EXAMPLE.COM/x'])('accepts %s', (text) => {
    expect(probeUrlError(text)).toBeNull();
  });
  it.each([
    ['empty', '', /Enter/],
    ['blank', '   ', /Enter/],
    ['no scheme', 'example.com/hook', /full address/],
    ['ftp', 'ftp://example.com/x', /full address/],
    ['javascript scheme', 'javascript:alert(1)', /full address/],
    ['space inside', 'https://example.com/a b', /full address/],
    ['over the limit', `https://example.com/${'a'.repeat(PROBE_URL_MAX)}`, /longer than/],
  ])('refuses %s with a plain message', (_name, text, message) => {
    expect(probeUrlError(text)).toMatch(message);
  });
  it('the exact limit is allowed', () => {
    expect(probeUrlError(`https://e.co/${'a'.repeat(PROBE_URL_MAX - 13)}`)).toBeNull();
  });
});

describe('words for server enums', () => {
  it('every endpoint class and every confidence has a word (a new server value cannot show as blank)', () => {
    for (const cls of PROBE_CLASSES) expect(PROBE_WORD[cls], cls).toBeTruthy();
    for (const level of HYPOTHESIS_CONFIDENCE) expect(CONFIDENCE_WORD[level], level).toBeTruthy();
  });
  it('words are plain text and never say "certain" or "confirmed"', () => {
    for (const word of [...Object.values(PROBE_WORD), ...Object.values(CONFIDENCE_WORD)]) {
      expect(word).toMatch(/^[^`<>]*$/);
      expect(word).not.toMatch(/certain|confirmed|definitely/i);
    }
  });
  it('probeLine: class phrase, status and time; nothing for a missing status or time', () => {
    expect(probeLine({ class: 'not_found', status: 404, checkedAt: '2026-06-01T12:00:00.000Z' })).toMatch(/^answered 404 \(not found\) · status 404 · checked /);
    expect(probeLine({ class: 'pending', status: null, checkedAt: null })).toBe('waiting for the first run');
    expect(probeLine({ class: 'something_new', status: null, checkedAt: null })).toBe('something_new');
  });
  it('observedValue formats server times only; counts and words stay as they are', () => {
    expect(observedValue('2026-06-01T12:00:00.000Z')).not.toMatch(/T12/);
    for (const text of ['never', '3', '4 / 0 / 1', 'not set up', '2026-06-01T12:00:00.000Zextra']) expect(observedValue(text)).toBe(text);
  });
});

describe('generated client', () => {
  it('has the four diagnosis operations on the documented paths', async () => {
    const calls = [];
    const api = createApi(async (method, path, init) => { calls.push({ method, path, init }); return {}; });
    await api.getDiagnosis({ projectId: 'p/1', env: 'live' });
    await api.putDiagnosisProbe({ projectId: 'p1', env: 'live', body: { url: 'https://e.co/x' } });
    await api.runDiagnosisProbe({ projectId: 'p1', env: 'live' });
    await api.deleteDiagnosisProbe({ projectId: 'p1', env: 'live' });
    expect(calls.map(c => `${c.method} ${c.path}`)).toEqual([
      'GET /v1/projects/p%2F1/environments/live/diagnosis',
      'PUT /v1/projects/p1/environments/live/diagnosis/probe',
      'POST /v1/projects/p1/environments/live/diagnosis/probe/run',
      'DELETE /v1/projects/p1/environments/live/diagnosis/probe',
    ]);
    expect(calls[1].init.body).toEqual({ url: 'https://e.co/x' });
  });
});
