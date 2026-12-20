// What the console shows around a page. The workspace sidebar belongs to one project, so it appears only after
// the person has picked one; the project list and the new-project screen are where they pick.
const CHOOSING = ['/app', '/app/projects', '/app/projects/new'];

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
