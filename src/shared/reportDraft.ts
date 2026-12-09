import type { ReportType, StructuredFingerprint } from './types.ts';
import { sanitizeStringList, sanitizeText } from './validation.ts';

function titleCasePhrase(input: string): string {
  return input
    .trim()
    .split(/\s+/)
    .map((word) => {
      if (!word) return '';
      if (word.length <= 2 && word === word.toUpperCase()) return word;
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

function hasVisibleBrand(brand: string): boolean {
  const cleaned = brand.trim().toLowerCase();
  if (!cleaned) return false;
  return !(
    cleaned.includes('unbranded') ||
    cleaned.includes('not visible') ||
    cleaned.includes('unknown') ||
    cleaned === 'none' ||
    cleaned === 'n/a'
  );
}

/**
 * Builds an objective, zero-fabrication report title, public description, and
 * visible identifying marks strictly from Gemini's directly observed fingerprint.
 * Never invents serial numbers, interior contents, or ownership claims.
 */
export function buildDraftFromFingerprint(
  fp: StructuredFingerprint,
  reportType: ReportType,
): {
  suggestedTitle: string;
  suggestedDescription: string;
  suggestedPublicMarks: string[];
} {
  const color = fp.primaryColor.trim();
  const shape = fp.shape.trim();
  const brandVisible = hasVisibleBrand(fp.visibleBrand);
  const brand = brandVisible ? fp.visibleBrand.trim() : '';

  const titleParts: string[] = [];
  if (brand) titleParts.push(brand);
  if (color && color.toLowerCase() !== 'uncertain') {
    const colorAlreadyInShape = shape.toLowerCase().includes(color.toLowerCase());
    if (!colorAlreadyInShape) {
      titleParts.push(titleCasePhrase(color));
    }
  }
  if (shape) {
    titleParts.push(titleCasePhrase(shape));
  } else {
    titleParts.push(titleCasePhrase(fp.category.replace('_', ' ')));
  }

  const rawTitle = titleParts.join(' ').replace(/\s+/g, ' ').trim();
  const suggestedTitle = sanitizeText(
    rawTitle.length >= 3 ? rawTitle : `${reportType === 'lost' ? 'Lost' : 'Found'} Personal Item`,
    120,
  );

  const verb = reportType === 'lost' ? 'Lost' : 'Found';
  const subjectParts = [
    color && color.toLowerCase() !== 'uncertain' ? color.toLowerCase() : '',
    brand || '',
    shape ? shape.toLowerCase() : fp.category.replace('_', ' '),
  ].filter(Boolean);

  const sentences: string[] = [`${verb} ${subjectParts.join(' ')}.`];

  if (fp.secondaryColors.length > 0) {
    sentences.push(`Secondary visible colors include ${fp.secondaryColors.join(', ')}.`);
  }
  if (fp.accessories.length > 0) {
    sentences.push(`Visible attached accessories: ${fp.accessories.join(', ')}.`);
  }
  if (fp.distinctiveMarks.length > 0) {
    sentences.push(`Directly visible marks or details: ${fp.distinctiveMarks.join('; ')}.`);
  } else if (!brandVisible) {
    sentences.push('No external brand label or distinct surface markings were immediately visible.');
  }

  const suggestedDescription = sanitizeText(sentences.join(' '), 1200);
  const suggestedPublicMarks = sanitizeStringList(fp.distinctiveMarks, 10, 180);

  return {
    suggestedTitle,
    suggestedDescription,
    suggestedPublicMarks,
  };
}
