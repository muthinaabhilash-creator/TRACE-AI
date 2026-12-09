import { Router, type Request, type RequestHandler, type Response } from 'express';
import {
  EvaluateVerificationRequestSchema,
  SealVerificationRequestSchema,
} from '../../src/shared/validation.ts';
import {
  isGeminiConfigured,
  type checkSemanticEquivalenceWithGemini,
  type generatePrivateVerificationQuestionsWithGemini,
} from '../geminiClient.ts';
import {
  buildVerificationResponse,
  evaluateAnswerDeterministically,
  sealVerificationAnswers,
  unsealVerificationAnswers,
} from '../verificationCrypto.ts';
import { sendRouteError } from '../httpUtils.ts';

interface VerificationRouterDeps {
  requireAuth: RequestHandler;
  aiRateLimit: RequestHandler;
  verificationRateLimit: RequestHandler;
  generateQuestions: typeof generatePrivateVerificationQuestionsWithGemini;
  semanticCheck: typeof checkSemanticEquivalenceWithGemini;
  hasCustomSemanticCheck: boolean;
}

export function createVerificationRouter(deps: VerificationRouterDeps): Router {
  const router = Router();

  // Generate Private Ownership Verification Questions & Seal Answers Server-Side
  router.post(
    '/verification/seal',
    deps.requireAuth,
    deps.aiRateLimit,
    async (req: Request, res: Response) => {
      try {
        const parsed = SealVerificationRequestSchema.parse(req.body);
        const ownerId = req.authUser!.uid;

        const sealedItems = await deps.generateQuestions({
          itemTitle: parsed.itemTitle,
          category: parsed.category,
          publicDescription: parsed.publicDescription,
          privateMarks: parsed.privateMarks,
          privateNotes: parsed.privateNotes,
        });

        const sealedAnswerEnvelope = sealVerificationAnswers(
          parsed.reportId,
          ownerId,
          sealedItems,
        );

        // CRITICAL: Strip canonicalAnswer & expectedKeywords before returning to client
        const publicQuestions = sealedItems.map((item) => ({
          id: item.id,
          prompt: item.prompt,
          category: item.category,
        }));

        res.status(200).json({
          questions: publicQuestions,
          sealedAnswerEnvelope,
        });
      } catch (err) {
        sendRouteError(res, err, {
          validationMessage: 'Invalid verification sealing request.',
          fallbackMessage: 'Failed to generate verification questions.',
        });
      }
    },
  );

  // Evaluate Submitted Verification Answers Against Server-Sealed Envelope
  router.post(
    '/verification/evaluate',
    deps.requireAuth,
    deps.verificationRateLimit,
    async (req: Request, res: Response) => {
      try {
        const parsed = EvaluateVerificationRequestSchema.parse(req.body);
        const unsealed = unsealVerificationAnswers(
          parsed.reportId,
          parsed.sealedAnswerEnvelope,
        );

        const answerMap = new Map(parsed.answers.map((a) => [a.questionId, a.answer]));
        const perQuestionResults = await Promise.all(
          unsealed.items.map(async (item) => {
            const submitted = answerMap.get(item.id) ?? '';
            const deterministic = evaluateAnswerDeterministically(item, submitted);

            if (deterministic.matched || !deterministic.borderline) {
              return {
                questionId: item.id,
                matched: deterministic.matched,
                reason: deterministic.reason,
              };
            }

            if (!isGeminiConfigured() && !deps.hasCustomSemanticCheck) {
              throw new Error(
                'GEMINI_API_KEY is not configured on the server for semantic ownership verification.',
              );
            }

            const semantic = await deps.semanticCheck(
              item.prompt,
              item.canonicalAnswer,
              submitted,
            );
            return {
              questionId: item.id,
              matched: semantic.matched,
              reason: semantic.reason,
            };
          }),
        );

        const result = buildVerificationResponse(
          parsed.matchId,
          req.authUser!.uid,
          perQuestionResults,
        );
        res.status(200).json(result);
      } catch (err) {
        sendRouteError(res, err, {
          validationMessage: 'Invalid verification submission.',
          fallbackMessage: 'Verification evaluation failed.',
          defaultStatus: 502,
        });
      }
    },
  );

  return router;
}
