import type { Response } from 'express';
import { ZodError } from 'zod';
import type { TokenVerifierFn } from './authMiddleware.ts';
import {
  extractErrorStatus,
  GeminiTimeoutError,
  type analyzeItemDescriptionWithGemini,
  type analyzeItemImageWithGemini,
  type checkSemanticEquivalenceWithGemini,
  type compareItemPhotosWithGemini,
  type generatePrivateVerificationQuestionsWithGemini,
} from './geminiClient.ts';
import type { runAutonomousRecoveryAgent } from './recoveryAgent.ts';

export interface ServerDependencies {
  tokenVerifier?: TokenVerifierFn;
  analyzeImage?: typeof analyzeItemImageWithGemini;
  analyzeDescription?: typeof analyzeItemDescriptionWithGemini;
  compareImages?: typeof compareItemPhotosWithGemini;
  generateQuestions?: typeof generatePrivateVerificationQuestionsWithGemini;
  semanticCheck?: typeof checkSemanticEquivalenceWithGemini;
  runAgent?: typeof runAutonomousRecoveryAgent;
}

export function sanitizeUpstreamError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : fallback;
  const upper = raw.toUpperCase();

  // Never leak environment secrets, API keys, bearer tokens, or stack fragments
  if (/AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z_-]{20,}|Bearer\s+[A-Za-z0-9._-]{20,}/i.test(raw)) {
    return fallback;
  }
  if (
    upper.includes('GEMINI_API_KEY') ||
    upper.includes('API_KEY_INVALID') ||
    upper.includes('PERMISSION_DENIED') ||
    upper.includes('UNAUTHENTICATED')
  ) {
    return 'AI service is not configured or credentials were rejected on the server.';
  }
  if (
    err instanceof GeminiTimeoutError ||
    upper.includes('DEADLINE_EXCEEDED') ||
    upper.includes('TIMED OUT') ||
    upper.includes('TIMEOUT')
  ) {
    return 'AI analysis timed out. Please retry in a moment.';
  }
  if (upper.includes('RESOURCE_EXHAUSTED') || upper.includes('429')) {
    return 'AI service rate limit or quota reached. Please wait a moment and try again.';
  }
  if (upper.includes('UNAVAILABLE') || upper.includes('503')) {
    return 'AI service is temporarily unavailable. Please retry shortly.';
  }

  return raw.slice(0, 240);
}

export function classifyUpstreamErrorStatus(err: unknown, defaultStatus = 502): number {
  if (err instanceof GeminiTimeoutError) {
    return 504;
  }

  const rawMessage = err instanceof Error ? err.message : '';
  const upper = rawMessage.toUpperCase();

  if (
    rawMessage.includes('valid JPEG') ||
    rawMessage.includes('Invalid sealed verification envelope') ||
    rawMessage.includes('Verification envelope context mismatch') ||
    upper.includes('UNABLE TO AUTHENTICATE DATA') ||
    upper.includes('UNSUPPORTED STATE')
  ) {
    return 400;
  }

  const status = extractErrorStatus(err);
  if (status === 429 || upper.includes('RESOURCE_EXHAUSTED') || upper.includes('429')) {
    return 429;
  }
  if (
    status === 504 ||
    upper.includes('DEADLINE_EXCEEDED') ||
    upper.includes('ETIMEDOUT') ||
    upper.includes('TIMED OUT') ||
    upper.includes('TIMEOUT')
  ) {
    return 504;
  }
  if (
    status === 503 ||
    status === 401 ||
    status === 403 ||
    upper.includes('GEMINI_API_KEY') ||
    upper.includes('API_KEY_INVALID') ||
    upper.includes('PERMISSION_DENIED') ||
    upper.includes('UNAVAILABLE') ||
    upper.includes('503')
  ) {
    return 503;
  }
  if (status === 404 || upper.includes('NOT_FOUND')) {
    return 502;
  }

  return defaultStatus;
}

export function sendRouteError(
  res: Response,
  err: unknown,
  options: {
    validationMessage: string;
    fallbackMessage: string;
    defaultStatus?: number;
  },
): void {
  if (err instanceof ZodError) {
    res.status(400).json({
      error: options.validationMessage,
      details: err.issues.map((issue) => issue.message),
    });
    return;
  }

  const status = classifyUpstreamErrorStatus(err, options.defaultStatus ?? 502);
  res.status(status).json({
    error: sanitizeUpstreamError(err, options.fallbackMessage),
  });
}
