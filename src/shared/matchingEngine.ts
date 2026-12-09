import type {
  ItemCategory,
  ItemReport,
  MatchBand,
  MatchEvaluationResult,
} from './types.ts';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'near', 'around', 'left',
  'found', 'lost', 'item', 'very', 'some', 'small', 'large', 'has', 'have',
  'was', 'were', 'been', 'into', 'onto', 'over', 'under', 'about', 'there',
  'their', 'inside', 'outside', 'slightly', 'looks', 'like', 'maybe', 'probably',
]);

const COLOR_FAMILIES: Record<string, string[]> = {
  blue: ['blue', 'navy', 'midnight', 'cobalt', 'indigo', 'teal', 'slate blue', 'denim'],
  black: ['black', 'obsidian', 'charcoal', 'jet', 'ebony', 'graphite', 'matte black'],
  silver: ['silver', 'gray', 'grey', 'titanium', 'metallic', 'steel', 'aluminum', 'chrome', 'pewter'],
  white: ['white', 'ivory', 'cream', 'pearl', 'off-white'],
  red: ['red', 'crimson', 'maroon', 'burgundy', 'scarlet', 'ruby'],
  green: ['green', 'olive', 'emerald', 'forest', 'sage', 'khaki', 'mint'],
  brown: ['brown', 'tan', 'camel', 'cognac', 'leather', 'mahogany', 'beige', 'chestnut'],
  yellow: ['yellow', 'gold', 'brass', 'amber', 'mustard'],
  purple: ['purple', 'violet', 'lavender', 'plum'],
  orange: ['orange', 'rust', 'copper', 'coral'],
  pink: ['pink', 'rose', 'magenta', 'blush'],
};

const RELATED_CATEGORY_PAIRS: [ItemCategory, ItemCategory][] = [
  ['bags', 'accessories'],
  ['wallets_ids', 'documents'],
  ['wallets_ids', 'accessories'],
  ['keys', 'accessories'],
];

const UNCERTAIN_BRAND_MARKERS = [
  'unknown',
  'uncertain',
  'unbranded',
  'not visible',
  'none',
  'generic',
  'n/a',
  'no logo',
  'obscured',
];

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

function getColorFamily(color: string): string | null {
  const normalized = color.toLowerCase().trim();
  if (!normalized || normalized.includes('uncertain') || normalized.includes('unknown')) {
    return null;
  }
  for (const [family, aliases] of Object.entries(COLOR_FAMILIES)) {
    if (aliases.some((alias) => normalized.includes(alias))) {
      return family;
    }
  }
  return normalized;
}

function isConcreteBrand(brand: string): boolean {
  const normalized = brand.toLowerCase().trim();
  if (!normalized || normalized.length < 2) return false;
  return !UNCERTAIN_BRAND_MARKERS.some((m) => normalized.includes(m));
}

function jaccardSimilarity(aTokens: string[], bTokens: string[]): number {
  const setA = new Set(aTokens);
  const setB = new Set(bTokens);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function extractNumericSpecs(text: string): { unit: string; value: number }[] {
  const matches: { unit: string; value: number }[] = [];
  const regex = /(\d+(?:\.\d+)?)\s*(oz|ml|l|liter|inch|in|cm|gb|tb|mm)\b/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const value = Number.parseFloat(match[1]);
    let unit = match[2].toLowerCase();
    if (unit === 'in') unit = 'inch';
    if (unit === 'liter') unit = 'l';
    if (!Number.isNaN(value)) {
      matches.push({ unit, value });
    }
  }
  return matches;
}

function detectMarkContradictions(
  lostText: string,
  foundText: string,
  lostMarks: string[],
  foundMarks: string[],
): string[] {
  const contradictions: string[] = [];
  const lostCombined = `${lostText} ${lostMarks.join(' ')}`.toLowerCase();
  const foundCombined = `${foundText} ${foundMarks.join(' ')}`.toLowerCase();

  // 1. Numeric specification conflicts (e.g., 32oz vs 16oz, 14 inch vs 16 inch, 256GB vs 512GB)
  const lostSpecs = extractNumericSpecs(lostCombined);
  const foundSpecs = extractNumericSpecs(foundCombined);
  for (const ls of lostSpecs) {
    for (const fs of foundSpecs) {
      if (ls.unit === fs.unit && Math.abs(ls.value - fs.value) > 0.01) {
        contradictions.push(
          `Conflicting physical specification: lost report states ${ls.value}${ls.unit} while found report states ${fs.value}${fs.unit}.`,
        );
      }
    }
  }

  // 2. Explicit presence vs absence contradictions (e.g. stickers, engraving, pin, crack, case)
  const presenceTerms = ['sticker', 'stickers', 'engraving', 'engraved', 'pin', 'crack', 'cracked', 'dent', 'scuff', 'monogram', 'initials', 'case'];
  for (const term of presenceTerms) {
    const lostNeg = new RegExp(`\\b(no|without|pristine|unmarked|free of)\\s+(?:\\w+\\s+)?${term}\\b`).test(lostCombined);
    const foundNeg = new RegExp(`\\b(no|without|pristine|unmarked|free of)\\s+(?:\\w+\\s+)?${term}\\b`).test(foundCombined);
    const lostPos = new RegExp(`\\b${term}\\b`).test(lostCombined) && !lostNeg;
    const foundPos = new RegExp(`\\b${term}\\b`).test(foundCombined) && !foundNeg;

    if ((lostPos && foundNeg) || (foundPos && lostNeg)) {
      contradictions.push(
        `Contradictory unique detail regarding "${term}" (present on one report, explicitly absent or pristine on the other).`,
      );
    }
  }

  // 3. Opposite-side wear/damage contradiction (e.g., "left hinge scuff" vs "right hinge scuff")
  const damageWords = ['scuff', 'scratch', 'dent', 'crack', 'chip', 'tear'];
  for (const dmg of damageWords) {
    const lostLeft = new RegExp(`\\bleft\\b[^.,;]{0,24}\\b${dmg}`).test(lostCombined);
    const lostRight = new RegExp(`\\bright\\b[^.,;]{0,24}\\b${dmg}`).test(lostCombined);
    const foundLeft = new RegExp(`\\bleft\\b[^.,;]{0,24}\\b${dmg}`).test(foundCombined);
    const foundRight = new RegExp(`\\bright\\b[^.,;]{0,24}\\b${dmg}`).test(foundCombined);

    if ((lostLeft && !lostRight && foundRight && !foundLeft) || (lostRight && !lostLeft && foundLeft && !foundRight)) {
      contradictions.push(
        `Opposite-side damage placement detected for "${dmg}" (left side vs right side).`,
      );
    }
  }

  // 4. Wired vs wireless or explicit form-factor conflict
  if (
    (/\bwireless\b|\bbluetooth\b/.test(lostCombined) && /\bwired only\b|\bcorded\b/.test(foundCombined)) ||
    (/\bwired only\b|\bcorded\b/.test(lostCombined) && /\bwireless\b|\bbluetooth\b/.test(foundCombined))
  ) {
    contradictions.push('Form-factor contradiction: wired/corded versus wireless/Bluetooth.');
  }

  return Array.from(new Set(contradictions));
}

/**
 * Deterministic, explainable hybrid matching engine comparing a Lost Report and a Found Report.
 * Scores represent structured attribute alignment ONLY — never ownership probability.
 */
export function evaluateCandidateMatch(
  lostReport: ItemReport,
  foundReport: ItemReport,
): MatchEvaluationResult {
  const matchingSignals: string[] = [];
  const contradictions: string[] = [];
  const uncertainties: string[] = [];
  let contradictionPenalty = 0;

  // --- 1. Category Alignment (0..100, weight 20%) ---
  let categoryScore = 0;
  if (lostReport.category === foundReport.category) {
    categoryScore = 100;
    matchingSignals.push(`Exact category alignment (${lostReport.category.replace('_', ' ')}).`);
  } else if (
    RELATED_CATEGORY_PAIRS.some(
      ([a, b]) =>
        (lostReport.category === a && foundReport.category === b) ||
        (lostReport.category === b && foundReport.category === a),
    )
  ) {
    categoryScore = 35;
    uncertainties.push(
      `Adjacent categories (${lostReport.category} vs ${foundReport.category}); manual visual check advised.`,
    );
  } else {
    categoryScore = 0;
    contradictionPenalty += 35;
    contradictions.push(
      `Incompatible item categories: lost "${lostReport.category}" vs found "${foundReport.category}".`,
    );
  }

  // --- 2. Visual & Structured Fingerprint Alignment (0..100, weight 28%) ---
  let visualPoints = 0;
  let visualMax = 0;

  // 2a. Primary Color (max 40)
  visualMax += 40;
  const lostColorFam = getColorFamily(lostReport.fingerprint.primaryColor);
  const foundColorFam = getColorFamily(foundReport.fingerprint.primaryColor);
  if (lostColorFam && foundColorFam) {
    if (lostColorFam === foundColorFam) {
      visualPoints += 40;
      matchingSignals.push(
        `Primary color family matches (${lostReport.fingerprint.primaryColor} / ${foundReport.fingerprint.primaryColor}).`,
      );
    } else if (
      lostReport.fingerprint.secondaryColors.some((c) => getColorFamily(c) === foundColorFam) ||
      foundReport.fingerprint.secondaryColors.some((c) => getColorFamily(c) === lostColorFam)
    ) {
      visualPoints += 18;
      uncertainties.push(
        `Primary color differs (${lostReport.fingerprint.primaryColor} vs ${foundReport.fingerprint.primaryColor}), though listed among secondary tones.`,
      );
    } else {
      contradictionPenalty += 22;
      contradictions.push(
        `Primary color contradiction: lost "${lostReport.fingerprint.primaryColor}" vs found "${foundReport.fingerprint.primaryColor}".`,
      );
    }
  } else {
    visualPoints += 12;
    uncertainties.push('Primary color uncertain in at least one report due to lighting or missing photo.');
  }

  // 2b. Visible Brand (max 30)
  visualMax += 30;
  const lostBrandKnown = isConcreteBrand(lostReport.fingerprint.visibleBrand);
  const foundBrandKnown = isConcreteBrand(foundReport.fingerprint.visibleBrand);
  if (lostBrandKnown && foundBrandKnown) {
    const lb = lostReport.fingerprint.visibleBrand.toLowerCase().trim();
    const fb = foundReport.fingerprint.visibleBrand.toLowerCase().trim();
    if (lb === fb || lb.includes(fb) || fb.includes(lb)) {
      visualPoints += 30;
      matchingSignals.push(`Visible brand matches (${lostReport.fingerprint.visibleBrand}).`);
    } else {
      contradictionPenalty += 30;
      contradictions.push(
        `Visible brand contradiction: lost "${lostReport.fingerprint.visibleBrand}" vs found "${foundReport.fingerprint.visibleBrand}".`,
      );
    }
  } else {
    visualPoints += 10;
    uncertainties.push('Visible brand is unverified or obscured on at least one report.');
  }

  // 2c. Shape & Accessories (max 30)
  visualMax += 30;
  const shapeSim = jaccardSimilarity(
    tokenize(lostReport.fingerprint.shape),
    tokenize(foundReport.fingerprint.shape),
  );
  const accSim = jaccardSimilarity(
    tokenize(lostReport.fingerprint.accessories.join(' ')),
    tokenize(foundReport.fingerprint.accessories.join(' ')),
  );
  const shapeAccPoints = Math.round(shapeSim * 18 + accSim * 12);
  visualPoints += shapeAccPoints;
  if (shapeSim >= 0.4) {
    matchingSignals.push(`Consistent silhouette/shape (${lostReport.fingerprint.shape}).`);
  }
  if (accSim >= 0.25) {
    matchingSignals.push('Shared visible accessories or attachments detected.');
  }

  const visualAttributeScore = Math.min(100, Math.round((visualPoints / visualMax) * 100));

  // --- 3. Distinctive Marks & Description Alignment (0..100, weight 27%) ---
  const lostMarkTokens = tokenize([
    ...lostReport.publicIdentifyingMarks,
    ...lostReport.fingerprint.distinctiveMarks,
  ].join(' '));
  const foundMarkTokens = tokenize([
    ...foundReport.publicIdentifyingMarks,
    ...foundReport.fingerprint.distinctiveMarks,
  ].join(' '));

  const lostDescTokens = tokenize(`${lostReport.title} ${lostReport.description}`);
  const foundDescTokens = tokenize(`${foundReport.title} ${foundReport.description}`);

  const marksJaccard = jaccardSimilarity(lostMarkTokens, foundMarkTokens);
  const descJaccard = jaccardSimilarity(lostDescTokens, foundDescTokens);

  // Check explicit shared mark tokens for human-readable explanation
  const sharedMarkWords = Array.from(new Set(lostMarkTokens)).filter((t) =>
    foundMarkTokens.includes(t),
  );
  if (sharedMarkWords.length >= 2) {
    matchingSignals.push(
      `Distinctive visible mark overlap (${sharedMarkWords.slice(0, 4).join(', ')}).`,
    );
  } else if (lostMarkTokens.length === 0 || foundMarkTokens.length === 0) {
    uncertainties.push('Limited distinctive surface marks recorded on one or both reports.');
  }

  const markContradictions = detectMarkContradictions(
    `${lostReport.title} ${lostReport.description}`,
    `${foundReport.title} ${foundReport.description}`,
    [...lostReport.publicIdentifyingMarks, ...lostReport.fingerprint.distinctiveMarks],
    [...foundReport.publicIdentifyingMarks, ...foundReport.fingerprint.distinctiveMarks],
  );
  if (markContradictions.length > 0) {
    contradictions.push(...markContradictions);
    contradictionPenalty += Math.min(35, markContradictions.length * 18);
  }

  // Scaled marks score (calibrated so strong real-world phrasing overlap scores cleanly)
  const marksScore = Math.min(
    100,
    Math.round(Math.min(1, marksJaccard * 2.1) * 65 + Math.min(1, descJaccard * 2.4) * 35),
  );

  // --- 4. Approximate Location Alignment (0..100, weight 13%) ---
  const normalizeLoc = (raw: string) =>
    raw
      .toLowerCase()
      .replace(/\bstn\b/g, 'station')
      .replace(/\bave\b/g, 'avenue')
      .replace(/\bst\b/g, 'street')
      .replace(/\bbldg\b/g, 'building')
      .replace(/\bintl\b/g, 'international')
      .replace(/\bterm\b/g, 'terminal')
      .trim();

  const lostZone = normalizeLoc(lostReport.locationZone);
  const foundZone = normalizeLoc(foundReport.locationZone);
  const locTokenSim = jaccardSimilarity(
    tokenize(normalizeLoc(`${lostReport.locationZone} ${lostReport.approximateLocation}`)),
    tokenize(normalizeLoc(`${foundReport.locationZone} ${foundReport.approximateLocation}`)),
  );

  let locationScore = 0;
  let geoDistanceKm: number | null = null;
  if (lostReport.coordinates && foundReport.coordinates) {
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const dLat = toRad(foundReport.coordinates.lat - lostReport.coordinates.lat);
    const dLng = toRad(foundReport.coordinates.lng - lostReport.coordinates.lng);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lostReport.coordinates.lat)) *
        Math.cos(toRad(foundReport.coordinates.lat)) *
        Math.sin(dLng / 2) ** 2;
    geoDistanceKm = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  if (geoDistanceKm !== null) {
    if (geoDistanceKm <= 1.5) {
      locationScore = 96;
      matchingSignals.push(`Approximate coordinates are within ${geoDistanceKm.toFixed(1)} km.`);
    } else if (geoDistanceKm <= 8) {
      locationScore = 76;
      matchingSignals.push(`Approximate locations are ${geoDistanceKm.toFixed(1)} km apart.`);
    } else if (geoDistanceKm <= 35) {
      locationScore = 42;
      uncertainties.push(
        `Reported locations are ${geoDistanceKm.toFixed(1)} km apart; item may have moved in transit.`,
      );
    } else {
      locationScore = 5;
      contradictionPenalty += 15;
      contradictions.push(
        `Significant geographic separation: approximate locations are ${Math.round(geoDistanceKm)} km apart.`,
      );
    }
  } else if (lostZone && foundZone && lostZone === foundZone) {
    locationScore = Math.min(100, Math.round(78 + locTokenSim * 22));
    matchingSignals.push(`Same approximate location zone (${lostReport.locationZone}).`);
  } else if (locTokenSim >= 0.3) {
    locationScore = Math.round(55 + locTokenSim * 35);
    matchingSignals.push('Overlapping transit corridor or neighborhood terms.');
  } else if (locTokenSim > 0) {
    locationScore = 35;
    uncertainties.push(
      `Approximate locations only partially overlap (${lostReport.locationZone} vs ${foundReport.locationZone}).`,
    );
  } else {
    locationScore = 10;
    uncertainties.push(
      `Different reported zones (${lostReport.locationZone} vs ${foundReport.locationZone}); item may have been moved in transit.`,
    );
  }

  // --- 5. Timestamp Plausibility (0..100, weight 12%) ---
  let timeScore = 50;
  const lostTime = Date.parse(lostReport.eventDate);
  const foundTime = Date.parse(foundReport.eventDate);
  if (!Number.isNaN(lostTime) && !Number.isNaN(foundTime)) {
    const diffHours = (foundTime - lostTime) / (1000 * 60 * 60);
    if (diffHours < -24) {
      timeScore = 0;
      contradictionPenalty += 25;
      contradictions.push(
        `Chronological contradiction: item was reported found ${Math.round(Math.abs(diffHours) / 24)} day(s) before it was reported lost.`,
      );
    } else if (diffHours >= -24 && diffHours <= 72) {
      timeScore = 100;
      const hoursLabel =
        diffHours >= 0
          ? `${diffHours.toFixed(1)} hour(s) after`
          : `${Math.abs(diffHours).toFixed(1)} hour(s) within margin of`;
      matchingSignals.push(`Found timestamp aligns closely (${hoursLabel} reported loss).`);
    } else if (diffHours <= 24 * 14) {
      timeScore = 72;
      matchingSignals.push(
        `Found ${Math.round(diffHours / 24)} day(s) after the reported loss date.`,
      );
    } else if (diffHours <= 24 * 45) {
      timeScore = 40;
      uncertainties.push(
        `${Math.round(diffHours / 24)} days elapsed between reported loss and discovery.`,
      );
    } else {
      timeScore = 15;
      uncertainties.push(
        `Long time gap (${Math.round(diffHours / 24)} days) between loss and discovery timestamps.`,
      );
    }
  } else {
    uncertainties.push('One or both event timestamps could not be parsed precisely.');
  }

  // Collect Gemini fingerprint uncertainties
  for (const u of [...lostReport.fingerprint.uncertainties, ...foundReport.fingerprint.uncertainties]) {
    if (uncertainties.length < 10 && !uncertainties.includes(u)) {
      uncertainties.push(u);
    }
  }

  // --- Weighted Composite & Contradiction Penalty ---
  const rawWeighted =
    categoryScore * 0.2 +
    visualAttributeScore * 0.28 +
    marksScore * 0.27 +
    locationScore * 0.13 +
    timeScore * 0.12;

  const clampedPenalty = Math.min(65, Math.round(contradictionPenalty));
  const finalScore = Math.max(0, Math.min(100, Math.round(rawWeighted - clampedPenalty)));

  // Determine explainable band (never ownership probability!)
  const bothLowConfidence =
    lostReport.fingerprint.analysisConfidence === 'low' &&
    foundReport.fingerprint.analysisConfidence === 'low';
  const sparseAmbiguousEvidence = marksScore < 25 && uncertainties.length >= 4;

  let band: MatchBand;
  if (contradictions.length > 0 && clampedPenalty >= 18) {
    band = 'contradicted';
  } else if (bothLowConfidence || sparseAmbiguousEvidence) {
    band = 'uncertain';
  } else if (
    finalScore >= 70 &&
    contradictions.length === 0 &&
    lostReport.fingerprint.analysisConfidence !== 'low' &&
    foundReport.fingerprint.analysisConfidence !== 'low'
  ) {
    band = 'strong_candidate';
  } else if (finalScore >= 46 && contradictions.length === 0) {
    band = 'moderate_candidate';
  } else {
    band = 'uncertain';
  }

  // Construct transparent explanation
  let explanation = '';
  if (band === 'contradicted') {
    explanation = `Penalized (-${clampedPenalty} pts) due to ${contradictions.length} contradictory attribute(s): ${contradictions[0]} Visual resemblance alone cannot override contradictory details.`;
  } else if (band === 'strong_candidate') {
    explanation = `High attribute alignment across category, visual fingerprint, marks, location, and timeline (score ${finalScore}/100). Score reflects similarity only — private ownership verification is required before confirming ownership or sharing contact details.`;
  } else if (band === 'moderate_candidate') {
    explanation = `Moderate candidate alignment (score ${finalScore}/100) with ${uncertainties.length} unresolved uncertainty factor(s). Private ownership verification is required to rule out lookalike items.`;
  } else {
    explanation = `Uncertain candidate (score ${finalScore}/100) due to sparse distinguishing marks or visual ambiguity. Do not assume ownership without independent private verification.`;
  }

  return {
    score: finalScore,
    band,
    scoreBreakdown: {
      categoryScore,
      visualAttributeScore,
      marksScore,
      locationScore,
      timeScore,
      contradictionPenalty: clampedPenalty,
    },
    matchingSignals: matchingSignals.slice(0, 10),
    contradictions: contradictions.slice(0, 10),
    uncertainties: uncertainties.slice(0, 10),
    explanation: explanation.slice(0, 1180),
  };
}

export function rankCandidateMatches(
  sourceReport: ItemReport,
  candidates: ItemReport[],
): { report: ItemReport; evaluation: MatchEvaluationResult }[] {
  const oppositeType = sourceReport.reportType === 'lost' ? 'found' : 'lost';
  return candidates
    .filter((c) => c.reportType === oppositeType && c.id !== sourceReport.id && c.status !== 'removed')
    .map((candidate) => {
      const lost = sourceReport.reportType === 'lost' ? sourceReport : candidate;
      const found = sourceReport.reportType === 'found' ? sourceReport : candidate;
      return {
        report: candidate,
        evaluation: evaluateCandidateMatch(lost, found),
      };
    })
    .sort((a, b) => b.evaluation.score - a.evaluation.score);
}
