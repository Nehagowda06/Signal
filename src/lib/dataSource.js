/**
 * Data boundary for the UI.
 * Replace this adapter with fetch-based API functions when the backend exists.
 * Keep the return shapes stable so page components do not need to know whether
 * data came from local fixtures or the service API.
 */
import { project, events, checks, incidents, integrations, overviewMetrics, volume } from './data';
import { apiRequest, apiConfig } from './apiClient.js';

const USE_MOCK_DATA = import.meta.env.VITE_USE_MOCK_DATA !== 'false';
const API_BASE_URL = apiConfig.baseUrl;

async function request(path, options = {}) {
  return apiRequest(path, options);
}

const collection = (payload) => Array.isArray(payload) ? payload : (payload?.items || []);

function normalizeEvent(event) {
  const received = event.receivedAt ? new Date(event.receivedAt) : null;
  return {
    ...event,
    code: event.code ?? event.httpStatus ?? 0,
    time: event.time ?? (received && !Number.isNaN(received.valueOf()) ? received.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '—'),
    ago: event.ago ?? (received && !Number.isNaN(received.valueOf()) ? received.toLocaleString() : 'time unavailable'),
    duration: event.duration ?? event.durationMs ?? 0,
    signature: event.signature ?? event.signatureResult ?? 'Not reported',
    detail: event.detail ?? event.sanitizedError ?? 'No additional handler detail was reported.',
    requestId: event.requestId ?? event.request_id ?? '—',
    env: event.env ?? event.environment ?? 'Production',
    endpoint: event.endpoint ?? event.handlerPath ?? '—',
    attempt: event.attempt ?? event.attemptCount ?? 1
  };
}

function normalizeCheck(check) {
  const seconds = Number(check.intervalSeconds);
  return {
    ...check,
    latency: check.latency ?? check.latencyMs ?? 0,
    uptime: check.uptime ?? (check.uptimePercent != null ? `${check.uptimePercent}%` : '—'),
    interval: check.interval ?? (Number.isFinite(seconds) && seconds > 0 ? (seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} sec`) : '5 min'),
    expected: check.expected ?? check.expectedStatus ?? '200',
    last: check.last ?? check.lastChecked ?? 'not checked yet',
    paused: Boolean(check.paused)
  };
}

function normalizeIncident(incident) {
  return {
    ...incident,
    started: incident.started ?? incident.createdAt ?? 'Time unavailable',
    impact: incident.impact ?? incident.impactSummary ?? 'Impact not quantified',
    events: incident.events ?? incident.eventCount ?? 0,
    source: incident.source ?? incident.provider ?? 'Application',
    route: incident.route ?? incident.endpoint ?? '—',
    description: incident.description ?? incident.summary ?? 'No description provided.'
  };
}

export const dataSource = {
  config: { USE_MOCK_DATA, API_BASE_URL },
  async getProject() { return USE_MOCK_DATA ? { ...project } : request('/project'); },
  async getOverview() { return USE_MOCK_DATA ? { ...overviewMetrics, volume: [...volume] } : request('/overview'); },
  async updateProject(payload) { return USE_MOCK_DATA ? { ...project, ...payload } : request('/project', { method: 'PATCH', body: JSON.stringify(payload) }); },
  async getEvents() { return USE_MOCK_DATA ? events.map(e => ({ ...e })) : collection(await request('/events')).map(normalizeEvent); },
  async getChecks() { return USE_MOCK_DATA ? checks.map(c => ({ ...c })) : collection(await request('/checks')).map(normalizeCheck); },
  async createCheck(payload) { return USE_MOCK_DATA ? { ...payload, id: payload.id || `chk_${Date.now()}` } : request('/checks', { method: 'POST', body: JSON.stringify({ name: payload.name, url: payload.url, method: payload.method, intervalSeconds: Math.max(60, Number.parseInt(payload.interval, 10) * (payload.interval.includes('min') ? 60 : 1)), expectedStatus: Number(payload.expected) }) }); },
  async updateCheck(id, payload) { return USE_MOCK_DATA ? { id, ...payload } : request(`/checks/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }); },
  async runCheck(id) { return USE_MOCK_DATA ? { id, status: 'Operational', latency: 124, checkedAt: new Date().toISOString() } : request(`/checks/${id}/run`, { method: 'POST' }); },
  async getIncidents() { return USE_MOCK_DATA ? incidents.map(i => ({ ...i })) : collection(await request('/incidents')).map(normalizeIncident); },
  async resolveIncident(id) { return USE_MOCK_DATA ? { id, status: 'Resolved' } : request(`/incidents/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'Resolved' }) }); },
  async getIntegrations() { return USE_MOCK_DATA ? integrations.map(i => ({ ...i })) : collection(await request('/integrations')); },
  async setIntegrationConnection(provider, connected) {
    if (USE_MOCK_DATA) return { provider, connected };
    return connected
      ? request(`/integrations/${encodeURIComponent(provider)}/connect`, { method: 'POST' })
      : request(`/integrations/${encodeURIComponent(provider)}/connect`, { method: 'DELETE' });
  },
  async replayEvent(id) { return USE_MOCK_DATA ? { id, replayedAt: new Date().toISOString(), status: 'Queued' } : request(`/events/${id}/replay`, { method: 'POST' }); }
};
