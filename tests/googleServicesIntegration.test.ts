import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server.ts';
import {
  callGeminiWithRetry,
  GEMINI_MODEL,
  GeminiTimeoutError,
  isTransientGeminiError,
  parseGeminiJson,
} from '../server/geminiClient.ts';
import { classifyUpstreamErrorStatus, sanitizeUpstreamError } from '../server/httpUtils.ts';
import { sealVerificationAnswers } from '../server/verificationCrypto.ts';
import { formatAppError } from '../src/lib/errorUtils.ts';

describe('Gemini Client Reliability, Retries & JSON Parsing', () => {
  it('retries transient 503 and 429 errors with exponential backoff and succeeds on recovery', async () => {
    const sleepCalls: number[] = [];
    let attempt = 0;

    const result = await callGeminiWithRetry(
      async () => {
        attempt += 1;
        if (attempt === 1) {
          throw Object.assign(new Error('503 Service Unavailable'), { status: 503 });
        }
        if (attempt === 2) {
          throw Object.assign(new Error('429 RESOURCE_EXHAUSTED'), { status: 429 });
        }
        return 'recovered';
      },
      {
        maxAttempts: 3,
        baseDelayMs: 100,
        sleepFn: async (ms) => {
          sleepCalls.push(ms);
        },
      },
    );

    expect(result).toBe('recovered');
    expect(attempt).toBe(3);
    expect(sleepCalls).toHaveLength(2);
    expect(sleepCalls[0]).toBeGreaterThanOrEqual(100);
    expect(sleepCalls[1]).toBeGreaterThanOrEqual(200);
  });

  it('does NOT retry permanent auth, invalid-key, or 400 client errors', async () => {
    let attempts = 0;
    await expect(
      callGeminiWithRetry(
        async () => {
          attempts += 1;
          throw Object.assign(new Error('API_KEY_INVALID: bad credential'), { status: 403 });
        },
        {
          maxAttempts: 3,
          sleepFn: async () => {},
        },
      ),
    ).rejects.toThrow('API_KEY_INVALID');

    expect(attempts).toBe(1);
    expect(isTransientGeminiError(new Error('GEMINI_API_KEY is not configured on the server.'))).toBe(false);
    expect(isTransientGeminiError(Object.assign(new Error('Bad Request'), { status: 400 }))).toBe(false);
  });

  it('enforces per-attempt timeout protection and surfaces GeminiTimeoutError', async () => {
    let attempts = 0;
    await expect(
      callGeminiWithRetry(
        async () => {
          attempts += 1;
          await new Promise((resolve) => setTimeout(resolve, 80));
          return 'late';
        },
        {
          maxAttempts: 2,
          timeoutMs: 15,
          sleepFn: async () => {},
        },
      ),
    ).rejects.toBeInstanceOf(GeminiTimeoutError);

    expect(attempts).toBe(2);
  });

  it('parses clean and markdown-fenced JSON responses and rejects malformed payloads', () => {
    expect(parseGeminiJson<{ ok: boolean }>('{"ok":true}', 'test')).toEqual({ ok: true });
    expect(parseGeminiJson<{ ok: boolean }>('```json\n{"ok":true}\n```', 'test')).toEqual({
      ok: true,
    });
    expect(() => parseGeminiJson('', 'test')).toThrow('empty test response');
    expect(() => parseGeminiJson('not-json', 'test')).toThrow('did not return valid JSON');
  });
});

describe('Upstream Error Classification & Secret Redaction', () => {
  it('classifies Gemini HTTP statuses accurately without exposing secrets', () => {
    expect(classifyUpstreamErrorStatus(new GeminiTimeoutError(5000))).toBe(504);
    expect(classifyUpstreamErrorStatus(new Error('429 RESOURCE_EXHAUSTED'))).toBe(429);
    expect(classifyUpstreamErrorStatus(new Error('PERMISSION_DENIED'))).toBe(503);
    expect(classifyUpstreamErrorStatus(new Error('GEMINI_API_KEY is not configured'))).toBe(503);
    expect(classifyUpstreamErrorStatus(new Error('Invalid sealed verification envelope.'))).toBe(400);

    const leakedKeyMsg = sanitizeUpstreamError(
      new Error('Failed with key AIzaSyB1234567890abcdefghijklmno12345'),
      'Upstream AI failure.',
    );
    expect(leakedKeyMsg).toBe('Upstream AI failure.');
    expect(leakedKeyMsg).not.toContain('AIza');
  });

  it('formats Firestore quota-exceeded and offline errors into actionable plain English', () => {
    const quotaJson = JSON.stringify({
      error: 'Quota exceeded for Firestore operations',
      operationType: 'list',
      path: 'reports',
    });
    expect(formatAppError(new Error(quotaJson), 'Fallback')).toContain('quota');

    const offlineJson = JSON.stringify({
      error: 'Failed to get document because the client is offline.',
      operationType: 'get',
      path: 'reports/abc',
    });
    expect(formatAppError(new Error(offlineJson), 'Fallback')).toContain('unavailable');
  });
});

describe('Verification Route Upstream Failure Propagation & Health Readiness', () => {
  let baseUrl = '';
  let closeServer: () => Promise<void>;
  const semanticCheckSpy = vi.fn();

  beforeAll(async () => {
    const app = createApp({
      tokenVerifier: async (token) => {
        if (token === 'verified-user') {
          return { uid: 'uid_owner', email: 'owner@example.com', email_verified: true };
        }
        throw new Error('Invalid token');
      },
      semanticCheck: semanticCheckSpy,
    });

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    closeServer = () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  });

  afterAll(async () => {
    await closeServer();
  });

  it('exposes non-sensitive Google service readiness flags on /api/health', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe('ok');
    expect(body.model).toBe(GEMINI_MODEL);
    expect(typeof body.geminiConfigured).toBe('boolean');
    expect(body.firebaseAuthConfigured).toBe(true);
    expect(typeof body.encryptionKeyConfigured).toBe('boolean');
    expect(JSON.stringify(body)).not.toContain('AIza');
  });

  it('propagates transient Gemini failure (HTTP 503) on borderline semantic verification instead of silently failing the owner', async () => {
    semanticCheckSpy.mockRejectedValueOnce(Object.assign(new Error('503 UNAVAILABLE'), { status: 503 }));

    const envelope = sealVerificationAnswers('rep_borderline_1', 'uid_owner', [
      {
        id: 'vq_1',
        prompt: 'What engraving is inside the inner pocket?',
        category: 'mark',
        canonicalAnswer: 'initials R.K. stitched beside blue compass patch',
        expectedKeywords: ['initials', 'stitched', 'blue', 'compass', 'patch'],
      },
    ]);

    const res = await fetch(`${baseUrl}/api/verification/evaluate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer verified-user',
      },
      body: JSON.stringify({
        matchId: 'match_borderline_1',
        reportId: 'rep_borderline_1',
        sealedAnswerEnvelope: envelope,
        answers: [
          {
            questionId: 'vq_1',
            // Borderline: matches 2/5 keywords ("compass", "blue") -> 0.40 coverage -> invokes Gemini semanticCheck
            answer: 'small blue compass emblem sewn inside',
          },
        ],
      }),
    });

    expect(semanticCheckSpy).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toContain('temporarily unavailable');
  });
});

describe('Google Services Configuration & Client Boundary Audit', () => {
  it('uses an active non-deprecated Gemini model and declares server-side capability in metadata.json', () => {
    expect(GEMINI_MODEL).toBe('gemini-4-hydrogen');
    expect(GEMINI_MODEL).not.toMatch(/gemini-1\.5|gemini-2\.0|gemini-pro/);

    const metadata = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'metadata.json'), 'utf8'),
    ) as { majorCapabilities?: string[] };
    expect(metadata.majorCapabilities).toContain('MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API');
  });

  it('has a real provisioned Firebase config with named Firestore database and complete .env.example', () => {
    const firebaseConfig = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'firebase-applet-config.json'), 'utf8'),
    ) as { projectId?: string; apiKey?: string; firestoreDatabaseId?: string };

    expect(firebaseConfig.projectId).toBeTruthy();
    expect(firebaseConfig.projectId).not.toBe('remixed-project-id');
    expect(firebaseConfig.apiKey).toBeTruthy();
    expect(firebaseConfig.firestoreDatabaseId).toBeTruthy();

    const envExample = fs.readFileSync(path.resolve(process.cwd(), '.env.example'), 'utf8');
    expect(envExample).toContain('GEMINI_API_KEY=');
    expect(envExample).toContain('FIREBASE_PROJECT_ID=');
    expect(envExample).toContain('VERIFICATION_ENCRYPTION_KEY=');
    expect(envExample).not.toMatch(/AIza[0-9A-Za-z_-]{20,}/);
  });

  it('never imports @google/genai or references GEMINI_API_KEY in client src/ files', () => {
    const srcRoot = path.resolve(process.cwd(), 'src');
    const walk = (dir: string): string[] => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      return entries.flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return walk(full);
        if (/\.(ts|tsx)$/.test(entry.name)) return [full];
        return [];
      });
    };

    const clientFiles = walk(srcRoot);
    expect(clientFiles.length).toBeGreaterThan(10);
    for (const file of clientFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toContain('@google/genai');
      expect(content).not.toContain('GEMINI_API_KEY');
    }
  });
});
