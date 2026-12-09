import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  CheckCircle2,
  History,
  Loader2,
  Lock,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type {
  CandidateMatch,
  ItemReport,
  RecoveryStage,
  VerificationEvaluationResponse,
} from '../shared/types.ts';
import {
  attachVerificationChallengeToMatch,
  attachVisualComparisonToMatch,
  dismissCandidateMatch,
  dispatchNotification,
  fetchMutualHandoffContacts,
  fetchOwnerPrivateVerificationDetails,
  logAgentEvent,
  logAgentEventsBatch,
  markMatchRecovered,
  recordMatchVerificationOutcome,
  recordParticipantConsent,
  resolveConsentTransition,
  updateOwnerReportStatus,
} from '../lib/firestoreService.ts';
import {
  compareItemPhotos,
  evaluateVerificationAnswers,
  runRecoveryAgent,
  sealPrivateVerification,
} from '../lib/apiClient.ts';
import { formatAppError } from '../lib/errorUtils.ts';
import { useRecoveryCase } from '../hooks/useRecoveryCase.ts';
import { ScoreBreakdownPanel } from './ScoreBreakdownPanel.tsx';
import { AuthGateCard } from './ui/AuthGateCard.tsx';
import { FeedbackBanner } from './ui/FeedbackBanner.tsx';
import { VisualInspectionPanel } from './recovery/VisualInspectionPanel.tsx';
import { HandoffConsentSection } from './recovery/HandoffConsentSection.tsx';

interface RecoveryCenterProps {
  user: User | null;
  matches: CandidateMatch[];
  userReports: ItemReport[];
  selectedMatchId: string | null;
  onSelectMatch: (matchId: string) => void;
  onSignIn: () => void;
  onGoToMatches: () => void;
  onReportsChanged?: () => void;
}

const STAGE_LABEL: Record<RecoveryStage, string> = {
  candidate: 'Candidate review',
  verification_requested: 'Private verification pending',
  verification_passed: 'Verification passed',
  verification_failed: 'Verification failed',
  awaiting_consent: 'Awaiting mutual consent',
  handoff_ready: 'Mutual consent confirmed — Handoff ready',
  recovered: 'Item recovered',
  dismissed: 'Dismissed',
};

export function RecoveryCenter({
  user,
  matches,
  userReports,
  selectedMatchId,
  onSelectMatch,
  onSignIn,
  onGoToMatches,
  onReportsChanged,
}: RecoveryCenterProps) {
  const activeMatch =
    matches.find((m) => m.id === selectedMatchId) ?? (matches.length > 0 ? matches[0] : null);

  const {
    lostReport,
    foundReport,
    agentEvents,
    handoffContacts,
    setHandoffContacts,
    savedContactPref,
    refreshEvents,
  } = useRecoveryCase(user, activeMatch, userReports);

  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [perQuestionResults, setPerQuestionResults] = useState<
    VerificationEvaluationResponse['perQuestionResults']
  >([]);
  const [contactInput, setContactInput] = useState('');
  const [handoffNote, setHandoffNote] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null,
  );

  // Hydrate empty handoff inputs from cached private preference once loaded
  useEffect(() => {
    if (!savedContactPref) return;
    setContactInput((prev) => prev || savedContactPref.preferredContact);
    setHandoffNote((prev) => prev || savedContactPref.preferredHandoffZone);
  }, [savedContactPref]);

  if (!user) {
    return (
      <AuthGateCard
        title="Sign in to access the Recovery Center"
        description="Private ownership verification, mutual-consent contact exchange, and recovery agent activity logs are restricted to verified case participants."
        onSignIn={onSignIn}
      />
    );
  }

  if (!activeMatch) {
    return (
      <section className="max-w-4xl mx-auto px-4 sm:px-6 py-16">
        <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-8 sm:p-10 text-center space-y-4">
          <h1 className="font-display text-2xl font-semibold text-white">
            No active recovery cases yet
          </h1>
          <p className="text-sm text-slate-400 max-w-md mx-auto leading-relaxed">
            When the Autonomous Recovery Agent or Find Matches links one of your reports with a
            candidate item, private verification and mutual-consent handoff controls appear here.
          </p>
          <button
            type="button"
            onClick={onGoToMatches}
            className="px-5 py-2.5 text-sm font-semibold text-slate-950 bg-cyan-400 rounded-lg hover:bg-cyan-300 transition-colors min-h-[44px]"
          >
            Explore Candidate Matches
          </button>
        </div>
      </section>
    );
  }

  const isLostOwner = activeMatch.lostOwnerId === user.uid;
  const isFoundOwner = activeMatch.foundOwnerId === user.uid;
  const isDualOwner = isLostOwner && isFoundOwner;
  const counterpartyId = isLostOwner ? activeMatch.foundOwnerId : activeMatch.lostOwnerId;
  const myConsent =
    (isLostOwner ? activeMatch.lostOwnerConsent : true) &&
    (isFoundOwner ? activeMatch.foundOwnerConsent : true);
  const mutualConsent = activeMatch.lostOwnerConsent && activeMatch.foundOwnerConsent;
  const isTerminal = activeMatch.stage === 'recovered' || activeMatch.stage === 'dismissed';

  const ownedReportIds = Array.from(
    new Set([
      ...(isLostOwner ? [activeMatch.lostReportId] : []),
      ...(isFoundOwner ? [activeMatch.foundReportId] : []),
    ]),
  );

  const consentActionLabel =
    isDualOwner && activeMatch.lostOwnerConsent && !activeMatch.foundOwnerConsent
      ? 'Confirm Finder Consent to Unlock Mutual Handoff'
      : isDualOwner && !activeMatch.lostOwnerConsent
        ? 'Confirm Lost Owner Consent (Step 1 of 2)'
        : undefined;

  const dualRoleNotice =
    isDualOwner && activeMatch.lostOwnerConsent && !activeMatch.foundOwnerConsent
      ? 'You own both linked reports in this case. Lost Owner consent is saved — confirm Finder consent below to complete mutual approval and unlock handoff.'
      : isDualOwner && !activeMatch.lostOwnerConsent
        ? 'You own both linked reports in this case. Firestore security rules require two separate consent confirmations: confirm Lost Owner consent first, then Finder consent.'
        : undefined;

  const getMyLinkedReport = () =>
    userReports.find(
      (r) => r.id === activeMatch.lostReportId || r.id === activeMatch.foundReportId,
    ) ?? (isLostOwner ? lostReport : foundReport);

  const handleRunVisualComparison = async () => {
    if (!lostReport?.imagePreviewUrl || !foundReport?.imagePreviewUrl) {
      setFeedback({
        type: 'error',
        text: 'Both the Lost report and Found report need uploaded photographs to run side-by-side Gemini visual comparison.',
      });
      return;
    }
    setBusyAction('visual');
    setFeedback(null);
    try {
      const comparison = await compareItemPhotos({
        lostImageDataUrl: lostReport.imagePreviewUrl,
        foundImageDataUrl: foundReport.imagePreviewUrl,
        lostTitle: lostReport.title,
        foundTitle: foundReport.title,
        category: lostReport.category,
      });

      const summary = `Gemini visual comparison completed (${comparison.visualConsistencies.length} consistencies, ${comparison.visualDiscrepancies.length} discrepancies). Visual similarity alone never confirms ownership.`;
      await Promise.all([
        attachVisualComparisonToMatch(activeMatch.id, comparison, summary),
        logAgentEvent({
          matchId: activeMatch.id,
          actorId: user.uid,
          toolName: 'compare_item_photos',
          actionSummary: summary,
          stageAfter: activeMatch.stage,
        }),
      ]);

      setFeedback({ type: 'success', text: comparison.summary });
      await refreshEvents(activeMatch.id);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: formatAppError(err, 'Gemini visual comparison failed.'),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateVerificationChallenge = async () => {
    setBusyAction('generate');
    setFeedback(null);
    try {
      const myReportId = isLostOwner ? activeMatch.lostReportId : activeMatch.foundReportId;
      const myReport =
        userReports.find((r) => r.id === myReportId) ?? (isLostOwner ? lostReport : foundReport);
      const priv = await fetchOwnerPrivateVerificationDetails(myReportId);
      if (!priv || priv.privateMarks.length === 0) {
        setFeedback({
          type: 'error',
          text: 'No private verification marks were recorded on your linked report. Add private identifying clues when filing a report to generate blind challenges.',
        });
        return;
      }

      const sealed = await sealPrivateVerification({
        reportId: myReportId,
        itemTitle:
          myReport?.title || (isLostOwner ? activeMatch.lostTitle : activeMatch.foundTitle),
        category: myReport?.category || 'other',
        publicDescription: myReport?.description || activeMatch.lostTitle,
        privateMarks: priv.privateMarks,
        privateNotes: priv.privateNotes,
      });

      const summary =
        'Private ownership verification questions generated and answers sealed server-side (AES-256-GCM).';
      await attachVerificationChallengeToMatch(
        activeMatch.id,
        sealed.questions,
        sealed.sealedAnswerEnvelope,
        summary,
        myReportId,
      );

      const followUps: Promise<unknown>[] = [
        logAgentEvent({
          matchId: activeMatch.id,
          actorId: user.uid,
          toolName: 'request_private_verification',
          actionSummary: summary,
          stageAfter: 'verification_requested',
        }),
      ];

      if (counterpartyId !== user.uid) {
        followUps.push(
          dispatchNotification({
            recipientId: counterpartyId,
            senderId: user.uid,
            matchId: activeMatch.id,
            reportId: isLostOwner ? activeMatch.foundReportId : activeMatch.lostReportId,
            type: 'verification_requested',
            title: 'Private verification questions ready',
            message: `Verification questions have been issued for "${activeMatch.lostTitle}". Answers remain encrypted server-side.`,
          }),
        );
      }

      await Promise.all(followUps);
      setFeedback({ type: 'success', text: summary });
      await refreshEvents(activeMatch.id);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: formatAppError(err, 'Failed to generate verification questions.'),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleEvaluateAnswers = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeMatch.sealedAnswerEnvelope) {
      setFeedback({ type: 'error', text: 'Sealed verification envelope is not attached yet.' });
      return;
    }

    const submitted = activeMatch.verificationQuestions.map((q) => ({
      questionId: q.id,
      answer: (answers[q.id] ?? '').trim(),
    }));
    if (submitted.some((a) => !a.answer)) {
      setFeedback({ type: 'error', text: 'Please answer every verification question.' });
      return;
    }

    setBusyAction('verify');
    setFeedback(null);
    try {
      const sourceReportId = activeMatch.verificationSourceReportId || activeMatch.lostReportId;
      const result = await evaluateVerificationAnswers({
        matchId: activeMatch.id,
        reportId: sourceReportId,
        sealedAnswerEnvelope: activeMatch.sealedAnswerEnvelope,
        answers: submitted,
      });

      setPerQuestionResults(result.perQuestionResults);

      let agentSummary = result.passed
        ? 'Server verified private ownership answers. Mutual consent is now unlocked before contact exchange.'
        : 'Private verification attempt did not align with sealed owner-only details.';
      const myReport = getMyLinkedReport();
      let agentSteps: { toolName: string; actionSummary: string; stageAfter: RecoveryStage }[] = [];
      let agentCommentaryUnavailable = false;

      if (myReport) {
        try {
          const agentRes = await runRecoveryAgent({
            trigger: 'verification_completed',
            sourceReport: myReport,
            counterpartReports: [],
            existingMatchStage: activeMatch.stage,
            verificationPassed: result.passed,
            lostOwnerConsent: activeMatch.lostOwnerConsent,
            foundOwnerConsent: activeMatch.foundOwnerConsent,
          });
          agentSummary = agentRes.agentSummary;
          agentSteps = agentRes.executedTools.slice(0, 3).map((s) => ({
            toolName: s.toolName,
            actionSummary: s.actionSummary,
            stageAfter: s.stageAfter,
          }));
        } catch {
          agentCommentaryUnavailable = true;
        }
      }

      await recordMatchVerificationOutcome({
        matchId: activeMatch.id,
        nextAttempts: activeMatch.verificationAttempts + 1,
        passed: result.passed,
        verificationSummary: result.feedback,
        verificationSignature: result.verificationSignature,
        agentSummary,
      });

      const eventsToLog =
        agentSteps.length > 0
          ? agentSteps.map((step) => ({
              matchId: activeMatch.id,
              actorId: user.uid,
              toolName: step.toolName,
              actionSummary: step.actionSummary,
              stageAfter: step.stageAfter,
            }))
          : [
              {
                matchId: activeMatch.id,
                actorId: user.uid,
                toolName: 'update_recovery_stage',
                actionSummary: result.feedback,
                stageAfter: (result.passed ? 'awaiting_consent' : 'verification_failed') as RecoveryStage,
              },
            ];

      const followUps: Promise<unknown>[] = [logAgentEventsBatch(eventsToLog)];

      if (result.passed) {
        for (const reportId of ownedReportIds) {
          followUps.push(updateOwnerReportStatus(reportId, 'verifying').catch(() => undefined));
        }
      }

      if (counterpartyId !== user.uid && result.passed) {
        followUps.push(
          dispatchNotification({
            recipientId: counterpartyId,
            senderId: user.uid,
            matchId: activeMatch.id,
            type: 'verification_passed',
            title: 'Private ownership verification passed',
            message: `Verification aligned for "${activeMatch.lostTitle}". Confirm mutual consent in Recovery Center to share handoff contact details.`,
          }),
        );
      }

      await Promise.all(followUps);
      if (result.passed) {
        onReportsChanged?.();
      }
      setFeedback({
        type: result.passed ? 'success' : 'error',
        text: agentCommentaryUnavailable
          ? `${result.feedback} (Live AI agent commentary was temporarily unavailable.)`
          : result.feedback,
      });
      await refreshEvents(activeMatch.id);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: formatAppError(err, 'Verification check failed.'),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleGrantConsent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (contactInput.trim().length < 3) {
      setFeedback({
        type: 'error',
        text: 'Enter the contact method you approve sharing once mutual consent is complete.',
      });
      return;
    }

    setBusyAction('consent');
    setFeedback(null);
    try {
      const consentPlan = resolveConsentTransition(activeMatch, user.uid);
      const nextStage = await recordParticipantConsent({
        match: activeMatch,
        actorUid: user.uid,
        contactDetails: contactInput.trim(),
        handoffNote: handoffNote.trim(),
      });

      const nextLostConsent = consentPlan.nextLostConsent;
      const nextFoundConsent = consentPlan.nextFoundConsent;
      const myReport = getMyLinkedReport();

      let eventsToLog: {
        matchId: string;
        actorId: string;
        toolName: string;
        actionSummary: string;
        stageAfter: RecoveryStage;
      }[] = [];

      let agentCommentaryUnavailable = false;
      if (myReport) {
        try {
          const agentRes = await runRecoveryAgent({
            trigger: 'consent_updated',
            sourceReport: myReport,
            counterpartReports: [],
            existingMatchStage: nextStage,
            verificationPassed: true,
            lostOwnerConsent: nextLostConsent,
            foundOwnerConsent: nextFoundConsent,
          });
          eventsToLog = agentRes.executedTools.slice(0, 3).map((step) => ({
            matchId: activeMatch.id,
            actorId: user.uid,
            toolName: step.toolName,
            actionSummary: step.actionSummary,
            stageAfter: step.stageAfter,
          }));
        } catch {
          agentCommentaryUnavailable = true;
        }
      }

      if (eventsToLog.length === 0) {
        eventsToLog = [
          {
            matchId: activeMatch.id,
            actorId: user.uid,
            toolName: 'update_recovery_stage',
            actionSummary:
              nextStage === 'handoff_ready'
                ? 'Mutual consent satisfied by both parties; contact handoff unlocked.'
                : 'Participant consent recorded; waiting for counterparty consent.',
            stageAfter: nextStage,
          },
        ];
      }

      const followUps: Promise<unknown>[] = [logAgentEventsBatch(eventsToLog)];

      if (counterpartyId !== user.uid) {
        followUps.push(
          dispatchNotification({
            recipientId: counterpartyId,
            senderId: user.uid,
            matchId: activeMatch.id,
            type: nextStage === 'handoff_ready' ? 'handoff_ready' : 'consent_requested',
            title:
              nextStage === 'handoff_ready'
                ? 'Mutual consent confirmed — Contact handoff ready'
                : 'Counterparty consented to contact exchange',
            message:
              nextStage === 'handoff_ready'
                ? `Both parties consented for "${activeMatch.lostTitle}". Open Recovery Center to view handoff details.`
                : `The other party granted consent for "${activeMatch.lostTitle}". Review and confirm your consent to unlock handoff details.`,
          }),
        );
      }

      if (nextStage === 'handoff_ready') {
        for (const reportId of ownedReportIds) {
          followUps.push(updateOwnerReportStatus(reportId, 'consented').catch(() => undefined));
        }
      }

      await Promise.all(followUps);
      if (nextStage === 'handoff_ready') {
        onReportsChanged?.();
      }

      if (nextStage === 'handoff_ready') {
        const contacts = await fetchMutualHandoffContacts(activeMatch.id);
        setHandoffContacts(contacts);
      }

      const consentMsg =
        nextStage === 'handoff_ready'
          ? 'Mutual consent confirmed! Safe handoff contact details are now unlocked below.'
          : 'Your consent is recorded. Contact details remain hidden until the other party also consents.';
      setFeedback({
        type: 'success',
        text: agentCommentaryUnavailable
          ? `${consentMsg} (Live AI agent commentary was temporarily unavailable.)`
          : consentMsg,
      });
      await refreshEvents(activeMatch.id);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: formatAppError(err, 'Unable to save consent.'),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunAgentReview = async () => {
    const myReport = getMyLinkedReport();
    if (!myReport) {
      setFeedback({
        type: 'error',
        text: 'Your linked report could not be loaded for agent review.',
      });
      return;
    }

    setBusyAction('agent');
    setFeedback(null);
    try {
      const agentRes = await runRecoveryAgent({
        trigger:
          activeMatch.verificationStatus === 'passed'
            ? 'consent_updated'
            : 'verification_completed',
        sourceReport: myReport,
        counterpartReports: [],
        existingMatchStage: activeMatch.stage,
        verificationPassed: activeMatch.verificationStatus === 'passed',
        lostOwnerConsent: activeMatch.lostOwnerConsent,
        foundOwnerConsent: activeMatch.foundOwnerConsent,
      });

      await logAgentEventsBatch(
        agentRes.executedTools.slice(0, 3).map((step) => ({
          matchId: activeMatch.id,
          actorId: user.uid,
          toolName: step.toolName,
          actionSummary: step.actionSummary,
          stageAfter: step.stageAfter,
        })),
      );

      setFeedback({ type: 'success', text: agentRes.agentSummary });
      await refreshEvents(activeMatch.id);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: formatAppError(err, 'Recovery agent review failed.'),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleMarkRecovered = async () => {
    setBusyAction('recover');
    setFeedback(null);
    try {
      const recoveryTasks: Promise<unknown>[] = [
        markMatchRecovered(activeMatch.id),
        ...ownedReportIds.map((reportId) => updateOwnerReportStatus(reportId, 'recovered')),
        logAgentEvent({
          matchId: activeMatch.id,
          actorId: user.uid,
          toolName: 'confirm_item_recovered',
          actionSummary: 'Item handoff confirmed and recovery case closed as recovered.',
          stageAfter: 'recovered',
        }),
      ];

      if (counterpartyId !== user.uid) {
        recoveryTasks.push(
          dispatchNotification({
            recipientId: counterpartyId,
            senderId: user.uid,
            matchId: activeMatch.id,
            type: 'handoff_ready',
            title: 'Item marked successfully recovered',
            message: `"${activeMatch.lostTitle}" has been marked recovered and this recovery case is now closed.`,
          }),
        );
      }

      await Promise.all(recoveryTasks);
      onReportsChanged?.();
      await refreshEvents(activeMatch.id);
      setFeedback({ type: 'success', text: 'Case marked as recovered and closed.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: formatAppError(err, 'Unable to mark recovered.'),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDismiss = async () => {
    setBusyAction('dismiss');
    setFeedback(null);
    try {
      await dismissCandidateMatch(activeMatch.id);
      setFeedback({ type: 'success', text: 'Candidate match dismissed.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: formatAppError(err, 'Unable to dismiss match.'),
      });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <section
      aria-labelledby="recovery-center-heading"
      className="max-w-7xl mx-auto px-4 sm:px-6 py-10 space-y-8"
    >
      <div className="space-y-1.5">
        <h1 id="recovery-center-heading" className="font-display text-3xl font-bold text-white">
          Recovery Center
        </h1>
        <p className="text-sm text-slate-400">
          Complete blind private ownership verification and mutual consent before exchanging contact
          details or closing a handoff.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left Rail: Match Selector */}
        <aside aria-label="Your recovery cases" className="lg:col-span-4 space-y-2">
          {matches.map((m) => {
            const active = m.id === activeMatch.id;
            return (
              <button
                key={m.id}
                type="button"
                aria-current={active ? 'true' : undefined}
                onClick={() => {
                  onSelectMatch(m.id);
                  setFeedback(null);
                  setAnswers({});
                  setPerQuestionResults([]);
                }}
                className={`w-full text-left p-4 rounded-xl border transition-colors space-y-1.5 min-h-[44px] ${
                  active
                    ? 'bg-[#131C31] border-cyan-400/50'
                    : 'bg-[#0F172A] border-slate-800 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs font-mono">
                  <span className="text-cyan-300 tabular-nums shrink-0">{m.score}/100</span>
                  <span className="text-slate-400 truncate">{STAGE_LABEL[m.stage]}</span>
                </div>
                <p className="text-sm font-semibold text-white truncate">{m.lostTitle}</p>
                <p className="text-xs text-slate-400 truncate">Matched with: {m.foundTitle}</p>
              </button>
            );
          })}
        </aside>

        {/* Main Case Workspace */}
        <div aria-busy={busyAction !== null} className="lg:col-span-8 space-y-6 min-w-0">
          <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 sm:p-8 space-y-6">
            <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-slate-800">
              <div className="space-y-1 min-w-0">
                <p className="text-xs font-mono text-violet-300">
                  Stage: {STAGE_LABEL[activeMatch.stage]} · Your role:{' '}
                  {isLostOwner ? 'Lost Item Owner' : isFoundOwner ? 'Finder' : 'Participant'}
                </p>
                <h2 className="font-display text-xl font-semibold text-white break-words">
                  {activeMatch.lostTitle}
                </h2>
                <p className="text-xs text-slate-400 break-words">
                  Counterpart found report: {activeMatch.foundTitle}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {!isTerminal && (
                  <>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      aria-busy={busyAction === 'agent'}
                      onClick={handleRunAgentReview}
                      className="px-3.5 py-2 text-xs font-medium text-violet-200 bg-[#131C31] border border-violet-500/40 rounded-lg hover:border-violet-400 transition-colors inline-flex items-center gap-1.5 min-h-[44px]"
                    >
                      {busyAction === 'agent' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span>Agent status check</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      aria-busy={busyAction === 'dismiss'}
                      onClick={handleDismiss}
                      className="px-3.5 py-2 text-xs font-medium text-slate-300 hover:text-rose-300 transition-colors min-h-[44px]"
                    >
                      Dismiss match
                    </button>
                  </>
                )}
              </div>
            </div>

            {feedback && (
              <FeedbackBanner
                variant={feedback.type}
                message={feedback.text}
                onDismiss={() => setFeedback(null)}
              />
            )}

            <ScoreBreakdownPanel evaluation={activeMatch} compact />

            <VisualInspectionPanel
              lostReport={lostReport}
              foundReport={foundReport}
              visualComparison={activeMatch.visualComparison}
              isTerminal={isTerminal}
              busy={busyAction === 'visual'}
              disabled={busyAction !== null}
              onComparePhotos={handleRunVisualComparison}
            />

            {/* Step 1: Private Ownership Verification */}
            <section
              aria-labelledby="verification-step-heading"
              className="pt-6 border-t border-slate-800 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-2">
                  <Lock className="w-4 h-4 text-violet-400" aria-hidden="true" />
                  <h3 id="verification-step-heading" className="text-base font-semibold text-white">
                    01. Private Ownership Verification
                  </h3>
                </div>
                <span className="text-xs font-mono text-slate-400 tabular-nums">
                  Status: {activeMatch.verificationStatus} · Attempts:{' '}
                  {activeMatch.verificationAttempts}/5
                </span>
              </div>

              {activeMatch.verificationStatus === 'passed' ? (
                <div
                  role="status"
                  aria-live="polite"
                  className="p-4 rounded-lg bg-emerald-500/10 border border-emerald-500/30 space-y-1"
                >
                  <p className="text-xs font-semibold text-emerald-300 inline-flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                    <span>Ownership verification passed (server-signed)</span>
                  </p>
                  <p className="text-xs text-slate-300">{activeMatch.verificationSummary}</p>
                </div>
              ) : activeMatch.verificationQuestions.length === 0 ? (
                <div className="space-y-3">
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Private verification questions have not been issued for this match yet. Either
                    participant who sealed private identifying clues on their report can generate
                    blind questions (answers stay encrypted on the server).
                  </p>
                  {(isLostOwner || isFoundOwner) && !isTerminal && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      aria-busy={busyAction === 'generate'}
                      onClick={handleGenerateVerificationChallenge}
                      className="px-4 py-2.5 text-xs font-semibold text-slate-950 bg-cyan-400 rounded-lg hover:bg-cyan-300 transition-colors min-h-[44px]"
                    >
                      {busyAction === 'generate'
                        ? 'Generating & sealing questions...'
                        : 'Generate & Seal Verification Questions'}
                    </button>
                  )}
                </div>
              ) : (
                <form onSubmit={handleEvaluateAnswers} className="space-y-4">
                  <p className="text-xs text-slate-400">
                    {activeMatch.verificationSourceReportId === activeMatch.lostReportId
                      ? 'Challenge sealed from the Lost Owner’s private clues. '
                      : activeMatch.verificationSourceReportId === activeMatch.foundReportId
                        ? 'Challenge sealed from the Finder’s private clues. '
                        : ''}
                    Answer each question based on direct knowledge of the physical item. Expected
                    answers are decrypted only inside server memory and never exposed to the browser.
                  </p>
                  <div className="space-y-3">
                    {activeMatch.verificationQuestions.map((q, idx) => {
                      const qOutcome = perQuestionResults.find((r) => r.questionId === q.id);
                      return (
                        <div key={q.id} className="space-y-1.5">
                          <label className="block space-y-1.5">
                            <span className="text-xs font-medium text-slate-200">
                              {idx + 1}. {q.prompt}
                            </span>
                            <input
                              type="text"
                              required
                              aria-required="true"
                              disabled={isTerminal || activeMatch.verificationAttempts >= 5}
                              value={answers[q.id] ?? ''}
                              onChange={(e) =>
                                setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                              }
                              placeholder="Enter specific identifying detail..."
                              className="w-full px-3.5 py-2.5 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400 min-h-[44px]"
                            />
                          </label>
                          {qOutcome && (
                            <p
                              role="status"
                              aria-live="polite"
                              className={`text-xs inline-flex items-center gap-1.5 ${
                                qOutcome.matched ? 'text-emerald-300' : 'text-rose-300'
                              }`}
                            >
                              {qOutcome.matched ? (
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              ) : (
                                <XCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              )}
                              <span>{qOutcome.reason}</span>
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <button
                    type="submit"
                    disabled={
                      busyAction !== null || isTerminal || activeMatch.verificationAttempts >= 5
                    }
                    aria-busy={busyAction === 'verify'}
                    className="px-5 py-2.5 text-xs font-semibold text-slate-950 bg-cyan-400 rounded-lg hover:bg-cyan-300 transition-colors min-h-[44px] disabled:opacity-50"
                  >
                    {busyAction === 'verify'
                      ? 'Evaluating server-side...'
                      : 'Submit Verification Answers'}
                  </button>
                </form>
              )}
            </section>

            <HandoffConsentSection
              activeMatch={activeMatch}
              currentUid={user.uid}
              myConsent={myConsent}
              mutualConsent={mutualConsent}
              isTerminal={isTerminal}
              handoffContacts={handoffContacts}
              contactInput={contactInput}
              handoffNote={handoffNote}
              busyAction={busyAction}
              consentActionLabel={consentActionLabel}
              dualRoleNotice={dualRoleNotice}
              onContactInputChange={setContactInput}
              onHandoffNoteChange={setHandoffNote}
              onGrantConsent={handleGrantConsent}
              onMarkRecovered={handleMarkRecovered}
            />
          </div>

          {/* Autonomous Recovery Agent Activity History */}
          <section
            aria-labelledby="agent-history-heading"
            className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 space-y-4"
          >
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-violet-400" aria-hidden="true" />
              <h3 id="agent-history-heading" className="text-sm font-semibold text-white">
                Autonomous Recovery Agent Activity History
              </h3>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">{activeMatch.agentSummary}</p>
            {agentEvents.length === 0 ? (
              <p className="text-xs text-slate-400">No agent tool events recorded yet.</p>
            ) : (
              <ul className="divide-y divide-slate-800/80">
                {agentEvents.map((evt, idx) => (
                  <li
                    key={evt.id ?? idx}
                    className="py-3 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 text-xs"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <span className="font-mono text-cyan-300">{evt.toolName}</span>
                      <p className="text-slate-300 break-words">{evt.actionSummary}</p>
                    </div>
                    <span className="font-mono text-slate-400 shrink-0">
                      stage: {evt.stageAfter}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </section>
  );
}
