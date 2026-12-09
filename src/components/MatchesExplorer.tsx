import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { Flag, Loader2, RefreshCw, ScanSearch, Search, Sparkles, X } from 'lucide-react';
import {
  ITEM_CATEGORIES,
  type CandidateMatch,
  type ItemCategory,
  type ItemReport,
  type MatchEvaluationResult,
  type ModerationReason,
  type ReportType,
} from '../shared/types.ts';
import {
  createModerationFlag,
  fetchActiveReportsCatalog,
} from '../lib/firestoreService.ts';
import { createAndNotifyRecoveryCase } from '../lib/recoveryWorkflow.ts';
import { evaluateMatchesOnServer, runRecoveryAgent } from '../lib/apiClient.ts';
import { formatAppError } from '../lib/errorUtils.ts';
import { isSafeImagePreviewUrl } from '../shared/validation.ts';
import { ScoreBreakdownPanel } from './ScoreBreakdownPanel.tsx';
import { AuthGateCard } from './ui/AuthGateCard.tsx';
import { FeedbackBanner } from './ui/FeedbackBanner.tsx';

interface MatchesExplorerProps {
  user: User | null;
  userReports: ItemReport[];
  matches: CandidateMatch[];
  onSignIn: () => void;
  onOpenRecoveryMatch: (matchId: string) => void;
  onOpenReportStudio: (type: ReportType) => void;
}

interface RankedCandidateView {
  counterpart: ItemReport;
  evaluation: MatchEvaluationResult;
}

const PAGE_SIZE = 12;

export function MatchesExplorer({
  user,
  userReports,
  matches,
  onSignIn,
  onOpenRecoveryMatch,
  onOpenReportStudio,
}: MatchesExplorerProps) {
  const [filterType, setFilterType] = useState<'all' | ReportType>('all');
  const [filterCategory, setFilterCategory] = useState<'all' | ItemCategory>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  // Single cached active catalog prevents redundant Firestore queries on every filter toggle
  const [catalog, setCatalog] = useState<ItemReport[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Selected user report for candidate matching
  const [selectedSourceId, setSelectedSourceId] = useState('');
  const [matchingBusy, setMatchingBusy] = useState(false);
  const [rankedResults, setRankedResults] = useState<RankedCandidateView[]>([]);
  const [agentNote, setAgentNote] = useState<string | null>(null);
  const [lastAgentTools, setLastAgentTools] = useState<
    { toolName: string; actionSummary: string; stageAfter: CandidateMatch['stage'] }[]
  >([]);
  const [creatingMatchFor, setCreatingMatchFor] = useState<string | null>(null);

  // Flag suspicious report modal state & keyboard focus refs
  const [flagTarget, setFlagTarget] = useState<ItemReport | null>(null);
  const [flagReason, setFlagReason] = useState<ModerationReason>('suspicious_claim');
  const [flagDetails, setFlagDetails] = useState('');
  const [flagBusy, setFlagBusy] = useState(false);
  const [flagSuccess, setFlagSuccess] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);

  const openFlagModal = useCallback((report: ItemReport) => {
    lastFocusedRef.current = document.activeElement as HTMLElement | null;
    setFlagTarget(report);
  }, []);

  const closeFlagModal = useCallback(() => {
    setFlagTarget(null);
    requestAnimationFrame(() => {
      lastFocusedRef.current?.focus();
    });
  }, []);

  // Accessible dialog keyboard behavior: initial focus, Escape close, and Tab focus trap
  useEffect(() => {
    if (!flagTarget) return;
    const container = dialogRef.current;
    if (!container) return;

    const getFocusable = () =>
      Array.from(
        container.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );

    const focusables = getFocusable();
    focusables[0]?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeFlagModal();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = getFocusable();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [flagTarget, closeFlagModal]);

  useEffect(() => {
    if (!selectedSourceId && userReports.length > 0) {
      setSelectedSourceId(userReports[0].id);
    }
  }, [userReports, selectedSourceId]);

  const loadCatalog = useCallback(
    async (forceRefresh = false) => {
      if (!user) return;
      setLoading(true);
      setError(null);
      try {
        const active = await fetchActiveReportsCatalog({ forceRefresh });
        setCatalog(active);
      } catch (err) {
        setError(formatAppError(err, 'Unable to load reports.'));
      } finally {
        setLoading(false);
      }
    },
    [user],
  );

  useEffect(() => {
    void loadCatalog(false);
  }, [loadCatalog]);

  const filteredCatalog = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return catalog.filter((r) => {
      if (filterType !== 'all' && r.reportType !== filterType) return false;
      if (filterCategory !== 'all' && r.category !== filterCategory) return false;
      if (!q) return true;
      return (
        r.title.toLowerCase().includes(q) ||
        r.description.toLowerCase().includes(q) ||
        r.locationZone.toLowerCase().includes(q) ||
        r.approximateLocation.toLowerCase().includes(q)
      );
    });
  }, [catalog, filterType, filterCategory, searchTerm]);

  const visibleCatalog = useMemo(
    () => filteredCatalog.slice(0, visibleCount),
    [filteredCatalog, visibleCount],
  );
  const hasMore = visibleCount < filteredCatalog.length;

  const existingMatchLookup = useMemo(() => {
    const map = new Map<string, CandidateMatch>();
    for (const m of matches) {
      if (m.stage !== 'dismissed') {
        map.set(`${m.lostReportId}:${m.foundReportId}`, m);
      }
    }
    return map;
  }, [matches]);

  if (!user) {
    return (
      <AuthGateCard
        title="Sign in to search and rank candidate matches"
        description="Real user reports are protected behind authenticated access so contact information and private verification envelopes remain secure."
        onSignIn={onSignIn}
      />
    );
  }

  const findExistingMatch = (
    source: ItemReport,
    counterpart: ItemReport,
  ): CandidateMatch | undefined => {
    const lostId = source.reportType === 'lost' ? source.id : counterpart.id;
    const foundId = source.reportType === 'found' ? source.id : counterpart.id;
    return existingMatchLookup.get(`${lostId}:${foundId}`);
  };

  const handleRunCandidateMatching = async (useAgent: boolean) => {
    const source = userReports.find((r) => r.id === selectedSourceId);
    if (!source) {
      setError('Select one of your filed reports first.');
      return;
    }

    setMatchingBusy(true);
    setError(null);
    setAgentNote(null);
    setLastAgentTools([]);

    try {
      const oppositeType: ReportType = source.reportType === 'lost' ? 'found' : 'lost';
      const active = catalog.length > 0 ? catalog : await fetchActiveReportsCatalog();
      const eligible = active
        .filter((c) => c.reportType === oppositeType && c.id !== source.id)
        .slice(0, 30);

      if (eligible.length === 0) {
        setRankedResults([]);
        setAgentNote(
          `No open ${oppositeType} reports are currently listed to compare against "${source.title}".`,
        );
        return;
      }

      if (useAgent) {
        const agentRes = await runRecoveryAgent({
          trigger: 'match_evaluated',
          sourceReport: source,
          counterpartReports: eligible,
        });
        setAgentNote(agentRes.agentSummary);
        setLastAgentTools(
          agentRes.executedTools.slice(0, 4).map((t) => ({
            toolName: t.toolName,
            actionSummary: t.actionSummary,
            stageAfter: t.stageAfter,
          })),
        );
        const byId = new Map(eligible.map((e) => [e.id, e]));
        const mapped: RankedCandidateView[] = agentRes.rankedCandidates
          .map((rc) => {
            const rep = byId.get(rc.counterpartReportId);
            return rep ? { counterpart: rep, evaluation: rc.evaluation } : null;
          })
          .filter((x): x is RankedCandidateView => x !== null);
        setRankedResults(mapped);
      } else {
        // Single bidirectional server request for BOTH lost and found reports (zero N+1 calls!)
        const ranked = await evaluateMatchesOnServer(source, eligible);
        const byId = new Map(eligible.map((e) => [e.id, e]));
        const mapped: RankedCandidateView[] = ranked
          .map((r) => {
            const rep = byId.get(r.counterpartReportId);
            return rep ? { counterpart: rep, evaluation: r.evaluation } : null;
          })
          .filter((x): x is RankedCandidateView => x !== null);
        setRankedResults(mapped);
      }
    } catch (err) {
      setError(formatAppError(err, 'Candidate matching failed.'));
    } finally {
      setMatchingBusy(false);
    }
  };

  const handleOpenRecoveryCase = async (candidate: RankedCandidateView) => {
    const source = userReports.find((r) => r.id === selectedSourceId);
    if (!source) return;

    const existing = findExistingMatch(source, candidate.counterpart);
    if (existing) {
      onOpenRecoveryMatch(existing.id);
      return;
    }

    setCreatingMatchFor(candidate.counterpart.id);
    setError(null);
    try {
      const lostRep = source.reportType === 'lost' ? source : candidate.counterpart;
      const foundRep = source.reportType === 'found' ? source : candidate.counterpart;

      // Reuse already-executed agent tools/summary when available instead of firing a duplicate AI call
      const summary =
        agentNote ||
        `Candidate match created with alignment score ${candidate.evaluation.score}/100 (${candidate.evaluation.band}). Private ownership verification required before contact exchange.`;
      const steps =
        lastAgentTools.length > 0
          ? lastAgentTools
          : [
              {
                toolName: 'search_and_rank_candidates',
                actionSummary: `Linked candidate "${lostRep.title}" with "${foundRep.title}" (alignment ${candidate.evaluation.score}/100).`,
                stageAfter: 'candidate' as const,
              },
            ];

      const { matchId } = await createAndNotifyRecoveryCase({
        actorUid: user.uid,
        lostReport: lostRep,
        foundReport: foundRep,
        counterpartReport: candidate.counterpart,
        evaluation: candidate.evaluation,
        agentSummary: summary,
        agentSteps: steps,
        notificationStyle: 'manual',
      });

      onOpenRecoveryMatch(matchId);
    } catch (err) {
      setError(formatAppError(err, 'Could not create recovery case.'));
    } finally {
      setCreatingMatchFor(null);
    }
  };

  const handleSubmitFlag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!flagTarget || flagDetails.trim().length < 5) return;
    setFlagBusy(true);
    try {
      await createModerationFlag({
        reportId: flagTarget.id,
        reporterId: user.uid,
        reason: flagReason,
        details: flagDetails.trim(),
      });
      setFlagSuccess(`Submitted moderation review flag for "${flagTarget.title}".`);
      setFlagDetails('');
      closeFlagModal();
    } catch (err) {
      setError(formatAppError(err, 'Failed to submit report flag.'));
    } finally {
      setFlagBusy(false);
    }
  };

  const selectedSource = userReports.find((r) => r.id === selectedSourceId);

  return (
    <section
      aria-labelledby="matches-explorer-heading"
      className="max-w-7xl mx-auto px-4 sm:px-6 py-10 space-y-10"
    >
      <div className="space-y-1.5">
        <h1 id="matches-explorer-heading" className="font-display text-3xl font-bold text-white">
          Find Candidate Matches
        </h1>
        <p className="text-sm text-slate-400">
          Compare your report against live opposite-type reports using deterministic hybrid scoring
          or the Autonomous Recovery Agent. Scores indicate attribute similarity only, never
          confirmed ownership.
        </p>
      </div>

      {/* Match Runner Panel */}
      <div
        aria-busy={matchingBusy}
        className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 space-y-5"
      >
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="flex-1 max-w-xl space-y-1.5">
            <label
              htmlFor="source-report-select"
              className="block text-xs font-medium text-slate-300"
            >
              Select one of your filed reports to match
            </label>
            {userReports.length === 0 ? (
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <p className="text-sm text-slate-400">You have not filed a live report yet.</p>
                <button
                  type="button"
                  onClick={() => onOpenReportStudio('lost')}
                  className="px-3.5 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 rounded-lg hover:bg-cyan-300 transition-colors min-h-[44px]"
                >
                  File a Lost or Found Report
                </button>
              </div>
            ) : (
              <select
                id="source-report-select"
                value={selectedSourceId}
                onChange={(e) => setSelectedSourceId(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white focus:border-cyan-400 min-h-[44px]"
              >
                {userReports.map((r) => (
                  <option key={r.id} value={r.id}>
                    [{r.reportType.toUpperCase()}] {r.title} — {r.locationZone}
                  </option>
                ))}
              </select>
            )}
          </div>

          {userReports.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <button
                type="button"
                disabled={matchingBusy}
                aria-busy={matchingBusy}
                onClick={() => handleRunCandidateMatching(false)}
                className="px-4 py-2.5 text-xs font-medium text-white bg-[#131C31] border border-slate-700 rounded-lg hover:border-cyan-400/60 transition-colors inline-flex items-center gap-2 min-h-[44px] disabled:opacity-50"
              >
                {matchingBusy ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <ScanSearch className="w-4 h-4 text-cyan-400" aria-hidden="true" />
                )}
                <span>Run Deterministic Ranking</span>
              </button>
              <button
                type="button"
                disabled={matchingBusy}
                aria-busy={matchingBusy}
                onClick={() => handleRunCandidateMatching(true)}
                className="px-4 py-2.5 text-xs font-semibold text-slate-950 bg-cyan-400 rounded-lg hover:bg-cyan-300 transition-colors inline-flex items-center gap-2 min-h-[44px] disabled:opacity-50"
              >
                {matchingBusy ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="w-4 h-4" aria-hidden="true" />
                )}
                <span>Run Autonomous Agent</span>
              </button>
            </div>
          )}
        </div>

        {agentNote && (
          <div
            role="status"
            aria-live="polite"
            className="p-4 rounded-lg bg-[#080D1A] border border-violet-500/30 text-xs text-slate-300 leading-relaxed"
          >
            <span className="font-semibold text-violet-300">Agent summary: </span>
            {agentNote}
          </div>
        )}

        {error && (
          <FeedbackBanner variant="error" message={error} onDismiss={() => setError(null)} />
        )}

        {flagSuccess && (
          <FeedbackBanner
            variant="success"
            message={flagSuccess}
            onDismiss={() => setFlagSuccess(null)}
          />
        )}

        {rankedResults.length > 0 && (
          <div className="space-y-6 pt-4 border-t border-slate-800">
            <h2 className="text-base font-semibold text-white">
              Ranked Candidate Matches ({rankedResults.length})
            </h2>
            <div className="space-y-6">
              {rankedResults.map(({ counterpart, evaluation }) => {
                const existingCase = selectedSource
                  ? findExistingMatch(selectedSource, counterpart)
                  : undefined;
                return (
                  <article
                    key={counterpart.id}
                    className="bg-[#080D1A] border border-slate-800 rounded-xl p-5 sm:p-6 space-y-5"
                  >
                    <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
                      <div className="flex items-start gap-4 min-w-0">
                        {isSafeImagePreviewUrl(counterpart.imagePreviewUrl) && (
                          <img
                            src={counterpart.imagePreviewUrl}
                            alt={counterpart.title}
                            className="w-20 h-20 rounded-lg object-cover border border-slate-800 shrink-0"
                          />
                        )}
                        <div className="space-y-1 min-w-0">
                          <p className="text-xs font-mono text-slate-400 truncate">
                            {counterpart.reportType.toUpperCase()} · {counterpart.locationZone} ·{' '}
                            {new Date(counterpart.eventDate).toLocaleDateString()}
                          </p>
                          <h3 className="text-base font-semibold text-white break-words">
                            {counterpart.title}
                          </h3>
                          <p className="text-xs text-slate-400 line-clamp-2 max-w-2xl">
                            {counterpart.description}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={creatingMatchFor === counterpart.id}
                          aria-busy={creatingMatchFor === counterpart.id}
                          onClick={() => handleOpenRecoveryCase({ counterpart, evaluation })}
                          className="px-4 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 rounded-lg hover:bg-cyan-300 transition-colors min-h-[44px] disabled:opacity-50 whitespace-nowrap"
                        >
                          {creatingMatchFor === counterpart.id
                            ? 'Creating case...'
                            : existingCase
                              ? 'Open Existing Recovery Case'
                              : evaluation.band === 'contradicted'
                                ? 'Inspect anyway in Recovery'
                                : 'Start Recovery & Verification'}
                        </button>
                        <button
                          type="button"
                          onClick={() => openFlagModal(counterpart)}
                          aria-label={`Flag suspicious report ${counterpart.title}`}
                          className="p-2 text-slate-400 hover:text-rose-400 border border-slate-800 rounded-lg min-h-[44px] min-w-[44px] flex items-center justify-center"
                        >
                          <Flag className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    <ScoreBreakdownPanel evaluation={evaluation} />
                  </article>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Live Active Reports Catalog */}
      <section aria-labelledby="active-reports-heading" className="space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <h2
              id="active-reports-heading"
              className="font-display text-xl font-semibold text-white"
            >
              Active Community Reports
            </h2>
            <button
              type="button"
              onClick={() => void loadCatalog(true)}
              disabled={loading}
              aria-busy={loading}
              aria-label="Refresh active reports"
              className="p-2 text-slate-400 hover:text-white border border-slate-800 rounded-lg min-h-[44px] min-w-[44px] flex items-center justify-center disabled:opacity-50"
            >
              <RefreshCw
                className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
            <p role="status" aria-live="polite" className="text-xs text-slate-400">
              Showing {visibleCatalog.length} of {filteredCatalog.length} active reports
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative w-full sm:w-64">
              <Search
                className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchTerm}
                onChange={(e) => {
                  setSearchTerm(e.target.value);
                  setVisibleCount(PAGE_SIZE);
                }}
                placeholder="Filter by title or location..."
                aria-label="Filter active reports"
                className="w-full pl-9 pr-3.5 py-2 text-xs bg-[#0F172A] border border-slate-800 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400 min-h-[44px]"
              />
            </div>

            <div
              role="group"
              aria-label="Filter by report type"
              className="inline-flex p-1 bg-[#0F172A] border border-slate-800 rounded-lg"
            >
              {(['all', 'lost', 'found'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={filterType === t}
                  onClick={() => {
                    setFilterType(t);
                    setVisibleCount(PAGE_SIZE);
                  }}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors min-h-[36px] ${
                    filterType === t
                      ? 'bg-cyan-400/15 text-cyan-200'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {t === 'all' ? 'All' : t === 'lost' ? 'Lost' : 'Found'}
                </button>
              ))}
            </div>

            <select
              aria-label="Filter by category"
              value={filterCategory}
              onChange={(e) => {
                setFilterCategory(e.target.value as 'all' | ItemCategory);
                setVisibleCount(PAGE_SIZE);
              }}
              className="px-3 py-2 text-xs bg-[#0F172A] border border-slate-800 rounded-lg text-slate-200 focus:border-cyan-400 min-h-[44px]"
            >
              <option value="all">All categories</option>
              {ITEM_CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {loading && catalog.length === 0 ? (
          <div
            role="status"
            aria-label="Loading active reports"
            className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5"
          >
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="h-48 bg-[#0F172A] border border-slate-800 rounded-xl p-5 space-y-3 animate-pulse"
              >
                <div className="h-3 w-28 bg-slate-800 rounded" />
                <div className="h-5 w-3/4 bg-slate-800 rounded" />
                <div className="h-3 w-full bg-slate-800/80 rounded" />
                <div className="h-3 w-2/3 bg-slate-800/80 rounded" />
              </div>
            ))}
          </div>
        ) : visibleCatalog.length === 0 ? (
          <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-10 text-center space-y-3">
            <p className="text-sm font-medium text-white">No live reports match your filters yet</p>
            <p className="text-xs text-slate-400">
              File a Lost or Found report to populate live matching (fictional demo cases remain
              strictly separated on the Overview page).
            </p>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {visibleCatalog.map((rep) => (
                <article
                  key={rep.id}
                  className="bg-[#0F172A] border border-slate-800 rounded-xl p-5 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-3 min-w-0">
                    {isSafeImagePreviewUrl(rep.imagePreviewUrl) && (
                      <img
                        src={rep.imagePreviewUrl}
                        alt={rep.title}
                        loading="lazy"
                        className="w-full h-36 object-cover rounded-lg border border-slate-800"
                      />
                    )}
                    <div className="text-xs text-slate-400 flex items-center gap-2 font-mono">
                      <span
                        className={
                          rep.reportType === 'lost' ? 'text-cyan-300' : 'text-violet-300'
                        }
                      >
                        {rep.reportType.toUpperCase()}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">{rep.locationZone}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums shrink-0">
                        {new Date(rep.eventDate).toLocaleDateString()}
                      </span>
                    </div>
                    <h3 className="text-base font-semibold text-white leading-snug break-words">
                      {rep.title}
                    </h3>
                    <p className="text-xs text-slate-400 line-clamp-3 leading-relaxed">
                      {rep.description}
                    </p>
                    <p className="text-xs text-slate-400 truncate">
                      Color: {rep.fingerprint.primaryColor} · Brand: {rep.fingerprint.visibleBrand}
                    </p>
                  </div>

                  <div className="flex items-center justify-between pt-3 border-t border-slate-800/80 text-xs">
                    <span className="text-slate-400 truncate">By {rep.ownerAlias}</span>
                    {rep.ownerId !== user.uid && (
                      <button
                        type="button"
                        onClick={() => openFlagModal(rep)}
                        aria-label={`Flag suspicious report ${rep.title}`}
                        className="text-slate-400 hover:text-rose-400 transition-colors inline-flex items-center gap-1 min-h-[44px] px-2 rounded-md shrink-0"
                      >
                        <Flag className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Flag</span>
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>

            {hasMore && (
              <div className="flex justify-center pt-2">
                <button
                  type="button"
                  onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
                  className="px-5 py-2.5 text-xs font-medium text-slate-200 bg-[#0F172A] border border-slate-700 rounded-lg hover:border-slate-500 transition-colors min-h-[44px]"
                >
                  Load more reports ({filteredCatalog.length - visibleCount} remaining)
                </button>
              </div>
            )}
          </>
        )}
      </section>

      {/* Flag Suspicious Report Modal */}
      {flagTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="flag-modal-title"
          aria-describedby="flag-modal-target"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeFlagModal();
          }}
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        >
          <div
            ref={dialogRef}
            className="max-w-md w-full bg-[#0F172A] border border-slate-700 rounded-xl p-6 space-y-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="flag-modal-title" className="text-lg font-semibold text-white">
                  Flag suspicious report
                </h2>
                <p id="flag-modal-target" className="text-xs text-slate-400 mt-1">
                  {flagTarget.title}
                </p>
              </div>
              <button
                type="button"
                onClick={closeFlagModal}
                aria-label="Close flag report dialog"
                className="p-2 text-slate-400 hover:text-white rounded-lg min-h-[44px] min-w-[44px] flex items-center justify-center shrink-0"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <form onSubmit={handleSubmitFlag} className="space-y-4">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-300">Reason</span>
                <select
                  value={flagReason}
                  onChange={(e) => setFlagReason(e.target.value as ModerationReason)}
                  className="w-full px-3 py-2 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white min-h-[44px]"
                >
                  <option value="suspicious_claim">Suspicious claim or scam indicator</option>
                  <option value="false_report">Likely false or fabricated report</option>
                  <option value="duplicate_spam">Duplicate or spam listing</option>
                  <option value="pii_exposure">Exposed personal contact / ID info</option>
                  <option value="inappropriate_image">Inappropriate photograph</option>
                </select>
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-300">Moderation details *</span>
                <textarea
                  required
                  aria-required="true"
                  minLength={5}
                  maxLength={600}
                  rows={3}
                  value={flagDetails}
                  onChange={(e) => setFlagDetails(e.target.value)}
                  placeholder="Describe why an administrator should review this report."
                  className="w-full px-3 py-2 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400"
                />
              </label>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={closeFlagModal}
                  className="px-4 py-2 text-xs font-medium text-slate-300 hover:text-white min-h-[44px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={flagBusy}
                  aria-busy={flagBusy}
                  className="px-4 py-2 text-xs font-semibold text-white bg-rose-600 rounded-lg hover:bg-rose-500 transition-colors min-h-[44px] disabled:opacity-50"
                >
                  {flagBusy ? 'Submitting...' : 'Submit Flag'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
