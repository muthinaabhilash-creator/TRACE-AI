import {
  collection,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase.ts';
import type {
  AgentStepLog,
  CandidateMatch,
  MatchHandoffContact,
  RecoveryStage,
  VerificationQuestion,
  VisualComparisonResult,
} from '../../shared/types.ts';
import { sanitizeStringList, sanitizeText } from '../../shared/validation.ts';
import { generateSafeId } from './utils.ts';

export async function createCandidateMatchRecord(
  match: Omit<CandidateMatch, 'createdAt' | 'updatedAt'>,
): Promise<void> {
  const path = `matches/${match.id}`;
  const docData: Record<string, unknown> = {
    id: match.id,
    lostReportId: match.lostReportId,
    foundReportId: match.foundReportId,
    lostOwnerId: match.lostOwnerId,
    foundOwnerId: match.foundOwnerId,
    createdBy: match.createdBy,
    lostTitle: sanitizeText(match.lostTitle, 120),
    foundTitle: sanitizeText(match.foundTitle, 120),
    score: match.score,
    band: match.band,
    scoreBreakdown: match.scoreBreakdown,
    matchingSignals: sanitizeStringList(match.matchingSignals, 10, 180),
    contradictions: sanitizeStringList(match.contradictions, 10, 180),
    uncertainties: sanitizeStringList(match.uncertainties, 10, 180),
    explanation: sanitizeText(match.explanation, 1200),
    stage: match.stage,
    verificationQuestions: match.verificationQuestions.slice(0, 5),
    verificationAttempts: 0,
    verificationStatus: match.verificationStatus,
    lostOwnerConsent: false,
    foundOwnerConsent: false,
    agentSummary: sanitizeText(match.agentSummary, 1000),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (match.verificationSourceReportId) {
    docData.verificationSourceReportId = sanitizeText(match.verificationSourceReportId, 128);
  }
  if (match.sealedAnswerEnvelope) {
    docData.sealedAnswerEnvelope = match.sealedAnswerEnvelope.slice(0, 4500);
  }
  if (match.visualComparison) {
    docData.visualComparison = match.visualComparison;
  }

  try {
    await setDoc(doc(db, 'matches', match.id), docData);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function attachVerificationChallengeToMatch(
  matchId: string,
  questions: VerificationQuestion[],
  sealedAnswerEnvelope: string,
  agentSummary: string,
  verificationSourceReportId?: string,
): Promise<void> {
  const path = `matches/${matchId}`;
  const updatePayload: Record<string, unknown> = {
    stage: 'verification_requested',
    verificationQuestions: questions.slice(0, 5),
    sealedAnswerEnvelope: sealedAnswerEnvelope.slice(0, 4500),
    verificationStatus: 'pending',
    agentSummary: sanitizeText(agentSummary, 1000),
    updatedAt: serverTimestamp(),
  };
  if (verificationSourceReportId) {
    updatePayload.verificationSourceReportId = sanitizeText(verificationSourceReportId, 128);
  }
  try {
    await updateDoc(doc(db, 'matches', matchId), updatePayload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function attachVisualComparisonToMatch(
  matchId: string,
  visualComparison: VisualComparisonResult,
  agentSummary: string,
): Promise<void> {
  const path = `matches/${matchId}`;
  try {
    await updateDoc(doc(db, 'matches', matchId), {
      visualComparison: {
        summary: sanitizeText(visualComparison.summary, 800),
        visualConsistencies: sanitizeStringList(visualComparison.visualConsistencies, 8, 190),
        visualDiscrepancies: sanitizeStringList(visualComparison.visualDiscrepancies, 8, 190),
        visualUncertainties: sanitizeStringList(visualComparison.visualUncertainties, 8, 190),
        modelUsed: sanitizeText(visualComparison.modelUsed, 60),
      },
      agentSummary: sanitizeText(agentSummary, 1000),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function recordMatchVerificationOutcome(params: {
  matchId: string;
  nextAttempts: number;
  passed: boolean;
  verificationSummary: string;
  verificationSignature: string;
  agentSummary: string;
}): Promise<void> {
  const path = `matches/${params.matchId}`;
  try {
    await updateDoc(doc(db, 'matches', params.matchId), {
      stage: params.passed ? 'awaiting_consent' : 'verification_failed',
      verificationAttempts: params.nextAttempts,
      verificationStatus: params.passed ? 'passed' : 'failed',
      verificationSummary: sanitizeText(params.verificationSummary, 600),
      verificationSignature: sanitizeText(params.verificationSignature, 200),
      agentSummary: sanitizeText(params.agentSummary, 1000),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export interface ConsentTransitionPlan {
  roleToConsent: 'lost' | 'found' | 'none';
  nextLostConsent: boolean;
  nextFoundConsent: boolean;
  nextStage: RecoveryStage;
}

export function resolveConsentTransition(
  match: Pick<
    CandidateMatch,
    'lostOwnerId' | 'foundOwnerId' | 'lostOwnerConsent' | 'foundOwnerConsent'
  >,
  actorUid: string,
): ConsentTransitionPlan {
  const isLostOwner = match.lostOwnerId === actorUid;
  const isFoundOwner = match.foundOwnerId === actorUid;
  if (!isLostOwner && !isFoundOwner) {
    throw new Error('You are not a participant in this match.');
  }

  // Strictly modify only one unconsented role per Firestore write to comply with
  // firestore.rules Actions C (lostOwnerConsent) and D (foundOwnerConsent).
  if (isLostOwner && !match.lostOwnerConsent) {
    const nextStage: RecoveryStage = match.foundOwnerConsent
      ? 'handoff_ready'
      : 'awaiting_consent';
    return {
      roleToConsent: 'lost',
      nextLostConsent: true,
      nextFoundConsent: match.foundOwnerConsent,
      nextStage,
    };
  }

  if (isFoundOwner && !match.foundOwnerConsent) {
    const nextStage: RecoveryStage = match.lostOwnerConsent
      ? 'handoff_ready'
      : 'awaiting_consent';
    return {
      roleToConsent: 'found',
      nextLostConsent: match.lostOwnerConsent,
      nextFoundConsent: true,
      nextStage,
    };
  }

  const mutual = match.lostOwnerConsent && match.foundOwnerConsent;
  return {
    roleToConsent: 'none',
    nextLostConsent: match.lostOwnerConsent,
    nextFoundConsent: match.foundOwnerConsent,
    nextStage: mutual ? 'handoff_ready' : 'awaiting_consent',
  };
}

export async function recordParticipantConsent(params: {
  match: CandidateMatch;
  actorUid: string;
  contactDetails: string;
  handoffNote: string;
}): Promise<RecoveryStage> {
  const plan = resolveConsentTransition(params.match, params.actorUid);

  if (plan.roleToConsent !== 'none') {
    const matchPath = `matches/${params.match.id}`;
    try {
      await updateDoc(doc(db, 'matches', params.match.id), {
        ...(plan.roleToConsent === 'lost'
          ? { lostOwnerConsent: true }
          : { foundOwnerConsent: true }),
        stage: plan.nextStage,
        agentSummary:
          plan.nextStage === 'handoff_ready'
            ? 'Both parties confirmed mutual consent. Contact handoff details are now unlocked.'
            : 'One party confirmed consent. Waiting for counterparty mutual consent before releasing contact details.',
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, matchPath);
    }
  }

  const handoffPath = `matches/${params.match.id}/handoff/${params.actorUid}`;
  try {
    await setDoc(doc(db, 'matches', params.match.id, 'handoff', params.actorUid), {
      participantId: params.actorUid,
      matchId: params.match.id,
      contactDetails: sanitizeText(params.contactDetails, 240),
      handoffNote: sanitizeText(params.handoffNote, 400),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, handoffPath);
  }

  return plan.nextStage;
}

export async function fetchMutualHandoffContacts(
  matchId: string,
): Promise<MatchHandoffContact[]> {
  const path = `matches/${matchId}/handoff`;
  try {
    const snap = await getDocs(collection(db, 'matches', matchId, 'handoff'));
    return snap.docs.map((d) => d.data() as MatchHandoffContact);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function markMatchRecovered(matchId: string): Promise<void> {
  const path = `matches/${matchId}`;
  try {
    await updateDoc(doc(db, 'matches', matchId), {
      stage: 'recovered',
      agentSummary: 'Item handoff confirmed and recovery case closed.',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function dismissCandidateMatch(matchId: string): Promise<void> {
  const path = `matches/${matchId}`;
  try {
    await updateDoc(doc(db, 'matches', matchId), {
      stage: 'dismissed',
      agentSummary: 'Candidate match dismissed by participant.',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function logAgentEvent(event: Omit<AgentStepLog, 'id' | 'createdAt'>): Promise<void> {
  const eventId = generateSafeId('evt');
  const path = `matches/${event.matchId}/agentEvents/${eventId}`;
  try {
    await setDoc(doc(db, 'matches', event.matchId, 'agentEvents', eventId), {
      matchId: event.matchId,
      actorId: event.actorId,
      toolName: sanitizeText(event.toolName, 64),
      actionSummary: sanitizeText(event.actionSummary, 400),
      stageAfter: event.stageAfter,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function logAgentEventsBatch(
  events: Omit<AgentStepLog, 'id' | 'createdAt'>[],
): Promise<void> {
  if (events.length === 0) return;
  const batch = writeBatch(db);
  for (const event of events) {
    const eventId = generateSafeId('evt');
    batch.set(doc(db, 'matches', event.matchId, 'agentEvents', eventId), {
      matchId: event.matchId,
      actorId: event.actorId,
      toolName: sanitizeText(event.toolName, 64),
      actionSummary: sanitizeText(event.actionSummary, 400),
      stageAfter: event.stageAfter,
      createdAt: serverTimestamp(),
    });
  }
  const firstMatchId = events[0].matchId;
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `matches/${firstMatchId}/agentEvents`);
  }
}

export async function fetchMatchAgentEvents(matchId: string): Promise<AgentStepLog[]> {
  const path = `matches/${matchId}/agentEvents`;
  try {
    const q = query(
      collection(db, 'matches', matchId, 'agentEvents'),
      orderBy('createdAt', 'desc'),
      limit(25),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as AgentStepLog) }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export function subscribeUserMatches(
  uid: string,
  onUpdate: (matches: CandidateMatch[]) => void,
  onError: (error: Error) => void,
): () => void {
  const lostMap = new Map<string, CandidateMatch>();
  const foundMap = new Map<string, CandidateMatch>();

  const emitMerged = () => {
    const merged = new Map<string, CandidateMatch>([...lostMap, ...foundMap]);
    const list = Array.from(merged.values()).sort((a, b) => b.score - a.score);
    onUpdate(list);
  };

  const qLost = query(collection(db, 'matches'), where('lostOwnerId', '==', uid), limit(25));
  const qFound = query(collection(db, 'matches'), where('foundOwnerId', '==', uid), limit(25));

  const unsubLost = onSnapshot(
    qLost,
    (snap) => {
      lostMap.clear();
      snap.docs.forEach((d) => lostMap.set(d.id, d.data() as CandidateMatch));
      emitMerged();
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'matches');
      } catch (e) {
        onError(e as Error);
      }
    },
  );

  const unsubFound = onSnapshot(
    qFound,
    (snap) => {
      foundMap.clear();
      snap.docs.forEach((d) => foundMap.set(d.id, d.data() as CandidateMatch));
      emitMerged();
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'matches');
      } catch (e) {
        onError(e as Error);
      }
    },
  );

  return () => {
    unsubLost();
    unsubFound();
  };
}
