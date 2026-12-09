import { auth } from './firebase.ts';
import type {
  AgentRunApiResponse,
  AgentTrigger,
  AllowedImageMime,
  DescriptionAnalysisResult,
  ItemCategory,
  ItemReport,
  RankedCounterpartResult,
  RecoveryStage,
  StructuredFingerprint,
  VerificationEvaluationResponse,
  VerificationQuestion,
  VisualComparisonResult,
} from '../shared/types.ts';
import { MAX_PREVIEW_DATA_URL_LENGTH } from '../shared/validation.ts';

export type { AgentRunApiResponse };

const DEFAULT_TIMEOUT_MS = 55_000;
const inFlightRequests = new Map<string, Promise<unknown>>();

export class ApiError extends Error {
  readonly status: number;
  readonly retryAfterSeconds?: number;

  constructor(message: string, status: number, retryAfterSeconds?: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

interface PostOptions {
  timeoutMs?: number;
  idempotent?: boolean;
  deduplicate?: boolean;
}

function isRetryableStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

async function executeSinglePost<T>(
  endpoint: string,
  bodyString: string,
  idToken: string,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: bodyString,
      signal: controller.signal,
    });

    const data = (await response.json().catch(() => ({}))) as { error?: string } & T;
    if (!response.ok) {
      const retryAfterRaw = response.headers.get('Retry-After');
      const retryAfterSeconds = retryAfterRaw ? Number.parseInt(retryAfterRaw, 10) : undefined;
      const fallbackMessage =
        response.status === 429 && Number.isFinite(retryAfterSeconds)
          ? `Rate limit reached. Please wait ${retryAfterSeconds}s and retry.`
          : `Request failed (${response.status})`;
      throw new ApiError(
        data.error || fallbackMessage,
        response.status,
        Number.isFinite(retryAfterSeconds) ? retryAfterSeconds : undefined,
      );
    }
    return data;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

async function authenticatedPost<T>(
  endpoint: string,
  payload: unknown,
  options: PostOptions = {},
): Promise<T> {
  const user = auth.currentUser;
  if (!user) {
    throw new ApiError('Please sign in to perform this action.', 401);
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const bodyString = JSON.stringify(payload);
  const dedupeKey = options.deduplicate ? `${user.uid}:${endpoint}:${bodyString}` : null;

  if (dedupeKey && inFlightRequests.has(dedupeKey)) {
    return inFlightRequests.get(dedupeKey) as Promise<T>;
  }

  const runRequest = async (): Promise<T> => {
    const maxAttempts = options.idempotent ? 2 : 1;
    let forceTokenRefresh = false;
    let refreshedAfter401 = false;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const idToken = await user.getIdToken(forceTokenRefresh);
      forceTokenRefresh = false;

      try {
        return await executeSinglePost<T>(endpoint, bodyString, idToken, timeoutMs);
      } catch (err) {
        // Automatic one-time recovery when a cached Firebase ID token just expired
        if (err instanceof ApiError && err.status === 401 && !refreshedAfter401) {
          refreshedAfter401 = true;
          forceTokenRefresh = true;
          attempt -= 1;
          continue;
        }

        const isTransientApi = err instanceof ApiError && isRetryableStatus(err.status);
        const isTransientNetwork =
          !(err instanceof ApiError) &&
          err instanceof Error &&
          err.name !== 'AbortError';

        if ((isTransientApi || isTransientNetwork) && attempt < maxAttempts) {
          const backoffMs = 500 * attempt + Math.floor(Math.random() * 200);
          await new Promise((resolve) => globalThis.setTimeout(resolve, backoffMs));
          continue;
        }

        throw err;
      }
    }

    throw new ApiError('Request failed after retries.', 503);
  };

  if (!dedupeKey) {
    return runRequest();
  }

  const promise = runRequest().finally(() => {
    inFlightRequests.delete(dedupeKey);
  });
  inFlightRequests.set(dedupeKey, promise);
  return promise;
}

export async function analyzeItemPhoto(params: {
  imageBase64: string;
  mimeType: AllowedImageMime;
  hintCategory?: ItemCategory;
  userDescription?: string;
}): Promise<StructuredFingerprint> {
  const data = await authenticatedPost<{ fingerprint: StructuredFingerprint }>(
    '/api/analyze-image',
    params,
    { idempotent: true, deduplicate: true },
  );
  return data.fingerprint;
}

export async function analyzeItemDescription(params: {
  description: string;
  title?: string;
  hintCategory?: ItemCategory;
  approximateLocation?: string;
}): Promise<DescriptionAnalysisResult> {
  const data = await authenticatedPost<{ analysis: DescriptionAnalysisResult }>(
    '/api/analyze-description',
    params,
    { idempotent: true, deduplicate: true },
  );
  return data.analysis;
}

export async function compareItemPhotos(params: {
  lostImageDataUrl: string;
  foundImageDataUrl: string;
  lostTitle: string;
  foundTitle: string;
  category: ItemCategory;
}): Promise<VisualComparisonResult> {
  const data = await authenticatedPost<{ comparison: VisualComparisonResult }>(
    '/api/match/compare-images',
    params,
    { idempotent: true, deduplicate: true },
  );
  return data.comparison;
}

/**
 * Evaluates a user's report (either lost OR found) against opposite-type candidate reports
 * in a single server request — avoiding N+1 loops for found reports.
 */
export async function evaluateMatchesOnServer(
  sourceReport: ItemReport,
  counterpartReports: ItemReport[],
): Promise<RankedCounterpartResult[]> {
  const body =
    sourceReport.reportType === 'lost'
      ? { lostReport: sourceReport, foundReports: counterpartReports }
      : { sourceReport, counterpartReports };

  const data = await authenticatedPost<{ ranked: RankedCounterpartResult[] }>(
    '/api/match/evaluate',
    body,
    { idempotent: true, deduplicate: true },
  );
  return data.ranked;
}

export async function sealPrivateVerification(params: {
  reportId: string;
  itemTitle: string;
  category: ItemCategory;
  publicDescription: string;
  privateMarks: string[];
  privateNotes: string;
}): Promise<{
  questions: VerificationQuestion[];
  sealedAnswerEnvelope: string;
}> {
  return authenticatedPost('/api/verification/seal', params, { idempotent: true });
}

export async function evaluateVerificationAnswers(params: {
  matchId: string;
  reportId: string;
  sealedAnswerEnvelope: string;
  answers: { questionId: string; answer: string }[];
}): Promise<VerificationEvaluationResponse> {
  return authenticatedPost('/api/verification/evaluate', params, { idempotent: false });
}

export async function runRecoveryAgent(params: {
  trigger: AgentTrigger;
  sourceReport: ItemReport;
  counterpartReports: ItemReport[];
  existingMatchStage?: RecoveryStage;
  verificationPassed?: boolean;
  lostOwnerConsent?: boolean;
  foundOwnerConsent?: boolean;
}): Promise<AgentRunApiResponse> {
  return authenticatedPost('/api/agent/run', params, { idempotent: true });
}

/**
 * Reads an image file as a base64 payload for Gemini analysis and creates
 * a compact JPEG preview thumbnail strictly under Firestore's field size budget.
 */
export async function prepareImageUpload(file: File): Promise<{
  rawBase64: string;
  mimeType: AllowedImageMime;
  previewDataUrl: string;
}> {
  const allowed = new Set<string>(['image/jpeg', 'image/png', 'image/webp']);
  if (!allowed.has(file.type)) {
    throw new Error('Please upload a JPEG, PNG, or WebP photograph.');
  }
  if (file.size > 4 * 1024 * 1024) {
    throw new Error('Image file must be 4 MB or smaller.');
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });

  const rawBase64 = rawDataUrl.replace(/^data:image\/[a-zA-Z+]+;base64,/, '');

  const previewDataUrl = await new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 420;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve('');
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      let quality = 0.72;
      let output = canvas.toDataURL('image/jpeg', quality);
      while (output.length > MAX_PREVIEW_DATA_URL_LENGTH && quality > 0.25) {
        quality -= 0.12;
        output = canvas.toDataURL('image/jpeg', quality);
      }
      resolve(output.length <= MAX_PREVIEW_DATA_URL_LENGTH ? output : '');
    };
    img.onerror = () => resolve('');
    img.src = rawDataUrl;
  });

  return {
    rawBase64,
    mimeType: file.type as AllowedImageMime,
    previewDataUrl,
  };
}
