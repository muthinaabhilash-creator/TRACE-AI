import { Router, type Request, type RequestHandler, type Response } from 'express';
import {
  AnalyzeDescriptionRequestSchema,
  AnalyzeImageRequestSchema,
  CompareImagesRequestSchema,
  validateBase64ImageUpload,
  validateImageDataUrl,
} from '../../src/shared/validation.ts';
import type {
  analyzeItemDescriptionWithGemini,
  analyzeItemImageWithGemini,
  compareItemPhotosWithGemini,
} from '../geminiClient.ts';
import { sendRouteError } from '../httpUtils.ts';

interface AnalysisRouterDeps {
  requireAuth: RequestHandler;
  aiRateLimit: RequestHandler;
  analyzeImage: typeof analyzeItemImageWithGemini;
  analyzeDescription: typeof analyzeItemDescriptionWithGemini;
  compareImages: typeof compareItemPhotosWithGemini;
}

export function createAnalysisRouter(deps: AnalysisRouterDeps): Router {
  const router = Router();

  // Multimodal Image Fingerprinting (Server-Side Gemini API)
  router.post(
    '/analyze-image',
    deps.requireAuth,
    deps.aiRateLimit,
    async (req: Request, res: Response) => {
      try {
        const parsed = AnalyzeImageRequestSchema.parse(req.body);
        const uploadCheck = validateBase64ImageUpload(parsed.imageBase64, parsed.mimeType);
        if (!uploadCheck.valid) {
          res.status(400).json({ error: uploadCheck.error });
          return;
        }

        const fingerprint = await deps.analyzeImage({
          imageBase64: parsed.imageBase64,
          mimeType: parsed.mimeType,
          hintCategory: parsed.hintCategory,
          userDescription: parsed.userDescription,
        });

        res.status(200).json({ fingerprint });
      } catch (err) {
        sendRouteError(res, err, {
          validationMessage: 'Invalid image analysis payload.',
          fallbackMessage: 'Image analysis failed.',
        });
      }
    },
  );

  // Free-Text Description Analysis (Server-Side Gemini API + PII Detection)
  router.post(
    '/analyze-description',
    deps.requireAuth,
    deps.aiRateLimit,
    async (req: Request, res: Response) => {
      try {
        const parsed = AnalyzeDescriptionRequestSchema.parse(req.body);
        const analysis = await deps.analyzeDescription({
          description: parsed.description,
          title: parsed.title,
          hintCategory: parsed.hintCategory,
          approximateLocation: parsed.approximateLocation,
        });
        res.status(200).json({ analysis });
      } catch (err) {
        sendRouteError(res, err, {
          validationMessage: 'Invalid description analysis payload.',
          fallbackMessage: 'Description analysis failed.',
        });
      }
    },
  );

  // Side-by-Side Multimodal Image Comparison (Server-Side Gemini API)
  router.post(
    '/match/compare-images',
    deps.requireAuth,
    deps.aiRateLimit,
    async (req: Request, res: Response) => {
      try {
        const parsed = CompareImagesRequestSchema.parse(req.body);
        const lostCheck = validateImageDataUrl(parsed.lostImageDataUrl);
        if (!lostCheck.valid) {
          res.status(400).json({ error: `Lost item photo invalid: ${lostCheck.error}` });
          return;
        }
        const foundCheck = validateImageDataUrl(parsed.foundImageDataUrl);
        if (!foundCheck.valid) {
          res.status(400).json({ error: `Found item photo invalid: ${foundCheck.error}` });
          return;
        }

        const comparison = await deps.compareImages(parsed);
        res.status(200).json({ comparison });
      } catch (err) {
        sendRouteError(res, err, {
          validationMessage: 'Invalid visual comparison payload.',
          fallbackMessage: 'Visual comparison failed.',
        });
      }
    },
  );

  return router;
}
