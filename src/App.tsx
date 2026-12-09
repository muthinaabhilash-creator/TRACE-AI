import { Suspense, lazy, useEffect, useState } from 'react';
import { Bell } from 'lucide-react';
import { markNotificationRead } from './lib/firestoreService.ts';
import type { AppView, ReportType } from './shared/types.ts';
import { useAuthAndWorkspace } from './hooks/useAuthAndWorkspace.ts';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { TopNav } from './components/TopNav.tsx';
import { LandingPage } from './components/LandingPage.tsx';
import { FeedbackBanner } from './components/ui/FeedbackBanner.tsx';
import { ViewSkeleton } from './components/ui/ViewSkeleton.tsx';

const ReportStudio = lazy(() =>
  import('./components/ReportStudio.tsx').then((m) => ({ default: m.ReportStudio })),
);
const MatchesExplorer = lazy(() =>
  import('./components/MatchesExplorer.tsx').then((m) => ({ default: m.MatchesExplorer })),
);
const RecoveryCenter = lazy(() =>
  import('./components/RecoveryCenter.tsx').then((m) => ({ default: m.RecoveryCenter })),
);
const UserDashboard = lazy(() =>
  import('./components/UserDashboard.tsx').then((m) => ({ default: m.UserDashboard })),
);
const AdminModeration = lazy(() =>
  import('./components/AdminModeration.tsx').then((m) => ({ default: m.AdminModeration })),
);

const VIEW_TITLE: Record<AppView, string> = {
  landing: 'Overview — TRACE AI Lost & Found Detective Platform',
  report: 'File a Report — TRACE AI',
  matches: 'Find Matches — TRACE AI',
  recovery: 'Recovery Center — TRACE AI',
  dashboard: 'Your Dashboard — TRACE AI',
  admin: 'Admin Moderation — TRACE AI',
};

function TraceAiApp() {
  const {
    authReady,
    user,
    isAdmin,
    authBusy,
    authError,
    setAuthError,
    userReports,
    matches,
    notifications,
    unreadCount,
    latestUnread,
    refreshUserReports,
    handleSignIn,
    handleSignOut,
  } = useAuthAndWorkspace();

  const [activeView, setActiveView] = useState<AppView>('landing');
  const [initialReportType, setInitialReportType] = useState<ReportType>('lost');
  const [selectedMatchId, setSelectedMatchId] = useState<string | null>(null);
  const [dismissedBannerId, setDismissedBannerId] = useState<string | null>(null);
  const [routeAnnouncement, setRouteAnnouncement] = useState('');

  useEffect(() => {
    document.title = VIEW_TITLE[activeView];
    setRouteAnnouncement(`Navigated to ${VIEW_TITLE[activeView]}`);
  }, [activeView]);

  const handleOpenReport = (type: ReportType) => {
    setInitialReportType(type);
    setActiveView('report');
  };

  const handleOpenRecoveryMatch = (matchId: string) => {
    setSelectedMatchId(matchId);
    setActiveView('recovery');
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#080D1A] text-slate-100 overflow-x-clip">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:px-4 focus:py-2.5 focus:bg-cyan-400 focus:text-slate-950 focus:rounded-lg focus:text-sm focus:font-semibold"
      >
        Skip to main content
      </a>

      {/* Screen-reader-only polite route change announcer */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {routeAnnouncement}
      </div>

      <TopNav
        activeView={activeView}
        onNavigate={setActiveView}
        user={user}
        isAdmin={isAdmin}
        unreadCount={unreadCount}
        authBusy={authBusy}
        onSignIn={() => void handleSignIn()}
        onSignOut={() => void handleSignOut(() => setActiveView('landing'))}
      />

      {authError && (
        <div className="max-w-7xl mx-auto px-4 sm:px-6 pt-4 w-full">
          <FeedbackBanner
            variant="error"
            message={authError}
            onDismiss={() => setAuthError(null)}
          />
        </div>
      )}

      {user && latestUnread && latestUnread.id !== dismissedBannerId && (
        <div
          role="region"
          aria-label="Latest unread recovery notification"
          className="max-w-7xl mx-auto px-4 sm:px-6 pt-4 w-full"
        >
          <div
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="p-3.5 text-xs bg-[#0F172A] border border-cyan-500/40 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <Bell className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="min-w-0">
                <p className="font-semibold text-white">
                  {latestUnread.title}
                  {unreadCount > 1 ? ` (+${unreadCount - 1} more unread)` : ''}
                </p>
                <p className="text-slate-300 break-words sm:truncate">{latestUnread.message}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 shrink-0">
              {latestUnread.matchId ? (
                <button
                  type="button"
                  onClick={() => {
                    void markNotificationRead(latestUnread.id);
                    handleOpenRecoveryMatch(latestUnread.matchId!);
                  }}
                  className="px-3.5 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 rounded-md hover:bg-cyan-300 transition-colors min-h-[40px]"
                >
                  Open Recovery Center
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setActiveView('dashboard')}
                  className="px-3.5 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 rounded-md hover:bg-cyan-300 transition-colors min-h-[40px]"
                >
                  View Dashboard
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setDismissedBannerId(latestUnread.id);
                  void markNotificationRead(latestUnread.id);
                }}
                className="px-2 py-2 text-slate-300 hover:text-white underline min-h-[40px]"
              >
                Mark read
              </button>
            </div>
          </div>
        </div>
      )}

      <main id="main-content" tabIndex={-1} className="flex-1">
        {!authReady ? (
          <ViewSkeleton />
        ) : activeView === 'landing' ? (
          <LandingPage onOpenReport={handleOpenReport} onNavigate={setActiveView} />
        ) : (
          <Suspense fallback={<ViewSkeleton />}>
            {activeView === 'report' ? (
              <ReportStudio
                user={user}
                initialType={initialReportType}
                onSignIn={() => void handleSignIn()}
                onReportCreated={() => {
                  if (user) void refreshUserReports(user.uid);
                }}
                onReportSubmitted={(_created, matchId) => {
                  if (user) void refreshUserReports(user.uid);
                  if (matchId) {
                    handleOpenRecoveryMatch(matchId);
                  } else {
                    setActiveView('matches');
                  }
                }}
              />
            ) : activeView === 'matches' ? (
              <MatchesExplorer
                user={user}
                userReports={userReports}
                matches={matches}
                onSignIn={() => void handleSignIn()}
                onOpenRecoveryMatch={handleOpenRecoveryMatch}
                onOpenReportStudio={handleOpenReport}
              />
            ) : activeView === 'recovery' ? (
              <RecoveryCenter
                user={user}
                matches={matches}
                userReports={userReports}
                selectedMatchId={selectedMatchId}
                onSelectMatch={setSelectedMatchId}
                onSignIn={() => void handleSignIn()}
                onGoToMatches={() => setActiveView('matches')}
                onReportsChanged={() => {
                  if (user) void refreshUserReports(user.uid);
                }}
              />
            ) : activeView === 'dashboard' ? (
              <UserDashboard
                user={user}
                userReports={userReports}
                matches={matches}
                notifications={notifications}
                onSignIn={() => void handleSignIn()}
                onOpenReport={handleOpenReport}
                onOpenMatch={handleOpenRecoveryMatch}
                onGoToMatches={() => setActiveView('matches')}
              />
            ) : (
              <AdminModeration user={user} isAdmin={isAdmin} />
            )}
          </Suspense>
        )}
      </main>

      <footer className="border-t border-slate-800/80 py-8 mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-400">
          <p>TRACE AI · Lost &amp; Found Detective Platform</p>
          <p className="text-center sm:text-right">
            Similarity scores never confirm ownership · Private verification and mutual consent
            required before contact exchange
          </p>
        </div>
      </footer>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <TraceAiApp />
    </ErrorBoundary>
  );
}
