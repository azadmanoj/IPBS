import { env } from './env';
import { getSession, setSession, type Session } from './session';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null | string[]>;
  auth?: boolean;
  signal?: AbortSignal;
}

let refreshing: Promise<Session | null> | null = null;

/** Single-flight refresh: concurrent 401s share one refresh call (refresh tokens are single-use). */
async function refreshSession(): Promise<Session | null> {
  const current = getSession();
  if (!current) return null;
  refreshing ??= (async () => {
    try {
      const res = await fetch(`${env.apiUrl}/auth/refresh`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: current.refreshToken }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setSession(null);
        return null;
      }
      setSession(json.data as Session);
      return json.data as Session;
    } catch {
      return null;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

function buildUrl(path: string, query?: RequestOptions['query']) {
  const url = new URL(`${env.apiUrl}${path}`);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === '') continue;
      url.searchParams.set(k, Array.isArray(v) ? v.join(',') : String(v));
    }
  }
  return url.toString();
}

async function rawRequest(path: string, opts: RequestOptions, retried = false): Promise<Response> {
  const session = getSession();
  const headers: Record<string, string> = {};
  const isForm = typeof FormData !== 'undefined' && opts.body instanceof FormData;
  if (opts.body !== undefined && !isForm) headers['content-type'] = 'application/json';
  if (session && opts.auth !== false) headers.authorization = `Bearer ${session.accessToken}`;

  let res: Response;
  try {
    res = await fetch(buildUrl(path, opts.query), {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body === undefined ? undefined : isForm ? (opts.body as FormData) : JSON.stringify(opts.body),
      signal: opts.signal,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach the IPBS server. Please check your connection and try again.');
  }

  if (res.status === 401 && session && !retried && opts.auth !== false) {
    const renewed = await refreshSession();
    if (renewed) return rawRequest(path, opts, true);
  }
  return res;
}

async function requestFull<T>(path: string, opts: RequestOptions = {}): Promise<{ data: T; meta?: PageMeta }> {
  const res = await rawRequest(path, opts);
  let json: any;
  try {
    json = await res.json();
  } catch {
    throw new ApiError(res.status, 'BAD_RESPONSE', 'Unexpected response from the server.');
  }
  if (!res.ok || json?.success === false) {
    const err = json?.error ?? {};
    throw new ApiError(res.status, err.code ?? 'ERROR', err.message ?? 'Something went wrong.', err.details);
  }
  return { data: json.data as T, meta: json.meta as PageMeta | undefined };
}

async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  return (await requestFull<T>(path, opts)).data;
}

export interface PageMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface Page<T> {
  items: T[];
  meta: PageMeta;
}

export const api = {
  /** Paginated list endpoint: returns rows plus pagination metadata. */
  async page<T>(path: string, query?: RequestOptions['query'], signal?: AbortSignal): Promise<Page<T>> {
    const { data, meta } = await requestFull<T[]>(path, { query, signal });
    return { items: data, meta: meta ?? { page: 1, pageSize: data.length, total: data.length, totalPages: 1 } };
  },
  delete: <T>(path: string, body?: unknown) => request<T>(path, { method: 'DELETE', body }),
  get: <T>(path: string, query?: RequestOptions['query'], signal?: AbortSignal) => request<T>(path, { query, signal }),
  post: <T>(path: string, body?: unknown, auth = true) => request<T>(path, { method: 'POST', body: body ?? {}, auth }),
  patch: <T>(path: string, body?: unknown) => request<T>(path, { method: 'PATCH', body: body ?? {} }),
  /** Authenticated file download (PDF tickets). */
  async download(path: string, filename: string) {
    const res = await rawRequest(path, {});
    if (!res.ok) {
      let message = 'Download failed.';
      try {
        message = (await res.json())?.error?.message ?? message;
      } catch {
        /* ignore */
      }
      throw new ApiError(res.status, 'DOWNLOAD_FAILED', message);
    }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  },
};

export function errorMessage(e: unknown, fallback = 'Something went wrong. Please try again.') {
  return e instanceof ApiError || e instanceof Error ? e.message : fallback;
}
