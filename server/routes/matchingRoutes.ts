import { Router, type Request, type RequestHandler, type Response } from 'express';
import {
  BatchMatchScoreRequestSchema,
  MatchScoreRequestSchema,
} from '../../src/shared/validation.ts';
import { evaluateCandidateMatch } from '../../src/shared/matchingEngine.ts';
import type { ItemReport } from '../../src/shared/types.ts';
import { sendRouteError } from '../httpUtils.ts';

interface MatchingRouterDeps {
  requireAuth: RequestHandler;
  apiRateLimit: RequestHandler;
}

export function createMatchingRouter(deps: MatchingRouterDeps): Router {
  const router = Router();

  // Deterministic Hybrid Matching Engine Endpoint (with participant ownership authorization)
  // Supports both legacy { lostReport, foundReports } and bidirectional { sourceReport, counterpartReports }
  // to eliminate N+1 API calls when a finder matches against multiple lost reports.
  router.post(
    '/match/evaluate',
    deps.requireAuth,
    deps.apiRateLimit,
    (req: Request, res: Response) => {
      try {
        const callerUid = req.authUser!.uid;
        const callerIsAdmin = req.authUser!.isAdmin;

        // Bidirectional single-request path: { sourceReport, counterpartReports }
        if (req.body && typeof req.body === 'object' && 'sourceReport' in req.body) {
          const parsed = BatchMatchScoreRequestSchema.parse(req.body);
          const source = parsed.sourceReport as ItemReport;
          const expectedCounterpartType = source.reportType === 'lost' ? 'found' : 'lost';

          if (parsed.counterpartReports.some((c) => c.reportType !== expectedCounterpartType)) {
            res.status(400).json({
              error: `All counterpartReports must have reportType "${expectedCounterpartType}".`,
            });
            return;
          }

          if (!callerIsAdmin && source.ownerId !== callerUid) {
            res.status(403).json({
              error:
                'Authorization denied. You may only run batch match evaluations for your own report.',
            });
            return;
          }

          const ranked = parsed.counterpartReports
            .map((counterpart) => {
              const cp = counterpart as ItemReport;
              const evaluation =
                source.reportType === 'lost'
                  ? evaluateCandidateMatch(source, cp)
                  : evaluateCandidateMatch(cp, source);
              return {
                counterpartReportId: cp.id,
                counterpartOwnerId: cp.ownerId,
                counterpartTitle: cp.title,
                foundReportId: source.reportType === 'lost' ? cp.id : source.id,
                foundOwnerId: source.reportType === 'lost' ? cp.ownerId : source.ownerId,
                foundTitle: source.reportType === 'lost' ? cp.title : source.title,
                evaluation,
              };
            })
            .sort((a, b) => b.evaluation.score - a.evaluation.score);

          res.status(200).json({ ranked });
          return;
        }

        // Standard lost-vs-found path: { lostReport, foundReports }
        const parsed = MatchScoreRequestSchema.parse(req.body);

        if (parsed.lostReport.reportType !== 'lost') {
          res.status(400).json({ error: 'lostReport must have reportType "lost".' });
          return;
        }
        if (parsed.foundReports.some((f) => f.reportType !== 'found')) {
          res.status(400).json({ error: 'All foundReports must have reportType "found".' });
          return;
        }

        const ownsLost = parsed.lostReport.ownerId === callerUid;
        const ownsAllFound =
          parsed.foundReports.length > 0 &&
          parsed.foundReports.every((f) => f.ownerId === callerUid);
        if (!callerIsAdmin && !ownsLost && !ownsAllFound) {
          res.status(403).json({
            error:
              'Authorization denied. You may only run match evaluations involving your own lost or found reports.',
          });
          return;
        }

        const lost = parsed.lostReport as ItemReport;
        const ranked = parsed.foundReports
          .map((found) => ({
            counterpartReportId: found.id,
            counterpartOwnerId: found.ownerId,
            counterpartTitle: found.title,
            foundReportId: found.id,
            foundOwnerId: found.ownerId,
            foundTitle: found.title,
            evaluation: evaluateCandidateMatch(lost, found as ItemReport),
          }))
          .sort((a, b) => b.evaluation.score - a.evaluation.score);

        res.status(200).json({ ranked });
      } catch (err) {
        sendRouteError(res, err, {
          validationMessage: 'Invalid match evaluation payload.',
          fallbackMessage: 'Match evaluation failed.',
          defaultStatus: 500,
        });
      }
    },
  );

  return router;
}
