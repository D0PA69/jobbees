export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

let inMemoryCsrfToken: string | null = null;
let onSessionExpiredCallback: (() => void) | null = null;

export function setApiCsrfToken(token: string | null): void {
  inMemoryCsrfToken = token;
}

export function registerSessionExpiredHandler(cb: () => void): void {
  onSessionExpiredCallback = cb;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { skipExpiredHook?: boolean } = {}
): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers);
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  if (options.body && !isFormData && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && inMemoryCsrfToken) {
    headers.set('X-CSRF-Token', inMemoryCsrfToken);
  }

  const res = await fetch(path, {
    ...options,
    method,
    headers,
    credentials: 'include',
  });

  let payload: Record<string, unknown> = {};
  try {
    payload = (await res.json()) as Record<string, unknown>;
  } catch {
    payload = {};
  }

  if (!res.ok) {
    const code = typeof payload.error === 'string' ? payload.error : 'REQUEST_FAILED';
    const message =
      typeof payload.message === 'string' ? payload.message : `Request failed (${res.status})`;

    if (res.status === 401 && code === 'SESSION_EXPIRED' && !options.skipExpiredHook) {
      inMemoryCsrfToken = null;
      onSessionExpiredCallback?.();
    }
    throw new ApiError(res.status, code, message);
  }

  return payload as T;
}

export async function apiDownloadBlob(path: string): Promise<{ blob: Blob; fileName: string }> {
  const res = await fetch(path, {
    method: 'GET',
    credentials: 'include',
  });
  if (!res.ok) {
    let message = `Download failed (${res.status})`;
    try {
      const data = (await res.json()) as Record<string, unknown>;
      if (typeof data.message === 'string') message = data.message;
    } catch {
      // Ignore parse errors
    }
    throw new ApiError(res.status, 'DOWNLOAD_FAILED', message);
  }
  const cd = res.headers.get('content-disposition') || '';
  const fnMatch = cd.match(/filename="([^"]+)"/);
  const fileName = fnMatch ? fnMatch[1] : 'resume-document';
  const blob = await res.blob();
  return { blob, fileName };
}
