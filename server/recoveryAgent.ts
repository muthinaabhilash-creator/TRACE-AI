import { ThinkingLevel, Type } from '@google/genai';
import type { FunctionDeclaration } from '@google/genai';
import type {
  ItemReport,
  MatchEvaluationResult,
  NotificationType,
  RecoveryStage,
} from '../src/shared/types.ts';
import { rankCandidateMatches } from '../src/shared/matchingEngine.ts';
import { sanitizeText } from '../src/shared/validation.ts';
import { callGeminiWithRetry, GEMINI_MODEL, getGeminiClient } from './geminiClient.ts';

export interface AgentRunInput {
  trigger: 'report_created' | 'match_evaluated' | 'verification_completed' | 'consent_updated';
  sourceReport: ItemReport;
  counterpartReports: ItemReport[];
  existingMatchStage?: RecoveryStage;
  verificationPassed?: boolean;
  lostOwnerConsent?: boolean;
  foundOwnerConsent?: boolean;
}

export interface AgentExecutedTool {
  toolName: string;
  actionSummary: string;
  stageAfter: RecoveryStage;
  output: Record<string, unknown>;
}

export interface AgentNotificationDraft {
  recipientId: string;
  type: NotificationType;
  title: string;
  message: string;
  reportId: string;
}

export interface AgentRunResult {
  trigger: AgentRunInput['trigger'];
  recommendedStage: RecoveryStage;
  agentSummary: string;
  executedTools: AgentExecutedTool[];
  rankedCandidates: {
    counterpartReportId: string;
    counterpartOwnerId: string;
    counterpartTitle: string;
    evaluation: MatchEvaluationResult;
  }[];
  notificationsToDispatch: AgentNotificationDraft[];
}

const APPROVED_AGENT_TOOLS: FunctionDeclaration[] = [
  {
    name: 'analyze_fingerprint_gaps',
    description:
      'Audit the structured item fingerprint for missing details or uncertainties that affect matching reliability.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        focus: {
          type: Type.STRING,
          description: 'What visual or metadata area to audit.',
        },
      },
      required: ['focus'],
    },
  },
  {
    name: 'search_and_rank_candidates',
    description:
      'Run the deterministic hybrid matching engine against open counterpart reports and rank candidates with contradiction penalties.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        maxResults: {
          type: Type.INTEGER,
          description: 'Maximum number of ranked candidates to return (1-10).',
        },
      },
      required: ['maxResults'],
    },
  },
  {
    name: 'request_private_verification',
    description:
      'Advance a non-contradicted strong or moderate candidate match to verification_requested and draft a verification notice.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        candidateReportId: {
          type: Type.STRING,
          description: 'ID of the top non-contradicted counterpart report.',
        },
        rationale: {
          type: Type.STRING,
          description: 'Brief explanation for requesting private ownership verification.',
        },
      },
      required: ['candidateReportId', 'rationale'],
    },
  },
  {
    name: 'update_recovery_stage',
    description:
      'Compute and record the next valid recovery stage after verification or consent updates, strictly enforcing mutual consent before handoff.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        targetStage: {
          type: Type.STRING,
          description:
            'Proposed stage: candidate, verification_requested, awaiting_consent, handoff_ready, or verification_failed.',
        },
        summary: {
          type: Type.STRING,
          description: 'Concise status update for both parties (no private PII).',
        },
      },
      required: ['targetStage', 'summary'],
    },
  },
];

/**
 * Approved deterministic backend tool executor.
 * Enforces all safety invariants regardless of what arguments the LLM proposes.
 */
export function executeApprovedAgentTool(
  toolName: string,
  args: Record<string, unknown>,
  ctx: {
    input: AgentRunInput;
    ranked: { report: ItemReport; evaluation: MatchEvaluationResult }[];
    currentStage: RecoveryStage;
    notifications: AgentNotificationDraft[];
  },
): {
  actionSummary: string;
  stageAfter: RecoveryStage;
  output: Record<string, unknown>;
} {
  switch (toolName) {
    case 'analyze_fingerprint_gaps': {
      const fp = ctx.input.sourceReport.fingerprint;
      const gaps: string[] = [...fp.uncertainties];
      if (!ctx.input.sourceReport.hasPrivateVerification) {
        gaps.push('No owner-only private verification marks sealed yet.');
      }
      if (ctx.input.sourceReport.publicIdentifyingMarks.length === 0) {
        gaps.push('No public distinguishing marks recorded.');
      }
      return {
        actionSummary: `Audited fingerprint (${fp.analysisConfidence} confidence); identified ${gaps.length} uncertainty/gap factor(s).`,
        stageAfter: ctx.currentStage,
        output: {
          confidence: fp.analysisConfidence,
          userConfirmed: fp.userConfirmed,
          hasPrivateVerification: ctx.input.sourceReport.hasPrivateVerification,
          gapCount: gaps.length,
          gaps: gaps.slice(0, 5),
        },
      };
    }

    case 'search_and_rank_candidates': {
      const limit = Math.max(1, Math.min(10, Number(args.maxResults) || 5));
      const ranked = rankCandidateMatches(ctx.input.sourceReport, ctx.input.counterpartReports).slice(0, limit);
      ctx.ranked.splice(0, ctx.ranked.length, ...ranked);
      const top = ranked[0];
      const summary = top
        ? `Evaluated ${ctx.input.counterpartReports.length} counterpart report(s). Top candidate "${top.report.title}" scored ${top.evaluation.score}/100 (${top.evaluation.band}).`
        : `Evaluated ${ctx.input.counterpartReports.length} counterpart report(s); no opposite-type candidates found.`;

      return {
        actionSummary: summary,
        stageAfter: ctx.currentStage,
        output: {
          evaluatedCount: ctx.input.counterpartReports.length,
          topCandidateId: top?.report.id ?? null,
          topCandidateTitle: top?.report.title ?? null,
          topScore: top?.evaluation.score ?? 0,
          topBand: top?.evaluation.band ?? 'uncertain',
          contradictionCount: top?.evaluation.contradictions.length ?? 0,
          topReasons: top?.evaluation.matchingSignals?.slice(0, 4) ?? [],
          topContradictions: top?.evaluation.contradictions?.slice(0, 3) ?? [],
          topUncertainties: top?.evaluation.uncertainties?.slice(0, 3) ?? [],
        },
      };
    }

    case 'request_private_verification': {
      const requestedId = typeof args.candidateReportId === 'string' ? args.candidateReportId : '';
      const candidate =
        ctx.ranked.find((r) => r.report.id === requestedId) ?? ctx.ranked[0];

      if (!candidate) {
        return {
          actionSummary: 'Skipped verification request because no candidate report was available.',
          stageAfter: ctx.currentStage,
          output: { accepted: false, reason: 'no_candidate' },
        };
      }

      // Hard safety guardrail: NEVER auto-request verification on a contradicted match
      if (candidate.evaluation.band === 'contradicted') {
        return {
          actionSummary: `Blocked verification request for "${candidate.report.title}" because contradictory unique details were detected.`,
          stageAfter: 'candidate',
          output: {
            accepted: false,
            reason: 'contradicted_match',
            contradictions: candidate.evaluation.contradictions,
          },
        };
      }

      const nextStage: RecoveryStage =
        candidate.evaluation.score >= 46 ? 'verification_requested' : 'candidate';

      if (nextStage === 'verification_requested') {
        ctx.notifications.push({
          recipientId: candidate.report.ownerId,
          type: 'verification_requested',
          title: 'Candidate match ready for private verification',
          message: `TRACE AI found a candidate alignment (${candidate.evaluation.score}/100) for "${candidate.report.title}". Ownership is not confirmed yet — please complete private verification in the Recovery Center.`,
          reportId: candidate.report.id,
        });
      }

      return {
        actionSummary:
          nextStage === 'verification_requested'
            ? `Queued private ownership verification for candidate "${candidate.report.title}" (alignment ${candidate.evaluation.score}/100; answers remain server-sealed).`
            : `Candidate "${candidate.report.title}" scored ${candidate.evaluation.score}/100 (uncertain); kept in manual review stage.`,
        stageAfter: nextStage,
        output: {
          accepted: nextStage === 'verification_requested',
          candidateReportId: candidate.report.id,
          score: candidate.evaluation.score,
          band: candidate.evaluation.band,
        },
      };
    }

    case 'update_recovery_stage': {
      const proposed = typeof args.targetStage === 'string' ? args.targetStage : ctx.currentStage;
      let enforcedStage: RecoveryStage = ctx.currentStage;

      // Enforce state-machine invariants strictly server-side
      if (ctx.input.trigger === 'verification_completed') {
        enforcedStage = ctx.input.verificationPassed ? 'awaiting_consent' : 'verification_failed';
      } else if (ctx.input.trigger === 'consent_updated') {
        if (ctx.input.verificationPassed && ctx.input.lostOwnerConsent && ctx.input.foundOwnerConsent) {
          enforcedStage = 'handoff_ready';
        } else if (ctx.input.verificationPassed) {
          enforcedStage = 'awaiting_consent';
        }
      } else if (proposed === 'verification_requested' && ctx.ranked[0] && ctx.ranked[0].evaluation.band !== 'contradicted') {
        enforcedStage = 'verification_requested';
      } else if (proposed === 'candidate') {
        enforcedStage = 'candidate';
      }

      const cleanNote =
        typeof args.summary === 'string' && args.summary.trim()
          ? sanitizeText(args.summary, 300)
          : `Recovery workflow updated to "${enforcedStage}".`;

      if (enforcedStage === 'handoff_ready' && ctx.input.counterpartReports[0]) {
        ctx.notifications.push({
          recipientId: ctx.input.counterpartReports[0].ownerId,
          type: 'handoff_ready',
          title: 'Mutual consent confirmed — Handoff ready',
          message: `Both parties approved contact exchange for "${ctx.input.sourceReport.title}". Open the Recovery Center to coordinate a safe public handoff.`,
          reportId: ctx.input.sourceReport.id,
        });
      }

      return {
        actionSummary: cleanNote,
        stageAfter: enforcedStage,
        output: {
          proposedStage: proposed,
          enforcedStage,
          mutualConsentSatisfied: Boolean(ctx.input.lostOwnerConsent && ctx.input.foundOwnerConsent),
        },
      };
    }

    default:
      return {
        actionSummary: `Rejected unapproved tool request: ${toolName}`,
        stageAfter: ctx.currentStage,
        output: { error: 'unapproved_tool' },
      };
  }
}

/**
 * Controlled Autonomous Recovery Agent orchestrated with Gemini Function Calling.
 * Every action passes through the approved backend tool dispatcher and enforces
 * non-bypassable verification and mutual-consent invariants.
 */
export async function runAutonomousRecoveryAgent(input: AgentRunInput): Promise<AgentRunResult> {
  const ai = getGeminiClient();
  const executedTools: AgentExecutedTool[] = [];
  const ranked: { report: ItemReport; evaluation: MatchEvaluationResult }[] = [];
  const notifications: AgentNotificationDraft[] = [];
  let currentStage: RecoveryStage = input.existingMatchStage ?? 'candidate';

  const contextBrief = JSON.stringify({
    trigger: input.trigger,
    sourceReport: {
      id: input.sourceReport.id,
      type: input.sourceReport.reportType,
      title: input.sourceReport.title,
      category: input.sourceReport.category,
      locationZone: input.sourceReport.locationZone,
      eventDate: input.sourceReport.eventDate,
      hasPrivateVerification: input.sourceReport.hasPrivateVerification,
      fingerprintConfidence: input.sourceReport.fingerprint.analysisConfidence,
      uncertainties: input.sourceReport.fingerprint.uncertainties,
    },
    counterpartCount: input.counterpartReports.length,
    existingMatchStage: currentStage,
    verificationPassed: Boolean(input.verificationPassed),
    lostOwnerConsent: Boolean(input.lostOwnerConsent),
    foundOwnerConsent: Boolean(input.foundOwnerConsent),
  });

  const systemInstruction = [
    'You are the TRACE AI Autonomous Recovery Agent.',
    'You coordinate lost-and-found recovery strictly through the provided approved tools.',
    'Rules:',
    '1. On report_created or match_evaluated: call analyze_fingerprint_gaps and search_and_rank_candidates together in parallel on turn 1.',
    '2. Only call request_private_verification if the top candidate is NOT contradicted and has score >= 46.',
    '3. On verification_completed or consent_updated: call update_recovery_stage.',
    '4. Never claim ownership is confirmed from image similarity alone; never bypass private verification or mutual consent.',
    '5. After calling the necessary tools, provide a brief 2-sentence plain-English summary for the recovery audit log.',
  ].join('\n');

  const contents: Array<Record<string, unknown>> = [
    {
      role: 'user',
      parts: [{ text: `Execute the controlled recovery workflow for this event:\n${contextBrief}` }],
    },
  ];

  let finalAgentSummary = '';

  // Bounded 3-iteration tool execution loop
  for (let turn = 0; turn < 3; turn += 1) {
    const response = await callGeminiWithRetry(() =>
      ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: contents as never,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          systemInstruction,
          tools: [{ functionDeclarations: APPROVED_AGENT_TOOLS }],
        },
      }),
    );

    const modelContent = response.candidates?.[0]?.content;
    const functionCalls = response.functionCalls;

    if (!functionCalls || functionCalls.length === 0) {
      finalAgentSummary = sanitizeText(
        response.text?.trim() ||
          `Completed ${executedTools.length} recovery workflow step(s); current stage is ${currentStage}.`,
        950,
      );
      break;
    }

    if (modelContent) {
      contents.push(modelContent as unknown as Record<string, unknown>);
    }

    const functionResponseParts: Array<Record<string, unknown>> = [];

    for (const call of functionCalls) {
      const name = call.name ?? 'unknown';
      const args = (call.args ?? {}) as Record<string, unknown>;
      const step = executeApprovedAgentTool(name, args, {
        input,
        ranked,
        currentStage,
        notifications,
      });
      currentStage = step.stageAfter;
      executedTools.push({
        toolName: name,
        actionSummary: step.actionSummary,
        stageAfter: step.stageAfter,
        output: step.output,
      });
      functionResponseParts.push({
        functionResponse: {
          id: call.id,
          name,
          response: step.output,
        },
      });
    }

    contents.push({
      role: 'user',
      parts: functionResponseParts,
    });
  }

  // Ensure deterministic ranking always exists on report_created / match_evaluated even if model omitted a tool
  if (
    (input.trigger === 'report_created' || input.trigger === 'match_evaluated') &&
    ranked.length === 0 &&
    input.counterpartReports.length > 0
  ) {
    const fallbackStep = executeApprovedAgentTool(
      'search_and_rank_candidates',
      { maxResults: 5 },
      { input, ranked, currentStage, notifications },
    );
    currentStage = fallbackStep.stageAfter;
    executedTools.push({
      toolName: 'search_and_rank_candidates',
      actionSummary: fallbackStep.actionSummary,
      stageAfter: fallbackStep.stageAfter,
      output: fallbackStep.output,
    });
  }

  if (!finalAgentSummary) {
    finalAgentSummary =
      executedTools.length > 0
        ? sanitizeText(executedTools.map((t) => t.actionSummary).join(' '), 950)
        : `Recovery agent evaluated trigger "${input.trigger}" and maintained stage "${currentStage}".`;
  }

  return {
    trigger: input.trigger,
    recommendedStage: currentStage,
    agentSummary: finalAgentSummary,
    executedTools,
    rankedCandidates: ranked.map((r) => ({
      counterpartReportId: r.report.id,
      counterpartOwnerId: r.report.ownerId,
      counterpartTitle: r.report.title,
      evaluation: r.evaluation,
    })),
    notificationsToDispatch: notifications,
  };
}
