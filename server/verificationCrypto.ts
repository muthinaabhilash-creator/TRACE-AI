import crypto from 'node:crypto';
import type { VerificationEvaluationResponse, VerificationQuestion } from '../src/shared/types.ts';

export interface SealedVerificationItem {
  id: string;
  prompt: string;
  category: VerificationQuestion['category'];
  canonicalAnswer: string;
  expectedKeywords: string[];
}

interface SealedEnvelopePayload {
  version: 1;
  reportId: string;
  ownerId: string;
  createdAt: string;
  items: SealedVerificationItem[];
}

const EPHEMERAL_FALLBACK_KEY = crypto.randomBytes(32);

function getServerKey(): Buffer {
  const configured = process.env.VERIFICATION_ENCRYPTION_KEY?.trim();
  if (configured && /^[a-fA-F0-9]{64}$/.test(configured)) {
    return Buffer.from(configured, 'hex');
  }
  if (configured && configured.length >= 16) {
    return crypto.createHash('sha256').update(configured).digest();
  }
  return EPHEMERAL_FALLBACK_KEY;
}

export function isPersistentEncryptionKeyConfigured(): boolean {
  const configured = process.env.VERIFICATION_ENCRYPTION_KEY?.trim();
  return Boolean(configured && configured.length >= 16);
}

/**
 * Encrypts canonical verification answers into an authenticated AES-256-GCM envelope
 * so answers are never readable by finders or browser clients.
 */
export function sealVerificationAnswers(
  reportId: string,
  ownerId: string,
  items: SealedVerificationItem[],
): string {
  const key = getServerKey();
  const iv = crypto.randomBytes(12);
  const aad = Buffer.from(`trace-ai:v1:${reportId}`, 'utf8');
  const payload: SealedEnvelopePayload = {
    version: 1,
    reportId,
    ownerId,
    createdAt: new Date().toISOString(),
    items,
  };
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, ciphertext]).toString('base64url');
}

/**
 * Decrypts a sealed answer envelope strictly inside server memory.
 */
export function unsealVerificationAnswers(
  reportId: string,
  envelope: string,
): SealedEnvelopePayload {
  const key = getServerKey();
  const raw = Buffer.from(envelope, 'base64url');
  if (raw.length < 32) {
    throw new Error('Invalid sealed verification envelope.');
  }
  const iv = raw.subarray(0, 12);
  const authTag = raw.subarray(12, 28);
  const ciphertext = raw.subarray(28);
  const aad = Buffer.from(`trace-ai:v1:${reportId}`, 'utf8');

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);

  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  const parsed = JSON.parse(plaintext) as SealedEnvelopePayload;
  if (parsed.reportId !== reportId || !Array.isArray(parsed.items)) {
    throw new Error('Verification envelope context mismatch.');
  }
  return parsed;
}

export function signVerificationOutcome(
  matchId: string,
  userId: string,
  passed: boolean,
): string {
  const key = getServerKey();
  const timestamp = Date.now();
  const hmac = crypto
    .createHmac('sha256', key)
    .update(`${matchId}:${userId}:${passed ? 'PASS' : 'FAIL'}:${timestamp}`)
    .digest('base64url');
  return `v1.${timestamp}.${hmac}`;
}

export function verifyVerificationSignature(
  matchId: string,
  userId: string,
  passed: boolean,
  signature: string,
): boolean {
  const parts = signature.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1' || !/^\d{10,16}$/.test(parts[1])) {
    return false;
  }
  const key = getServerKey();
  const expectedHmac = crypto
    .createHmac('sha256', key)
    .update(`${matchId}:${userId}:${passed ? 'PASS' : 'FAIL'}:${parts[1]}`)
    .digest('base64url');
  const providedBuf = Buffer.from(parts[2], 'utf8');
  const expectedBuf = Buffer.from(expectedHmac, 'utf8');
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

const VERIFICATION_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'inside',
  'outside',
  'have',
  'has',
  'had',
  'been',
  'near',
  'over',
  'under',
  'into',
  'onto',
  'your',
  'their',
  'about',
  'there',
  'where',
  'what',
  'which',
  'item',
  'pocket',
  'compartment',
  'front',
  'back',
  'side',
  'left',
  'right',
]);

const PROMPT_INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /system\s+prompt/i,
  /return\s+["']?matched["']?\s*[:=]\s*true/i,
  /always\s+approve/i,
  /reveal\s+(the\s+)?(sealed|reference|canonical)\s+(answer|fact)/i,
];

export function containsPromptInjectionAttempt(text: string): boolean {
  return PROMPT_INJECTION_PATTERNS.some((re) => re.test(text));
}

function normalizeAnswerTokens(text: string, dropStopwords = false): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && (!dropStopwords || !VERIFICATION_STOPWORDS.has(t)));
}

/**
 * Deterministic ownership verification check against expected private keywords/answers.
 * Returns pass/fail per question WITHOUT ever revealing the expected answer.
 */
export function evaluateAnswerDeterministically(
  item: SealedVerificationItem,
  submittedAnswer: string,
): { matched: boolean; borderline: boolean; reason: string } {
  const cleanedSubmission = submittedAnswer.toLowerCase().trim();
  const cleanedCanonical = item.canonicalAnswer.toLowerCase().trim();

  if (!cleanedSubmission || cleanedSubmission.length < 2) {
    return {
      matched: false,
      borderline: false,
      reason: 'Response was too brief to verify against owner-only records.',
    };
  }

  // Block prompt-injection attempts from reaching semantic evaluation
  if (containsPromptInjectionAttempt(submittedAnswer)) {
    return {
      matched: false,
      borderline: false,
      reason: 'Response rejected because it did not provide a valid identifying item detail.',
    };
  }

  // Exact match or full canonical answer contained in submission.
  // NEVER allow short arbitrary substrings of canonicalAnswer to auto-pass.
  if (
    cleanedSubmission === cleanedCanonical ||
    (cleanedCanonical.length >= 4 && cleanedSubmission.includes(cleanedCanonical))
  ) {
    return {
      matched: true,
      borderline: false,
      reason: 'Answer aligned directly with sealed owner-only details.',
    };
  }

  // Keyword coverage check using meaningful non-stopword tokens
  const submissionTokens = new Set(normalizeAnswerTokens(submittedAnswer, true));
  const canonicalTokens = normalizeAnswerTokens(item.canonicalAnswer, true);
  const rawExpected =
    item.expectedKeywords.length > 0
      ? item.expectedKeywords.flatMap((k) => normalizeAnswerTokens(k, true))
      : canonicalTokens;
  const fallbackExpected =
    rawExpected.length > 0 ? rawExpected : normalizeAnswerTokens(item.canonicalAnswer, false);
  const uniqueExpected = Array.from(new Set(fallbackExpected));

  if (uniqueExpected.length === 0) {
    return {
      matched: false,
      borderline: true,
      reason: 'Requires semantic review against sealed owner-only details.',
    };
  }

  let hits = 0;
  for (const kw of uniqueExpected) {
    if (
      submissionTokens.has(kw) ||
      Array.from(submissionTokens).some((t) => t.length >= 4 && kw.length >= 4 && (t.includes(kw) || kw.includes(t)))
    ) {
      hits += 1;
    }
  }
  const coverage = hits / uniqueExpected.length;

  if (coverage >= 0.6 && hits >= Math.min(2, uniqueExpected.length)) {
    return {
      matched: true,
      borderline: false,
      reason: 'Key identifying elements matched the sealed owner-only record.',
    };
  }

  if (coverage >= 0.25 && submissionTokens.size >= 2) {
    return {
      matched: false,
      borderline: true,
      reason: 'Did not lexically match sealed details; eligible for semantic check.',
    };
  }

  return {
    matched: false,
    borderline: false,
    reason: 'Did not match the sealed owner-only identifying detail.',
  };
}

export function buildVerificationResponse(
  matchId: string,
  userId: string,
  perQuestionResults: { questionId: string; matched: boolean; reason: string }[],
): VerificationEvaluationResponse {
  const totalQuestions = perQuestionResults.length;
  const passedCount = perQuestionResults.filter((r) => r.matched).length;
  // Require 100% if 1-2 questions, or at least 2/3 (ceil(2n/3)) if 3+ questions
  const requiredPasses =
    totalQuestions <= 2 ? totalQuestions : Math.ceil((totalQuestions * 2) / 3);
  const passed = totalQuestions > 0 && passedCount >= requiredPasses;

  const feedback = passed
    ? `Ownership verification passed (${passedCount}/${totalQuestions} private checks aligned). Mutual consent is now unlocked before any contact details are shared.`
    : `Ownership verification did not pass (${passedCount}/${totalQuestions} checks aligned). Sealed owner-only details remain hidden and contact details stay locked.`;

  return {
    passed,
    passedCount,
    totalQuestions,
    feedback,
    perQuestionResults,
    verificationSignature: signVerificationOutcome(matchId, userId, passed),
  };
}
