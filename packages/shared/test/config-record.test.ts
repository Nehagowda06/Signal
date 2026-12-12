import { describe, expect, it } from 'vitest';
import {
  ALERT_DEFAULT_LIVE_KINDS, CONFIG_LIMITS, CONFIG_NAME_RE, classifyIncident, defaultAlertEnabled, fixGuide, ingestRecord, INCIDENT_KINDS, SEVERITY_BY_KIND,
} from '../src';

// P2.5: the `config` ingest record (environment-variable NAMES), the env_var_missing kind and its guidance.
const INSTANCE = '3f0c1b2e-5d4a-4c8e-9b7a-1a2b3c4d5e6f';
const parse = (o: Record<string, unknown>) => ingestRecord.safeParse({ kind: 'config', sdk_instance: INSTANCE, ...o });

describe('config record', () => {
  it('accepts names; missing must be a subset of checked', () => {
    expect(parse({ checked: ['A_KEY', 'b_key'], missing: ['b_key'] }).success).toBe(true);
    expect(parse({ checked: ['A_KEY'], missing: [] }).success).toBe(true);
    expect(parse({ checked: ['A_KEY'], missing: ['B_KEY'] }).success).toBe(false);
  });
  it.each([[''], ['A B'], ['1A'], ['A-B'], ['A.B'], ['A'.repeat(CONFIG_LIMITS.nameMax + 1)], ['ä'], ['A\n']])('name %j is refused', (name) => {
    expect(CONFIG_NAME_RE.test(name)).toBe(false);
    expect(parse({ checked: [name], missing: [] }).success).toBe(false);
  });
  it('bounds: 1..50 checked names per report, 100 characters per name', () => {
    expect(parse({ checked: [], missing: [] }).success).toBe(false);
    const names = (n: number): string[] => Array.from({ length: n }, (_, i) => `V_${i}`);
    expect(parse({ checked: names(CONFIG_LIMITS.maxNamesPerReport), missing: [] }).success).toBe(true);
    expect(parse({ checked: names(CONFIG_LIMITS.maxNamesPerReport + 1), missing: [] }).success).toBe(false);
    expect(parse({ checked: ['A'.repeat(CONFIG_LIMITS.nameMax)], missing: [] }).success).toBe(true);
  });
  it('allowlist: an unknown field (e.g. values) is stripped by parsing, not carried', () => {
    const r = parse({ checked: ['A_KEY'], missing: [], values: { A_KEY: 'x' } });
    expect(r.success && Object.keys(r.data).sort()).toEqual(['checked', 'kind', 'missing', 'sdk_instance']);
  });
});

describe('env_var_missing', () => {
  it('is a high-severity incident kind and alerts by default on live, not on test', () => {
    expect(INCIDENT_KINDS).toContain('env_var_missing');
    expect(SEVERITY_BY_KIND.env_var_missing).toBe('high');
    expect(ALERT_DEFAULT_LIVE_KINDS).toContain('env_var_missing');
    expect(defaultAlertEnabled('live', 'env_var_missing')).toBe(true);
    expect(defaultAlertEnabled('test', 'env_var_missing')).toBe(false);
  });
  it('guidance names the variable, labels causes as possibilities, and never shows more than the allowed fields', () => {
    const g = fixGuide({ kind: 'env_var_missing', evidence: { name: 'WEBHOOK_SECRET', reported_at: '2026-12-12T10:00:00.000Z', secret_value: 'must-not-show' } });
    expect(g).toMatchObject({ code: 'ENV_VAR_MISSING', generic: false });
    expect(g.evidence.map((e) => [e.key, e.value])).toEqual([['name', 'WEBHOOK_SECRET'], ['reported_at', '2026-12-12T10:00:00.000Z']]);
    expect(g.causes.length).toBeGreaterThan(0);
    expect(classifyIncident({ kind: 'env_var_missing', evidence: {} }).code).toBe('ENV_VAR_MISSING');
  });
  it('a hostile name in evidence is scrubbed again before display', () => {
    const g = fixGuide({ kind: 'env_var_missing', evidence: { name: 'A_KEY Bearer ' + 'x'.repeat(40) + ' canary@example.com' } });
    expect(g.evidence.find((e) => e.key === 'name')?.value ?? '').not.toMatch(/canary@example\.com|x{40}/);
  });
});
