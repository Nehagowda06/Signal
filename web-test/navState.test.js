import { describe, expect, it } from 'vitest';
import { shellState } from '../src/lib/navState';

const chosen = { selected: true, projectCount: 2, loading: false };
const notChosen = { selected: false, projectCount: 2, loading: false };

describe('console shell', () => {
  it('has no sidebar on the project list and new-project screens, chosen or not', () => {
    for (const path of ['/app', '/app/projects', '/app/projects/', '/app/projects/new']) {
      expect(shellState(path, chosen).showSidebar).toBe(false);
      expect(shellState(path, notChosen)).toEqual({ showSidebar: false, needsChoice: false });
    }
  });
  it('a project page shows the sidebar only after a project is picked, and asks for one until then', () => {
    expect(shellState('/app/overview', chosen)).toEqual({ showSidebar: true, needsChoice: false });
    expect(shellState('/app/incidents', notChosen)).toEqual({ showSidebar: false, needsChoice: true });
  });
  it('does not ask while loading, with no projects, or on a setup page that selects itself', () => {
    expect(shellState('/app/overview', { ...notChosen, loading: true }).needsChoice).toBe(false);
    expect(shellState('/app/settings', { ...notChosen, projectCount: 0 }).needsChoice).toBe(false);
    expect(shellState('/app/projects/abc/setup', notChosen).needsChoice).toBe(false);
  });
});
