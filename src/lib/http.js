// The one HTTP boundary of the dashboard. Errors carry the API's stable code; no response body reaches the console.
const TIMEOUT_MS = 15_000;

export class ApiError extends Error {
  constructor(status, code, message, requestId) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId || null;
  }
}

export function createRequest({ baseUrl, getToken, onUnauthorized, fetchImpl = (url, init) => fetch(url, init) }) {
  return async function request(method, path, { query, body } = {}) {
    // With no address the request would go to the dashboard's own host and come back as a web page.
    if (!baseUrl) throw new ApiError(0, 'not_available', 'Project data is not available yet. Please try again later.');
    const token = await getToken();
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
    }
    const search = params.toString();
    let response;
    try {
      response = await fetchImpl(`${baseUrl}${path}${search ? `?${search}` : ''}`, {
        method,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (cause) {
      // A timeout is not a lost connection: the server may still be doing the work.
      if (cause?.name === 'TimeoutError') throw new ApiError(0, 'timeout', 'The server took too long to answer.');
      throw new ApiError(0, 'network_error', 'Could not reach the server. Check your connection and try again.');
    }
    if (response.status === 204) return null;
    const payload = await response.json().catch(() => null);
    if (response.ok && payload !== null) return payload;
    if (response.status === 401) await onUnauthorized?.();
    const error = payload?.error;
    throw new ApiError(response.status, error?.code ?? 'bad_response', error?.message ?? `Request failed (${response.status}).`, error?.request_id);
  };
}
