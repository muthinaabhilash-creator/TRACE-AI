import { describe, expect, it } from 'vitest';
import {
  evaluateCandidateMatch,
  rankCandidateMatches,
} from '../src/shared/matchingEngine.ts';
import { FICTIONAL_DEMO_CASES } from '../src/data/demoCases.ts';
import type { ItemReport } from '../src/shared/types.ts';

function cloneReport(base: ItemReport, overrides: Partial<ItemReport>): ItemReport {
  return {
    ...base,
    ...overrides,
    fingerprint: {
      ...base.fingerprint,
      ...(overrides.fingerprint ?? {}),
    },
  };
}

describe('Deterministic Hybrid Matching Engine', () => {
  it('scores a well-aligned lost/found pair as strong_candidate without claiming ownership', () => {
    const strongCase = FICTIONAL_DEMO_CASES[0];
    const result = evaluateCandidateMatch(strongCase.lostReport, strongCase.foundReport);

    expect(result.band).toBe('strong_candidate');
    expect(result.score).toBeGreaterThanOrEqual(70);
    expect(result.scoreBreakdown.contradictionPenalty).toBe(0);
    expect(result.contradictions).toHaveLength(0);
    expect(result.matchingSignals.length).toBeGreaterThanOrEqual(3);
    expect(result.explanation.toLowerCase()).toContain('private ownership verification is required');
  });

  it('heavily penalizes contradictory brand and opposite-side damage placement', () => {
    const contradictedCase = FICTIONAL_DEMO_CASES[1];
    const result = evaluateCandidateMatch(
      contradictedCase.lostReport,
      contradictedCase.foundReport,
    );

    expect(result.band).toBe('contradicted');
    expect(result.scoreBreakdown.contradictionPenalty).toBeGreaterThanOrEqual(30);
    expect(result.contradictions.some((c) => c.toLowerCase().includes('brand'))).toBe(true);
    expect(result.contradictions.some((c) => c.toLowerCase().includes('opposite-side') || c.toLowerCase().includes('scuff'))).toBe(true);
  });

  it('penalizes primary color contradiction and numeric spec contradiction (32oz vs 16oz)', () => {
    const baseLost = FICTIONAL_DEMO_CASES[2].lostReport;
    const baseFound = FICTIONAL_DEMO_CASES[2].foundReport;

    const lost = cloneReport(baseLost, {
      description: 'Lost my crimson red 32oz insulated bottle with stickers on the side.',
      fingerprint: { ...baseLost.fingerprint, primaryColor: 'Crimson Red' },
    });
    const found = cloneReport(baseFound, {
      description: 'Found a midnight navy 16oz insulated bottle with no stickers.',
      fingerprint: { ...baseFound.fingerprint, primaryColor: 'Midnight Navy' },
    });

    const result = evaluateCandidateMatch(lost, found);
    expect(result.band).toBe('contradicted');
    expect(result.contradictions.some((c) => c.toLowerCase().includes('color'))).toBe(true);
    expect(result.contradictions.some((c) => c.includes('32oz') && c.includes('16oz'))).toBe(true);
    expect(result.contradictions.some((c) => c.toLowerCase().includes('sticker'))).toBe(true);
  });

  it('penalizes chronologically impossible timestamps (found days before lost)', () => {
    const strongCase = FICTIONAL_DEMO_CASES[0];
    const impossibleFound = cloneReport(strongCase.foundReport, {
      eventDate: '2026-12-02T10:00:00Z', // 6 days before lost date 2026-12-08
    });

    const result = evaluateCandidateMatch(strongCase.lostReport, impossibleFound);
    expect(result.band).toBe('contradicted');
    expect(result.scoreBreakdown.timeScore).toBe(0);
    expect(result.contradictions.some((c) => c.toLowerCase().includes('chronological'))).toBe(true);
  });

  it('classifies low-evidence ambiguous items as uncertain rather than strong', () => {
    const uncertainCase = FICTIONAL_DEMO_CASES[2];
    const result = evaluateCandidateMatch(uncertainCase.lostReport, uncertainCase.foundReport);

    expect(result.band).toBe('uncertain');
    expect(result.uncertainties.length).toBeGreaterThanOrEqual(2);
  });

  it('ranks opposite-type candidates descending by score and excludes same-type reports', () => {
    const lost = FICTIONAL_DEMO_CASES[0].lostReport;
    const goodFound = FICTIONAL_DEMO_CASES[0].foundReport;
    const wrongCatFound = FICTIONAL_DEMO_CASES[1].foundReport;
    const sameTypeLost = FICTIONAL_DEMO_CASES[1].lostReport;

    const ranked = rankCandidateMatches(lost, [wrongCatFound, sameTypeLost, goodFound]);
    expect(ranked).toHaveLength(2);
    expect(ranked[0].report.id).toBe(goodFound.id);
    expect(ranked[0].evaluation.score).toBeGreaterThan(ranked[1].evaluation.score);
  });

  it('uses Haversine coordinate distance for proximity scoring and penalizes far separation', () => {
    const strongCase = FICTIONAL_DEMO_CASES[0];
    const nearbyLost = cloneReport(strongCase.lostReport, {
      locationZone: 'Zone A',
      approximateLocation: 'North entrance',
      coordinates: { lat: 37.789, lng: -122.401 },
    });
    const nearbyFound = cloneReport(strongCase.foundReport, {
      locationZone: 'Zone B',
      approximateLocation: 'Transit kiosk',
      coordinates: { lat: 37.791, lng: -122.402 }, // ~0.24 km away
    });
    const farFound = cloneReport(strongCase.foundReport, {
      locationZone: 'Zone B',
      approximateLocation: 'Transit kiosk',
      coordinates: { lat: 38.581, lng: -121.494 }, // ~118 km away
    });

    const nearResult = evaluateCandidateMatch(nearbyLost, nearbyFound);
    const farResult = evaluateCandidateMatch(nearbyLost, farFound);

    expect(nearResult.scoreBreakdown.locationScore).toBeGreaterThanOrEqual(85);
    expect(nearResult.matchingSignals.some((s) => s.includes('within') && s.includes('km'))).toBe(true);
    expect(farResult.scoreBreakdown.locationScore).toBeLessThanOrEqual(10);
    expect(farResult.contradictions.some((c) => c.toLowerCase().includes('geographic separation'))).toBe(true);
  });

  it('normalizes common transit/street abbreviations when comparing locations', () => {
    const strongCase = FICTIONAL_DEMO_CASES[0];
    const abbrevLost = cloneReport(strongCase.lostReport, {
      locationZone: 'Union Stn',
      approximateLocation: '4th Ave Concourse',
    });
    const fullFound = cloneReport(strongCase.foundReport, {
      locationZone: 'Union Station',
      approximateLocation: '4th Avenue Concourse',
    });

    const result = evaluateCandidateMatch(abbrevLost, fullFound);
    expect(result.scoreBreakdown.locationScore).toBeGreaterThanOrEqual(85);
  });

  it('distinguishes adjacent categories (uncertainty) from incompatible categories (contradiction)', () => {
    const baseLost = FICTIONAL_DEMO_CASES[0].lostReport;
    const baseFound = FICTIONAL_DEMO_CASES[0].foundReport;

    const adjacent = evaluateCandidateMatch(
      cloneReport(baseLost, { category: 'bags' }),
      cloneReport(baseFound, { category: 'accessories' }),
    );
    expect(adjacent.scoreBreakdown.categoryScore).toBe(35);
    expect(adjacent.contradictions).toHaveLength(0);
    expect(adjacent.uncertainties.some((u) => u.toLowerCase().includes('adjacent'))).toBe(true);

    const incompatible = evaluateCandidateMatch(
      cloneReport(baseLost, { category: 'electronics' }),
      cloneReport(baseFound, { category: 'drinkware' }),
    );
    expect(incompatible.scoreBreakdown.categoryScore).toBe(0);
    expect(incompatible.band).toBe('contradicted');
    expect(incompatible.scoreBreakdown.contradictionPenalty).toBeGreaterThanOrEqual(35);
  });

  it('treats primary-vs-secondary color overlap as uncertainty rather than a hard contradiction', () => {
    const baseLost = FICTIONAL_DEMO_CASES[0].lostReport;
    const baseFound = FICTIONAL_DEMO_CASES[0].foundReport;

    const result = evaluateCandidateMatch(
      cloneReport(baseLost, {
        fingerprint: {
          ...baseLost.fingerprint,
          primaryColor: 'Charcoal Black',
          secondaryColors: ['Midnight Navy'],
        },
      }),
      cloneReport(baseFound, {
        fingerprint: {
          ...baseFound.fingerprint,
          primaryColor: 'Midnight Navy',
          secondaryColors: ['Brass'],
        },
      }),
    );

    expect(result.contradictions.some((c) => c.toLowerCase().includes('color'))).toBe(false);
    expect(result.uncertainties.some((u) => u.toLowerCase().includes('secondary'))).toBe(true);
  });

  it('detects wired-vs-wireless and presence-vs-absence engraving contradictions and clamps max penalty at 65', () => {
    const baseLost = FICTIONAL_DEMO_CASES[1].lostReport;
    const baseFound = FICTIONAL_DEMO_CASES[1].foundReport;

    const lost = cloneReport(baseLost, {
      category: 'electronics',
      description: 'Wireless Bluetooth headphones with custom engraving on the headband, 256GB.',
      eventDate: '2026-12-08T10:00:00Z',
      coordinates: { lat: 37.789, lng: -122.401 },
      fingerprint: {
        ...baseLost.fingerprint,
        primaryColor: 'Crimson Red',
        visibleBrand: 'Bose',
      },
    });
    const found = cloneReport(baseFound, {
      category: 'drinkware',
      description: 'Wired only studio gear with no engraving, 512GB.',
      eventDate: '2026-12-01T10:00:00Z',
      coordinates: { lat: 40.7128, lng: -74.006 },
      fingerprint: {
        ...baseFound.fingerprint,
        primaryColor: 'Emerald Green',
        visibleBrand: 'Sony',
      },
    });

    const result = evaluateCandidateMatch(lost, found);
    expect(result.band).toBe('contradicted');
    expect(result.score).toBeGreaterThanOrEqual(0);
    expect(result.score).toBeLessThanOrEqual(100);
    expect(result.scoreBreakdown.contradictionPenalty).toBe(65);
    expect(result.contradictions.some((c) => c.toLowerCase().includes('wired'))).toBe(true);
    expect(result.contradictions.some((c) => c.toLowerCase().includes('engraving'))).toBe(true);
  });

  it('handles timestamp edge cases: 24h skew tolerance, long gaps, and unparseable dates', () => {
    const strong = FICTIONAL_DEMO_CASES[0];

    // 12 hours before reported loss (within 24h tolerance for user clock/memory skew)
    const slightSkew = evaluateCandidateMatch(
      cloneReport(strong.lostReport, { eventDate: '2026-12-08T18:00:00Z' }),
      cloneReport(strong.foundReport, { eventDate: '2026-12-08T06:00:00Z' }),
    );
    expect(slightSkew.scoreBreakdown.timeScore).toBe(100);
    expect(slightSkew.contradictions).toHaveLength(0);

    // 60 days later -> low time score + uncertainty (not a hard contradiction)
    const longGap = evaluateCandidateMatch(
      cloneReport(strong.lostReport, { eventDate: '2026-10-01T10:00:00Z' }),
      cloneReport(strong.foundReport, { eventDate: '2026-12-05T10:00:00Z' }),
    );
    expect(longGap.scoreBreakdown.timeScore).toBe(15);
    expect(longGap.uncertainties.some((u) => u.toLowerCase().includes('long time gap'))).toBe(true);

    // Malformed date does not produce NaN or throw
    const invalidDate = evaluateCandidateMatch(
      cloneReport(strong.lostReport, { eventDate: 'not-a-valid-date' }),
      strong.foundReport,
    );
    expect(Number.isNaN(invalidDate.score)).toBe(false);
    expect(invalidDate.scoreBreakdown.timeScore).toBe(50);
    expect(invalidDate.uncertainties.some((u) => u.toLowerCase().includes('timestamp'))).toBe(true);
  });

  it('caps band below strong_candidate when fingerprint analysisConfidence is low', () => {
    const strong = FICTIONAL_DEMO_CASES[0];
    const oneLow = evaluateCandidateMatch(
      cloneReport(strong.lostReport, {
        fingerprint: { ...strong.lostReport.fingerprint, analysisConfidence: 'low' },
      }),
      strong.foundReport,
    );
    expect(oneLow.band).toBe('moderate_candidate');

    const bothLow = evaluateCandidateMatch(
      cloneReport(strong.lostReport, {
        fingerprint: { ...strong.lostReport.fingerprint, analysisConfidence: 'low' },
      }),
      cloneReport(strong.foundReport, {
        fingerprint: { ...strong.foundReport.fingerprint, analysisConfidence: 'low' },
      }),
    );
    expect(bothLow.band).toBe('uncertain');
  });

  it('excludes removed reports and self-matches while supporting bidirectional finder ranking', () => {
    const lost = FICTIONAL_DEMO_CASES[0].lostReport;
    const found = FICTIONAL_DEMO_CASES[0].foundReport;
    const removedLost = cloneReport(FICTIONAL_DEMO_CASES[1].lostReport, { status: 'removed' });

    const rankedForFinder = rankCandidateMatches(found, [found, removedLost, lost]);
    expect(rankedForFinder).toHaveLength(1);
    expect(rankedForFinder[0].report.id).toBe(lost.id);
    expect(rankedForFinder[0].evaluation.band).toBe('strong_candidate');
  });

  it('ensures all fictional demo cases are strictly labeled as fictional and match their expected outcomes', () => {
    expect(FICTIONAL_DEMO_CASES).toHaveLength(3);
    const expectedBandByOutcome = {
      matched: 'strong_candidate',
      contradicted: 'contradicted',
      uncertain: 'uncertain',
    } as const;

    for (const demo of FICTIONAL_DEMO_CASES) {
      expect(demo.id.startsWith('demo_')).toBe(true);
      expect(demo.lostReport.id.startsWith('demo_')).toBe(true);
      expect(demo.foundReport.id.startsWith('demo_')).toBe(true);
      expect(demo.lostReport.ownerAlias).toContain('Fictional Demo');
      expect(demo.foundReport.ownerAlias).toContain('Fictional Demo');
      const evaluation = evaluateCandidateMatch(demo.lostReport, demo.foundReport);
      expect(evaluation.band).toBe(expectedBandByOutcome[demo.outcomeType]);
    }
  });
});
