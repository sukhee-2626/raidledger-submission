/** §11 HTTP hardening: security headers, DNS-rebinding Host guard, cross-origin write guard, rate limiting. */
import express, { type NextFunction, type Request, type Response } from 'express';
import { request, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listen } from '../src/api';
import {
  hostGuard,
  hostName,
  isDestructive,
  isMutating,
  originGuard,
  rateLimit,
  securityHeaders,
} from '../src/security';
import { refuseApi } from '../../scripts/start';

class Denied extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}
const deny = (status: number, code: string, message: string) => new Denied(status, code, message);

let clock = 0;
const app = express();
app.use(securityHeaders());
app.use(hostGuard(deny, ['demo.example.com']));
app.use(originGuard(['http://localhost:5173'], deny));
app.use(rateLimit({ windowMs: 1000, max: 3, applies: isDestructive, now: () => clock }, deny));
app.use(rateLimit({ windowMs: 1000, max: 5, applies: isMutating, now: () => clock }, deny));
app.all('/{*rest}', (_req, res) => {
  res.json({ ok: true });
});
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const e = err instanceof Denied ? err : new Denied(500, 'INTERNAL', 'internal');
  res.status(e.status).json({ error: { code: e.code } });
});

let port = 0;
let server: Server | undefined;
beforeAll(async () => {
  ({ server, port } = await listen(app, 0));
});
afterAll(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())));

/** node:http rather than fetch, because fetch will not let a caller choose the Host header. */
function call(method: string, path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; code?: string }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (body += c));
      res.on('end', () => {
        const parsed = body ? (JSON.parse(body) as { error?: { code: string } }) : {};
        resolve({ status: res.statusCode ?? 0, headers: res.headers, code: parsed.error?.code });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

describe('security headers', () => {
  it('locks down every response: CSP, framing, sniffing, referrer, permissions', async () => {
    const r = await call('GET', '/api/x');
    expect(r.status).toBe(200);
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
    expect(r.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['referrer-policy']).toBe('no-referrer');
    expect(r.headers['permissions-policy']).toContain('camera=()');
  });
});

describe('host guard (DNS rebinding)', () => {
  it('parses host names with ports and IPv6 literals', () => {
    expect(hostName('LocalHost:4000')).toBe('localhost');
    expect(hostName('[::1]:4000')).toBe('[::1]');
    expect(hostName(undefined)).toBe('');
  });

  it('serves loopback and allow-listed hosts', async () => {
    expect((await call('GET', '/api/x', { host: 'localhost:4000' })).status).toBe(200);
    expect((await call('GET', '/api/x', { host: 'demo.example.com' })).status).toBe(200);
  });

  it('refuses a rebound hostile domain with 421', async () => {
    const r = await call('GET', '/api/x', { host: 'attacker.example:4000' });
    expect(r.status).toBe(421);
    expect(r.code).toBe('MISDIRECTED_HOST');
  });
});

describe('origin guard (cross-site writes)', () => {
  it('allows reads from any origin and writes from the Studio or with no Origin', async () => {
    expect((await call('GET', '/api/x', { origin: 'https://evil.example' })).status).toBe(200);
    expect((await call('PUT', '/api/x', { origin: 'http://localhost:5173' })).status).toBe(200);
    expect((await call('PUT', '/api/x')).status).toBe(200);
  });

  it('refuses a state change from a foreign origin with 403', async () => {
    const r = await call('PUT', '/api/x', { origin: 'https://evil.example' });
    expect(r.status).toBe(403);
    expect(r.code).toBe('FORBIDDEN_ORIGIN');
  });
});

describe('rate limiting', () => {
  it('classifies kill, reset and chaos routes as destructive, and nothing else', () => {
    const req = (method: string, path: string) => ({ method, path }) as Request;
    for (const p of ['/api/server/kill', '/api/worker/kill', '/api/worker/stop', '/api/demo/reset', '/api/game/reset',
      '/api/game/restart-app', '/api/game/chaos', '/api/judge', '/api/chaos/flags', '/api/chaos/flags/f1']) {
      expect(isDestructive(req('POST', p)), p).toBe(true);
    }
    expect(isDestructive(req('GET', '/api/judge'))).toBe(false);
    expect(isDestructive(req('POST', '/api/workflows'))).toBe(false);
    expect(isDestructive(req('POST', '/api/worker/start'))).toBe(false);
  });

  it('answers 429 with Retry-After past the limit, then recovers when the window rolls', async () => {
    clock = 10_000;
    for (let i = 0; i < 3; i++) expect((await call('POST', '/api/demo/reset')).status).toBe(200);
    const limited = await call('POST', '/api/demo/reset');
    expect(limited.status).toBe(429);
    expect(limited.code).toBe('RATE_LIMITED');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    // reads are never limited
    expect((await call('GET', '/api/demo/reset')).status).toBe(200);
    clock = 11_000;
    expect((await call('POST', '/api/demo/reset')).status).toBe(200);
  });
});

describe('public proxy guard (scripts/start.ts)', () => {
  it('normalizes IPv4, IPv6, and hostnames with ports in hostName()', () => {
    expect(hostName('127.0.0.1:4000')).toBe('127.0.0.1');
    expect(hostName('[::1]:4000')).toBe('[::1]');
    expect(hostName('  LocalHost:5173 ')).toBe('localhost');
    expect(hostName(undefined)).toBe('');
  });

  it('refuses cross-origin or malformed-origin mutations and gates destructive routes unless DEMO_CONTROLS=public', () => {
    expect(refuseApi('GET', '/api/server/kill', 'https://evil.example', 'app.example.com', false)).toBeNull();
    expect(refuseApi('POST', '/api/workflows', 'https://app.example.com', 'app.example.com', false)).toBeNull();
    expect(refuseApi('POST', '/api/workflows', 'https://evil.example', 'app.example.com', true)).toBe('FORBIDDEN_ORIGIN');
    expect(refuseApi('POST', '/api/workflows', 'not-a-url', 'app.example.com', true)).toBe('FORBIDDEN_ORIGIN');
    expect(refuseApi('POST', '/api/server/kill', 'https://app.example.com', 'app.example.com', false)).toBe('DEMO_CONTROLS_DISABLED');
    expect(refuseApi('POST', '/api/server/kill', 'https://app.example.com', 'app.example.com', true)).toBeNull();
  });
});
