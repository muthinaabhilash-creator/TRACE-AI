import type { Request, Response } from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAuthMiddleware, createRateLimiter } from '../server/authMiddleware.ts';
import { createApp } from '../server.ts';
import { FICTIONAL_DEMO_CASES } from '../src/data/demoCases.ts';

function makeMockRes() {
  const headers: Record<string, string> = {};
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
      return this;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
    headers,
  };
  return res;
}

function makeValidJpegBase64(size = 128): string {
  const buf = Buffer.alloc(size, 0x33);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xe0;
  return buf.toString('base64');
}

function asLiveReport<T extends { imagePreviewUrl?: string }>(report: T): T {
  return {
    ...report,
    imagePreviewUrl: `data:image/jpeg;base64,${makeValidJpegBase64(128)}`,
  };
}

describe('Authentication Middleware & Rate Limiter Unit Tests', () => {
  const originalAdminEmails = process.env.ADMIN_EMAILS;

  afterEach(() => {
    vi.useRealTimers();
    if (originalAdminEmails === undefined) {
      delete process.env.ADMIN_EMAILS;
    } else {
      process.env.ADMIN_EMAILS = originalAdminEmails;
    }
  });

  it('rejects missing, non-Bearer, blank, and oversized Authorization headers with 401', async () => {
    const verifier = vi.fn();
    const middleware = createAuthMiddleware(verifier);

    const invalidHeaders = [
      undefined,
      'Basic dXNlcjpwYXNz',
      'Bearer ',
      `Bearer ${'a'.repeat(8193)}`,
    ];

    for (const authorization of invalidHeaders) {
      const req = { headers: authorization ? { authorization } : {} } as unknown as Request;
      const res = makeMockRes();
      const next = vi.fn();

      await middleware(req, res as unknown as Response, next);
      expect(res.statusCode).toBe(401);
      expect(next).not.toHaveBeenCalled();
    }

    expect(verifier).not.toHaveBeenCalled();
  });

  it('rejects invalid/expired tokens with 401 and unverified email accounts with 403', async () => {
    const middleware = createAuthMiddleware(async (token) => {
      if (token === 'unverified') {
        return { uid: 'u_unverified', email: 'newuser@example.com', email_verified: false };
      }
      throw new Error('Firebase ID token has expired.');
    });

    const expiredReq = { headers: { authorization: 'Bearer expired-jwt' } } as unknown as Request;
    const expiredRes = makeMockRes();
    const next1 = vi.fn();
    await middleware(expiredReq, expiredRes as unknown as Response, next1);
    expect(expiredRes.statusCode).toBe(401);
    expect(next1).not.toHaveBeenCalled();

    const unverifiedReq = { headers: { authorization: 'Bearer unverified' } } as unknown as Request;
    const unverifiedRes = makeMockRes();
    const next2 = vi.fn();
    await middleware(unverifiedReq, unverifiedRes as unknown as Response, next2);
    expect(unverifiedRes.statusCode).toBe(403);
    expect(next2).not.toHaveBeenCalled();
  });

  it('attaches verified regular user and admin identity cleanly, supporting ADMIN_EMAILS env override', async () => {
    process.env.ADMIN_EMAILS = 'ops-admin@example.com';

    const middleware = createAuthMiddleware(async (token) => {
      if (token === 'regular') {
        return { uid: 'u_reg', email: 'Regular@Example.com', email_verified: true };
      }
      if (token === 'default-admin') {
        return { uid: 'u_admin', email: 'MUTHINAABHILASH@GMAIL.COM', email_verified: true };
      }
      return { uid: 'u_ops', email: 'ops-admin@example.com', email_verified: true };
    });

    const regularReq = { headers: { authorization: 'Bearer regular' } } as unknown as Request;
    const regularNext = vi.fn();
    await middleware(regularReq, makeMockRes() as unknown as Response, regularNext);
    expect(regularNext).toHaveBeenCalledOnce();
    expect(regularReq.authUser).toEqual({
      uid: 'u_reg',
      email: 'regular@example.com',
      emailVerified: true,
      isAdmin: false,
    });

    const adminReq = { headers: { authorization: 'Bearer default-admin' } } as unknown as Request;
    const adminNext = vi.fn();
    await middleware(adminReq, makeMockRes() as unknown as Response, adminNext);
    expect(adminNext).toHaveBeenCalledOnce();
    expect(adminReq.authUser?.isAdmin).toBe(true);

    const opsReq = { headers: { authorization: 'Bearer ops' } } as unknown as Request;
    const opsNext = vi.fn();
    await middleware(opsReq, makeMockRes() as unknown as Response, opsNext);
    expect(opsNext).toHaveBeenCalledOnce();
    expect(opsReq.authUser?.isAdmin).toBe(true);
  });

  it('enforces per-user sliding-window rate limits, sets Retry-After, and resets after window expiry', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T10:00:00.000Z'));

    const limiter = createRateLimiter({
      windowMs: 10_000,
      maxRequests: 2,
      keyPrefix: 'unit-test',
      maxBuckets: 2,
    });

    const reqUserA = {
      headers: {},
      ip: '127.0.0.1',
      authUser: { uid: 'user_a', email: 'a@example.com', emailVerified: true, isAdmin: false },
    } as unknown as Request;
    const reqUserB = {
      headers: {},
      ip: '127.0.0.1',
      authUser: { uid: 'user_b', email: 'b@example.com', emailVerified: true, isAdmin: false },
    } as unknown as Request;

    // User A: first 2 requests succeed, 3rd returns 429 with Retry-After
    const nextA = vi.fn();
    limiter(reqUserA, makeMockRes() as unknown as Response, nextA);
    limiter(reqUserA, makeMockRes() as unknown as Response, nextA);
    expect(nextA).toHaveBeenCalledTimes(2);

    const blockedRes = makeMockRes();
    limiter(reqUserA, blockedRes as unknown as Response, nextA);
    expect(blockedRes.statusCode).toBe(429);
    expect(Number(blockedRes.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    // User B is isolated in a separate bucket and still passes
    const nextB = vi.fn();
    limiter(reqUserB, makeMockRes() as unknown as Response, nextB);
    expect(nextB).toHaveBeenCalledOnce();

    // Advance past windowMs -> User A resets cleanly
    vi.advanceTimersByTime(10_500);
    const nextAfterReset = vi.fn();
    limiter(reqUserA, makeMockRes() as unknown as Response, nextAfterReset);
    expect(nextAfterReset).toHaveBeenCalledOnce();
  });
});

describe('Server Route Authentication & Authorization Matrix', () => {
  const app = createApp({
    tokenVerifier: async (token) => {
      if (token === 'owner') {
        return { uid: 'demo_owner_fictional', email: 'owner@example.com', email_verified: true };
      }
      if (token === 'finder') {
        return { uid: 'demo_finder_fictional', email: 'finder@example.com', email_verified: true };
      }
      if (token === 'admin') {
        return { uid: 'admin_uid_01', email: 'muthinaabhilash@gmail.com', email_verified: true };
      }
      if (token === 'unverified') {
        return { uid: 'u_unverified', email: 'unverified@example.com', email_verified: false };
      }
      throw new Error('Invalid token');
    },
    runAgent: async (input) => ({
      trigger: input.trigger,
      recommendedStage: 'candidate',
      agentSummary: 'Admin audit check completed.',
      executedTools: [],
      rankedCandidates: [],
      notificationsToDispatch: [],
    }),
  });

  const protectedRoutes = [
    '/api/analyze-image',
    '/api/analyze-description',
    '/api/match/compare-images',
    '/api/match/evaluate',
    '/api/verification/seal',
    '/api/verification/evaluate',
    '/api/agent/run',
  ];

  it('rejects unauthenticated (401) and unverified (403) callers across every protected endpoint', async () => {
    for (const route of protectedRoutes) {
      const noAuth = await request(app).post(route).send({});
      expect(noAuth.status).toBe(401);

      const unverified = await request(app)
        .post(route)
        .set('Authorization', 'Bearer unverified')
        .send({});
      expect(unverified.status).toBe(403);
    }
  });

  it('denies partial ownership on legacy /api/match/evaluate and allows verified admin oversight', async () => {
    const strongLost = asLiveReport(FICTIONAL_DEMO_CASES[0].lostReport);
    const strongFound = asLiveReport(FICTIONAL_DEMO_CASES[0].foundReport);
    const otherFound = {
      ...asLiveReport(FICTIONAL_DEMO_CASES[1].foundReport),
      ownerId: 'different_finder_uid',
    };

    // Finder owns strongFound, NOT otherFound or strongLost -> must be rejected with 403
    const partialOwnership = await request(app)
      .post('/api/match/evaluate')
      .set('Authorization', 'Bearer finder')
      .send({
        lostReport: strongLost,
        foundReports: [strongFound, otherFound],
      });
    expect(partialOwnership.status).toBe(403);

    // Verified admin can run match evaluation and agent triage across reports for moderation audit
    const adminMatch = await request(app)
      .post('/api/match/evaluate')
      .set('Authorization', 'Bearer admin')
      .send({
        lostReport: strongLost,
        foundReports: [strongFound],
      });
    expect(adminMatch.status).toBe(200);
    expect(adminMatch.body.ranked).toHaveLength(1);

    const adminAgent = await request(app)
      .post('/api/agent/run')
      .set('Authorization', 'Bearer admin')
      .send({
        trigger: 'match_evaluated',
        sourceReport: strongLost,
        counterpartReports: [strongFound],
      });
    expect(adminAgent.status).toBe(200);
  });

  it('does not echo unauthorized foreign Origin headers in CORS responses', async () => {
    const res = await request(app)
      .get('/api/health')
      .set('Origin', 'https://evil-phishing-site.example');
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});
