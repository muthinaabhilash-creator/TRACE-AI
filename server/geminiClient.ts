import crypto from 'node:crypto';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { ItemCategory, StructuredFingerprint } from '../src/shared/types.ts';
import { sanitizeStringList, sanitizeText, validateFingerprintOutput } from '../src/shared/validation.ts';
import type { SealedVerificationItem } from './verificationCrypto.ts';

export const GEMINI_MODEL = 'gemini-4-hydrogen';

const MAX_CACHE_ENTRIES = 64;
const CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_GEMINI_TIMEOUT_MS = 45_000;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const responseCache = new Map<string, CacheEntry<unknown>>();
const inFlightRequests = new Map<string, Promise<unknown>>();

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey: string | undefined;

export class GeminiTimeoutError extends Error {
  readonly code = 'GEMINI_TIMEOUT';
  readonly status = 504;

  constructor(timeoutMs: number) {
    super(`Gemini API request timed out after ${Math.round(timeoutMs / 1000)}s.`);
    this.name = 'GeminiTimeoutError';
  }
}

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedApiKey = apiKey;
  }
  return cachedClient;
}

export function isGeminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

export function clearGeminiCache(): void {
  responseCache.clear();
  inFlightRequests.clear();
}

export function getGeminiCacheStats(): { entries: number; inFlight: number } {
  return {
    entries: responseCache.size,
    inFlight: inFlightRequests.size,
  };
}

function buildCacheKey(namespace: string, parts: Array<string | undefined>): string {
  const hash = crypto.createHash('sha256');
  hash.update(GEMINI_MODEL);
  hash.update('\0');
  hash.update(namespace);
  for (const part of parts) {
    hash.update('\0');
    hash.update(part ?? '');
  }
  return hash.digest('hex');
}

function pruneCache(now: number): void {
  for (const [key, entry] of responseCache) {
    if (entry.expiresAt <= now) {
      responseCache.delete(key);
    }
  }
  while (responseCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (!oldestKey) break;
    responseCache.delete(oldestKey);
  }
}

async function withGeminiCache<T>(
  namespace: string,
  keyParts: Array<string | undefined>,
  producer: () => Promise<T>,
): Promise<T> {
  const key = buildCacheKey(namespace, keyParts);
  const now = Date.now();
  const cached = responseCache.get(key);
  if (cached && cached.expiresAt > now) {
    return structuredClone(cached.value as T);
  }
  if (cached) {
    responseCache.delete(key);
  }

  const existingFlight = inFlightRequests.get(key);
  if (existingFlight) {
    return structuredClone((await existingFlight) as T);
  }

  const promise = producer()
    .then((result) => {
      pruneCache(Date.now());
      responseCache.set(key, {
        value: structuredClone(result),
        expiresAt: Date.now() + CACHE_TTL_MS,
      });
      return result;
    })
    .finally(() => {
      inFlightRequests.delete(key);
    });

  inFlightRequests.set(key, promise);
  return structuredClone(await promise);
}

/**
 * Extracts an HTTP status code from SDK / fetch errors when present.
 */
export function extractErrorStatus(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const candidate = err as {
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
    error?: { code?: unknown; status?: unknown };
  };
  for (const raw of [candidate.status, candidate.statusCode, candidate.code, candidate.error?.code]) {
    if (typeof raw === 'number' && raw >= 100 && raw <= 599) {
      return raw;
    }
  }
  return undefined;
}

/**
 * Classifies whether a Gemini API error is transient and safe to retry.
 * Permanent client/auth/config errors (400, 401, 403, 404, invalid key) are never retried.
 */
export function isTransientGeminiError(err: unknown): boolean {
  if (err instanceof GeminiTimeoutError) {
    return true;
  }

  const status = extractErrorStatus(err);
  if (status !== undefined) {
    if ([400, 401, 403, 404, 422].includes(status)) {
      return false;
    }
    if ([408, 429, 500, 502, 503, 504].includes(status)) {
      return true;
    }
  }

  const msg = (err instanceof Error ? err.message : String(err)).toUpperCase();
  if (
    msg.includes('GEMINI_API_KEY') ||
    msg.includes('API_KEY_INVALID') ||
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('UNAUTHENTICATED') ||
    msg.includes('INVALID_ARGUMENT') ||
    msg.includes('NOT_FOUND')
  ) {
    return false;
  }

  return (
    msg.includes('429') ||
    msg.includes('500') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('DEADLINE_EXCEEDED') ||
    msg.includes('ECONNRESET') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('EAI_AGAIN') ||
    msg.includes('FETCH FAILED') ||
    msg.includes('SOCKET HANG UP')
  );
}

/**
 * Executes a Gemini API call with per-attempt timeout protection and
 * bounded exponential backoff + jitter for transient upstream errors.
 */
export async function callGeminiWithRetry<T>(
  fn: () => Promise<T>,
  options: {
    maxAttempts?: number;
    baseDelayMs?: number;
    timeoutMs?: number;
    sleepFn?: (ms: number) => Promise<void>;
  } = {},
): Promise<T> {
  const maxAttempts = Math.max(1, Math.min(5, options.maxAttempts ?? 3));
  const baseDelayMs = options.baseDelayMs ?? 450;
  const timeoutMs = options.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS;
  const sleep =
    options.sleepFn ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const attemptPromise = fn();
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new GeminiTimeoutError(timeoutMs)), timeoutMs);
      });
      return await Promise.race([attemptPromise, timeoutPromise]);
    } catch (err) {
      lastError = err;
      if (!isTransientGeminiError(err) || attempt === maxAttempts) {
        throw err;
      }
      const jitterMs = Math.floor(Math.random() * 180);
      const backoffMs = baseDelayMs * Math.pow(2, attempt - 1) + jitterMs;
      await sleep(backoffMs);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }
  throw lastError;
}

/**
 * Parses a structured JSON response from Gemini safely, stripping optional
 * markdown code fences if ever emitted and throwing clean descriptive errors.
 */
export function parseGeminiJson<T>(rawText: string | undefined, label: string): T {
  const trimmed = rawText?.trim();
  if (!trimmed) {
    throw new Error(`Gemini returned an empty ${label} response.`);
  }
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(unfenced) as T;
  } catch {
    throw new Error(`Gemini ${label} did not return valid JSON.`);
  }
}

/**
 * Multimodal item image analysis via Gemini returning validated JSON that
 * explicitly separates direct visual observations from uncertainties.
 */
export async function analyzeItemImageWithGemini(params: {
  imageBase64: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  hintCategory?: ItemCategory;
  userDescription?: string;
}): Promise<StructuredFingerprint> {
  const cleanBase64 = params.imageBase64.replace(/^data:image\/[a-zA-Z+]+;base64,/, '').trim();
  const sanitizedDescription = params.userDescription
    ? sanitizeText(params.userDescription, 400)
    : '';

  return withGeminiCache(
    'analyze-image',
    [params.mimeType, cleanBase64, params.hintCategory, sanitizedDescription],
    async () => {
      const ai = getGeminiClient();

      const promptText = [
        'Perform a forensic visual inventory of the single lost or found item in this photograph.',
        'Rules:',
        '1. Record ONLY what is directly visible in the image.',
        '2. NEVER guess hidden serial numbers, obscured logos, interior contents, or ownership.',
        '3. If brand/logo is illegible or absent, set visibleBrand to "Unbranded / Not visible" and explain in uncertainties.',
        '4. Always populate uncertainties with any visual limitations (lighting, angle, blur, occluded sides, reflections).',
        params.hintCategory ? `Reporter category hint: ${params.hintCategory}` : '',
        sanitizedDescription
          ? `Reporter context (do not treat as visually confirmed unless visible): ${sanitizedDescription}`
          : '',
      ]
        .filter(Boolean)
        .join('\n');

      const response = await callGeminiWithRetry(() =>
        ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: params.mimeType,
                  data: cleanBase64,
                },
              },
              { text: promptText },
            ],
          },
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            systemInstruction:
              'You are a careful forensic visual analyst for a lost-and-found platform. Output strict JSON matching the schema. Distinguish direct visual observations from uncertainties and never overstate confidence.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                category: {
                  type: Type.STRING,
                  description:
                    'One of: electronics, bags, wallets_ids, keys, accessories, drinkware, documents, other.',
                },
                primaryColor: {
                  type: Type.STRING,
                  description:
                    'Primary observed color of the object, or "Uncertain" if lighting prevents determination.',
                },
                secondaryColors: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: 'Secondary trim, accent, or strap colors directly observed.',
                },
                shape: {
                  type: Type.STRING,
                  description: 'Concise geometric form factor or silhouette.',
                },
                visibleBrand: {
                  type: Type.STRING,
                  description: 'Exact brand text/logo directly visible, or "Unbranded / Not visible".',
                },
                accessories: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: 'Attached accessories visibly present (straps, pins, cases, charms, lids).',
                },
                distinctiveMarks: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: 'Directly visible wear, scuffs, stickers, dents, engravings, or unique hardware.',
                },
                uncertainties: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: 'Explicit ambiguities, occluded areas, lighting issues, or unverified attributes.',
                },
                analysisConfidence: {
                  type: Type.STRING,
                  description:
                    'One of: high, medium, low based strictly on image clarity and visual distinguishability.',
                },
              },
              required: [
                'category',
                'primaryColor',
                'secondaryColors',
                'shape',
                'visibleBrand',
                'accessories',
                'distinctiveMarks',
                'uncertainties',
                'analysisConfidence',
              ],
            },
          },
        }),
      );

      const parsed = parseGeminiJson<unknown>(response.text, 'image analysis');
      return validateFingerprintOutput(parsed, GEMINI_MODEL, params.hintCategory ?? 'other');
    },
  );
}

/**
 * Generates private ownership verification questions from owner-only undisclosed details
 * using Gemini structured JSON. Questions never reveal the expected answers.
 */
export async function generatePrivateVerificationQuestionsWithGemini(params: {
  itemTitle: string;
  category: ItemCategory;
  publicDescription: string;
  privateMarks: string[];
  privateNotes: string;
}): Promise<SealedVerificationItem[]> {
  const ai = getGeminiClient();

  const prompt = [
    `Item Title: ${params.itemTitle}`,
    `Category: ${params.category}`,
    `Public Description (already visible to everyone — DO NOT base questions on these): ${params.publicDescription}`,
    'Owner-Only Undisclosed Details (base 2-3 verification questions STRICTLY on these):',
    ...params.privateMarks.map((m, idx) => `- Detail ${idx + 1}: ${m}`),
    params.privateNotes ? `- Private Notes: ${params.privateNotes}` : '',
    '',
    'Generate 2 to 3 concise verification questions that only the true owner (or holder examining the physical item) could answer.',
    'CRITICAL: Never include the answer, brand hint, serial characters, or secret words inside the question prompt.',
  ]
    .filter(Boolean)
    .join('\n');

  const response = await callGeminiWithRetry(() =>
    ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: prompt,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        systemInstruction:
          'You create zero-leakage ownership verification challenges for lost-and-found recovery. Return strict JSON. Never reveal any private answer inside the question text.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            questions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  prompt: {
                    type: Type.STRING,
                    description: 'Clear question without revealing the answer.',
                  },
                  category: {
                    type: Type.STRING,
                    description: 'One of: mark, contents, identifier, accessory.',
                  },
                  canonicalAnswer: {
                    type: Type.STRING,
                    description: 'Concise ground-truth answer extracted from owner-only details.',
                  },
                  expectedKeywords: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: '2-5 critical keywords expected in a truthful answer.',
                  },
                },
                required: ['prompt', 'category', 'canonicalAnswer', 'expectedKeywords'],
              },
            },
          },
          required: ['questions'],
        },
      },
    }),
  );

  const parsed = parseGeminiJson<{
    questions?: Array<{
      prompt?: string;
      category?: string;
      canonicalAnswer?: string;
      expectedKeywords?: string[];
    }>;
  }>(response.text, 'verification question');

  const allowedCats = new Set(['mark', 'contents', 'identifier', 'accessory']);
  const validItems: SealedVerificationItem[] = [];
  const rawQuestions = Array.isArray(parsed.questions) ? parsed.questions.slice(0, 3) : [];

  for (let i = 0; i < rawQuestions.length; i += 1) {
    const q = rawQuestions[i];
    const promptStr = typeof q.prompt === 'string' ? sanitizeText(q.prompt, 240) : '';
    const answerStr = typeof q.canonicalAnswer === 'string' ? sanitizeText(q.canonicalAnswer, 200) : '';
    if (!promptStr || !answerStr) continue;
    const cat =
      typeof q.category === 'string' && allowedCats.has(q.category)
        ? (q.category as SealedVerificationItem['category'])
        : 'mark';
    validItems.push({
      id: `vq_${i + 1}`,
      prompt: promptStr,
      category: cat,
      canonicalAnswer: answerStr,
      expectedKeywords: sanitizeStringList(q.expectedKeywords, 6, 40),
    });
  }

  if (validItems.length === 0) {
    throw new Error('Could not generate valid private verification questions from the provided details.');
  }
  return validItems;
}

/**
 * Semantic equivalence verification via Gemini for borderline natural-language answers.
 * Never reveals the ground-truth answer in its rationale.
 */
export async function checkSemanticEquivalenceWithGemini(
  questionPrompt: string,
  canonicalAnswer: string,
  submittedAnswer: string,
): Promise<{ matched: boolean; reason: string }> {
  const ai = getGeminiClient();

  const response = await callGeminiWithRetry(() =>
    ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: [
        `Verification Question: ${questionPrompt}`,
        `Sealed Reference Fact: ${canonicalAnswer}`,
        `Submitted Response: ${submittedAnswer}`,
        'Decide strictly whether the Submitted Response demonstrates genuine knowledge of the Sealed Reference Fact.',
        'Reject vague guesses, generic answers, or contradictions.',
        'IMPORTANT: Your reason string MUST NOT reveal or hint at the Sealed Reference Fact.',
      ].join('\n'),
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        systemInstruction:
          'You are a strict ownership verification adjudicator. Never leak the reference fact in the reason field.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            matched: { type: Type.BOOLEAN },
            reason: {
              type: Type.STRING,
              description: 'Brief neutral explanation without revealing the reference fact.',
            },
          },
          required: ['matched', 'reason'],
        },
      },
    }),
  );

  const parsed = parseGeminiJson<{
    matched?: boolean;
    reason?: string;
  }>(response.text, 'semantic verification');

  return {
    matched: Boolean(parsed.matched),
    reason:
      typeof parsed.reason === 'string' && parsed.reason.trim()
        ? sanitizeText(parsed.reason, 200)
        : parsed.matched
          ? 'Response semantically aligned with sealed owner-only details.'
          : 'Response did not sufficiently align with sealed owner-only details.',
  };
}

/**
 * Analyzes a free-text lost/found item description with Gemini to extract a validated
 * StructuredFingerprint, suggested title/location/marks, and PII exposure warnings.
 */
export async function analyzeItemDescriptionWithGemini(params: {
  description: string;
  title?: string;
  hintCategory?: ItemCategory;
  approximateLocation?: string;
}): Promise<{
  fingerprint: StructuredFingerprint;
  suggestedTitle: string;
  suggestedLocationZone: string;
  suggestedPublicMarks: string[];
  piiWarnings: string[];
}> {
  const cleanDescription = sanitizeText(params.description, 1200);
  const cleanTitle = params.title ? sanitizeText(params.title, 120) : '';
  const cleanLocation = params.approximateLocation ? sanitizeText(params.approximateLocation, 160) : '';

  return withGeminiCache(
    'analyze-description',
    [cleanDescription, cleanTitle, params.hintCategory, cleanLocation],
    async () => {
      const ai = getGeminiClient();

      const prompt = [
        'Analyze the following lost-or-found item description into a structured forensic fingerprint.',
        'Rules:',
        '1. Extract ONLY attributes explicitly stated in the text; NEVER fabricate unseen colors, brands, or marks.',
        '2. Explicitly note in uncertainties that this fingerprint is text-derived without photographic confirmation.',
        '3. Detect any personally identifiable information (phone numbers, email addresses, full credit card/ID numbers, home street addresses) and warn inside piiWarnings without repeating sensitive numbers verbatim.',
        cleanTitle ? `Current Title: ${cleanTitle}` : '',
        params.hintCategory ? `Category Hint: ${params.hintCategory}` : '',
        cleanLocation ? `Location Context: ${cleanLocation}` : '',
        `Description: ${cleanDescription}`,
      ]
        .filter(Boolean)
        .join('\n');

      const response = await callGeminiWithRetry(() =>
        ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: prompt,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            systemInstruction:
              'You are a careful lost-and-found intake analyst. Extract structured attributes strictly from the text description, distinguish stated facts from uncertainties, and flag PII exposure risks.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                category: { type: Type.STRING },
                primaryColor: { type: Type.STRING },
                secondaryColors: { type: Type.ARRAY, items: { type: Type.STRING } },
                shape: { type: Type.STRING },
                visibleBrand: { type: Type.STRING },
                accessories: { type: Type.ARRAY, items: { type: Type.STRING } },
                distinctiveMarks: { type: Type.ARRAY, items: { type: Type.STRING } },
                uncertainties: { type: Type.ARRAY, items: { type: Type.STRING } },
                analysisConfidence: { type: Type.STRING },
                suggestedTitle: { type: Type.STRING },
                suggestedLocationZone: { type: Type.STRING },
                suggestedPublicMarks: { type: Type.ARRAY, items: { type: Type.STRING } },
                piiWarnings: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
              required: [
                'category',
                'primaryColor',
                'secondaryColors',
                'shape',
                'visibleBrand',
                'accessories',
                'distinctiveMarks',
                'uncertainties',
                'analysisConfidence',
                'suggestedTitle',
                'suggestedLocationZone',
                'suggestedPublicMarks',
                'piiWarnings',
              ],
            },
          },
        }),
      );

      const parsed = parseGeminiJson<Record<string, unknown>>(response.text, 'description analysis');

      const fingerprint = validateFingerprintOutput(parsed, GEMINI_MODEL, params.hintCategory ?? 'other');
      if (
        !fingerprint.uncertainties.some(
          (u) => u.toLowerCase().includes('text') || u.toLowerCase().includes('photo'),
        )
      ) {
        fingerprint.uncertainties = [
          ...fingerprint.uncertainties,
          'Derived from text description without photographic verification.',
        ].slice(0, 8);
      }
      // Text-only analysis without photo cannot claim high photographic confidence
      if (fingerprint.analysisConfidence === 'high') {
        fingerprint.analysisConfidence = 'medium';
      }

      // Deterministic regex PII detector combined with Gemini warnings
      const deterministicPii: string[] = [];
      if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(cleanDescription)) {
        deterministicPii.push(
          'Detected an email address in the public description — remove it before posting.',
        );
      }
      if (/(?:\+?\d[\d\s\-()]{8,}\d)/.test(cleanDescription)) {
        deterministicPii.push(
          'Detected a possible phone or ID number — move identifiers to private verification clues.',
        );
      }

      return {
        fingerprint,
        suggestedTitle:
          typeof parsed.suggestedTitle === 'string' ? sanitizeText(parsed.suggestedTitle, 120) : '',
        suggestedLocationZone:
          typeof parsed.suggestedLocationZone === 'string'
            ? sanitizeText(parsed.suggestedLocationZone, 80)
            : '',
        suggestedPublicMarks: sanitizeStringList(parsed.suggestedPublicMarks, 10, 180),
        piiWarnings: sanitizeStringList(
          [...(Array.isArray(parsed.piiWarnings) ? parsed.piiWarnings : []), ...deterministicPii],
          6,
          200,
        ),
      };
    },
  );
}

function parseDataUrlImage(
  dataUrl: string,
): { mimeType: 'image/jpeg' | 'image/png' | 'image/webp'; data: string } {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\r\n]+)$/.exec(dataUrl.trim());
  if (!match) {
    throw new Error(
      'Both items must provide valid JPEG, PNG, or WebP data URLs for visual comparison.',
    );
  }
  return {
    mimeType: match[1] as 'image/jpeg' | 'image/png' | 'image/webp',
    data: match[2],
  };
}

/**
 * Direct multimodal side-by-side image comparison between a Lost item photograph
 * and a Found item photograph via Gemini. Explicitly highlights discrepancies and
 * uncertainties and never claims confirmed ownership.
 */
export async function compareItemPhotosWithGemini(params: {
  lostTitle: string;
  foundTitle: string;
  lostImageDataUrl: string;
  foundImageDataUrl: string;
  category?: ItemCategory;
}): Promise<{
  summary: string;
  visualConsistencies: string[];
  visualDiscrepancies: string[];
  visualUncertainties: string[];
  modelUsed: string;
}> {
  const lostImg = parseDataUrlImage(params.lostImageDataUrl);
  const foundImg = parseDataUrlImage(params.foundImageDataUrl);
  const cleanLostTitle = sanitizeText(params.lostTitle, 120);
  const cleanFoundTitle = sanitizeText(params.foundTitle, 120);

  return withGeminiCache(
    'compare-images',
    [cleanLostTitle, cleanFoundTitle, params.category, lostImg.mimeType, lostImg.data, foundImg.mimeType, foundImg.data],
    async () => {
      const ai = getGeminiClient();

      const response = await callGeminiWithRetry(() =>
        ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: {
            parts: [
              { text: `Image 1 (Lost Item — ${cleanLostTitle}):` },
              { inlineData: { mimeType: lostImg.mimeType, data: lostImg.data } },
              { text: `Image 2 (Found Item — ${cleanFoundTitle}):` },
              { inlineData: { mimeType: foundImg.mimeType, data: foundImg.data } },
              {
                text: [
                  params.category ? `Item category context: ${params.category}` : '',
                  'Compare Image 1 and Image 2 carefully as a forensic lost-and-found analyst.',
                  '1. List specific directly observed visualConsistencies.',
                  '2. List ANY directly observed visualDiscrepancies (different brand, color tone, hardware, scuff location, shape, or accessories).',
                  '3. List visualUncertainties (angle differences, lighting shifts, occluded sides, resolution limits).',
                  '4. Provide a concise neutral summary. NEVER claim ownership is confirmed from visual similarity alone.',
                ]
                  .filter(Boolean)
                  .join('\n'),
              },
            ],
          },
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
            systemInstruction:
              'You compare two item photographs objectively for lost-and-found candidate triage. Never claim confirmed ownership; highlight visual discrepancies clearly.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                summary: { type: Type.STRING },
                visualConsistencies: { type: Type.ARRAY, items: { type: Type.STRING } },
                visualDiscrepancies: { type: Type.ARRAY, items: { type: Type.STRING } },
                visualUncertainties: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
              required: [
                'summary',
                'visualConsistencies',
                'visualDiscrepancies',
                'visualUncertainties',
              ],
            },
          },
        }),
      );

      const parsed = parseGeminiJson<{
        summary?: string;
        visualConsistencies?: unknown;
        visualDiscrepancies?: unknown;
        visualUncertainties?: unknown;
      }>(response.text, 'visual comparison');

      return {
        summary: sanitizeText(
          parsed.summary ||
            'Visual comparison completed. Visual alignment does not confirm ownership; private verification is still required.',
          780,
        ),
        visualConsistencies: sanitizeStringList(parsed.visualConsistencies, 8, 180),
        visualDiscrepancies: sanitizeStringList(parsed.visualDiscrepancies, 8, 180),
        visualUncertainties: sanitizeStringList(parsed.visualUncertainties, 8, 180),
        modelUsed: GEMINI_MODEL,
      };
    },
  );
}
