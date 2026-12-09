import { describe, expect, it } from 'vitest';
import { buildDraftFromFingerprint } from '../src/shared/reportDraft.ts';
import type { StructuredFingerprint } from '../src/shared/types.ts';

describe('Auto-Filled Report Draft Generation from Gemini Fingerprint', () => {
  it('builds a concise title, objective description, and public marks from visual observations', () => {
    const fp: StructuredFingerprint = {
      category: 'bags',
      primaryColor: 'navy blue',
      secondaryColors: ['black', 'brass'],
      shape: 'rectangular canvas backpack',
      visibleBrand: 'Unbranded / Not visible',
      accessories: ['silver mountain pin', 'dark bottle'],
      distinctiveMarks: ['brushed brass zipper pull', 'minor scuff on bottom corner'],
      uncertainties: ['Interior contents not visible'],
      userConfirmed: false,
      analysisConfidence: 'high',
      modelUsed: 'gemini-4-hydrogen',
    };

    const draft = buildDraftFromFingerprint(fp, 'lost');
    expect(draft.suggestedTitle).toBe('Navy Blue Rectangular Canvas Backpack');
    expect(draft.suggestedTitle.length).toBeGreaterThanOrEqual(3);
    expect(draft.suggestedTitle.length).toBeLessThanOrEqual(120);
    expect(draft.suggestedDescription).toContain('Lost navy blue rectangular canvas backpack.');
    expect(draft.suggestedDescription).toContain('black, brass');
    expect(draft.suggestedDescription).toContain('silver mountain pin');
    expect(draft.suggestedDescription).toContain('brushed brass zipper pull');
    expect(draft.suggestedPublicMarks).toEqual([
      'brushed brass zipper pull',
      'minor scuff on bottom corner',
    ]);
  });

  it('includes visible brand when directly observed and avoids duplicating color already in shape', () => {
    const fp: StructuredFingerprint = {
      category: 'electronics',
      primaryColor: 'Silver',
      secondaryColors: ['Charcoal'],
      shape: 'silver over-ear wireless headphones',
      visibleBrand: 'Bose',
      accessories: [],
      distinctiveMarks: ['small scratch on right hinge'],
      uncertainties: ['Serial number occluded'],
      userConfirmed: false,
      analysisConfidence: 'medium',
      modelUsed: 'gemini-4-hydrogen',
    };

    const draft = buildDraftFromFingerprint(fp, 'found');
    expect(draft.suggestedTitle).toBe('Bose Silver Over-ear Wireless Headphones');
    expect(draft.suggestedDescription).toMatch(/^Found /);
    expect(draft.suggestedDescription).toContain('Bose');
    expect(draft.suggestedDescription).not.toContain('Serial number');
  });

  it('produces valid bounded output even when brand and color are uncertain', () => {
    const fp: StructuredFingerprint = {
      category: 'drinkware',
      primaryColor: 'Uncertain',
      secondaryColors: [],
      shape: 'insulated metal bottle',
      visibleBrand: 'Unbranded / Not visible',
      accessories: [],
      distinctiveMarks: [],
      uncertainties: ['Dim lighting prevents accurate color estimation'],
      userConfirmed: false,
      analysisConfidence: 'low',
      modelUsed: 'gemini-4-hydrogen',
    };

    const draft = buildDraftFromFingerprint(fp, 'found');
    expect(draft.suggestedTitle).toBe('Insulated Metal Bottle');
    expect(draft.suggestedDescription.length).toBeGreaterThanOrEqual(10);
    expect(draft.suggestedDescription).toContain('No external brand label');
    expect(draft.suggestedPublicMarks).toEqual([]);
  });
});
