import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import {
  createAuthMiddleware,
  createRateLimiter,
  isFirebaseAuthConfigured,
} from './server/authMiddleware.ts';
import {
  analyzeItemDescriptionWithGemini,
  analyzeItemImageWithGemini,
  checkSemanticEquivalenceWithGemini,
  compareItemPhotosWithGemini,
  GEMINI_MODEL,
  generatePrivateVerificationQuestionsWithGemini,
  isGeminiConfigured,
} from './server/geminiClient.ts';
import { sanitizeUpstreamError, type ServerDependencies } from './server/httpUtils.ts';
import { runAutonomousRecoveryAgent } from './server/recoveryAgent.ts';
import { isPersistentEncryptionKeyConfigured } from './server/verificationCrypto.ts';
import { createAgentRouter } from './server/routes/agentRoutes.ts';
import { createAnalysisRouter } from './server/routes/analysisRoutes.ts';
import { createMatchingRouter } from './server/routes/matchingRoutes.ts';
import { createVerificationRouter } from './server/routes/verificationRoutes.ts';

export type { ServerDependencies };

export function createApp(deps: ServerDependencies = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Security headers (iframe & Google Auth popup compatible: no X-Frame-Options)
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
    next();
  });

  // Never cache authenticated or sensitive API responses
  app.use('/api', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  // Strict origin check for API routes (no wildcard CORS on authenticated endpoints)
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    const appUrl = process.env.APP_URL?.trim();

    if (origin) {
      let allowed = false;
      try {
        const parsedOrigin = new URL(origin);
        if (host && parsedOrigin.host === String(host)) allowed = true;
        if (appUrl && origin === new URL(appUrl).origin) allowed = true;
        if (parsedOrigin.hostname === 'localhost' || parsedOrigin.hostname === '127.0.0.1') {
          allowed = true;
        }
      } catch {
        allowed = false;
      }
      if (allowed) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      }
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // JSON body size cap (supports <= 4 MB base64 image uploads)
  app.use(express.json({ limit: '6mb' }));

  const requireAuth = createAuthMiddleware(deps.tokenVerifier);
  const apiRateLimit = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 60,
    keyPrefix: 'api',
  });
  const aiRateLimit = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 15,
    keyPrefix: 'ai',
  });
  const verificationRateLimit = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: 12,
    keyPrefix: 'verify',
  });

  // Health Check (Cloud Run readiness & liveness probe)
  app.get('/api/health', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      service: 'trace-ai',
      model: GEMINI_MODEL,
      geminiConfigured: isGeminiConfigured(),
      firebaseAuthConfigured: isFirebaseAuthConfigured(),
      encryptionKeyConfigured: isPersistentEncryptionKeyConfigured(),
      timestamp: new Date().toISOString(),
    });
  });

  // Modular API routers
  app.use(
    '/api',
    createAnalysisRouter({
      requireAuth,
      aiRateLimit,
      analyzeImage: deps.analyzeImage ?? analyzeItemImageWithGemini,
      analyzeDescription: deps.analyzeDescription ?? analyzeItemDescriptionWithGemini,
      compareImages: deps.compareImages ?? compareItemPhotosWithGemini,
    }),
  );

  app.use(
    '/api',
    createMatchingRouter({
      requireAuth,
      apiRateLimit,
    }),
  );

  app.use(
    '/api',
    createVerificationRouter({
      requireAuth,
      aiRateLimit,
      verificationRateLimit,
      generateQuestions: deps.generateQuestions ?? generatePrivateVerificationQuestionsWithGemini,
      semanticCheck: deps.semanticCheck ?? checkSemanticEquivalenceWithGemini,
      hasCustomSemanticCheck: Boolean(deps.semanticCheck),
    }),
  );

  app.use(
    '/api',
    createAgentRouter({
      requireAuth,
      aiRateLimit,
      runAgent: deps.runAgent ?? runAutonomousRecoveryAgent,
    }),
  );

  // Unknown API route handler
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Global error handler (never expose raw internals)
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: sanitizeUpstreamError(err, 'Internal server error.') });
  });

  return app;
}

async function startServer() {
  const app = createApp();
  const isProd = process.env.NODE_ENV === 'production';
  const port = Number(process.env.PORT) || 3000;
  const host = '0.0.0.0';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexHtmlPath = path.join(distDir, 'index.html');
    if (fs.existsSync(distDir) && fs.existsSync(indexHtmlPath)) {
      app.use(
        '/assets',
        express.static(path.join(distDir, 'assets'), {
          maxAge: '1y',
          immutable: true,
        }),
      );
      app.use(
        express.static(distDir, {
          maxAge: '1h',
          index: false,
        }),
      );
      // Express 4 SPA fallback for root and client-side routes (never intercepts /api/*)
      app.get('*', (_req: Request, res: Response) => {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(indexHtmlPath);
      });
    } else {
      console.error(
        'WARNING: Production build directory dist/index.html was not found. Run "npm run build" before starting in production mode.',
      );
    }
  }

  const server = app.listen(port, host, () => {
    console.log(
      `TRACE AI server listening on http://${host}:${port} (${isProd ? 'production' : 'development'})`,
    );
  });

  // Cloud Run sends SIGTERM during scale-down and revision rollouts
  const shutdown = (signal: string) => {
    console.log(`Received ${signal}; shutting down TRACE AI server gracefully...`);
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 8_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  startServer().catch((err) => {
    console.error('Failed to start TRACE AI server:', err);
    process.exit(1);
  });
}
