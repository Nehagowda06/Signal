import { describe, expect, it } from 'vitest';
import { linkTarget, returnPath } from '../src/lib/navState';

const ID = '22468918-99ed-49c6-b539-3244143b8e3a';

describe('links from alert mails', () => {
  it('reads the project and environment a link names', () => {
    expect(linkTarget(`?project=${ID}&env=live`)).toEqual({ projectId: ID, env: 'live' });
    expect(linkTarget('?env=test')).toEqual({ projectId: null, env: 'test' });
    expect(linkTarget('')).toEqual({ projectId: null, env: null });
  });

  it('ignores anything malformed', () => {
    expect(linkTarget('?project=../../x&env=LIVE')).toEqual({ projectId: null, env: null });
    expect(linkTarget(`?project=${ID}0&env=prod`)).toEqual({ projectId: null, env: null });
  });

  it('keeps the query through sign-in', () => {
    expect(returnPath({ pathname: '/app/incidents', search: `?project=${ID}&env=live` })).toBe(`/app/incidents?project=${ID}&env=live`);
    expect(returnPath({ pathname: '/app/overview' })).toBe('/app/overview');
    expect(returnPath(undefined)).toBe('/app/projects');
  });
});
