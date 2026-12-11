import { createApi } from './api-client.js';
import { getToken, signOut } from './auth.js';
import { config } from './config.js';
import { createRequest } from './http.js';

/** Every dashboard call. The operations are generated from the OpenAPI document (`pnpm openapi`). */
export const api = createApi(createRequest({ baseUrl: config.apiBaseUrl, getToken, onUnauthorized: signOut }));
