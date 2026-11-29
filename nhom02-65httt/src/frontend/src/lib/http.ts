/*
 * HTTP client for FastAPI backend (/api/v1) with JWT bearer auth and envelope unwrapping.
 */

const TOKEN_KEY = 'esp.auth.token';
const SESSION_KEY = 'esp.demo.session';

export const API_BASE_URL: string =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') ||
  'http://localhost:8000/api/v1';

export function getAuthToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setAuthToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(TOKEN_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function clearStoredSession(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
}

export function num(value: unknown, fallback = 0): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

export function nullableNum(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export interface ApiEnvelope<T, M = undefined> {
  data: T;
  meta?: M;
}

export async function apiRequest<T, M = undefined>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    auth?: boolean;
    params?: Record<string, string | number | boolean | undefined | null>;
  } = {},
): Promise<ApiEnvelope<T, M>> {
  const { method = 'GET', body, auth = true, params } = options;

  let url = `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;
  if (params) {
    const qs = new URLSearchParams();
    for (const [key, val] of Object.entries(params)) {
      if (val !== undefined && val !== null && val !== '') {
        qs.set(key, String(val));
      }
    }
    const qStr = qs.toString();
    if (qStr) url += `?${qStr}`;
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (auth) {
    const token = getAuthToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }

  const response = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = {};
    }
  }

  if (!response.ok) {
    if (response.status === 401 && auth) {
      clearStoredSession();
    }
    const errObj = parsed.error as { message?: string } | undefined;
    const detail = parsed.detail as string | undefined;
    const message = errObj?.message || detail || `Yêu cầu thất bại (${response.status}).`;
    throw new Error(message);
  }

  return parsed as unknown as ApiEnvelope<T, M>;
}
