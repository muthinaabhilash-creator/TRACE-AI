import type React from 'react';
import { Handshake } from 'lucide-react';
import type { CandidateMatch, MatchHandoffContact } from '../../shared/types.ts';

interface HandoffConsentSectionProps {
  activeMatch: CandidateMatch;
  currentUid: string;
  myConsent: boolean;
  mutualConsent: boolean;
  isTerminal: boolean;
  handoffContacts: MatchHandoffContact[];
  contactInput: string;
  handoffNote: string;
  busyAction: string | null;
  consentActionLabel?: string;
  dualRoleNotice?: string;
  onContactInputChange: (value: string) => void;
  onHandoffNoteChange: (value: string) => void;
  onGrantConsent: (e: React.FormEvent) => void;
  onMarkRecovered: () => void;
}

export function HandoffConsentSection({
  activeMatch,
  currentUid,
  myConsent,
  mutualConsent,
  isTerminal,
  handoffContacts,
  contactInput,
  handoffNote,
  busyAction,
  consentActionLabel,
  dualRoleNotice,
  onContactInputChange,
  onHandoffNoteChange,
  onGrantConsent,
  onMarkRecovered,
}: HandoffConsentSectionProps) {
  return (
    <section
      aria-labelledby="handoff-consent-heading"
      className="pt-6 border-t border-slate-800 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Handshake className="w-4 h-4 text-cyan-400" aria-hidden="true" />
          <h3 id="handoff-consent-heading" className="text-base font-semibold text-white">
            02. Mutual Consent &amp; Safe Handoff
          </h3>
        </div>
        <span className="text-xs font-mono text-slate-400">
          Lost Owner: {activeMatch.lostOwnerConsent ? 'Consented' : 'Pending'} · Finder:{' '}
          {activeMatch.foundOwnerConsent ? 'Consented' : 'Pending'}
        </span>
      </div>

      {activeMatch.verificationStatus !== 'passed' ? (
        <p className="text-xs text-slate-400">
          Contact exchange stays strictly locked by Firestore security rules until private ownership
          verification passes.
        </p>
      ) : mutualConsent ? (
        <div className="space-y-4">
          <div
            role="status"
            aria-live="polite"
            className="p-4 rounded-lg bg-[#080D1A] border border-cyan-500/40 space-y-3"
          >
            <p className="text-xs font-semibold text-cyan-300">
              Mutual consent confirmed — Approved handoff contacts
            </p>
            {handoffContacts.length === 0 ? (
              <p className="text-xs text-slate-400">Loading approved handoff contacts...</p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {handoffContacts.map((hc) => (
                  <div key={hc.participantId} className="space-y-1 text-xs min-w-0">
                    <p className="font-medium text-white">
                      {hc.participantId === activeMatch.lostOwnerId ? 'Lost Item Owner' : 'Finder'}
                      {hc.participantId === currentUid ? ' (You)' : ''}
                    </p>
                    <p className="font-mono text-cyan-200 break-all">{hc.contactDetails}</p>
                    {hc.handoffNote && (
                      <p className="text-slate-400 break-words">{hc.handoffNote}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {activeMatch.stage === 'handoff_ready' && (
            <button
              type="button"
              disabled={busyAction !== null}
              aria-busy={busyAction === 'recover'}
              onClick={onMarkRecovered}
              className="px-5 py-2.5 text-xs font-semibold text-slate-950 bg-emerald-400 rounded-lg hover:bg-emerald-300 transition-colors min-h-[44px]"
            >
              {busyAction === 'recover'
                ? 'Closing case...'
                : 'Confirm Handoff & Mark Item Recovered'}
            </button>
          )}
        </div>
      ) : myConsent ? (
        <p role="status" aria-live="polite" className="text-xs text-cyan-300">
          Your consent and contact preference are saved. Waiting for the other party to confirm
          mutual consent before contact information is released.
        </p>
      ) : (
        <form onSubmit={onGrantConsent} className="space-y-4">
          <p className="text-xs text-slate-400 leading-relaxed">
            {dualRoleNotice ??
              "Neither party can see the other's contact information until BOTH parties explicitly grant consent below. Prefer a public, well-lit meeting point."}
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">
                Contact method to share after mutual consent *
              </span>
              <input
                type="text"
                required
                aria-required="true"
                minLength={3}
                maxLength={240}
                value={contactInput}
                onChange={(e) => onContactInputChange(e.target.value)}
                placeholder="e.g., email@example.com or relay handle"
                className="w-full px-3.5 py-2.5 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400 min-h-[44px]"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">
                Suggested public handoff location &amp; time
              </span>
              <input
                type="text"
                maxLength={400}
                value={handoffNote}
                onChange={(e) => onHandoffNoteChange(e.target.value)}
                placeholder="e.g., Union Station Information Desk, 5:30 PM"
                className="w-full px-3.5 py-2.5 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400 min-h-[44px]"
              />
            </label>
          </div>
          <button
            type="submit"
            disabled={busyAction !== null || isTerminal}
            aria-busy={busyAction === 'consent'}
            className="px-5 py-2.5 text-xs font-semibold text-slate-950 bg-cyan-400 rounded-lg hover:bg-cyan-300 transition-colors min-h-[44px]"
          >
            {busyAction === 'consent'
              ? 'Recording consent...'
              : (consentActionLabel ?? 'I Consent to Share Contact Details Upon Mutual Approval')}
          </button>
        </form>
      )}
    </section>
  );
}
