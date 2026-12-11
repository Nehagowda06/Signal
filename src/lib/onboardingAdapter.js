import { apiRequest } from './apiClient.js';

const PREVIEW_MODE = import.meta.env.VITE_USE_MOCK_DATA !== 'false';
const STORAGE_PREFIX = 'signal.preview.onboarding.v1.';
const previewOnly = () => ({ mode: 'preview', persisted: true });
const validEnvironment = environment => ['test', 'live'].includes(environment);

function readPreview(projectId) {
  try { return JSON.parse(localStorage.getItem(`${STORAGE_PREFIX}${projectId}`) || '{}'); }
  catch { return {}; }
}
function writePreview(projectId, value) {
  localStorage.setItem(`${STORAGE_PREFIX}${projectId}`, JSON.stringify(value));
}

export async function saveWorkflowConfiguration(projectId, workflowId, configuration) {
  if (!projectId || !workflowId || !validEnvironment(configuration?.environment)) throw new Error('Project, workflow and environment are required.');
  if (!PREVIEW_MODE) return apiRequest(`/projects/${encodeURIComponent(projectId)}/workflow-configuration`, { method: 'PUT', body: JSON.stringify({ workflowId, ...configuration }) });
  const current = readPreview(projectId);
  current[configuration.environment] = { workflowId, configuration, updatedAt: new Date().toISOString() };
  writePreview(projectId, current);
  return previewOnly();
}

export async function createProjectApiKey(projectId, environment) {
  if (!projectId || !validEnvironment(environment)) throw new Error('A project and valid environment are required.');
  if (PREVIEW_MODE) return { ...previewOnly(), created: false, message: 'Preview mode does not generate credentials. Connect the API to mint a real environment-scoped key.' };
  // The server must return { id, name, secret, createdAt }; secret is shown once only.
  const result = await apiRequest(`/projects/${encodeURIComponent(projectId)}/keys`, { method: 'POST', body: JSON.stringify({ environment }) });
  if (!result?.secret) throw new Error('The key endpoint did not return the one-time secret.');
  return { ...result, created: true, mode: 'api' };
}

export async function submitTestEvent(projectId, environment) {
  if (!projectId || !validEnvironment(environment)) throw new Error('A project and environment are required.');
  if (PREVIEW_MODE) return { ...previewOnly(), accepted: false, message: 'Preview mode does not send events. No event was sent.' };
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/test-events`, { method: 'POST', body: JSON.stringify({ environment }) });
}

export async function runReadinessChecks(projectId, environment) {
  if (!projectId || !validEnvironment(environment)) throw new Error('A project and valid environment are required.');
  if (PREVIEW_MODE) return { ...previewOnly(), checks: [] };
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/readiness-checks`, { method: 'POST', body: JSON.stringify({ environment }) });
}

export function getPreviewConfiguration(projectId) { return readPreview(projectId); }
export const onboardingMode = PREVIEW_MODE ? 'preview' : 'api';
