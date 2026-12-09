import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { FileText, Loader2, Lock, MapPin, ShieldAlert, Sparkles, Wand2 } from 'lucide-react';
import {
  ITEM_CATEGORIES,
  type AgentRunApiResponse,
  type AllowedImageMime,
  type GeoCoordinates,
  type ItemCategory,
  type ItemReport,
  type ReportType,
  type StructuredFingerprint,
  type VerificationQuestion,
} from '../shared/types.ts';
import { buildDraftFromFingerprint } from '../shared/reportDraft.ts';
import { FICTIONAL_DEMO_CASES } from '../data/demoCases.ts';
import {
  analyzeItemDescription,
  analyzeItemPhoto,
  prepareImageUpload,
  runRecoveryAgent,
  sealPrivateVerification,
} from '../lib/apiClient.ts';
import {
  buildNonPiiAlias,
  createItemReport,
  dispatchNotification,
  fetchActiveReportsPage,
  generateSafeId,
} from '../lib/firestoreService.ts';
import { createAndNotifyRecoveryCase } from '../lib/recoveryWorkflow.ts';
import { formatAppError } from '../lib/errorUtils.ts';
import { sanitizeStringList, sanitizeText } from '../shared/validation.ts';
import { AuthGateCard } from './ui/AuthGateCard.tsx';
import { FeedbackBanner } from './ui/FeedbackBanner.tsx';
import { FingerprintEditorSection } from './report/FingerprintEditorSection.tsx';
import { ReportSubmissionSummary } from './report/ReportSubmissionSummary.tsx';

interface ReportStudioProps {
  user: User | null;
  initialType: ReportType;
  onSignIn: () => void;
  onReportCreated?: (createdReport: ItemReport) => void;
  onReportSubmitted: (createdReport: ItemReport, createdMatchId?: string) => void;
}

function defaultFingerprint(category: ItemCategory): StructuredFingerprint {
  return {
    category,
    primaryColor: '',
    secondaryColors: [],
    shape: '',
    visibleBrand: 'Unbranded / Not visible',
    accessories: [],
    distinctiveMarks: [],
    uncertainties: ['No photograph analyzed yet; attributes are manually entered by reporter.'],
    userConfirmed: false,
    analysisConfidence: 'low',
    modelUsed: 'manual-entry',
  };
}

export function ReportStudio({
  user,
  initialType,
  onSignIn,
  onReportCreated,
  onReportSubmitted,
}: ReportStudioProps) {
  const [reportType, setReportType] = useState<ReportType>(initialType);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<ItemCategory>('bags');
  const [description, setDescription] = useState('');
  const [eventDate, setEventDate] = useState(() => new Date().toISOString().slice(0, 16));
  const [locationZone, setLocationZone] = useState('');
  const [approximateLocation, setApproximateLocation] = useState('');
  const [latInput, setLatInput] = useState('');
  const [lngInput, setLngInput] = useState('');
  const [locatingGps, setLocatingGps] = useState(false);
  const [publicMarksInput, setPublicMarksInput] = useState('');
  const [secondaryColorsInput, setSecondaryColorsInput] = useState('');
  const [accessoriesInput, setAccessoriesInput] = useState('');

  // Private owner-only clues (sealed server-side, never shown to finder)
  const [privateMarksInput, setPrivateMarksInput] = useState('');
  const [privateNotes, setPrivateNotes] = useState('');

  // Image upload & Gemini multimodal / description analysis state
  const [rawBase64, setRawBase64] = useState('');
  const [imageMime, setImageMime] = useState<AllowedImageMime>('image/jpeg');
  const [previewDataUrl, setPreviewDataUrl] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzingDescription, setAnalyzingDescription] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [descriptionError, setDescriptionError] = useState<string | null>(null);
  const [piiWarnings, setPiiWarnings] = useState<string[]>([]);
  const [fingerprint, setFingerprint] = useState<StructuredFingerprint>(() =>
    defaultFingerprint('bags'),
  );
  const [hasAnalyzedPhoto, setHasAnalyzedPhoto] = useState(false);
  const [hasAnalyzedDescription, setHasAnalyzedDescription] = useState(false);
  const [autoFillNotice, setAutoFillNotice] = useState<string | null>(null);
  const [loadingSample, setLoadingSample] = useState(false);
  const [sampleCursor, setSampleCursor] = useState(0);

  // Submission & Autonomous Agent state
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [agentOutcome, setAgentOutcome] = useState<{
    report: ItemReport;
    agent: AgentRunApiResponse | null;
    matchId?: string;
    createdMatchCount: number;
    note?: string;
  } | null>(null);

  useEffect(() => {
    setReportType(initialType);
  }, [initialType]);

  if (!user) {
    return (
      <AuthGateCard
        title="Sign in to submit a Lost or Found report"
        description="TRACE AI links every report, private verification envelope, and mutual-consent handoff to a verified Google account to prevent anonymous spam and protect item owners."
        onSignIn={onSignIn}
      />
    );
  }

  const runPhotoAnalysisAndAutoFill = async (
    imageData: { base64: string; mimeType: AllowedImageMime },
    options?: { overwriteExistingText?: boolean },
  ) => {
    setAnalyzing(true);
    setAnalysisError(null);
    setAutoFillNotice(null);
    try {
      const extracted = await analyzeItemPhoto({
        imageBase64: imageData.base64,
        mimeType: imageData.mimeType,
        hintCategory: category,
        userDescription: description || title || undefined,
      });
      setFingerprint(extracted);
      setCategory(extracted.category);
      setSecondaryColorsInput(extracted.secondaryColors.join(', '));
      setAccessoriesInput(extracted.accessories.join(', '));

      const draft = buildDraftFromFingerprint(extracted, reportType);
      const overwrite = Boolean(options?.overwriteExistingText);
      const filledFields: string[] = ['category', 'fingerprint attributes'];

      if (overwrite || !title.trim()) {
        setTitle(draft.suggestedTitle);
        filledFields.push('title');
      }
      if (overwrite || !description.trim()) {
        setDescription(draft.suggestedDescription);
        filledFields.push('description');
      }
      if ((overwrite || !publicMarksInput.trim()) && draft.suggestedPublicMarks.length > 0) {
        setPublicMarksInput(draft.suggestedPublicMarks.join(', '));
        filledFields.push('visible marks');
      }

      setHasAnalyzedPhoto(true);
      setAutoFillNotice(
        `Gemini analyzed your photo and auto-filled ${filledFields.join(', ')}. Review the details, add location, and confirm the fingerprint.`,
      );
    } catch (err) {
      setAnalysisError(
        formatAppError(
          err,
          'Gemini image analysis failed. Check server configuration and try again.',
        ),
      );
    } finally {
      setAnalyzing(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setAnalysisError(null);
    setAutoFillNotice(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const prepared = await prepareImageUpload(file);
      setRawBase64(prepared.rawBase64);
      setImageMime(prepared.mimeType);
      setPreviewDataUrl(prepared.previewDataUrl);
      setHasAnalyzedPhoto(false);
      await runPhotoAnalysisAndAutoFill({
        base64: prepared.rawBase64,
        mimeType: prepared.mimeType,
      });
    } catch (err) {
      setAnalysisError(formatAppError(err, 'Unable to process image.'));
    }
  };

  const handleAnalyzeWithGemini = async () => {
    if (!rawBase64) {
      setAnalysisError('Upload a photograph first before running multimodal analysis.');
      return;
    }
    await runPhotoAnalysisAndAutoFill(
      { base64: rawBase64, mimeType: imageMime },
      { overwriteExistingText: true },
    );
  };

  const handleAutoFillFromFingerprint = () => {
    if (!fingerprint.primaryColor.trim() && !fingerprint.shape.trim()) {
      setDescriptionError(
        'Upload a photo or enter a primary color and shape first so TRACE AI can draft item details.',
      );
      return;
    }
    setDescriptionError(null);
    const draft = buildDraftFromFingerprint(fingerprint, reportType);
    setTitle(draft.suggestedTitle);
    setDescription(draft.suggestedDescription);
    if (draft.suggestedPublicMarks.length > 0) {
      setPublicMarksInput(draft.suggestedPublicMarks.join(', '));
    }
    setAutoFillNotice(
      'Item title, description, and visible marks were auto-filled from the structured fingerprint.',
    );
  };

  const handleAutoFillSampleDetails = async () => {
    setLoadingSample(true);
    setAnalysisError(null);
    setSubmitError(null);
    setAutoFillNotice(null);
    try {
      const scenario = FICTIONAL_DEMO_CASES[sampleCursor % FICTIONAL_DEMO_CASES.length];
      setSampleCursor((prev) => (prev + 1) % FICTIONAL_DEMO_CASES.length);
      const source = reportType === 'lost' ? scenario.lostReport : scenario.foundReport;

      // Convert bundled sample photograph into a valid base64 payload & Firestore-safe JPEG preview
      let loadedPreview = '';
      let loadedRawBase64 = '';
      let loadedMime: AllowedImageMime = 'image/jpeg';
      try {
        const res = await fetch(scenario.imageUrl);
        if (res.ok) {
          const blob = await res.blob();
          const sampleFile = new File([blob], `${scenario.id}.jpg`, {
            type: blob.type || 'image/jpeg',
          });
          const prepared = await prepareImageUpload(sampleFile);
          loadedPreview = prepared.previewDataUrl;
          loadedRawBase64 = prepared.rawBase64;
          loadedMime = prepared.mimeType;
        }
      } catch {
        // Proceed with text attributes even if sample asset fetch fails
      }

      const now = new Date();
      const offsetMs = reportType === 'lost' ? 2 * 60 * 60 * 1000 : 15 * 60 * 1000;
      const localDate = new Date(now.getTime() - offsetMs - now.getTimezoneOffset() * 60 * 1000)
        .toISOString()
        .slice(0, 16);

      setRawBase64(loadedRawBase64);
      setImageMime(loadedMime);
      setPreviewDataUrl(loadedPreview);
      setTitle(source.title);
      setCategory(source.category);
      setDescription(source.description);
      setEventDate(localDate);
      setLocationZone(source.locationZone);
      setApproximateLocation(source.approximateLocation);
      setLatInput('37.789');
      setLngInput('-122.401');
      setPublicMarksInput(source.publicIdentifyingMarks.join(', '));
      setSecondaryColorsInput(source.fingerprint.secondaryColors.join(', '));
      setAccessoriesInput(source.fingerprint.accessories.join(', '));
      setFingerprint({
        ...source.fingerprint,
        userConfirmed: true,
      });
      setHasAnalyzedPhoto(Boolean(loadedRawBase64));
      setHasAnalyzedDescription(false);
      setPiiWarnings([]);

      if (reportType === 'lost' && scenario.ownerOnlyDemoClues.length > 0) {
        setPrivateMarksInput(scenario.ownerOnlyDemoClues.join(';\n'));
        setPrivateNotes('Owner-only interior identification marks for server-sealed verification.');
      } else {
        setPrivateMarksInput('');
        setPrivateNotes('');
      }

      setAutoFillNotice(
        `Auto-filled sample ${reportType} report ("${source.title}"). You can edit any field, re-analyze the photo with Gemini, or submit right away.`,
      );
    } catch (err) {
      setSubmitError(formatAppError(err, 'Unable to load sample details.'));
    } finally {
      setLoadingSample(false);
    }
  };

  const handleAnalyzeDescriptionWithGemini = async () => {
    if (description.trim().length < 10) {
      setDescriptionError(
        'Enter at least 10 characters in the description before running Gemini analysis.',
      );
      return;
    }
    setAnalyzingDescription(true);
    setDescriptionError(null);
    try {
      const result = await analyzeItemDescription({
        description: description.trim(),
        title: title.trim() || undefined,
        hintCategory: category,
        approximateLocation: approximateLocation.trim() || undefined,
      });

      setPiiWarnings(result.piiWarnings);
      setHasAnalyzedDescription(true);

      if (!title.trim() && result.suggestedTitle) setTitle(result.suggestedTitle);
      if (!locationZone.trim() && result.suggestedLocationZone) {
        setLocationZone(result.suggestedLocationZone);
      }
      if (!publicMarksInput.trim() && result.suggestedPublicMarks.length > 0) {
        setPublicMarksInput(result.suggestedPublicMarks.join(', '));
      }

      if (!hasAnalyzedPhoto) {
        setFingerprint(result.fingerprint);
        setCategory(result.fingerprint.category);
        setSecondaryColorsInput(result.fingerprint.secondaryColors.join(', '));
        setAccessoriesInput(result.fingerprint.accessories.join(', '));
      } else {
        setFingerprint((prev) => {
          const mergedMarks = sanitizeStringList(
            [...prev.distinctiveMarks, ...result.fingerprint.distinctiveMarks],
            10,
            180,
          );
          const mergedAcc = sanitizeStringList(
            [...prev.accessories, ...result.fingerprint.accessories],
            8,
            120,
          );
          setAccessoriesInput(mergedAcc.join(', '));
          return { ...prev, accessories: mergedAcc, distinctiveMarks: mergedMarks };
        });
      }
    } catch (err) {
      setDescriptionError(
        formatAppError(
          err,
          'Gemini description analysis failed. Please review your details and try again.',
        ),
      );
    } finally {
      setAnalyzingDescription(false);
    }
  };

  const handleCaptureApproxLocation = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setSubmitError(
        'Browser geolocation is unavailable. You may enter coordinates manually or leave them blank.',
      );
      return;
    }
    setLocatingGps(true);
    setSubmitError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLatInput(pos.coords.latitude.toFixed(3));
        setLngInput(pos.coords.longitude.toFixed(3));
        setLocatingGps(false);
      },
      () => {
        setSubmitError('Unable to read approximate coordinates from browser permissions.');
        setLocatingGps(false);
      },
      { enableHighAccuracy: false, timeout: 6000 },
    );
  };

  const resetForm = () => {
    setAgentOutcome(null);
    setTitle('');
    setDescription('');
    setPublicMarksInput('');
    setSecondaryColorsInput('');
    setAccessoriesInput('');
    setLatInput('');
    setLngInput('');
    setPiiWarnings([]);
    setPrivateMarksInput('');
    setPrivateNotes('');
    setRawBase64('');
    setPreviewDataUrl('');
    setHasAnalyzedPhoto(false);
    setHasAnalyzedDescription(false);
    setAutoFillNotice(null);
    setFingerprint(defaultFingerprint(category));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    if (title.trim().length < 3) {
      setSubmitError('Please enter a clear item title (at least 3 characters).');
      return;
    }
    if (description.trim().length < 10) {
      setSubmitError('Please provide a description of at least 10 characters.');
      return;
    }
    if (!locationZone.trim() || !approximateLocation.trim()) {
      setSubmitError('Please enter both an approximate zone/neighborhood and specific area.');
      return;
    }
    if (!fingerprint.primaryColor.trim() || !fingerprint.shape.trim()) {
      setSubmitError(
        'Please analyze a photo or description with Gemini, or fill in the primary color and shape in the Item Fingerprint section.',
      );
      return;
    }
    if (!fingerprint.userConfirmed) {
      setSubmitError('Please review and confirm the structured item fingerprint before submitting.');
      return;
    }

    let parsedCoordinates: GeoCoordinates | undefined;
    if (latInput.trim() || lngInput.trim()) {
      const lat = Number(latInput.trim());
      const lng = Number(lngInput.trim());
      if (
        !latInput.trim() ||
        !lngInput.trim() ||
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < -90 ||
        lat > 90 ||
        lng < -180 ||
        lng > 180
      ) {
        setSubmitError(
          'Approximate coordinates must include valid latitude (-90 to 90) and longitude (-180 to 180), or leave both blank.',
        );
        return;
      }
      parsedCoordinates = { lat: Number(lat.toFixed(4)), lng: Number(lng.toFixed(4)) };
    }

    setSubmitting(true);
    try {
      const reportId = generateSafeId(reportType === 'lost' ? 'lost' : 'fnd');
      const publicMarks = sanitizeStringList(publicMarksInput.split(/[,;\n]+/), 10, 180);
      const privateMarks = sanitizeStringList(privateMarksInput.split(/[,;\n]+/), 8, 180);
      const secondaryColors = sanitizeStringList(secondaryColorsInput.split(/[,;\n]+/), 5, 40);
      const accessories = sanitizeStringList(accessoriesInput.split(/[,;\n]+/), 8, 120);

      let sealedVerificationEnvelope: string | undefined;
      let generatedQuestions: VerificationQuestion[] = [];

      // 1. Seal owner-only private verification clues server-side via Gemini + AES-256-GCM
      if (privateMarks.length > 0) {
        const sealed = await sealPrivateVerification({
          reportId,
          itemTitle: title.trim(),
          category,
          publicDescription: description.trim(),
          privateMarks,
          privateNotes: privateNotes.trim(),
        });
        sealedVerificationEnvelope = sealed.sealedAnswerEnvelope;
        generatedQuestions = sealed.questions;
      }

      const normalizedFingerprint: StructuredFingerprint = {
        ...fingerprint,
        category,
        primaryColor: sanitizeText(fingerprint.primaryColor, 40),
        secondaryColors,
        shape: sanitizeText(fingerprint.shape, 80),
        visibleBrand: sanitizeText(fingerprint.visibleBrand || 'Unbranded / Not visible', 80),
        accessories,
        distinctiveMarks:
          fingerprint.distinctiveMarks.length > 0 ? fingerprint.distinctiveMarks : publicMarks,
        userConfirmed: true,
      };

      // 2. Persist public-safe report + blind question prompts + strictly isolated private details
      const createdReport = await createItemReport(
        {
          id: reportId,
          reportType,
          ownerId: user.uid,
          ownerAlias: buildNonPiiAlias(user),
          title: title.trim(),
          category,
          description: description.trim(),
          eventDate: new Date(eventDate).toISOString(),
          approximateLocation: approximateLocation.trim(),
          locationZone: locationZone.trim(),
          publicIdentifyingMarks: publicMarks,
          imagePreviewUrl: previewDataUrl || undefined,
          coordinates: parsedCoordinates,
          fingerprint: normalizedFingerprint,
          hasPrivateVerification: privateMarks.length > 0,
          verificationQuestions: generatedQuestions.length > 0 ? generatedQuestions : undefined,
          sealedVerificationEnvelope,
        },
        privateMarks.length > 0
          ? { privateMarks, privateNotes: privateNotes.trim() }
          : undefined,
      );

      onReportCreated?.(createdReport);

      // 3. Trigger Autonomous Recovery Agent against open opposite-type reports
      let agentResult: AgentRunApiResponse | null = null;
      let firstMatchId: string | undefined;
      let createdMatchCount = 0;
      let agentNote: string | undefined;

      try {
        const oppositeType: ReportType = reportType === 'lost' ? 'found' : 'lost';
        const { reports: counterparts } = await fetchActiveReportsPage({
          reportType: oppositeType,
          pageSize: 30,
        });

        agentResult = await runRecoveryAgent({
          trigger: 'report_created',
          sourceReport: createdReport,
          counterpartReports: counterparts,
        });

        const qualifying = agentResult.rankedCandidates
          .filter((rc) => rc.evaluation.band !== 'contradicted' && rc.evaluation.score >= 46)
          .slice(0, 3);

        for (const candidate of qualifying) {
          const counterpartObj = counterparts.find((c) => c.id === candidate.counterpartReportId);
          if (!counterpartObj) continue;

          const lostRep = reportType === 'lost' ? createdReport : counterpartObj;
          const foundRep = reportType === 'found' ? createdReport : counterpartObj;

          const { matchId } = await createAndNotifyRecoveryCase({
            actorUid: user.uid,
            lostReport: lostRep,
            foundReport: foundRep,
            counterpartReport: counterpartObj,
            evaluation: candidate.evaluation,
            agentSummary: agentResult.agentSummary,
            agentSteps: agentResult.executedTools,
            notificationStyle: 'automatic',
          });

          if (!firstMatchId) firstMatchId = matchId;
          createdMatchCount += 1;
        }

        if (firstMatchId && createdMatchCount > 0) {
          await dispatchNotification({
            recipientId: user.uid,
            senderId: user.uid,
            matchId: firstMatchId,
            reportId: createdReport.id,
            type: 'match_found',
            title:
              createdMatchCount === 1
                ? 'Automatic match detected for your report'
                : `${createdMatchCount} candidate matches detected automatically`,
            message: `TRACE AI linked ${createdMatchCount} candidate match(es) for "${createdReport.title}". Open Recovery Center to inspect visual signals and complete private verification.`,
          });
        }
      } catch (agentErr) {
        agentNote = `Report saved to Firestore, but autonomous agent check reported: ${formatAppError(agentErr, 'You can run candidate matching anytime in Find Matches.')}`;
      }

      setAgentOutcome({
        report: createdReport,
        agent: agentResult,
        matchId: firstMatchId,
        createdMatchCount,
        note: agentNote,
      });
    } catch (err) {
      setSubmitError(formatAppError(err, 'Failed to submit report.'));
    } finally {
      setSubmitting(false);
    }
  };

  if (agentOutcome) {
    return (
      <ReportSubmissionSummary
        report={agentOutcome.report}
        agent={agentOutcome.agent}
        matchId={agentOutcome.matchId}
        createdMatchCount={agentOutcome.createdMatchCount}
        note={agentOutcome.note}
        onContinue={() => onReportSubmitted(agentOutcome.report, agentOutcome.matchId)}
        onFileAnother={resetForm}
      />
    );
  }

  return (
    <section
      aria-labelledby="report-studio-heading"
      className="max-w-5xl mx-auto px-4 sm:px-6 py-10 space-y-8"
    >
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <h1 id="report-studio-heading" className="font-display text-3xl font-bold text-white">
            File a Lost or Found Report
          </h1>
          <p className="text-sm text-slate-400">
            Upload a photograph for Gemini visual fingerprinting, confirm observed attributes, and
            optionally seal owner-only private verification clues.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => void handleAutoFillSampleDetails()}
            disabled={loadingSample || analyzing}
            aria-busy={loadingSample}
            className="px-3.5 py-2 text-xs font-medium text-cyan-200 bg-[#0F172A] border border-cyan-500/40 rounded-lg hover:border-cyan-400 hover:text-white transition-colors inline-flex items-center gap-2 min-h-[44px] disabled:opacity-50"
          >
            {loadingSample ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Wand2 className="w-3.5 h-3.5 text-cyan-400" aria-hidden="true" />
            )}
            <span>Auto-Fill Sample Details</span>
          </button>

          <div
            role="group"
            aria-label="Report type"
            className="inline-flex p-1 bg-[#0F172A] border border-slate-800 rounded-lg shrink-0"
          >
            <button
              type="button"
              aria-pressed={reportType === 'lost'}
              onClick={() => setReportType('lost')}
              className={`px-4 py-2 text-xs font-semibold rounded-md transition-colors min-h-[44px] ${
                reportType === 'lost'
                  ? 'bg-cyan-400 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Report Lost Item
            </button>
            <button
              type="button"
              aria-pressed={reportType === 'found'}
              onClick={() => setReportType('found')}
              className={`px-4 py-2 text-xs font-semibold rounded-md transition-colors min-h-[44px] ${
                reportType === 'found'
                  ? 'bg-violet-400 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Report Found Item
            </button>
          </div>
        </div>
      </div>

      {autoFillNotice && (
        <FeedbackBanner
          variant="success"
          message={autoFillNotice}
          onDismiss={() => setAutoFillNotice(null)}
        />
      )}

      <form onSubmit={handleSubmit} className="space-y-8">
        <FingerprintEditorSection
          rawBase64={rawBase64}
          previewDataUrl={previewDataUrl}
          analyzing={analyzing}
          analysisError={analysisError}
          fingerprint={fingerprint}
          secondaryColorsInput={secondaryColorsInput}
          accessoriesInput={accessoriesInput}
          hasAnalyzedPhoto={hasAnalyzedPhoto}
          hasAnalyzedDescription={hasAnalyzedDescription}
          onFileChange={handleFileChange}
          onAnalyzePhoto={handleAnalyzeWithGemini}
          onFingerprintChange={setFingerprint}
          onSecondaryColorsChange={setSecondaryColorsInput}
          onAccessoriesChange={setAccessoriesInput}
        />

        {/* Step 2: Public Report Details */}
        <section
          aria-labelledby="step-2-heading"
          className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 sm:p-8 space-y-6"
        >
          <div>
            <h2 id="step-2-heading" className="text-lg font-semibold text-white">
              02. Item &amp; Incident Details
            </h2>
            <p id="description-privacy-hint" className="text-xs text-slate-400 mt-1">
              Avoid including sensitive personal information (phone numbers, home addresses, full
              ID numbers) in public report descriptions.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">Report title *</span>
              <input
                type="text"
                required
                aria-required="true"
                minLength={3}
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Midnight Navy Laptop Backpack near Union Station"
                className="w-full px-3.5 py-2.5 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400 min-h-[44px]"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">Category *</span>
              <select
                aria-required="true"
                value={category}
                onChange={(e) => {
                  const nextCat = e.target.value as ItemCategory;
                  setCategory(nextCat);
                  setFingerprint((fp) => ({ ...fp, category: nextCat }));
                }}
                className="w-full px-3.5 py-2.5 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white focus:border-cyan-400 min-h-[44px]"
              >
                {ITEM_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">
                Date &amp; approximate time {reportType === 'lost' ? 'lost' : 'found'} *
              </span>
              <input
                type="datetime-local"
                required
                aria-required="true"
                value={eventDate}
                onChange={(e) => setEventDate(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm font-mono bg-[#080D1A] border border-slate-700 rounded-lg text-white focus:border-cyan-400 min-h-[44px]"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">
                Neighborhood / Transit zone *
              </span>
              <input
                type="text"
                required
                aria-required="true"
                maxLength={80}
                value={locationZone}
                onChange={(e) => setLocationZone(e.target.value)}
                placeholder="e.g., Downtown Union Station"
                className="w-full px-3.5 py-2.5 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400 min-h-[44px]"
              />
            </label>

            <label className="block space-y-1.5 md:col-span-2">
              <span className="text-xs font-medium text-slate-300">Approximate location *</span>
              <input
                type="text"
                required
                aria-required="true"
                maxLength={160}
                value={approximateLocation}
                onChange={(e) => setApproximateLocation(e.target.value)}
                placeholder="e.g., East waiting concourse near Platform 4 coffee kiosk"
                className="w-full px-3.5 py-2.5 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400 min-h-[44px]"
              />
            </label>

            <fieldset className="md:col-span-2 pt-1 space-y-3 border-0 p-0 m-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <legend className="text-xs font-medium text-slate-300 p-0">
                  Optional approximate coordinates (improves distance-based matching)
                </legend>
                <button
                  type="button"
                  onClick={handleCaptureApproxLocation}
                  disabled={locatingGps}
                  aria-busy={locatingGps}
                  className="text-xs font-medium text-cyan-300 hover:text-cyan-200 inline-flex items-center gap-1.5 min-h-[44px] px-2 rounded-md"
                >
                  {locatingGps ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <MapPin className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>Use approximate browser location</span>
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="block space-y-1.5">
                  <span className="text-xs text-slate-300">Latitude (optional)</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={latInput}
                    onChange={(e) => setLatInput(e.target.value)}
                    placeholder="e.g., 37.789"
                    className="w-full px-3.5 py-2 text-xs font-mono bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400 min-h-[44px]"
                  />
                </label>
                <label className="block space-y-1.5">
                  <span className="text-xs text-slate-300">Longitude (optional)</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={lngInput}
                    onChange={(e) => setLngInput(e.target.value)}
                    placeholder="e.g., -122.401"
                    className="w-full px-3.5 py-2 text-xs font-mono bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400 min-h-[44px]"
                  />
                </label>
              </div>
            </fieldset>

            <div className="md:col-span-2 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="report-description-input"
                  className="text-xs font-medium text-slate-300"
                >
                  Description *
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleAutoFillFromFingerprint}
                    disabled={!fingerprint.primaryColor.trim() && !fingerprint.shape.trim()}
                    className="px-3.5 py-2 text-xs font-medium text-cyan-200 bg-[#131C31] border border-cyan-500/40 rounded-lg hover:border-cyan-400 transition-colors inline-flex items-center gap-1.5 min-h-[44px] disabled:opacity-50"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-cyan-300" aria-hidden="true" />
                    <span>Auto-Fill from Fingerprint</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleAnalyzeDescriptionWithGemini}
                    disabled={analyzingDescription || description.trim().length < 10}
                    aria-busy={analyzingDescription}
                    className="px-3.5 py-2 text-xs font-medium text-violet-200 bg-[#131C31] border border-violet-500/40 rounded-lg hover:border-violet-400 transition-colors inline-flex items-center gap-1.5 min-h-[44px] disabled:opacity-50"
                  >
                    {analyzingDescription ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        <span>Extracting attributes...</span>
                      </>
                    ) : (
                      <>
                        <FileText className="w-3.5 h-3.5 text-violet-300" aria-hidden="true" />
                        <span>Analyze Description with Gemini</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
              <textarea
                id="report-description-input"
                required
                aria-required="true"
                aria-describedby="description-privacy-hint"
                minLength={10}
                maxLength={1200}
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe visible materials, size, wear, and context without revealing secret verification answers."
                className="w-full px-3.5 py-2.5 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400"
              />
              {descriptionError && <FeedbackBanner variant="error" message={descriptionError} />}
              {piiWarnings.length > 0 && (
                <div
                  role="alert"
                  aria-live="assertive"
                  className="flex items-start gap-2.5 p-3.5 text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg"
                >
                  <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="space-y-1">
                    <p className="font-semibold text-amber-300">
                      Privacy warning detected in public description
                    </p>
                    <ul className="list-disc pl-4 space-y-0.5">
                      {piiWarnings.map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </div>

            <label className="block space-y-1.5 md:col-span-2">
              <span className="text-xs font-medium text-slate-300">
                Public visible identifying marks (comma-separated)
              </span>
              <input
                type="text"
                value={publicMarksInput}
                onChange={(e) => setPublicMarksInput(e.target.value)}
                placeholder="e.g., Silver mountain pin on side pocket, brass zipper pull"
                className="w-full px-3.5 py-2.5 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400 min-h-[44px]"
              />
            </label>
          </div>
        </section>

        {/* Step 3: Private Owner-Only Verification Clues */}
        <section
          aria-labelledby="step-3-heading"
          className="bg-[#0F172A] border border-violet-500/30 rounded-xl p-6 sm:p-8 space-y-5"
        >
          <div className="flex items-start gap-3">
            <Lock className="w-5 h-5 text-violet-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <h2 id="step-3-heading" className="text-lg font-semibold text-white">
                03. Private Verification Clues (Server-Sealed &amp; Hidden)
              </h2>
              <p id="private-clues-hint" className="text-xs text-slate-400 mt-1 leading-relaxed">
                {reportType === 'lost'
                  ? 'Enter undisclosed owner-only details (interior tags, pocket contents, last 4 serial characters, custom wallpaper). Gemini generates blind verification questions and the server encrypts answers with AES-256-GCM so finders never see them.'
                  : 'Optional: Record non-public details you observed on the found item to verify claimants server-side without revealing clues in the public catalog.'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">
                Private identifying clues (separate multiple clues with semicolons or new lines)
              </span>
              <textarea
                rows={3}
                aria-describedby="private-clues-hint"
                value={privateMarksInput}
                onChange={(e) => setPrivateMarksInput(e.target.value)}
                placeholder="e.g., Orange linen luggage tag inside laptop sleeve with initials E.R.; Green library card in front zip pocket"
                className="w-full px-3.5 py-2.5 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-violet-400"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">
                Additional private verification context (optional)
              </span>
              <input
                type="text"
                maxLength={1000}
                value={privateNotes}
                onChange={(e) => setPrivateNotes(e.target.value)}
                placeholder="Any extra private note strictly stored in your owner-only subcollection"
                className="w-full px-3.5 py-2.5 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-violet-400 min-h-[44px]"
              />
            </label>
          </div>
        </section>

        {submitError && (
          <FeedbackBanner
            variant="error"
            message={submitError}
            onDismiss={() => setSubmitError(null)}
          />
        )}

        <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
          <p className="text-xs text-slate-400">
            Submitting triggers the Autonomous Recovery Agent to search and rank open counterpart
            reports automatically.
          </p>
          <button
            type="submit"
            disabled={submitting}
            aria-busy={submitting}
            className="px-6 py-3 text-sm font-semibold text-slate-950 bg-cyan-400 rounded-lg hover:bg-cyan-300 transition-colors inline-flex items-center gap-2 min-h-[44px] disabled:opacity-60"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>Sealing &amp; running recovery agent...</span>
              </>
            ) : (
              <span>Submit {reportType === 'lost' ? 'Lost' : 'Found'} Report</span>
            )}
          </button>
        </div>
      </form>
    </section>
  );
}
