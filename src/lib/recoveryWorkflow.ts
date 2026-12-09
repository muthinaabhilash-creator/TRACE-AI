import type {
  ItemReport,
  MatchEvaluationResult,
  RecoveryStage,
  VerificationQuestion,
} from '../shared/types.ts';
import {
  createCandidateMatchRecord,
  logAgentEventsBatch,
} from './firestore/matchesRepo.ts';
import { dispatchNotification } from './firestore/notificationsRepo.ts';
import { generateSafeId } from './firestore/utils.ts';

export interface SelectedVerificationChallenge {
  verificationSourceReportId?: string;
  questions: VerificationQuestion[];
  sealedAnswerEnvelope?: string;
  hasQuestions: boolean;
}

/**
 * Selects a sealed private verification challenge for a candidate pair, preferring
 * the Lost Owner's sealed clues and falling back to the Found Reporter's sealed clues.
 */
export function selectVerificationChallenge(
  lostRep: ItemReport,
  foundRep: ItemReport,
): SelectedVerificationChallenge {
  const lostHasChallenge =
    Boolean(lostRep.sealedVerificationEnvelope) &&
    (lostRep.verificationQuestions?.length ?? 0) > 0;
  const foundHasChallenge =
    Boolean(foundRep.sealedVerificationEnvelope) &&
    (foundRep.verificationQuestions?.length ?? 0) > 0;

  if (lostHasChallenge) {
    return {
      verificationSourceReportId: lostRep.id,
      questions: lostRep.verificationQuestions!,
      sealedAnswerEnvelope: lostRep.sealedVerificationEnvelope,
      hasQuestions: true,
    };
  }
  if (foundHasChallenge) {
    return {
      verificationSourceReportId: foundRep.id,
      questions: foundRep.verificationQuestions!,
      sealedAnswerEnvelope: foundRep.sealedVerificationEnvelope,
      hasQuestions: true,
    };
  }
  return {
    verificationSourceReportId: undefined,
    questions: [],
    sealedAnswerEnvelope: lostRep.sealedVerificationEnvelope || foundRep.sealedVerificationEnvelope,
    hasQuestions: false,
  };
}

export interface CreateRecoveryCaseParams {
  actorUid: string;
  lostReport: ItemReport;
  foundReport: ItemReport;
  counterpartReport: ItemReport;
  evaluation: MatchEvaluationResult;
  agentSummary: string;
  agentSteps: {
    toolName: string;
    actionSummary: string;
    stageAfter: RecoveryStage;
  }[];
  notificationStyle: 'automatic' | 'manual';
}

/**
 * Shared recovery workflow used by both ReportStudio (auto-detection) and MatchesExplorer
 * (manual case launch): creates the candidate match record, logs agent audit steps in parallel,
 * and notifies the counterpart owner when applicable.
 */
export async function createAndNotifyRecoveryCase(
  params: CreateRecoveryCaseParams,
): Promise<{ matchId: string; hasQuestions: boolean }> {
  const matchId = generateSafeId('mtc');
  const challenge = selectVerificationChallenge(params.lostReport, params.foundReport);
  const initialStage: RecoveryStage = challenge.hasQuestions ? 'verification_requested' : 'candidate';

  await createCandidateMatchRecord({
    id: matchId,
    lostReportId: params.lostReport.id,
    foundReportId: params.foundReport.id,
    lostOwnerId: params.lostReport.ownerId,
    foundOwnerId: params.foundReport.ownerId,
    createdBy: params.actorUid,
    lostTitle: params.lostReport.title,
    foundTitle: params.foundReport.title,
    ...params.evaluation,
    stage: initialStage,
    verificationSourceReportId: challenge.verificationSourceReportId,
    verificationQuestions: challenge.questions,
    sealedAnswerEnvelope: challenge.sealedAnswerEnvelope,
    verificationAttempts: 0,
    verificationStatus: challenge.hasQuestions ? 'pending' : 'none',
    lostOwnerConsent: false,
    foundOwnerConsent: false,
    agentSummary: params.agentSummary,
  });

  const auditEvents = params.agentSteps.slice(0, 5).map((step) => ({
    matchId,
    actorId: params.actorUid,
    toolName: step.toolName,
    actionSummary: step.actionSummary,
    stageAfter: challenge.hasQuestions ? ('verification_requested' as const) : step.stageAfter,
  }));

  const sideEffects: Promise<unknown>[] = [logAgentEventsBatch(auditEvents)];

  if (params.counterpartReport.ownerId !== params.actorUid) {
    const isAuto = params.notificationStyle === 'automatic';
    sideEffects.push(
      dispatchNotification({
        recipientId: params.counterpartReport.ownerId,
        senderId: params.actorUid,
        matchId,
        reportId: params.counterpartReport.id,
        type: challenge.hasQuestions ? 'verification_requested' : 'match_found',
        title: challenge.hasQuestions
          ? isAuto
            ? 'Candidate match detected — Verification ready'
            : 'New candidate match — Verification ready'
          : isAuto
            ? 'Potential candidate match detected'
            : 'New candidate match opened',
        message: isAuto
          ? `TRACE AI detected a candidate match (${params.evaluation.score}/100) for "${params.counterpartReport.title}". Ownership is not confirmed yet — open Recovery Center to review.`
          : `A candidate match (${params.evaluation.score}/100) was opened for "${params.counterpartReport.title}". Open Recovery Center to review and verify.`,
      }),
    );
  }

  await Promise.all(sideEffects);
  return { matchId, hasQuestions: challenge.hasQuestions };
}
