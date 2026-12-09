import { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import { ShieldAlert } from 'lucide-react';
import type { ItemReport, ModerationFlag, ReportStatus } from '../shared/types.ts';
import {
  dispatchNotification,
  fetchAdminReports,
  fetchAllModerationFlags,
  resolveModerationAction,
} from '../lib/firestoreService.ts';
import { formatAppError } from '../lib/errorUtils.ts';
import { FeedbackBanner } from './ui/FeedbackBanner.tsx';

interface AdminModerationProps {
  user: User | null;
  isAdmin: boolean;
}

export function AdminModeration({ user, isAdmin }: AdminModerationProps) {
  const [flags, setFlags] = useState<ModerationFlag[]>([]);
  const [reports, setReports] = useState<ItemReport[]>([]);
  const [loading, setLoading] = useState(false);
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadModerationQueue = useCallback(async () => {
    if (!user || !isAdmin) return;
    setLoading(true);
    setError(null);
    try {
      const [flagList, reportList] = await Promise.all([
        fetchAllModerationFlags(),
        fetchAdminReports(),
      ]);
      setFlags(flagList);
      setReports(reportList);
    } catch (err) {
      setError(formatAppError(err, 'Unable to load moderation queue.'));
    } finally {
      setLoading(false);
    }
  }, [user, isAdmin]);

  useEffect(() => {
    void loadModerationQueue();
  }, [loadModerationQueue]);

  const reportsById = useMemo(
    () => new Map(reports.map((report) => [report.id, report])),
    [reports],
  );

  if (!user || !isAdmin) {
    return (
      <section className="max-w-3xl mx-auto px-4 sm:px-6 py-16">
        <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-8 text-center space-y-3">
          <h1 className="font-display text-xl font-semibold text-white">
            Administrator authorization required
          </h1>
          <p className="text-sm text-slate-400">
            Moderation tools are enforced by Cloud Firestore security rules and restricted to
            verified administrator accounts.
          </p>
        </div>
      </section>
    );
  }

  const handleAction = async (
    flag: ModerationFlag,
    flagStatus: 'dismissed' | 'action_taken',
    reportStatus: ReportStatus,
  ) => {
    const targetReport = reportsById.get(flag.reportId);
    const note =
      (decisionNotes[flag.id] ?? '').trim() ||
      (flagStatus === 'dismissed'
        ? 'Reviewed and dismissed; report remains active.'
        : `Report updated to "${reportStatus}" following suspicious activity review.`);

    setBusyId(flag.id);
    setError(null);
    setStatusMsg(null);
    try {
      await resolveModerationAction({
        flagId: flag.id,
        reportId: flag.reportId,
        flagStatus,
        reportStatus,
        nextFlagCount: (targetReport?.flagCount ?? 0) + (flagStatus === 'action_taken' ? 1 : 0),
        adminDecision: note,
      });

      if (targetReport && flagStatus === 'action_taken') {
        await dispatchNotification({
          recipientId: targetReport.ownerId,
          senderId: user.uid,
          reportId: targetReport.id,
          type: 'moderation_alert',
          title: `Report moderation update (${reportStatus})`,
          message: `An administrator updated "${targetReport.title}" to "${reportStatus}": ${note}`,
        });
      }

      setStatusMsg(`Moderation action saved for report ${flag.reportId}.`);
      await loadModerationQueue();
    } catch (err) {
      setError(formatAppError(err, 'Moderation update failed.'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      aria-labelledby="admin-moderation-heading"
      className="max-w-7xl mx-auto px-4 sm:px-6 py-10 space-y-8"
    >
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 id="admin-moderation-heading" className="font-display text-3xl font-bold text-white">
            Admin Moderation &amp; Suspicious Reports
          </h1>
          <p className="text-sm text-slate-400">
            Review community-flagged reports, inspect suspicious claims, and restrict harmful or
            PII-exposing listings.
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          aria-busy={loading}
          onClick={() => void loadModerationQueue()}
          className="px-4 py-2 text-xs font-medium text-slate-200 bg-[#0F172A] border border-slate-700 rounded-lg hover:border-slate-500 min-h-[44px] disabled:opacity-50"
        >
          Refresh queue
        </button>
      </div>

      {statusMsg && (
        <FeedbackBanner variant="success" message={statusMsg} onDismiss={() => setStatusMsg(null)} />
      )}

      {error && <FeedbackBanner variant="error" message={error} onDismiss={() => setError(null)} />}

      <div
        aria-busy={loading}
        className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 space-y-5"
      >
        <div className="flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-rose-400" aria-hidden="true" />
          <h2 className="text-base font-semibold text-white">
            Flagged Report Queue ({flags.length})
          </h2>
        </div>

        {loading ? (
          <p role="status" aria-live="polite" className="text-xs text-slate-400 py-6">
            Loading moderation queue...
          </p>
        ) : flags.length === 0 ? (
          <p className="text-xs text-slate-400 py-6">
            No suspicious report flags in the queue right now.
          </p>
        ) : (
          <div className="divide-y divide-slate-800">
            {flags.map((flag) => {
              const linked = reportsById.get(flag.reportId);
              const noteInputId = `moderation-note-${flag.id}`;
              return (
                <article key={flag.id} className="py-5 first:pt-0 last:pb-0 space-y-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div>
                      <p className="text-xs font-mono text-rose-300">
                        {flag.reason} · Flag status: {flag.status}
                      </p>
                      <h3 className="text-sm font-semibold text-white mt-0.5">
                        {linked ? linked.title : `Report ID: ${flag.reportId}`}
                      </h3>
                    </div>
                    {linked && (
                      <span className="text-xs font-mono text-slate-400">
                        Report status: {linked.status} · Flags: {linked.flagCount}
                      </span>
                    )}
                  </div>

                  <p className="text-xs text-slate-300 leading-relaxed">{flag.details}</p>

                  {flag.status === 'open' ? (
                    <div className="space-y-3 pt-2">
                      <div className="space-y-1.5 max-w-xl">
                        <label
                          htmlFor={noteInputId}
                          className="block text-xs font-medium text-slate-300"
                        >
                          Moderation decision note (optional)
                        </label>
                        <input
                          id={noteInputId}
                          type="text"
                          maxLength={500}
                          value={decisionNotes[flag.id] ?? ''}
                          onChange={(e) =>
                            setDecisionNotes((prev) => ({ ...prev, [flag.id]: e.target.value }))
                          }
                          placeholder="Optional moderation rationale..."
                          className="w-full px-3 py-2 text-xs bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 min-h-[44px]"
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          disabled={busyId === flag.id}
                          aria-busy={busyId === flag.id}
                          onClick={() => void handleAction(flag, 'dismissed', 'open')}
                          className="px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#131C31] border border-slate-700 rounded-lg hover:border-slate-500 min-h-[44px] disabled:opacity-50"
                        >
                          Dismiss Flag
                        </button>
                        <button
                          type="button"
                          disabled={busyId === flag.id}
                          aria-busy={busyId === flag.id}
                          onClick={() => void handleAction(flag, 'action_taken', 'flagged')}
                          className="px-3.5 py-2 text-xs font-semibold text-slate-950 bg-amber-400 rounded-lg hover:bg-amber-300 min-h-[44px] disabled:opacity-50"
                        >
                          Quarantine (Flagged)
                        </button>
                        <button
                          type="button"
                          disabled={busyId === flag.id}
                          aria-busy={busyId === flag.id}
                          onClick={() => void handleAction(flag, 'action_taken', 'removed')}
                          className="px-3.5 py-2 text-xs font-semibold text-white bg-rose-600 rounded-lg hover:bg-rose-500 min-h-[44px] disabled:opacity-50"
                        >
                          Remove Report
                        </button>
                      </div>
                    </div>
                  ) : (
                    flag.adminDecision && (
                      <p className="text-xs text-slate-400">Decision: {flag.adminDecision}</p>
                    )
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
