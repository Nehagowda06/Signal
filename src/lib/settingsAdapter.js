import { apiRequest } from './apiClient.js';

const PREVIEW_MODE = import.meta.env.VITE_USE_MOCK_DATA !== 'false';
const STORAGE_PREFIX = 'signal.preview.settings.v1.';
const DEFAULT_SETTINGS = Object.freeze({
  alertEmail: '',
  notifications: { critical: true, failed: true, recovered: false, daily: false },
  retentionDays: null,
});

function readPreview(projectId) {
  try {
    const value = localStorage.getItem(`${STORAGE_PREFIX}${projectId}`);
    if (value) return { ...DEFAULT_SETTINGS, ...JSON.parse(value), notifications: { ...DEFAULT_SETTINGS.notifications, ...JSON.parse(value).notifications } };
  } catch { /* ignore invalid preview settings */ }
  return { ...DEFAULT_SETTINGS, notifications: { ...DEFAULT_SETTINGS.notifications } };
}

export async function getProjectSettings(projectId) {
  if (!projectId) throw new Error('Select a project to view its settings.');
  if (PREVIEW_MODE) return { ...readPreview(projectId), mode: 'preview', persisted: true };
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/settings`);
}

export async function updateProjectSettings(projectId, settings) {
  if (!projectId) throw new Error('Select a project before saving settings.');
  const safeSettings = {
    alertEmail: String(settings.alertEmail || '').trim(),
    notifications: { ...DEFAULT_SETTINGS.notifications, ...settings.notifications },
  };
  if (PREVIEW_MODE) {
    localStorage.setItem(`${STORAGE_PREFIX}${projectId}`, JSON.stringify(safeSettings));
    return { ...safeSettings, mode: 'preview', persisted: true };
  }
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/settings`, { method: 'PATCH', body: JSON.stringify(safeSettings) });
}

export async function rotateProjectApiKey(projectId, environment) {
  if (!projectId || !['test', 'live'].includes(environment)) throw new Error('Choose a project and environment.');
  if (PREVIEW_MODE) throw new Error('API-key rotation is unavailable in preview mode. Connect the backend to create a real credential.');
  // Server returns the new secret exactly once. Never persist it in browser storage.
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/keys/rotate`, { method: 'POST', body: JSON.stringify({ environment }) });
}
