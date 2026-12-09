export { buildNonPiiAlias, generateSafeId, toMillis } from './firestore/utils.ts';
export {
  clearUserPrivateContactCache,
  getUserPrivateContact,
  saveUserPrivateContact,
  syncUserProfile,
  type UserPrivateContactPreference,
} from './firestore/usersRepo.ts';
export {
  clearReportCaches,
  createItemReport,
  fetchActiveReportsCatalog,
  fetchActiveReportsPage,
  fetchOwnerPrivateVerificationDetails,
  fetchReportById,
  fetchUserReports,
  invalidateActiveReportsCache,
  updateOwnerReportStatus,
} from './firestore/reportsRepo.ts';
export {
  attachVerificationChallengeToMatch,
  attachVisualComparisonToMatch,
  createCandidateMatchRecord,
  dismissCandidateMatch,
  fetchMatchAgentEvents,
  fetchMutualHandoffContacts,
  logAgentEvent,
  logAgentEventsBatch,
  markMatchRecovered,
  recordMatchVerificationOutcome,
  recordParticipantConsent,
  resolveConsentTransition,
  subscribeUserMatches,
} from './firestore/matchesRepo.ts';
export {
  deleteNotification,
  dispatchNotification,
  markAllNotificationsRead,
  markNotificationRead,
  subscribeUserNotifications,
} from './firestore/notificationsRepo.ts';
export {
  createModerationFlag,
  fetchAdminReports,
  fetchAllModerationFlags,
  resolveModerationAction,
} from './firestore/moderationRepo.ts';
