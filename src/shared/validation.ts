import { z } from 'zod';
import type { ItemCategory, StructuredFingerprint } from './types.ts';

export const ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export const ITEM_CATEGORY_VALUES: readonly [ItemCategory, ...ItemCategory[]] = [
  'electronics',
  'bags',
  'wallets_ids',
  'keys',
  'accessories',
  'drinkware',
  'documents',
  'other',
];

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export const MAX_IMAGE_BASE64_BYTES = 4 * 1024 * 1024; // 4 MB raw upload cap
export const MAX_PREVIEW_DATA_URL_LENGTH = 89000; // Strictly under Firestore 90k rule bound

export function sanitizeText(value: string, maxLength: number): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLength);
}

export function sanitizeStringList(items: unknown, maxItems: number, maxItemLen = 180): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const entry of items) {
    if (typeof entry !== 'string') continue;
    const normalized = sanitizeText(entry, maxItemLen);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(normalized);
    if (cleaned.length >= maxItems) break;
  }
  return cleaned;
}

export const StructuredFingerprintSchema = z.object({
  category: z.enum(ITEM_CATEGORY_VALUES),
  primaryColor: z.string().trim().min(1).max(40),
  secondaryColors: z.array(z.string().trim().min(1).max(40)).max(5),
  shape: z.string().trim().min(1).max(80),
  visibleBrand: z.string().trim().min(1).max(80),
  accessories: z.array(z.string().trim().min(1).max(160)).max(8),
  distinctiveMarks: z.array(z.string().trim().min(1).max(180)).max(10),
  uncertainties: z.array(z.string().trim().min(1).max(180)).max(8),
  userConfirmed: z.boolean(),
  analysisConfidence: z.enum(['high', 'medium', 'low']),
  modelUsed: z.string().trim().min(1).max(60),
});

export const GeoCoordinatesSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

export const VerificationQuestionSchema = z.object({
  id: z.string().regex(ID_REGEX),
  prompt: z.string().trim().min(5).max(240),
  category: z.enum(['mark', 'contents', 'identifier', 'accessory']),
});

export const AnalyzeImageRequestSchema = z.object({
  imageBase64: z.string().min(64).max(6_000_000),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  hintCategory: z.enum(ITEM_CATEGORY_VALUES).optional(),
  userDescription: z.string().max(1200).optional(),
});

export const AnalyzeDescriptionRequestSchema = z.object({
  description: z.string().trim().min(10).max(1200),
  title: z.string().trim().max(120).optional(),
  hintCategory: z.enum(ITEM_CATEGORY_VALUES).optional(),
  approximateLocation: z.string().trim().max(160).optional(),
});

export const CompareImagesRequestSchema = z.object({
  lostTitle: z.string().trim().min(3).max(120),
  foundTitle: z.string().trim().min(3).max(120),
  category: z.enum(ITEM_CATEGORY_VALUES).optional(),
  lostImageDataUrl: z.string().min(64).max(200_000),
  foundImageDataUrl: z.string().min(64).max(200_000),
});

export const ReportPayloadSchema = z.object({
  id: z.string().regex(ID_REGEX),
  reportType: z.enum(['lost', 'found']),
  ownerId: z.string().regex(ID_REGEX),
  ownerAlias: z.string().trim().min(1).max(60),
  title: z.string().trim().min(3).max(120),
  category: z.enum(ITEM_CATEGORY_VALUES),
  description: z.string().trim().min(10).max(1200),
  eventDate: z.string().trim().min(8).max(40),
  approximateLocation: z.string().trim().min(2).max(160),
  locationZone: z.string().trim().min(2).max(80),
  publicIdentifyingMarks: z.array(z.string().trim().min(1).max(180)).max(10),
  imagePreviewUrl: z
    .string()
    .max(MAX_PREVIEW_DATA_URL_LENGTH)
    .refine(
      (val) =>
        val === '' || /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=\r\n]+$/.test(val),
      'Preview image must be a valid JPEG, PNG, or WebP base64 data URL.',
    )
    .optional(),
  coordinates: GeoCoordinatesSchema.optional(),
  fingerprint: StructuredFingerprintSchema,
  hasPrivateVerification: z.boolean(),
  verificationQuestions: z.array(VerificationQuestionSchema).max(5).optional(),
  sealedVerificationEnvelope: z.string().max(4500).optional(),
});

export const SealVerificationRequestSchema = z.object({
  reportId: z.string().regex(ID_REGEX),
  itemTitle: z.string().trim().min(3).max(120),
  category: z.enum(ITEM_CATEGORY_VALUES),
  publicDescription: z.string().trim().min(10).max(1200),
  privateMarks: z.array(z.string().trim().min(2).max(180)).min(1).max(8),
  privateNotes: z.string().trim().max(1000).optional().default(''),
});

export const EvaluateVerificationRequestSchema = z.object({
  matchId: z.string().regex(ID_REGEX),
  reportId: z.string().regex(ID_REGEX),
  sealedAnswerEnvelope: z.string().min(20).max(4500),
  answers: z
    .array(
      z.object({
        questionId: z.string().regex(ID_REGEX),
        answer: z.string().trim().min(1).max(400),
      }),
    )
    .min(1)
    .max(5),
});

export const MatchScoreRequestSchema = z.object({
  lostReport: ReportPayloadSchema,
  foundReports: z.array(ReportPayloadSchema).max(50),
});

export const BatchMatchScoreRequestSchema = z.object({
  sourceReport: ReportPayloadSchema,
  counterpartReports: z.array(ReportPayloadSchema).max(50),
});

export const AgentRunRequestSchema = z.object({
  trigger: z.enum(['report_created', 'match_evaluated', 'verification_completed', 'consent_updated']),
  sourceReport: ReportPayloadSchema,
  counterpartReports: z.array(ReportPayloadSchema).max(30),
  existingMatchStage: z
    .enum([
      'candidate',
      'verification_requested',
      'verification_passed',
      'verification_failed',
      'awaiting_consent',
      'handoff_ready',
      'recovered',
      'dismissed',
    ])
    .optional(),
  verificationPassed: z.boolean().optional(),
  lostOwnerConsent: z.boolean().optional(),
  foundOwnerConsent: z.boolean().optional(),
});

/**
 * Validates raw Gemini multimodal JSON output into a safe, strict StructuredFingerprint.
 * Explicitly separates observed attributes from uncertainties and normalizes unknown values.
 */
export function validateFingerprintOutput(
  raw: unknown,
  modelUsed: string,
  fallbackCategory: ItemCategory = 'other',
): StructuredFingerprint {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Gemini analysis returned a non-object payload.');
  }
  const obj = raw as Record<string, unknown>;

  const rawCategory = typeof obj.category === 'string' ? obj.category.toLowerCase().trim() : '';
  const category: ItemCategory = (ITEM_CATEGORY_VALUES as readonly string[]).includes(rawCategory)
    ? (rawCategory as ItemCategory)
    : fallbackCategory;

  const primaryColor =
    typeof obj.primaryColor === 'string' && sanitizeText(obj.primaryColor, 40)
      ? sanitizeText(obj.primaryColor, 40)
      : 'Uncertain';

  const shape =
    typeof obj.shape === 'string' && sanitizeText(obj.shape, 80)
      ? sanitizeText(obj.shape, 80)
      : 'Unverified shape';

  const visibleBrand =
    typeof obj.visibleBrand === 'string' && sanitizeText(obj.visibleBrand, 80)
      ? sanitizeText(obj.visibleBrand, 80)
      : 'Unbranded / Not visible';

  const secondaryColors = sanitizeStringList(obj.secondaryColors, 5, 40);
  const accessories = sanitizeStringList(obj.accessories, 8, 160);
  const distinctiveMarks = sanitizeStringList(obj.distinctiveMarks, 10, 180);
  const uncertainties = sanitizeStringList(obj.uncertainties, 8, 180);

  if (
    visibleBrand.toLowerCase().includes('not visible') ||
    visibleBrand.toLowerCase().includes('uncertain') ||
    visibleBrand.toLowerCase().includes('unbranded')
  ) {
    if (!uncertainties.some((u) => u.toLowerCase().includes('brand'))) {
      uncertainties.push('Brand or manufacturer logo is not clearly legible in the photograph.');
    }
  }

  const confidenceRaw =
    typeof obj.analysisConfidence === 'string' ? obj.analysisConfidence.toLowerCase().trim() : '';
  const analysisConfidence: 'high' | 'medium' | 'low' =
    confidenceRaw === 'high' || confidenceRaw === 'medium' || confidenceRaw === 'low'
      ? confidenceRaw
      : uncertainties.length >= 3
        ? 'low'
        : 'medium';

  const validated: StructuredFingerprint = {
    category,
    primaryColor,
    secondaryColors,
    shape,
    visibleBrand,
    accessories,
    distinctiveMarks,
    uncertainties: uncertainties.slice(0, 8),
    userConfirmed: false,
    analysisConfidence,
    modelUsed: sanitizeText(modelUsed, 60) || 'gemini-4-hydrogen',
  };

  return StructuredFingerprintSchema.parse(validated);
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64Prefix(cleanedBase64: string, maxBytes = 16): Uint8Array {
  const sanitized = cleanedBase64.replace(/[\r\n]/g, '');
  const charCount = Math.min(sanitized.length, Math.ceil(maxBytes / 3) * 4);
  const out: number[] = [];
  for (let i = 0; i + 3 < charCount; i += 4) {
    const a = BASE64_ALPHABET.indexOf(sanitized[i]);
    const b = BASE64_ALPHABET.indexOf(sanitized[i + 1]);
    const c = sanitized[i + 2] === '=' ? -1 : BASE64_ALPHABET.indexOf(sanitized[i + 2]);
    const d = sanitized[i + 3] === '=' ? -1 : BASE64_ALPHABET.indexOf(sanitized[i + 3]);
    if (a < 0 || b < 0) break;
    out.push((a << 2) | (b >> 4));
    if (c >= 0) out.push(((b & 0x0f) << 4) | (c >> 2));
    if (d >= 0) out.push(((c & 0x03) << 6) | d);
  }
  return new Uint8Array(out.slice(0, maxBytes));
}

function matchesImageMagicBytes(bytes: Uint8Array, mimeType: string): boolean {
  if (mimeType === 'image/jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  if (mimeType === 'image/webp') {
    return (
      bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    );
  }
  return false;
}

export function validateBase64ImageUpload(
  base64Data: string,
  mimeType: string,
): { valid: boolean; error?: string; byteLength?: number } {
  if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
    return { valid: false, error: 'Unsupported image type. Upload JPEG, PNG, or WebP.' };
  }
  const cleaned = base64Data.replace(/^data:image\/[a-zA-Z+]+;base64,/, '').trim();
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(cleaned)) {
    return { valid: false, error: 'Malformed base64 image payload.' };
  }
  const byteLength = Math.floor((cleaned.length * 3) / 4);
  if (byteLength < 64) {
    return { valid: false, error: 'Image payload is empty or too small.' };
  }
  if (byteLength > MAX_IMAGE_BASE64_BYTES) {
    return { valid: false, error: 'Image exceeds the 4 MB upload limit.' };
  }
  const headerBytes = decodeBase64Prefix(cleaned, 16);
  if (!matchesImageMagicBytes(headerBytes, mimeType)) {
    return {
      valid: false,
      error: `Image binary signature does not match declared ${mimeType} format.`,
    };
  }
  return { valid: true, byteLength };
}

export function validateImageDataUrl(
  dataUrl: string,
  maxLength = 200_000,
): { valid: boolean; error?: string; mimeType?: 'image/jpeg' | 'image/png' | 'image/webp' } {
  const trimmed = dataUrl.trim();
  if (trimmed.length > maxLength) {
    return { valid: false, error: 'Image data URL exceeds allowed size.' };
  }
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\r\n]+)$/.exec(trimmed);
  if (!match) {
    return {
      valid: false,
      error: 'Image must be a valid JPEG, PNG, or WebP base64 data URL.',
    };
  }
  const mimeType = match[1] as 'image/jpeg' | 'image/png' | 'image/webp';
  const check = validateBase64ImageUpload(match[2], mimeType);
  if (!check.valid) {
    return { valid: false, error: check.error };
  }
  return { valid: true, mimeType };
}

export function isSafeImagePreviewUrl(url?: string): boolean {
  if (!url) return false;
  return (
    /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(url) ||
    /^\/src\/assets\/images\/[a-zA-Z0-9_.-]+\.(?:jpg|jpeg|png|webp)$/.test(url)
  );
}
