import { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { Menu, X } from 'lucide-react';
import type { AppView } from '../shared/types.ts';

export type { AppView };

interface TopNavProps {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  user: User | null;
  isAdmin: boolean;
  unreadCount: number;
  authBusy: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
}

export function TopNav({
  activeView,
  onNavigate,
  user,
  isAdmin,
  unreadCount,
  authBusy,
  onSignIn,
  onSignOut,
}: TopNavProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const menuToggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!mobileOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileOpen(false);
        menuToggleRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileOpen]);

  const navItems: { id: AppView; label: string; srLabel?: string }[] = [
    { id: 'landing', label: 'Overview' },
    { id: 'report', label: 'Report' },
    { id: 'matches', label: 'Matches' },
    { id: 'recovery', label: 'Recovery' },
    {
      id: 'dashboard',
      label: unreadCount > 0 ? `Dashboard (${unreadCount})` : 'Dashboard',
      srLabel:
        unreadCount > 0
          ? `Dashboard, ${unreadCount} unread notification${unreadCount === 1 ? '' : 's'}`
          : undefined,
    },
    ...(isAdmin ? [{ id: 'admin' as AppView, label: 'Moderation' }] : []),
  ];

  const handleNav = (view: AppView) => {
    onNavigate(view);
    setMobileOpen(false);
  };

  return (
    <header className="sticky top-0 z-40 bg-[#080D1A]/95 backdrop-blur-md border-b border-slate-800/80">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4 lg:gap-8">
        {/* Zone 1: Single-element brand wordmark */}
        <button
          type="button"
          onClick={() => handleNav('landing')}
          aria-label="TRACE AI home"
          className="font-display text-lg font-bold tracking-tight text-white hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0 min-h-[44px] flex items-center"
        >
          TRACE AI
        </button>

        {/* Zone 2: Clean single-line typography nav links */}
        <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-5 lg:gap-7">
          {navItems.map((item) => {
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNav(item.id)}
                aria-current={active ? 'page' : undefined}
                aria-label={item.srLabel}
                className={`text-sm font-medium transition-colors whitespace-nowrap shrink-0 py-2 border-b-2 min-h-[44px] ${
                  active
                    ? 'text-cyan-300 border-cyan-400'
                    : 'text-slate-300 border-transparent hover:text-white hover:border-slate-600'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          {user ? (
            <button
              type="button"
              onClick={onSignOut}
              disabled={authBusy}
              className="px-4 py-2 text-xs font-medium text-slate-200 bg-[#131C31] border border-slate-700 rounded-lg hover:border-slate-500 hover:text-white transition-colors whitespace-nowrap shrink-0 min-h-[44px]"
            >
              Sign out
            </button>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              disabled={authBusy}
              className="px-4 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 rounded-lg hover:bg-cyan-300 transition-colors whitespace-nowrap shrink-0 min-h-[44px] disabled:opacity-60"
            >
              {authBusy ? 'Signing in...' : 'Sign in'}
            </button>
          )}

          <button
            ref={menuToggleRef}
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-expanded={mobileOpen}
            aria-controls="mobile-primary-nav"
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            className="md:hidden p-2 text-slate-200 hover:text-white rounded-lg min-h-[44px] min-w-[44px] flex items-center justify-center"
          >
            {mobileOpen ? (
              <X className="w-5 h-5" aria-hidden="true" />
            ) : (
              <Menu className="w-5 h-5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Responsive mobile nav panel */}
      {mobileOpen && (
        <nav
          id="mobile-primary-nav"
          aria-label="Mobile navigation"
          className="md:hidden border-t border-slate-800 bg-[#0B1222] px-4 py-3 space-y-1"
        >
          {navItems.map((item) => {
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNav(item.id)}
                aria-current={active ? 'page' : undefined}
                aria-label={item.srLabel}
                className={`w-full text-left px-3 py-2.5 rounded-lg text-sm font-medium min-h-[44px] transition-colors ${
                  active
                    ? 'bg-cyan-500/15 text-cyan-200'
                    : 'text-slate-200 hover:bg-slate-800/60 hover:text-white'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      )}
    </header>
  );
}
