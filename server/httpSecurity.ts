import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

export const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary',
  '.bin': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

export const KNOWN_SPA_ROUTES = new Set([
  '/',
  '/login',
  '/register',
  '/client-atelier',
  '/specialist-desk',
  '/admin',
]);

export const COMPRESSIBLE_EXTENSIONS = new Set([
  '.html',
  '.js',
  '.css',
  '.json',
  '.svg',
  '.glb',
  '.bin',
  '.wasm',
  '.txt',
  '.xml',
]);

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval' blob:",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');

export function isHttpsRequest(req: Request): boolean {
  if (process.env.COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production') return true;
  if (req.headers.get('x-forwarded-proto') === 'https') return true;
  try {
    return new URL(req.url).protocol === 'https:';
  } catch {
    return false;
  }
}

export function withSecurityHeaders(req: Request, res: Response, isApi: boolean): Response {
  const headers = new Headers(res.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  headers.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  headers.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);

  if (isHttpsRequest(req)) {
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  if (isApi && !headers.has('Cache-Control')) {
    headers.set('Cache-Control', 'no-store');
  }

  return new Response(res.body, { status: res.status, headers });
}

export function getClientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get('x-real-ip')?.trim();
  return realIp || '127.0.0.1';
}

export class SlidingWindowRateLimiter {
  private buckets = new Map<string, number[]>();

  private prune(key: string, windowMs: number, now: number): number[] {
    const existing = this.buckets.get(key) || [];
    const fresh = existing.filter((ts) => now - ts < windowMs);
    if (fresh.length === 0) {
      this.buckets.delete(key);
    } else {
      this.buckets.set(key, fresh);
    }
    return fresh;
  }

  check(key: string, maxRequests: number, windowMs: number): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const fresh = this.prune(key, windowMs, now);
    if (fresh.length >= maxRequests) {
      const oldest = fresh[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      return { allowed: false, retryAfterSec };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  record(key: string, windowMs: number): void {
    const now = Date.now();
    if (this.buckets.size > 10_000) {
      this.buckets.clear();
    }
    const fresh = this.prune(key, windowMs, now);
    fresh.push(now);
    this.buckets.set(key, fresh);
  }

  consume(key: string, maxRequests: number, windowMs: number): { allowed: boolean; retryAfterSec: number } {
    const verdict = this.check(key, maxRequests, windowMs);
    if (!verdict.allowed) return verdict;
    this.record(key, windowMs);
    return { allowed: true, retryAfterSec: 0 };
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }
}

export function createStaticFileResponse(
  req: Request,
  filePath: string,
  urlPath: string,
  ext: string,
  statusCode: number,
  gzipCache: Map<string, Uint8Array>
): Response {
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const rawBytes = readFileSync(filePath);
  const acceptEncoding = (req.headers.get('accept-encoding') || '').toLowerCase();

  let cacheControl = 'public, max-age=3600';
  if (statusCode === 404) {
    cacheControl = 'no-store';
  } else if (ext === '.html') {
    cacheControl = 'no-cache';
  } else if (urlPath.startsWith('/assets/')) {
    cacheControl = 'public, max-age=31536000, immutable';
  } else if (urlPath.startsWith('/models/') || urlPath.startsWith('/draco/')) {
    cacheControl = 'public, max-age=604800, stale-while-revalidate=86400';
  }

  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
  };

  if (
    COMPRESSIBLE_EXTENSIONS.has(ext) &&
    rawBytes.byteLength >= 1024 &&
    acceptEncoding.includes('gzip')
  ) {
    let compressed = gzipCache.get(filePath);
    if (!compressed) {
      compressed = new Uint8Array(gzipSync(rawBytes));
      if (gzipCache.size > 256) gzipCache.clear();
      gzipCache.set(filePath, compressed);
    }
    headers['Content-Encoding'] = 'gzip';
    headers['Vary'] = 'Accept-Encoding';
    return new Response(new Uint8Array(compressed), { status: statusCode, headers });
  }

  return new Response(new Uint8Array(rawBytes), { status: statusCode, headers });
}
