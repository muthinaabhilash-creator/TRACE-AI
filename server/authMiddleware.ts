import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

export interface AuthenticatedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  isAdmin: boolean;
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthenticatedUser;
    }
  }
}

const DEFAULT_ADMIN_EMAILS = ['muthinaabhilash@gmail.com'];

function getAdminEmailAllowlist(): Set<string> {
  const fromEnv = (process.env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return new Set([...DEFAULT_ADMIN_EMAILS, ...fromEnv]);
}

function getFirebaseProjectId(): string | undefined {
  if (process.env.FIREBASE_PROJECT_ID) {
    return process.env.FIREBASE_PROJECT_ID;
  }
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { projectId?: string };
      if (parsed.projectId && parsed.projectId !== 'remixed-project-id') {
        return parsed.projectId;
      }
    }
  } catch {
    // Handled gracefully below
  }
  return undefined;
}

export function isFirebaseAuthConfigured(): boolean {
  return Boolean(getFirebaseProjectId());
}

function getFirebaseAdminAuth() {
  const projectId = getFirebaseProjectId();
  if (!projectId) {
    throw new Error('Firebase projectId is not configured for token verification.');
  }
  const app = getApps().length > 0 ? getApp() : initializeApp({ projectId });
  return getAuth(app);
}

export type TokenVerifierFn = (idToken: string) => Promise<{
  uid: string;
  email?: string;
  email_verified?: boolean;
}>;

/**
 * Verifies Firebase Auth ID tokens using firebase-admin/auth verifyIdToken(token),
 * which requires zero IAM permissions and works across Starter Tier & Cloud Run.
 */
export function createAuthMiddleware(customVerifier?: TokenVerifierFn) {
  return async function requireFirebaseAuth(req: Request, res: Response, next: NextFunction) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({
        error: 'Authentication required. Sign in with your account to access this endpoint.',
      });
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token || token.length > 8192) {
      res.status(401).json({ error: 'Invalid authentication token.' });
      return;
    }

    try {
      const decoded = customVerifier
        ? await customVerifier(token)
        : await getFirebaseAdminAuth().verifyIdToken(token);

      const email = (decoded.email ?? '').toLowerCase();
      const emailVerified = Boolean(decoded.email_verified);

      if (!emailVerified) {
        res.status(403).json({
          error: 'Verified email identity is required for protected operations.',
        });
        return;
      }

      const adminAllowlist = getAdminEmailAllowlist();
      req.authUser = {
        uid: decoded.uid,
        email,
        emailVerified,
        isAdmin: Boolean(email && adminAllowlist.has(email)),
      };
      next();
    } catch {
      res.status(401).json({
        error: 'Session expired or invalid authentication token. Please sign in again.',
      });
    }
  };
}

/**
 * Lightweight bounded sliding-window in-memory rate limiter for API & AI endpoints.
 */
export function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  maxBuckets?: number;
}) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  const maxBuckets = options.maxBuckets ?? 5000;

  const pruneExpired = (now: number) => {
    if (buckets.size < maxBuckets) return;
    for (const [k, entry] of buckets) {
      if (entry.resetAt <= now) {
        buckets.delete(k);
      }
    }
    if (buckets.size >= maxBuckets) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey) buckets.delete(oldestKey);
    }
  };

  return function rateLimiter(req: Request, res: Response, next: NextFunction) {
    const now = Date.now();
    const actorKey =
      req.authUser?.uid ||
      (typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',')[0].trim()
        : req.ip) ||
      'unknown';
    const key = `${options.keyPrefix}:${actorKey}`;

    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      pruneExpired(now);
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    if (existing.count >= options.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: `Rate limit exceeded. Please wait ${retryAfterSec}s before retrying.`,
      });
      return;
    }

    existing.count += 1;
    next();
  };
}
