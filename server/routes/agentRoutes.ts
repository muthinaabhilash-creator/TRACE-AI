import { Router, type Request, type RequestHandler, type Response } from 'express';
import { AgentRunRequestSchema } from '../../src/shared/validation.ts';
import type { ItemReport } from '../../src/shared/types.ts';
import type { runAutonomousRecoveryAgent } from '../recoveryAgent.ts';
import { sendRouteError } from '../httpUtils.ts';

interface AgentRouterDeps {
  requireAuth: RequestHandler;
  aiRateLimit: RequestHandler;
  runAgent: typeof runAutonomousRecoveryAgent;
}

export function createAgentRouter(deps: AgentRouterDeps): Router {
  const router = Router();

  // Autonomous Recovery Agent Execution Endpoint
  router.post(
    '/agent/run',
    deps.requireAuth,
    deps.aiRateLimit,
    async (req: Request, res: Response) => {
      try {
        const parsed = AgentRunRequestSchema.parse(req.body);

        // Ensure caller is authorized to trigger agent for this report
        if (parsed.sourceReport.ownerId !== req.authUser!.uid && !req.authUser!.isAdmin) {
          res.status(403).json({
            error:
              'Only the report owner or an administrator can run the recovery agent on this report.',
          });
          return;
        }

        const result = await deps.runAgent({
          trigger: parsed.trigger,
          sourceReport: parsed.sourceReport as ItemReport,
          counterpartReports: parsed.counterpartReports as ItemReport[],
          existingMatchStage: parsed.existingMatchStage,
          verificationPassed: parsed.verificationPassed,
          lostOwnerConsent: parsed.lostOwnerConsent,
          foundOwnerConsent: parsed.foundOwnerConsent,
        });

        res.status(200).json(result);
      } catch (err) {
        sendRouteError(res, err, {
          validationMessage: 'Invalid recovery agent payload.',
          fallbackMessage: 'Recovery agent execution failed.',
        });
      }
    },
  );

  return router;
}
