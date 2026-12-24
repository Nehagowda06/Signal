// What the console shows around a page. The workspace sidebar belongs to one project, so it appears only after
// the person has picked one; the project list and the new-project screen are where they pick.
const CHOOSING = ['/app', '/app/projects', '/app/projects/new'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Alert mails name what they are about: `?project=<id>&env=live`. Anything malformed is ignored. */
export function linkTarget(search) {
  const params = new URLSearchParams(search);
  const projectId = params.get('project');
  const env = params.get('env');
  return { projectId: projectId && UUID.test(projectId) ? projectId : null, env: env === 'test' || env === 'live' ? env : null };
}

/** Where sign-in sends the person back to, keeping what the link asked for. */
export const returnPath = from => (from ? `${from.pathname}${from.search ?? ''}` : '/app/projects');

export function shellState(pathname, { selected, projectCount, loading }) {
  const path = pathname.replace(/\/+$/, '');
  const inProject = !CHOOSING.includes(path);
  // A setup page names its project in the address and selects it itself, so it is never held back.
  const selfSelecting = path.endsWith('/setup');
  return {
    showSidebar: inProject && selected,
    needsChoice: inProject && !selfSelecting && !selected && !loading && projectCount > 0,
  };
}
