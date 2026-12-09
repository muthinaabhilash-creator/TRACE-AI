import { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import { Bell, Check, CheckCheck, ExternalLink, Lock, Trash2 } from 'lucide-react';
import type {
  CandidateMatch,
  ItemReport,
  NotificationItem,
  ReportType,
} from '../shared/types.ts';
import {
  deleteNotification,
  getUserPrivateContact,
  markAllNotificationsRead,
  markNotificationRead,
  saveUserPrivateContact,
} from '../lib/firestoreService.ts';
import { formatAppError } from '../lib/errorUtils.ts';
import { AuthGateCard } from './ui/AuthGateCard.tsx';
import { FeedbackBanner } from './ui/FeedbackBanner.tsx';

interface UserDashboardProps {
  user: User | null;
  userReports: ItemReport[];
  matches: CandidateMatch[];
  notifications: NotificationItem[];
  onSignIn: () => void;
  onOpenReport: (type: ReportType) => void;
  onOpenMatch: (matchId: string) => void;
  onGoToMatches: () => void;
}

export function UserDashboard({
  user,
  userReports,
  matches,
  notifications,
  onSignIn,
  onOpenReport,
  onOpenMatch,
  onGoToMatches,
}: UserDashboardProps) {
  const [preferredContact, setPreferredContact] = useState('');
  const [preferredHandoffZone, setPreferredHandoffZone] = useState('');
  const [savingContact, setSavingContact] = useState(false);
  const [contactSavedMsg, setContactSavedMsg] = useState<string | null>(null);
  const [contactError, setContactError] = useState<string | null>(null);
  const [notificationAnnouncement, setNotificationAnnouncement] = useState('');

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    void (async () => {
      try {
        const data = await getUserPrivateContact(user.uid);
        if (!cancelled && data) {
          setPreferredContact(data.preferredContact);
          setPreferredHandoffZone(data.preferredHandoffZone);
        }
      } catch {
        // Ignore if not created yet
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user]);

  const { unreadCount, activeCasesCount, recoveredCount } = useMemo(() => {
    let unread = 0;
    for (const n of notifications) {
      if (!n.read) unread += 1;
    }
    let activeCases = 0;
    let recovered = 0;
    for (const m of matches) {
      if (m.stage === 'recovered') {
        recovered += 1;
      } else if (m.stage !== 'dismissed') {
        activeCases += 1;
      }
    }
    return { unreadCount: unread, activeCasesCount: activeCases, recoveredCount: recovered };
  }, [notifications, matches]);

  if (!user) {
    return (
      <AuthGateCard
        title="Sign in to view your Dashboard"
        description="Manage your filed reports, monitor recovery notifications, and store private handoff preferences isolated from public records."
        onSignIn={onSignIn}
      />
    );
  }

  const handleSaveContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (preferredContact.trim().length < 3) return;
    setSavingContact(true);
    setContactSavedMsg(null);
    setContactError(null);
    try {
      await saveUserPrivateContact(
        user.uid,
        preferredContact.trim(),
        preferredHandoffZone.trim(),
      );
      setContactSavedMsg(
        'Private handoff preference saved (visible only to you until mutual consent).',
      );
    } catch (err) {
      setContactError(formatAppError(err, 'Unable to save private handoff preference.'));
    } finally {
      setSavingContact(false);
    }
  };

  const handleMarkRead = async (id: string, title: string) => {
    await markNotificationRead(id);
    setNotificationAnnouncement(`Marked notification "${title}" as read.`);
  };

  const handleMarkAllRead = async () => {
    const unreadIds = notifications.filter((n) => !n.read).map((n) => n.id);
    await markAllNotificationsRead(unreadIds);
    setNotificationAnnouncement(`Marked all ${unreadIds.length} notifications as read.`);
  };

  const handleDeleteNotification = async (id: string, title: string) => {
    await deleteNotification(id);
    setNotificationAnnouncement(`Deleted notification "${title}".`);
  };

  return (
    <section
      aria-labelledby="dashboard-heading"
      className="max-w-7xl mx-auto px-4 sm:px-6 py-10 space-y-10"
    >
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {notificationAnnouncement}
      </div>

      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <h1 id="dashboard-heading" className="font-display text-3xl font-bold text-white">
            Your Dashboard
          </h1>
          <p className="text-sm text-slate-400 truncate">
            Signed in as {user.displayName || user.email} · {user.email}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => onOpenReport('lost')}
            className="px-4 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 rounded-lg hover:bg-cyan-300 transition-colors min-h-[44px]"
          >
            Report Lost
          </button>
          <button
            type="button"
            onClick={() => onOpenReport('found')}
            className="px-4 py-2 text-xs font-medium text-white bg-[#131C31] border border-slate-700 rounded-lg hover:border-slate-500 transition-colors min-h-[44px]"
          >
            Report Found
          </button>
        </div>
      </div>

      {/* KPI Row */}
      <div aria-label="Account summary metrics" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Your Reports', value: userReports.length },
          { label: 'Active Recovery Cases', value: activeCasesCount },
          { label: 'Unread Notifications', value: unreadCount },
          { label: 'Recovered Items', value: recoveredCount },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="bg-[#0F172A] border border-slate-800 rounded-xl p-5 space-y-1"
          >
            <p className="text-xs text-slate-400">{kpi.label}</p>
            <p className="font-mono text-2xl font-semibold text-white tabular-nums">{kpi.value}</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Notifications Feed */}
        <section
          aria-labelledby="notifications-heading"
          className="lg:col-span-5 bg-[#0F172A] border border-slate-800 rounded-xl p-6 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              id="notifications-heading"
              className="text-base font-semibold text-white inline-flex items-center gap-2"
            >
              <Bell className="w-4 h-4 text-cyan-400" aria-hidden="true" />
              <span>Notifications</span>
            </h2>
            <div className="flex items-center gap-3">
              <span className="text-xs font-mono text-slate-400 tabular-nums">
                {unreadCount} unread
              </span>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => void handleMarkAllRead()}
                  className="text-xs text-cyan-300 hover:text-cyan-200 inline-flex items-center gap-1 min-h-[44px] px-2 rounded-md"
                >
                  <CheckCheck className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Mark all read</span>
                </button>
              )}
            </div>
          </div>

          {notifications.length === 0 ? (
            <p className="text-xs text-slate-400 py-4">
              No recovery alerts yet. Candidate matches and verification requests appear here live.
            </p>
          ) : (
            <ul className="divide-y divide-slate-800/80">
              {notifications.map((ntf) => (
                <li key={ntf.id} className="py-3.5 space-y-2 first:pt-0 last:pb-0">
                  <div className="flex items-start justify-between gap-2">
                    <p
                      className={`text-sm font-medium ${
                        ntf.read ? 'text-slate-400' : 'text-white'
                      }`}
                    >
                      {ntf.title}
                    </p>
                    <div className="flex items-center gap-1 shrink-0">
                      {!ntf.read && (
                        <button
                          type="button"
                          onClick={() => void handleMarkRead(ntf.id, ntf.title)}
                          className="text-xs text-cyan-300 hover:text-cyan-200 inline-flex items-center gap-1 min-h-[44px] px-2 rounded-md"
                        >
                          <Check className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Mark read</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDeleteNotification(ntf.id, ntf.title)}
                        aria-label={`Delete notification ${ntf.title}`}
                        className="text-slate-400 hover:text-rose-400 transition-colors min-h-[44px] min-w-[44px] flex items-center justify-center rounded-md"
                      >
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">{ntf.message}</p>
                  {ntf.matchId && (
                    <button
                      type="button"
                      onClick={() => {
                        if (!ntf.read) void handleMarkRead(ntf.id, ntf.title);
                        onOpenMatch(ntf.matchId!);
                      }}
                      className="text-xs font-medium text-violet-300 hover:text-violet-200 inline-flex items-center gap-1 min-h-[44px] pr-2 rounded-md"
                    >
                      <span>Open in Recovery Center</span>
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* User Reports Table + Isolated Private Contact */}
        <div className="lg:col-span-7 space-y-6">
          <section
            aria-labelledby="filed-reports-heading"
            className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between gap-3">
              <h2 id="filed-reports-heading" className="text-base font-semibold text-white">
                Your Filed Reports
              </h2>
              <button
                type="button"
                onClick={onGoToMatches}
                className="text-xs text-cyan-300 hover:text-cyan-200 min-h-[44px] px-2 rounded-md"
              >
                Run matching
              </button>
            </div>

            {userReports.length === 0 ? (
              <p className="text-xs text-slate-400 py-4">
                You have no reports yet. Use Report Lost or Report Found above to get started.
              </p>
            ) : (
              <>
                {/* Mobile stacked card view (< md) */}
                <ul className="md:hidden space-y-3" aria-label="Your filed lost and found reports">
                  {userReports.map((rep) => (
                    <li
                      key={rep.id}
                      className="bg-[#080D1A] border border-slate-800 rounded-lg p-4 space-y-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2 font-mono">
                        <span className="text-slate-300 uppercase">{rep.reportType}</span>
                        <span className="text-cyan-300">{rep.status}</span>
                      </div>
                      <p className="text-sm font-medium text-white break-words">{rep.title}</p>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-slate-400">
                        <span>{rep.locationZone}</span>
                        <span>
                          Private clues: {rep.hasPrivateVerification ? 'Sealed' : 'None'}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>

                {/* Tablet & Desktop semantic data table (>= md) */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <caption className="sr-only">Your filed lost and found reports</caption>
                    <thead>
                      <tr className="border-b border-slate-800 text-xs text-slate-400">
                        <th scope="col" className="py-2.5 pr-4 font-medium">
                          Item
                        </th>
                        <th scope="col" className="py-2.5 pr-4 font-medium">
                          Type
                        </th>
                        <th scope="col" className="py-2.5 pr-4 font-medium">
                          Zone
                        </th>
                        <th scope="col" className="py-2.5 pr-4 font-medium">
                          Private Clues
                        </th>
                        <th scope="col" className="py-2.5 font-medium text-right">
                          Status
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70 text-xs">
                      {userReports.map((rep) => (
                        <tr key={rep.id} className="hover:bg-slate-800/30">
                          <td className="py-3 pr-4 font-medium text-white max-w-[220px] truncate">
                            {rep.title}
                          </td>
                          <td className="py-3 pr-4 font-mono text-slate-300 uppercase">
                            {rep.reportType}
                          </td>
                          <td className="py-3 pr-4 text-slate-400">{rep.locationZone}</td>
                          <td className="py-3 pr-4 text-slate-400">
                            {rep.hasPrivateVerification ? 'Sealed' : 'None'}
                          </td>
                          <td className="py-3 font-mono text-right text-cyan-300">{rep.status}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>

          {/* Isolated Private Contact Settings */}
          <section
            aria-labelledby="private-handoff-heading"
            className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 space-y-4"
          >
            <div className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-violet-400" aria-hidden="true" />
              <h2 id="private-handoff-heading" className="text-base font-semibold text-white">
                Isolated Private Handoff Preferences
              </h2>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              Stored in your private Firestore subcollection (readable only by you). Never exposed
              on public reports and only shared after private verification and mutual consent.
            </p>
            <form onSubmit={handleSaveContact} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-300">Preferred contact *</span>
                  <input
                    type="text"
                    required
                    aria-required="true"
                    minLength={3}
                    maxLength={240}
                    value={preferredContact}
                    onChange={(e) => setPreferredContact(e.target.value)}
                    placeholder="e.g., preferred email or relay phone"
                    className="w-full px-3.5 py-2 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400 min-h-[44px]"
                  />
                </label>
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-300">
                    Preferred safe meeting zone
                  </span>
                  <input
                    type="text"
                    maxLength={160}
                    value={preferredHandoffZone}
                    onChange={(e) => setPreferredHandoffZone(e.target.value)}
                    placeholder="e.g., Central Station Security Desk"
                    className="w-full px-3.5 py-2 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400 min-h-[44px]"
                  />
                </label>
              </div>
              <div className="space-y-3">
                <button
                  type="submit"
                  disabled={savingContact}
                  aria-busy={savingContact}
                  className="px-4 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 rounded-lg hover:bg-cyan-300 transition-colors min-h-[44px]"
                >
                  {savingContact ? 'Saving...' : 'Save Private Preference'}
                </button>
                {contactSavedMsg && (
                  <FeedbackBanner
                    variant="success"
                    message={contactSavedMsg}
                    onDismiss={() => setContactSavedMsg(null)}
                  />
                )}
                {contactError && (
                  <FeedbackBanner
                    variant="error"
                    message={contactError}
                    onDismiss={() => setContactError(null)}
                  />
                )}
              </div>
            </form>
          </section>
        </div>
      </div>
    </section>
  );
}
