import { demoProjects } from '../config/demoData.js';
import { apiRequest } from './apiClient.js';

const PREVIEW_MODE = import.meta.env.VITE_USE_MOCK_DATA !== 'false';
const STORAGE_KEY = 'signal.preview.projects.v1';
const ACTIVE_KEY = 'signal.preview.activeProject.v1';

function cloneProject(project) {
  if (!project) return null;
  return { ...project, environments: (project.environments || []).map(environment => ({ ...environment })) };
}
function readPreviewProjects() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map(cloneProject);
    }
  } catch { /* Corrupt preview cache is ignored and re-seeded. */ }
  const seeded = demoProjects.map(project => cloneProject({
    ...project,
    environments: project.environments || [
      { id: `${project.id}_test`, name: 'test', status: 'ready' },
      { id: `${project.id}_live`, name: 'live', status: 'ready' },
    ],
  }));
  writePreviewProjects(seeded);
  return seeded;
}
function writePreviewProjects(items) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(items)); } catch { /* Preview remains usable for this session. */ }
}

let previewProjects = PREVIEW_MODE ? readPreviewProjects() : [];

export async function listProjects() {
  if (PREVIEW_MODE) return previewProjects.map(cloneProject);
  const payload = await apiRequest('/projects');
  return (Array.isArray(payload) ? payload : payload?.items || []).map(cloneProject);
}

export async function getProject(projectId) {
  if (PREVIEW_MODE) return cloneProject(previewProjects.find(item => item.id === projectId) || null);
  const payload = await apiRequest(`/projects/${encodeURIComponent(projectId)}`);
  return payload ? cloneProject(payload) : null;
}

export async function createProject(input) {
  const name = String(input?.name || '').trim();
  if (name.length < 2 || name.length > 60) throw new Error('Project name must be between 2 and 60 characters.');
  if (!input?.workflowId) throw new Error('Choose a workflow before creating the project.');

  if (!PREVIEW_MODE) {
    // The API must create both environments atomically and derive ownership from the session.
    const created = await apiRequest('/projects', { method: 'POST', body: JSON.stringify({ name, workflowId: input.workflowId }) });
    if (!created?.id || !Array.isArray(created.environments)) throw new Error('The project API returned an incomplete project response.');
    return cloneProject(created);
  }

  const id = `preview_${crypto.randomUUID()}`;
  const project = {
    id, name, description: input.description?.trim() || 'New application',
    workflowId: input.workflowId, workflowLabel: input.workflowLabel,
    environment: 'test',
    environments: [
      { id: `${id}_test`, name: 'test', status: 'ready' },
      { id: `${id}_live`, name: 'live', status: 'ready' },
    ],
    health: 'Not connected', openIncidents: 0, monitoredServices: 0,
    updatedLabel: 'Created just now', createdAt: new Date().toISOString(),
    dataMode: 'preview',
  };
  previewProjects = [project, ...previewProjects];
  writePreviewProjects(previewProjects);
  return cloneProject(project);
}

export function getStoredActiveProjectId() {
  if (!PREVIEW_MODE) return null;
  try { return localStorage.getItem(ACTIVE_KEY); } catch { return null; }
}
export function storeActiveProjectId(projectId) {
  if (!PREVIEW_MODE) return;
  try { if (projectId) localStorage.setItem(ACTIVE_KEY, projectId); else localStorage.removeItem(ACTIVE_KEY); } catch { /* no-op */ }
}
export const projectRepositoryMode = PREVIEW_MODE ? 'preview' : 'api';
