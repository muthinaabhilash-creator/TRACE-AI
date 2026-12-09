import { describe, expect, it } from 'vitest';
import {
  AnalyzeDescriptionRequestSchema,
  AnalyzeImageRequestSchema,
  CompareImagesRequestSchema,
  MAX_IMAGE_BASE64_BYTES,
  isSafeImagePreviewUrl,
  sanitizeStringList,
  sanitizeText,
  validateBase64ImageUpload,
  validateFingerprintOutput,
  validateImageDataUrl,
} from '../src/shared/validation.ts';

function makeValidImageBuffer(kind: 'jpeg' | 'png' | 'webp', size = 1024): Buffer {
  const buf = Buffer.alloc(size, 0x2a);
  if (kind === 'jpeg') {
    buf[0] = 0xff;
    buf[1] = 0xd8;
    buf[2] = 0xff;
    buf[3] = 0xe0;
  } else if (kind === 'png') {
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  } else {
    Buffer.from('RIFF', 'ascii').copy(buf, 0);
    Buffer.from('WEBP', 'ascii').copy(buf, 8);
  }
  return buf;
}

describe('Fingerprint Extraction & Item Fingerprint Generation Validation', () => {
  it('validates and normalizes structured Gemini JSON output while separating uncertainties', () => {
    const raw = {
      category: 'bags',
      primaryColor: 'Midnight Navy',
      secondaryColors: ['Black', 'Brass', 'Black'], // duplicate should be deduped
      shape: 'Structured rectangular commuter backpack',
      visibleBrand: 'Unbranded / Not visible',
      accessories: ['Silver mountain enamel pin'],
      distinctiveMarks: ['Brushed brass zipper pull'],
      uncertainties: ['Interior compartment not visible in photograph.'],
      analysisConfidence: 'high',
    };

    const result = validateFingerprintOutput(raw, 'gemini-4-hydrogen');
    expect(result.category).toBe('bags');
    expect(result.primaryColor).toBe('Midnight Navy');
    expect(result.secondaryColors).toEqual(['Black', 'Brass']);
    expect(result.userConfirmed).toBe(false);
    expect(result.analysisConfidence).toBe('high');
    // Should automatically append brand ambiguity when visibleBrand is not visible
    expect(result.uncertainties.some((u) => u.toLowerCase().includes('brand'))).toBe(true);
  });

  it('does not append brand uncertainty when a concrete visible brand is extracted', () => {
    const result = validateFingerprintOutput(
      {
        category: 'electronics',
        primaryColor: 'Matte Black',
        secondaryColors: ['Silver'],
        shape: 'Over-ear wireless headphones',
        visibleBrand: 'Sony',
        accessories: ['Hard zip carrying case'],
        distinctiveMarks: ['Small scratch near left earcup'],
        uncertainties: ['Serial number inside headband is occluded.'],
        analysisConfidence: 'high',
      },
      'gemini-4-hydrogen',
    );
    expect(result.visibleBrand).toBe('Sony');
    expect(result.uncertainties).toEqual(['Serial number inside headband is occluded.']);
  });

  it('falls back safely on invalid category, missing optional fields, and inferred confidence', () => {
    const result = validateFingerprintOutput(
      {
        category: 'spaceship',
        primaryColor: '',
        shape: 'Cylindrical bottle',
      },
      'gemini-4-hydrogen',
      'drinkware',
    );
    expect(result.category).toBe('drinkware');
    expect(result.primaryColor).toBe('Uncertain');
    expect(result.visibleBrand).toBe('Unbranded / Not visible');
    expect(result.analysisConfidence).toBe('medium');
    expect(result.uncertainties.length).toBeGreaterThan(0);

    // 3+ uncertainties with invalid confidence string falls back to 'low'
    const lowConf = validateFingerprintOutput(
      {
        category: 'keys',
        primaryColor: 'Silver',
        shape: 'Key ring',
        visibleBrand: 'Schlage',
        uncertainties: ['Blurry image', 'Poor lighting', 'Back side occluded'],
        analysisConfidence: 'super-certain',
      },
      'gemini-4-hydrogen',
    );
    expect(lowConf.analysisConfidence).toBe('low');
  });

  it('enforces list caps, deduplication, and control-character stripping in fingerprint generation', () => {
    const raw = {
      category: 'ACCESSORIES',
      primaryColor: '  Gold\u0000\u0007  ',
      secondaryColors: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'a'],
      shape: 'Circular wristwatch',
      visibleBrand: 'Seiko',
      accessories: Array.from({ length: 12 }, (_, i) => `Accessory ${i}`),
      distinctiveMarks: Array.from({ length: 15 }, (_, i) => `Mark ${i}`),
      uncertainties: Array.from({ length: 12 }, (_, i) => `Uncertainty ${i}`),
      analysisConfidence: 'medium',
    };

    const result = validateFingerprintOutput(raw, 'gemini-4-hydrogen');
    expect(result.category).toBe('accessories');
    expect(result.primaryColor).toBe('Gold');
    expect(result.secondaryColors).toHaveLength(5);
    expect(result.accessories).toHaveLength(8);
    expect(result.distinctiveMarks).toHaveLength(10);
    expect(result.uncertainties).toHaveLength(8);
  });

  it('rejects non-object and array Gemini outputs', () => {
    expect(() => validateFingerprintOutput(null, 'gemini-4-hydrogen')).toThrow();
    expect(() => validateFingerprintOutput(undefined, 'gemini-4-hydrogen')).toThrow();
    expect(() => validateFingerprintOutput('raw text', 'gemini-4-hydrogen')).toThrow();
    expect(() => validateFingerprintOutput(42, 'gemini-4-hydrogen')).toThrow();
    expect(() => validateFingerprintOutput([], 'gemini-4-hydrogen')).toThrow();
  });

  it('sanitizes control characters, whitespace, non-string array entries, and max lengths', () => {
    expect(sanitizeText('  Hello\u0000World\u001F  ', 20)).toBe('HelloWorld');
    expect(sanitizeText('abcdefghij', 5)).toBe('abcde');
    expect(sanitizeStringList(null, 5)).toEqual([]);
    expect(sanitizeStringList([123, '', '  Pin  ', 'pin', 'Sticker', null], 5)).toEqual([
      'Pin',
      'Sticker',
    ]);
  });

  it('enforces MIME allowlist, magic-byte signatures, base64 format, and 4MB cap on image uploads', () => {
    const validJpeg = makeValidImageBuffer('jpeg').toString('base64');
    const validPng = makeValidImageBuffer('png').toString('base64');
    const validWebp = makeValidImageBuffer('webp').toString('base64');

    expect(validateBase64ImageUpload(validJpeg, 'image/jpeg').valid).toBe(true);
    expect(validateBase64ImageUpload(validPng, 'image/png').valid).toBe(true);
    expect(validateBase64ImageUpload(validWebp, 'image/webp').valid).toBe(true);

    // Accepts valid data URL prefix when passed to validateBase64ImageUpload
    expect(validateBase64ImageUpload(`data:image/png;base64,${validPng}`, 'image/png').valid).toBe(
      true,
    );

    // Reject MIME/header mismatches, corrupted magic bytes, and spoofed non-image scripts
    expect(validateBase64ImageUpload(validPng, 'image/jpeg').valid).toBe(false);
    expect(validateBase64ImageUpload(validJpeg, 'image/webp').valid).toBe(false);

    const brokenWebp = Buffer.alloc(128, 0x20);
    Buffer.from('RIFF', 'ascii').copy(brokenWebp, 0);
    Buffer.from('AVI ', 'ascii').copy(brokenWebp, 8);
    expect(validateBase64ImageUpload(brokenWebp.toString('base64'), 'image/webp').valid).toBe(
      false,
    );

    const spoofedHtml = Buffer.from(
      '<html><script>alert(1)</script></html>'.repeat(10),
      'utf8',
    ).toString('base64');
    expect(validateBase64ImageUpload(spoofedHtml, 'image/jpeg').valid).toBe(false);

    // Reject disallowed MIME, malformed base64, below-64-byte payload, and >4MB payload
    expect(validateBase64ImageUpload(validJpeg, 'image/svg+xml').valid).toBe(false);
    expect(validateBase64ImageUpload('not-valid-base64!!!@@@', 'image/jpeg').valid).toBe(false);
    expect(
      validateBase64ImageUpload(makeValidImageBuffer('jpeg', 40).toString('base64'), 'image/jpeg')
        .valid,
    ).toBe(false);

    const oversized = makeValidImageBuffer('jpeg', MAX_IMAGE_BASE64_BYTES + 512).toString('base64');
    expect(validateBase64ImageUpload(oversized, 'image/jpeg').valid).toBe(false);
  });

  it('blocks unsafe, path-traversed, oversized, or spoofed imagePreviewUrl and data URL values', () => {
    const validJpegUrl = `data:image/jpeg;base64,${makeValidImageBuffer('jpeg', 256).toString('base64')}`;
    const validWebpUrl = `data:image/webp;base64,${makeValidImageBuffer('webp', 256).toString('base64')}`;
    expect(isSafeImagePreviewUrl(validJpegUrl)).toBe(true);
    expect(isSafeImagePreviewUrl('/src/assets/images/demo_backpack.jpg')).toBe(true);
    expect(validateImageDataUrl(validJpegUrl).valid).toBe(true);
    expect(validateImageDataUrl(validWebpUrl).mimeType).toBe('image/webp');

    // Block javascript:, external URLs, SVG XSS, path traversal, and undefined
    expect(isSafeImagePreviewUrl(undefined)).toBe(false);
    expect(isSafeImagePreviewUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeImagePreviewUrl('https://attacker.example/pixel.png')).toBe(false);
    expect(isSafeImagePreviewUrl('/src/assets/images/../../etc/passwd.png')).toBe(false);
    expect(
      isSafeImagePreviewUrl(
        'data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Pjwvc2NyaXB0Pjwvc3ZnPg==',
      ),
    ).toBe(false);

    // Block spoofed bytes and oversized data URL
    const spoofedDataUrl = `data:image/jpeg;base64,${Buffer.from('not-a-real-jpeg-file-payload-1234567890').toString('base64')}`;
    expect(validateImageDataUrl(spoofedDataUrl).valid).toBe(false);
    expect(validateImageDataUrl(validJpegUrl, 100).valid).toBe(false);
  });

  it('validates API request schemas for image analysis, description analysis, and visual comparison', () => {
    const validJpeg = makeValidImageBuffer('jpeg', 256).toString('base64');
    expect(
      AnalyzeImageRequestSchema.safeParse({
        imageBase64: validJpeg,
        mimeType: 'image/jpeg',
        hintCategory: 'bags',
      }).success,
    ).toBe(true);
    expect(
      AnalyzeImageRequestSchema.safeParse({
        imageBase64: 'short',
        mimeType: 'image/jpeg',
      }).success,
    ).toBe(false);

    expect(
      AnalyzeDescriptionRequestSchema.safeParse({
        description: 'Lost matte black aluminum laptop sleeve near Gate 4.',
        hintCategory: 'electronics',
      }).success,
    ).toBe(true);
    expect(
      AnalyzeDescriptionRequestSchema.safeParse({
        description: 'too short',
      }).success,
    ).toBe(false);
    expect(
      AnalyzeDescriptionRequestSchema.safeParse({
        description: 'x'.repeat(1201),
      }).success,
    ).toBe(false);

    const validDataUrl = `data:image/jpeg;base64,${validJpeg}`;
    expect(
      CompareImagesRequestSchema.safeParse({
        lostTitle: 'Lost Backpack',
        foundTitle: 'Found Backpack',
        lostImageDataUrl: validDataUrl,
        foundImageDataUrl: validDataUrl,
      }).success,
    ).toBe(true);
    expect(
      CompareImagesRequestSchema.safeParse({
        lostTitle: 'ab',
        foundTitle: 'Found Backpack',
        lostImageDataUrl: validDataUrl,
        foundImageDataUrl: validDataUrl,
      }).success,
    ).toBe(false);
  });
});
