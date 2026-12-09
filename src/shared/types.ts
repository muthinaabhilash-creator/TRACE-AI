export type AppView = 'landing' | 'report' | 'matches' | 'recovery' | 'dashboard' | 'admin';

export type ItemCategory =
  | 'electronics'
  | 'bags'
  | 'wallets_ids'
  | 'keys'
  | 'accessories'
  | 'drinkware'
  | 'documents'
  | 'other';

export const ITEM_CATEGORIES: readonly { value: ItemCategory; label: string }[] = [
  { value: 'electronics', label: 'Electronics & Audio' },
  { value: 'bags', label: 'Bags & Backpacks' },
  { value: 'wallets_ids', label: 'Wallets & Cards' },
  { value: 'keys', label: 'Keys & Fobs' },
  { value: 'accessories', label: 'Watches, Glasses & Jewelry' },
  { value: 'drinkware', label: 'Bottles & Drinkware' },
  { value: 'documents', label: 'Documents & Books' },
  { value: 'other', label: 'Other Personal Items' },
];

export type ReportType = 'lost' | 'found';

export type ReportStatus =
  | 'open'
  | 'matched'
  | 'verifying'
  | 'consented'
  | 'recovered'
  | 'flagged'
  | 'removed';

export type MatchBand =
  | 'strong_candidate'
  | 'moderate_candidate'
  | 'uncertain'
  | 'contradicted';

export type RecoveryStage =
  | 'candidate'
  | 'verification_requested'
  | 'verification_passed'
  | 'verification_failed'
  | 'awaiting_consent'
  | 'handoff_ready'
  | 'recovered'
  | 'dismissed';

export type VerificationStatus = 'none' | 'pending' | 'passed' | 'failed';

export type ModerationReason =
  | 'suspicious_claim'
  | 'duplicate_spam'
  | 'inappropriate_image'
  | 'false_report'
  | 'pii_exposure';

export type NotificationType =
  | 'match_found'
  | 'verification_requested'
  | 'verification_passed'
  | 'consent_requested'
  | 'handoff_ready'
  | 'moderation_alert';

export type AgentTrigger =
  | 'report_created'
  | 'match_evaluated'
  | 'verification_completed'
  | 'consent_updated';

export type AllowedImageMime = 'image/jpeg' | 'image/png' | 'image/webp';

export interface StructuredFingerprint {
  category: ItemCategory;
  primaryColor: string;
  secondaryColors: string[];
  shape: string;
  visibleBrand: string;
  accessories: string[];
  distinctiveMarks: string[];
  uncertainties: string[];
  userConfirmed: boolean;
  analysisConfidence: 'high' | 'medium' | 'low';
  modelUsed: string;
}

export interface GeoCoordinates {
  lat: number;
  lng: number;
}

export interface DescriptionAnalysisResult {
  fingerprint: StructuredFingerprint;
  suggestedTitle: string;
  suggestedLocationZone: string;
  suggestedPublicMarks: string[];
  piiWarnings: string[];
}

export interface VisualComparisonResult {
  summary: string;
  visualConsistencies: string[];
  visualDiscrepancies: string[];
  visualUncertainties: string[];
  modelUsed: string;
}

export interface ItemReport {
  id: string;
  reportType: ReportType;
  ownerId: string;
  ownerAlias: string;
  title: string;
  category: ItemCategory;
  description: string;
  eventDate: string;
  approximateLocation: string;
  locationZone: string;
  publicIdentifyingMarks: string[];
  imagePreviewUrl?: string;
  coordinates?: GeoCoordinates;
  fingerprint: StructuredFingerprint;
  hasPrivateVerification: boolean;
  verificationQuestions?: VerificationQuestion[];
  sealedVerificationEnvelope?: string;
  status: ReportStatus;
  flagCount: number;
  moderationNotes?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PrivateVerificationDetails {
  ownerId: string;
  reportId: string;
  privateMarks: string[];
  privateNotes: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface VerificationQuestion {
  id: string;
  prompt: string;
  category: 'mark' | 'contents' | 'identifier' | 'accessory';
}

export interface ScoreBreakdown {
  categoryScore: number;
  visualAttributeScore: number;
  marksScore: number;
  locationScore: number;
  timeScore: number;
  contradictionPenalty: number;
}

export interface MatchEvaluationResult {
  score: number;
  band: MatchBand;
  scoreBreakdown: ScoreBreakdown;
  matchingSignals: string[];
  contradictions: string[];
  uncertainties: string[];
  explanation: string;
}

export interface RankedCounterpartResult {
  counterpartReportId: string;
  counterpartOwnerId: string;
  counterpartTitle: string;
  foundReportId: string;
  foundOwnerId: string;
  foundTitle: string;
  evaluation: MatchEvaluationResult;
}

export interface CandidateMatch extends MatchEvaluationResult {
  id: string;
  lostReportId: string;
  foundReportId: string;
  lostOwnerId: string;
  foundOwnerId: string;
  createdBy: string;
  lostTitle: string;
  foundTitle: string;
  visualComparison?: VisualComparisonResult;
  stage: RecoveryStage;
  verificationSourceReportId?: string;
  verificationQuestions: VerificationQuestion[];
  sealedAnswerEnvelope?: string;
  verificationAttempts: number;
  verificationStatus: VerificationStatus;
  verificationSummary?: string;
  verificationSignature?: string;
  lostOwnerConsent: boolean;
  foundOwnerConsent: boolean;
  agentSummary: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface MatchHandoffContact {
  participantId: string;
  matchId: string;
  contactDetails: string;
  handoffNote?: string;
  updatedAt?: unknown;
}

export interface AgentStepLog {
  id?: string;
  matchId: string;
  actorId: string;
  toolName: string;
  actionSummary: string;
  stageAfter: RecoveryStage;
  createdAt?: unknown;
}

export interface AgentExecutedTool {
  toolName: string;
  actionSummary: string;
  stageAfter: RecoveryStage;
  output: Record<string, unknown>;
}

export interface AgentRunApiResponse {
  trigger: AgentTrigger;
  recommendedStage: RecoveryStage;
  agentSummary: string;
  executedTools: AgentExecutedTool[];
  rankedCandidates: {
    counterpartReportId: string;
    counterpartOwnerId: string;
    counterpartTitle: string;
    evaluation: MatchEvaluationResult;
  }[];
  notificationsToDispatch: {
    recipientId: string;
    type: NotificationType;
    title: string;
    message: string;
    reportId: string;
  }[];
}

export interface NotificationItem {
  id: string;
  recipientId: string;
  senderId: string;
  matchId?: string;
  reportId?: string;
  type: NotificationType;
  title: string;
  message: string;
  read: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ModerationFlag {
  id: string;
  reportId: string;
  reporterId: string;
  reason: ModerationReason;
  details: string;
  status: 'open' | 'reviewed' | 'dismissed' | 'action_taken';
  adminDecision?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface VerificationEvaluationResponse {
  passed: boolean;
  passedCount: number;
  totalQuestions: number;
  feedback: string;
  perQuestionResults: {
    questionId: string;
    matched: boolean;
    reason: string;
  }[];
  verificationSignature: string;
}

export interface DemoCaseScenario {
  id: string;
  label: 'Strong Candidate Match' | 'Contradictory Match' | 'Uncertain Match';
  outcomeType: 'matched' | 'contradicted' | 'uncertain';
  summary: string;
  imageUrl: string;
  lostReport: ItemReport;
  foundReport: ItemReport;
  ownerOnlyDemoClues: string[];
  sampleVerificationQuestions: VerificationQuestion[];
  demoNote: string;
}
