import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../server.ts';
import { CompareImagesRequestSchema } from '../src/shared/validation.ts';
import { resolveConsentTransition } from '../src/lib/firestore/matchesRepo.ts';

// Minimal valid 1x1 JPEG base64 (>= 64 decoded bytes) with valid JPEG SOI magic bytes (FF D8 FF)
const VALID_JPEG_BASE64 = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]),
  Buffer.alloc(96, 0x42),
]).toString('base64');
const VALID_JPEG_DATA_URL = `data:image/jpeg;base64,${VALID_JPEG_BASE64}`;

describe('QA Regression Fixes across Matching, Consent, Notifications & Recovery Status', () => {
  describe('Workflow (5): CompareImagesRequestSchema & /api/match/compare-images category forwarding', () => {
    it('preserves optional category in CompareImagesRequestSchema', () => {
      const parsed = CompareImagesRequestSchema.parse({
        lostTitle: 'Navy Canvas Backpack',
        foundTitle: 'Dark Blue Daypack',
        category: 'bags',
        lostImageDataUrl: VALID_JPEG_DATA_URL,
        foundImageDataUrl: VALID_JPEG_DATA_URL,
      });
      expect(parsed.category).toBe('bags');
    });

    it('rejects unknown item categories in CompareImagesRequestSchema', () => {
      const result = CompareImagesRequestSchema.safeParse({
        lostTitle: 'Navy Canvas Backpack',
        foundTitle: 'Dark Blue Daypack',
        category: 'invalid_category',
        lostImageDataUrl: VALID_JPEG_DATA_URL,
        foundImageDataUrl: VALID_JPEG_DATA_URL,
      });
      expect(result.success).toBe(false);
    });

    it('forwards category through POST /api/match/compare-images to Gemini photo comparison', async () => {
      const compareImages = vi.fn().mockResolvedValue({
        visualAlignment: 'high',
        visualConsistencies: ['Matching navy canvas weave and brass buckle'],
        visualDiscrepancies: [],
        uncertainties: ['Interior contents not visible'],
        summary: 'Strong visual alignment across outer weave and hardware.',
        modelUsed: 'gemini-4-hydrogen',
      });

      const app = createApp({
        tokenVerifier: async () => ({
          uid: 'qa-user-1',
          email: 'qa@example.com',
          email_verified: true,
        }),
        compareImages,
      });

      const res = await request(app)
        .post('/api/match/compare-images')
        .set('Authorization', 'Bearer valid-token')
        .send({
          lostTitle: 'Navy Canvas Backpack',
          foundTitle: 'Dark Blue Daypack',
          category: 'bags',
          lostImageDataUrl: VALID_JPEG_DATA_URL,
          foundImageDataUrl: VALID_JPEG_DATA_URL,
        });

      expect(res.status).toBe(200);
      expect(compareImages).toHaveBeenCalledTimes(1);
      expect(compareImages).toHaveBeenCalledWith(
        expect.objectContaining({
          category: 'bags',
          lostTitle: 'Navy Canvas Backpack',
          foundTitle: 'Dark Blue Daypack',
        }),
      );
    });
  });

  describe('Workflow (10): Mutual Consent Transitions (Two-Party Security + Single-Account E2E)', () => {
    it('enforces two-party consent isolation so neither user can grant the other party consent', () => {
      const baseMatch = {
        lostOwnerId: 'uid-lost',
        foundOwnerId: 'uid-found',
        lostOwnerConsent: false,
        foundOwnerConsent: false,
      };

      const step1 = resolveConsentTransition(baseMatch, 'uid-lost');
      expect(step1).toEqual({
        roleToConsent: 'lost',
        nextLostConsent: true,
        nextFoundConsent: false,
        nextStage: 'awaiting_consent',
      });

      // Lost owner retrying cannot flip foundOwnerConsent
      const retryByLost = resolveConsentTransition(
        { ...baseMatch, lostOwnerConsent: true },
        'uid-lost',
      );
      expect(retryByLost).toEqual({
        roleToConsent: 'none',
        nextLostConsent: true,
        nextFoundConsent: false,
        nextStage: 'awaiting_consent',
      });

      // Finder confirming unlocks mutual handoff
      const step2 = resolveConsentTransition(
        { ...baseMatch, lostOwnerConsent: true },
        'uid-found',
      );
      expect(step2).toEqual({
        roleToConsent: 'found',
        nextLostConsent: true,
        nextFoundConsent: true,
        nextStage: 'handoff_ready',
      });
    });

    it('rejects non-participants attempting to record consent', () => {
      expect(() =>
        resolveConsentTransition(
          {
            lostOwnerId: 'uid-lost',
            foundOwnerId: 'uid-found',
            lostOwnerConsent: false,
            foundOwnerConsent: false,
          },
          'uid-intruder',
        ),
      ).toThrow(/not a participant/i);
    });

    it('unblocks single-account E2E testing with two sequential Firestore-rule-compliant consent steps', () => {
      const singleAccountMatch = {
        lostOwnerId: 'uid-evaluator',
        foundOwnerId: 'uid-evaluator',
        lostOwnerConsent: false,
        foundOwnerConsent: false,
      };

      // Step 1: Records lostOwnerConsent only (Action C)
      const first = resolveConsentTransition(singleAccountMatch, 'uid-evaluator');
      expect(first).toEqual({
        roleToConsent: 'lost',
        nextLostConsent: true,
        nextFoundConsent: false,
        nextStage: 'awaiting_consent',
      });

      // Step 2: Records foundOwnerConsent only (Action D) and unlocks handoff_ready
      const second = resolveConsentTransition(
        { ...singleAccountMatch, lostOwnerConsent: true },
        'uid-evaluator',
      );
      expect(second).toEqual({
        roleToConsent: 'found',
        nextLostConsent: true,
        nextFoundConsent: true,
        nextStage: 'handoff_ready',
      });
    });
  });

  describe('Workflows (2, 3, 8, 10): Dashboard Sync & Recovery Completion Notifications', () => {
    it('wires immediate report refresh in ReportStudio and RecoveryCenter via App.tsx', () => {
      const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
      const reportSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/ReportStudio.tsx'),
        'utf8',
      );
      const recoverySrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/RecoveryCenter.tsx'),
        'utf8',
      );

      expect(appSrc).toContain('onReportCreated=');
      expect(appSrc).toContain('onReportsChanged=');
      expect(reportSrc).toContain('onReportCreated?.(createdReport)');
      expect(recoverySrc).toContain('onReportsChanged?.()');
      expect(recoverySrc).toContain("toolName: 'confirm_item_recovered'");
      expect(recoverySrc).toContain("title: 'Item marked successfully recovered'");
      expect(recoverySrc).toContain('ownedReportIds.map((reportId) => updateOwnerReportStatus');
    });
  });
});
