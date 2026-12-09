import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server.ts';
import { executeApprovedAgentTool, type AgentNotificationDraft } from '../server/recoveryAgent.ts';
import {
  buildVerificationResponse,
  verifyVerificationSignature,
} from '../server/verificationCrypto.ts';
import { FICTIONAL_DEMO_CASES } from '../src/data/demoCases.ts';
import { evaluateCandidateMatch } from '../src/shared/matchingEngine.ts';
import type { ItemReport } from '../src/shared/types.ts';

const {
  mockCreateCandidateMatchRecord,
  mockLogAgentEventsBatch,
  mockDispatchNotification,
} = vi.hoisted(() => ({
  mockCreateCandidateMatchRecord: vi.fn(),
  mockLogAgentEventsBatch: vi.fn(),
  mockDispatchNotification: vi.fn(),
}));

vi.mock('../src/lib/firestore/matchesRepo.ts', () => ({
  createCandidateMatchRecord: mockCreateCandidateMatchRecord,
  logAgentEventsBatch: mockLogAgentEventsBatch,
}));

vi.mock('../src/lib/firestore/notificationsRepo.ts', () => ({
  dispatchNotification: mockDispatchNotification,
}));

import { createAndNotifyRecoveryCase } from '../src/lib/recoveryWorkflow.ts';

function makeValidJpegBase64(size = 256): string {
  const buf = Buffer.alloc(size, 0x33);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xe0;
  return buf.toString('base64');
}

function asLiveReport(report: ItemReport): ItemReport {
  return {
    ...report,
    imagePreviewUrl: `data:image/jpeg;base64,${makeValidJpegBase64(128)}`,
  };
}

describe('Autonomous Recovery Agent Tools & Notification Drafting', () => {
  const strong = FICTIONAL_DEMO_CASES[0];
  const uncertain = FICTIONAL_DEMO_CASES[2];

  it('audits fingerprint gaps including missing private verification and missing public marks', () => {
    const bareReport: ItemReport = {
      ...strong.lostReport,
      hasPrivateVerification: false,
      publicIdentifyingMarks: [],
      fingerprint: {
        ...strong.lostReport.fingerprint,
        uncertainties: ['Blurry angle'],
      },
    };

    const step = executeApprovedAgentTool(
      'analyze_fingerprint_gaps',
      { focus: 'visual' },
      {
        input: { trigger: 'report_created', sourceReport: bareReport, counterpartReports: [] },
        ranked: [],
        currentStage: 'candidate',
        notifications: [],
      },
    );

    expect(step.stageAfter).toBe('candidate');
    expect(step.output.hasPrivateVerification).toBe(false);
    expect(Number(step.output.gapCount)).toBe(3);
  });

  it('ranks candidates, clamps maxResults, and drafts verification_requested notification for strong candidates', () => {
    const ranked: { report: ItemReport; evaluation: ReturnType<typeof evaluateCandidateMatch> }[] = [];
    const notifications: AgentNotificationDraft[] = [];

    const searchStep = executeApprovedAgentTool(
      'search_and_rank_candidates',
      { maxResults: 99 },
      {
        input: {
          trigger: 'report_created',
          sourceReport: strong.lostReport,
          counterpartReports: [strong.foundReport, FICTIONAL_DEMO_CASES[1].foundReport],
        },
        ranked,
        currentStage: 'candidate',
        notifications,
      },
    );

    expect(ranked).toHaveLength(2);
    expect(searchStep.output.topCandidateId).toBe(strong.foundReport.id);

    const verifyStep = executeApprovedAgentTool(
      'request_private_verification',
      { candidateReportId: strong.foundReport.id, rationale: 'Strong attribute alignment' },
      {
        input: {
          trigger: 'report_created',
          sourceReport: strong.lostReport,
          counterpartReports: [strong.foundReport],
        },
        ranked,
        currentStage: 'candidate',
        notifications,
      },
    );

    expect(verifyStep.stageAfter).toBe('verification_requested');
    expect(verifyStep.output.accepted).toBe(true);
    expect(notifications).toHaveLength(1);
    expect(notifications[0].recipientId).toBe(strong.foundReport.ownerId);
    expect(notifications[0].type).toBe('verification_requested');
    expect(notifications[0].message.toLowerCase()).toContain('ownership is not confirmed');
  });

  it('keeps uncertain candidates (<46) in candidate stage and handles empty candidate pools without notifying', () => {
    const lowEval = evaluateCandidateMatch(uncertain.lostReport, uncertain.foundReport);
    const lowNotifications: AgentNotificationDraft[] = [];

    const uncertainStep = executeApprovedAgentTool(
      'request_private_verification',
      { candidateReportId: uncertain.foundReport.id, rationale: 'Check low score' },
      {
        input: {
          trigger: 'match_evaluated',
          sourceReport: uncertain.lostReport,
          counterpartReports: [uncertain.foundReport],
        },
        ranked: [{ report: uncertain.foundReport, evaluation: { ...lowEval, score: 38 } }],
        currentStage: 'candidate',
        notifications: lowNotifications,
      },
    );
    expect(uncertainStep.stageAfter).toBe('candidate');
    expect(uncertainStep.output.accepted).toBe(false);
    expect(lowNotifications).toHaveLength(0);

    const emptyStep = executeApprovedAgentTool(
      'request_private_verification',
      { candidateReportId: 'missing_id' },
      {
        input: {
          trigger: 'match_evaluated',
          sourceReport: uncertain.lostReport,
          counterpartReports: [],
        },
        ranked: [],
        currentStage: 'candidate',
        notifications: [],
      },
    );
    expect(emptyStep.output.reason).toBe('no_candidate');
  });

  it('enforces verification-before-consent and mutual-consent-before-handoff invariants on update_recovery_stage', () => {
    // 1. verification_completed passed -> forces awaiting_consent even if LLM asks for handoff_ready
    const afterPass = executeApprovedAgentTool(
      'update_recovery_stage',
      { targetStage: 'handoff_ready', summary: 'Skip straight to handoff' },
      {
        input: {
          trigger: 'verification_completed',
          sourceReport: strong.lostReport,
          counterpartReports: [strong.foundReport],
          verificationPassed: true,
        },
        ranked: [],
        currentStage: 'verification_requested',
        notifications: [],
      },
    );
    expect(afterPass.stageAfter).toBe('awaiting_consent');

    // 2. verification_completed failed -> forces verification_failed
    const afterFail = executeApprovedAgentTool(
      'update_recovery_stage',
      { targetStage: 'awaiting_consent', summary: 'Try to ignore failed verification' },
      {
        input: {
          trigger: 'verification_completed',
          sourceReport: strong.lostReport,
          counterpartReports: [strong.foundReport],
          verificationPassed: false,
        },
        ranked: [],
        currentStage: 'verification_requested',
        notifications: [],
      },
    );
    expect(afterFail.stageAfter).toBe('verification_failed');

    // 3. consent_updated with BOTH consents true, but verificationPassed === false -> REFUSES handoff_ready
    const noVerifyNotifs: AgentNotificationDraft[] = [];
    const bypassAttempt = executeApprovedAgentTool(
      'update_recovery_stage',
      { targetStage: 'handoff_ready', summary: 'Bypass verification' },
      {
        input: {
          trigger: 'consent_updated',
          sourceReport: strong.lostReport,
          counterpartReports: [strong.foundReport],
          verificationPassed: false,
          lostOwnerConsent: true,
          foundOwnerConsent: true,
        },
        ranked: [],
        currentStage: 'verification_requested',
        notifications: noVerifyNotifs,
      },
    );
    expect(bypassAttempt.stageAfter).toBe('verification_requested');
    expect(noVerifyNotifs).toHaveLength(0);

    // 4. consent_updated with verificationPassed && mutual consent -> handoff_ready + handoff_ready notification
    const handoffNotifs: AgentNotificationDraft[] = [];
    const approvedHandoff = executeApprovedAgentTool(
      'update_recovery_stage',
      { targetStage: 'handoff_ready', summary: 'Mutual consent confirmed.' },
      {
        input: {
          trigger: 'consent_updated',
          sourceReport: strong.lostReport,
          counterpartReports: [strong.foundReport],
          verificationPassed: true,
          lostOwnerConsent: true,
          foundOwnerConsent: true,
        },
        ranked: [],
        currentStage: 'awaiting_consent',
        notifications: handoffNotifs,
      },
    );
    expect(approvedHandoff.stageAfter).toBe('handoff_ready');
    expect(handoffNotifs).toHaveLength(1);
    expect(handoffNotifs[0].type).toBe('handoff_ready');
    expect(handoffNotifs[0].recipientId).toBe(strong.foundReport.ownerId);
  });
});

describe('Recovery Workflow Orchestration & Notification Dispatch (createAndNotifyRecoveryCase)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreateCandidateMatchRecord.mockResolvedValue(undefined);
    mockLogAgentEventsBatch.mockResolvedValue(undefined);
    mockDispatchNotification.mockResolvedValue(undefined);
  });

  const strong = FICTIONAL_DEMO_CASES[0];
  const evaluation = evaluateCandidateMatch(strong.lostReport, strong.foundReport);

  it('creates a verification_requested match, caps audit logs at 5, and notifies counterpart owner', async () => {
    const lostWithChallenge: ItemReport = {
      ...strong.lostReport,
      verificationQuestions: [
        { id: 'vq_1', prompt: 'What color tag is sewn inside?', category: 'mark' },
      ],
      sealedVerificationEnvelope: 'v1.sealed.envelope.payload.string',
    };

    const sevenSteps = Array.from({ length: 7 }, (_, i) => ({
      toolName: `tool_${i}`,
      actionSummary: `Step ${i}`,
      stageAfter: 'candidate' as const,
    }));

    const result = await createAndNotifyRecoveryCase({
      actorUid: lostWithChallenge.ownerId,
      lostReport: lostWithChallenge,
      foundReport: strong.foundReport,
      counterpartReport: strong.foundReport,
      evaluation,
      agentSummary: 'Ranked candidate and prepared verification.',
      agentSteps: sevenSteps,
      notificationStyle: 'automatic',
    });

    expect(result.matchId).toMatch(/^mtc_/);
    expect(result.hasQuestions).toBe(true);

    expect(mockCreateCandidateMatchRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        id: result.matchId,
        stage: 'verification_requested',
        verificationStatus: 'pending',
        verificationSourceReportId: lostWithChallenge.id,
        lostOwnerConsent: false,
        foundOwnerConsent: false,
      }),
    );

    // Audit batch is capped at 5 events
    expect(mockLogAgentEventsBatch).toHaveBeenCalledOnce();
    expect(mockLogAgentEventsBatch.mock.calls[0][0]).toHaveLength(5);

    // Dispatches verification_requested notification to counterpart owner
    expect(mockDispatchNotification).toHaveBeenCalledOnce();
    expect(mockDispatchNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientId: strong.foundReport.ownerId,
        senderId: lostWithChallenge.ownerId,
        matchId: result.matchId,
        type: 'verification_requested',
      }),
    );
  });

  it('creates a candidate match with match_found notification when no sealed questions exist', async () => {
    const lostNoChallenge: ItemReport = {
      ...strong.lostReport,
      verificationQuestions: [],
      sealedVerificationEnvelope: '',
    };
    const foundNoChallenge: ItemReport = {
      ...strong.foundReport,
      verificationQuestions: [],
      sealedVerificationEnvelope: '',
    };

    const result = await createAndNotifyRecoveryCase({
      actorUid: lostNoChallenge.ownerId,
      lostReport: lostNoChallenge,
      foundReport: foundNoChallenge,
      counterpartReport: foundNoChallenge,
      evaluation,
      agentSummary: 'Manual case opened.',
      agentSteps: [],
      notificationStyle: 'manual',
    });

    expect(result.hasQuestions).toBe(false);
    expect(mockCreateCandidateMatchRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: 'candidate',
        verificationStatus: 'none',
      }),
    );
    expect(mockDispatchNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'match_found',
        recipientId: foundNoChallenge.ownerId,
      }),
    );
  });

  it('suppresses self-notification when actor owns both reports', async () => {
    const selfFound: ItemReport = {
      ...strong.foundReport,
      ownerId: strong.lostReport.ownerId,
    };

    await createAndNotifyRecoveryCase({
      actorUid: strong.lostReport.ownerId,
      lostReport: strong.lostReport,
      foundReport: selfFound,
      counterpartReport: selfFound,
      evaluation,
      agentSummary: 'Self-match test.',
      agentSteps: [],
      notificationStyle: 'automatic',
    });

    expect(mockCreateCandidateMatchRecord).toHaveBeenCalledOnce();
    expect(mockDispatchNotification).not.toHaveBeenCalled();
  });
});

describe('Ownership Verification Multi-Question & Semantic Edge Cases + End-to-End Lifecycle', () => {
  it('enforces majority pass threshold, borderline semantic fallback, and fail-closed on semantic error', async () => {
    // 2/3 passes, 1/3 fails
    const twoOfThree = buildVerificationResponse('mtc_q3', 'u_1', [
      { questionId: 'vq_1', matched: true, reason: 'Aligned' },
      { questionId: 'vq_2', matched: true, reason: 'Aligned' },
      { questionId: 'vq_3', matched: false, reason: 'Mismatch' },
    ]);
    expect(twoOfThree.passed).toBe(true);
    expect(twoOfThree.passedCount).toBe(2);
    expect(twoOfThree.totalQuestions).toBe(3);

    const oneOfThree = buildVerificationResponse('mtc_q3', 'u_1', [
      { questionId: 'vq_1', matched: true, reason: 'Aligned' },
      { questionId: 'vq_2', matched: false, reason: 'Mismatch' },
      { questionId: 'vq_3', matched: false, reason: 'Mismatch' },
    ]);
    expect(oneOfThree.passed).toBe(false);
    expect(oneOfThree.passedCount).toBe(1);

    const oneOfTwo = buildVerificationResponse('mtc_q2', 'u_1', [
      { questionId: 'vq_1', matched: true, reason: 'Aligned' },
      { questionId: 'vq_2', matched: false, reason: 'Mismatch' },
    ]);
    expect(oneOfTwo.passed).toBe(false);

    // Borderline semantic fallback -> passes when semanticCheck returns matched: true
    const semanticPassSpy = vi.fn(async () => ({
      matched: true,
      reason: 'Response semantically aligns with sealed owner-only details.',
    }));
    const semanticApp = createApp({
      tokenVerifier: async () => ({
        uid: 'owner_sem_1',
        email: 'owner@example.com',
        email_verified: true,
      }),
      generateQuestions: async () => [
        {
          id: 'vq_1',
          prompt: 'Describe the keychain attached inside the side pocket.',
          category: 'accessory',
          canonicalAnswer: 'Brass compass charm with engraved mountain ridge',
          expectedKeywords: ['brass', 'compass', 'mountain', 'ridge'],
        },
      ],
      semanticCheck: semanticPassSpy,
    });

    const sealed = await request(semanticApp)
      .post('/api/verification/seal')
      .set('Authorization', 'Bearer ok')
      .send({
        reportId: 'rep_sem_01',
        itemTitle: 'Navy Backpack',
        category: 'bags',
        publicDescription: 'Midnight navy backpack left on commuter train.',
        privateMarks: ['Brass compass charm with engraved mountain ridge inside pocket'],
      });
    expect(sealed.status).toBe(200);

    // Borderline phrasing: hits 1 keyword ("compass") with substantive context -> invokes semanticCheck
    const borderlineRes = await request(semanticApp)
      .post('/api/verification/evaluate')
      .set('Authorization', 'Bearer ok')
      .send({
        matchId: 'mtc_sem_01',
        reportId: 'rep_sem_01',
        sealedAnswerEnvelope: sealed.body.sealedAnswerEnvelope,
        answers: [{ questionId: 'vq_1', answer: 'Small metal compass trinket kept in the zipper pocket' }],
      });
    expect(borderlineRes.status).toBe(200);
    expect(semanticPassSpy).toHaveBeenCalledOnce();
    expect(borderlineRes.body.passed).toBe(true);

    // Fail-closed when semanticCheck throws an upstream error (must NOT 500 or leak secret)
    const failingSemanticApp = createApp({
      tokenVerifier: async () => ({
        uid: 'owner_sem_1',
        email: 'owner@example.com',
        email_verified: true,
      }),
      semanticCheck: async () => {
        throw new Error('Upstream Gemini timeout');
      },
    });
    const failClosed = await request(failingSemanticApp)
      .post('/api/verification/evaluate')
      .set('Authorization', 'Bearer ok')
      .send({
        matchId: 'mtc_sem_01',
        reportId: 'rep_sem_01',
        sealedAnswerEnvelope: sealed.body.sealedAnswerEnvelope,
        answers: [{ questionId: 'vq_1', answer: 'Small metal compass trinket kept in the zipper pocket' }],
      });
    expect(failClosed.status).toBe(504);
    expect(failClosed.body.passed).toBeUndefined();
    expect(failClosed.body.error).toContain('timed out');
    expect(JSON.stringify(failClosed.body).toLowerCase()).not.toContain('mountain');
  });

  it('executes the complete end-to-end recovery lifecycle from image analysis through mutual consent handoff', async () => {
    const validJpegBase64 = makeValidJpegBase64(256);
    const validDataUrl = `data:image/jpeg;base64,${validJpegBase64}`;
    const strongLost = asLiveReport(FICTIONAL_DEMO_CASES[0].lostReport);
    const strongFound = asLiveReport(FICTIONAL_DEMO_CASES[0].foundReport);

    // Wire real executeApprovedAgentTool inside our test server's runAgent to test full state transitions
    const app = createApp({
      tokenVerifier: async (token) => {
        if (token === 'owner-jwt') {
          return { uid: strongLost.ownerId, email: 'owner@example.com', email_verified: true };
        }
        if (token === 'finder-jwt') {
          return { uid: strongFound.ownerId, email: 'finder@example.com', email_verified: true };
        }
        throw new Error('Invalid token');
      },
      analyzeImage: async () => strongLost.fingerprint,
      compareImages: async () => ({
        summary: 'Strong visual alignment across exterior canvas color and front brass zipper.',
        visualConsistencies: ['Midnight navy canvas', 'Front brass zipper pull'],
        visualDiscrepancies: [],
        visualUncertainties: ['Interior lining not visible in either photo.'],
        modelUsed: 'gemini-4-hydrogen',
      }),
      generateQuestions: async () => [
        {
          id: 'vq_1',
          prompt: 'What color tag is stitched inside the laptop sleeve?',
          category: 'mark',
          canonicalAnswer: 'Orange linen luggage tag with E.R.',
          expectedKeywords: ['orange', 'luggage', 'tag'],
        },
        {
          id: 'vq_2',
          prompt: 'What personal item is zipped inside the small inner pouch?',
          category: 'contents',
          canonicalAnswer: 'Green public library card',
          expectedKeywords: ['green', 'library', 'card'],
        },
      ],
      runAgent: async (input) => {
        const ranked: { report: ItemReport; evaluation: ReturnType<typeof evaluateCandidateMatch> }[] = [];
        const notifications: AgentNotificationDraft[] = [];
        let stage = input.existingMatchStage ?? 'candidate';
        const executedTools = [];

        if (input.trigger === 'report_created') {
          const s1 = executeApprovedAgentTool('search_and_rank_candidates', { maxResults: 5 }, {
            input, ranked, currentStage: stage, notifications,
          });
          stage = s1.stageAfter;
          executedTools.push({ toolName: 'search_and_rank_candidates', ...s1 });

          const s2 = executeApprovedAgentTool(
            'request_private_verification',
            { candidateReportId: ranked[0]?.report.id ?? '', rationale: 'Strong match' },
            { input, ranked, currentStage: stage, notifications },
          );
          stage = s2.stageAfter;
          executedTools.push({ toolName: 'request_private_verification', ...s2 });
        } else {
          const s = executeApprovedAgentTool(
            'update_recovery_stage',
            { targetStage: 'handoff_ready', summary: 'Stage transition' },
            { input, ranked, currentStage: stage, notifications },
          );
          stage = s.stageAfter;
          executedTools.push({ toolName: 'update_recovery_stage', ...s });
        }

        return {
          trigger: input.trigger,
          recommendedStage: stage,
          agentSummary: `Stage is now ${stage}`,
          executedTools,
          rankedCandidates: ranked.map((r) => ({
            counterpartReportId: r.report.id,
            counterpartOwnerId: r.report.ownerId,
            counterpartTitle: r.report.title,
            evaluation: r.evaluation,
          })),
          notificationsToDispatch: notifications,
        };
      },
    });

    // Step 1: Owner analyzes item photo -> receives validated fingerprint
    const analyzeRes = await request(app)
      .post('/api/analyze-image')
      .set('Authorization', 'Bearer owner-jwt')
      .send({ imageBase64: validJpegBase64, mimeType: 'image/jpeg', hintCategory: 'bags' });
    expect(analyzeRes.status).toBe(200);
    expect(analyzeRes.body.fingerprint.category).toBe('bags');

    // Step 2: Owner seals private ownership clues server-side
    const sealRes = await request(app)
      .post('/api/verification/seal')
      .set('Authorization', 'Bearer owner-jwt')
      .send({
        reportId: strongLost.id,
        itemTitle: strongLost.title,
        category: strongLost.category,
        publicDescription: strongLost.description,
        privateMarks: [
          'Orange linen luggage tag with E.R. inside laptop sleeve',
          'Green public library card in inner pouch',
        ],
      });
    expect(sealRes.status).toBe(200);
    expect(sealRes.body.questions).toHaveLength(2);
    expect(JSON.stringify(sealRes.body).toLowerCase()).not.toContain('orange');

    // Step 3: Finder evaluates match against lost report in single batch request
    const matchRes = await request(app)
      .post('/api/match/evaluate')
      .set('Authorization', 'Bearer finder-jwt')
      .send({
        sourceReport: strongFound,
        counterpartReports: [strongLost],
      });
    expect(matchRes.status).toBe(200);
    expect(matchRes.body.ranked[0].evaluation.band).toBe('strong_candidate');

    // Step 4: Owner triggers autonomous agent on report creation -> verification_requested + notification
    const agentInitRes = await request(app)
      .post('/api/agent/run')
      .set('Authorization', 'Bearer owner-jwt')
      .send({
        trigger: 'report_created',
        sourceReport: strongLost,
        counterpartReports: [strongFound],
      });
    expect(agentInitRes.status).toBe(200);
    expect(agentInitRes.body.recommendedStage).toBe('verification_requested');
    expect(agentInitRes.body.notificationsToDispatch).toHaveLength(1);
    expect(agentInitRes.body.notificationsToDispatch[0].type).toBe('verification_requested');

    // Step 5: Side-by-side photo inspection
    const compareRes = await request(app)
      .post('/api/match/compare-images')
      .set('Authorization', 'Bearer owner-jwt')
      .send({
        lostTitle: strongLost.title,
        foundTitle: strongFound.title,
        lostImageDataUrl: validDataUrl,
        foundImageDataUrl: validDataUrl,
      });
    expect(compareRes.status).toBe(200);
    expect(compareRes.body.comparison.visualDiscrepancies).toHaveLength(0);

    // Step 6: Incorrect blind guess fails without leaking secrets
    const wrongAttempt = await request(app)
      .post('/api/verification/evaluate')
      .set('Authorization', 'Bearer finder-jwt')
      .send({
        matchId: 'mtc_e2e_01',
        reportId: strongLost.id,
        sealedAnswerEnvelope: sealRes.body.sealedAnswerEnvelope,
        answers: [
          { questionId: 'vq_1', answer: 'Blue plastic keychain' },
          { questionId: 'vq_2', answer: 'Gym membership fob' },
        ],
      });
    expect(wrongAttempt.status).toBe(200);
    expect(wrongAttempt.body.passed).toBe(false);

    // Step 7: Truthful answers pass blind verification with cryptographically valid HMAC signature
    const passAttempt = await request(app)
      .post('/api/verification/evaluate')
      .set('Authorization', 'Bearer finder-jwt')
      .send({
        matchId: 'mtc_e2e_01',
        reportId: strongLost.id,
        sealedAnswerEnvelope: sealRes.body.sealedAnswerEnvelope,
        answers: [
          { questionId: 'vq_1', answer: 'Orange linen luggage tag with E.R.' },
          { questionId: 'vq_2', answer: 'Green library card inside the pouch' },
        ],
      });
    expect(passAttempt.status).toBe(200);
    expect(passAttempt.body.passed).toBe(true);
    expect(
      verifyVerificationSignature(
        'mtc_e2e_01',
        strongFound.ownerId,
        true,
        passAttempt.body.verificationSignature,
      ),
    ).toBe(true);

    // Step 8: Agent advances to awaiting_consent after verification_completed
    const afterVerifyRes = await request(app)
      .post('/api/agent/run')
      .set('Authorization', 'Bearer owner-jwt')
      .send({
        trigger: 'verification_completed',
        sourceReport: strongLost,
        counterpartReports: [strongFound],
        existingMatchStage: 'verification_requested',
        verificationPassed: true,
      });
    expect(afterVerifyRes.status).toBe(200);
    expect(afterVerifyRes.body.recommendedStage).toBe('awaiting_consent');

    // Step 9: Single-party consent keeps case in awaiting_consent (no contact release yet)
    const singleConsentRes = await request(app)
      .post('/api/agent/run')
      .set('Authorization', 'Bearer owner-jwt')
      .send({
        trigger: 'consent_updated',
        sourceReport: strongLost,
        counterpartReports: [strongFound],
        existingMatchStage: 'awaiting_consent',
        verificationPassed: true,
        lostOwnerConsent: true,
        foundOwnerConsent: false,
      });
    expect(singleConsentRes.status).toBe(200);
    expect(singleConsentRes.body.recommendedStage).toBe('awaiting_consent');
    expect(singleConsentRes.body.notificationsToDispatch).toHaveLength(0);

    // Step 10: Mutual consent transitions to handoff_ready and drafts handoff_ready notification
    const mutualConsentRes = await request(app)
      .post('/api/agent/run')
      .set('Authorization', 'Bearer owner-jwt')
      .send({
        trigger: 'consent_updated',
        sourceReport: strongLost,
        counterpartReports: [strongFound],
        existingMatchStage: 'awaiting_consent',
        verificationPassed: true,
        lostOwnerConsent: true,
        foundOwnerConsent: true,
      });
    expect(mutualConsentRes.status).toBe(200);
    expect(mutualConsentRes.body.recommendedStage).toBe('handoff_ready');
    expect(mutualConsentRes.body.notificationsToDispatch).toHaveLength(1);
    expect(mutualConsentRes.body.notificationsToDispatch[0].type).toBe('handoff_ready');
  });
});
