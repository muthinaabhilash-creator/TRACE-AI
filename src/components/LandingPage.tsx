import { useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Lock,
  ScanSearch,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { FICTIONAL_DEMO_CASES } from '../data/demoCases.ts';
import { evaluateCandidateMatch } from '../shared/matchingEngine.ts';
import { ScoreBreakdownPanel } from './ScoreBreakdownPanel.tsx';
import type { AppView } from './TopNav.tsx';
import type { ReportType } from '../shared/types.ts';

interface LandingPageProps {
  onOpenReport: (type: ReportType) => void;
  onNavigate: (view: AppView) => void;
}

export function LandingPage({ onOpenReport, onNavigate }: LandingPageProps) {
  const [selectedCaseId, setSelectedCaseId] = useState(FICTIONAL_DEMO_CASES[0].id);
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [demoImgFailed, setDemoImgFailed] = useState<Record<string, boolean>>({});

  // Interactive demo-only verification check (isolated client-side for the fictional backpack case)
  const [demoAns1, setDemoAns1] = useState('');
  const [demoAns2, setDemoAns2] = useState('');
  const [demoVerdict, setDemoVerdict] = useState<{ passed: boolean; message: string } | null>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const selectScenario = (scenarioId: string) => {
    setSelectedCaseId(scenarioId);
    setDemoVerdict(null);
    setDemoAns1('');
    setDemoAns2('');
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const total = FICTIONAL_DEMO_CASES.length;
    let nextIndex: number | null = null;
    if (e.key === 'ArrowRight') nextIndex = (index + 1) % total;
    else if (e.key === 'ArrowLeft') nextIndex = (index - 1 + total) % total;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = total - 1;

    if (nextIndex !== null) {
      e.preventDefault();
      selectScenario(FICTIONAL_DEMO_CASES[nextIndex].id);
      tabRefs.current[nextIndex]?.focus();
    }
  };

  const activeCase = useMemo(
    () => FICTIONAL_DEMO_CASES.find((c) => c.id === selectedCaseId) ?? FICTIONAL_DEMO_CASES[0],
    [selectedCaseId],
  );

  const liveEvaluation = useMemo(
    () => evaluateCandidateMatch(activeCase.lostReport, activeCase.foundReport),
    [activeCase],
  );

  const handleDemoVerificationTest = (e: React.FormEvent) => {
    e.preventDefault();
    const a1 = demoAns1.toLowerCase();
    const a2 = demoAns2.toLowerCase();
    const pass1 = a1.includes('orange') || a1.includes('e.r') || a1.includes('luggage') || a1.includes('linen');
    const pass2 = a2.includes('library') || a2.includes('usb') || a2.includes('cable') || a2.includes('card');
    if (pass1 && pass2) {
      setDemoVerdict({
        passed: true,
        message:
          'Fictional check passed (2/2 aligned). In a live case, both parties must still grant mutual consent before contact details are revealed.',
      });
    } else {
      setDemoVerdict({
        passed: false,
        message:
          'Fictional check did not match owner-only details. Sealed answers stay hidden and contact info remains locked.',
      });
    }
  };

  return (
    <div className="space-y-20 pb-20">
      {/* Hero Section */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 pt-12 lg:pt-16">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
          <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
            <p className="text-sm font-medium text-cyan-400">
              Multimodal Lost &amp; Found Detective Platform
            </p>
            <h1 className="font-display text-4xl sm:text-5xl font-bold text-white tracking-tight leading-[1.12] max-w-xl">
              Verify lost items with forensic precision before sharing contact details
            </h1>
            <p className="text-base text-slate-300 leading-relaxed max-w-xl">
              TRACE AI extracts structured visual fingerprints from item photographs, runs
              explainable deterministic matching that penalizes contradictory details, seals
              private ownership verification answers server-side, and coordinates mutual-consent
              handoffs through a controlled recovery agent.
            </p>

            {/* Primary & Secondary Action Bar */}
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => onOpenReport('lost')}
                className="px-5 py-3 text-sm font-semibold text-slate-950 bg-cyan-400 rounded-lg hover:bg-cyan-300 transition-colors inline-flex items-center gap-2 min-h-[44px] whitespace-nowrap"
              >
                <span>Report Lost</span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onOpenReport('found')}
                className="px-5 py-3 text-sm font-medium text-white bg-[#131C31] border border-slate-700 rounded-lg hover:border-cyan-400/60 transition-colors min-h-[44px] whitespace-nowrap"
              >
                Report Found
              </button>
              <button
                type="button"
                onClick={() => onNavigate('matches')}
                className="px-4 py-3 text-sm font-medium text-slate-300 hover:text-white transition-colors min-h-[44px] whitespace-nowrap"
              >
                Find Matches
              </button>
              <button
                type="button"
                onClick={() => onNavigate('recovery')}
                className="px-4 py-3 text-sm font-medium text-violet-300 hover:text-violet-200 transition-colors min-h-[44px] whitespace-nowrap"
              >
                Recovery Center
              </button>
            </div>
          </div>

          {/* Single Dominant Visual Anchor */}
          <div className="lg:col-span-6">
            <div className="relative h-full min-h-[300px] lg:min-h-[420px] rounded-xl overflow-hidden border border-slate-800 bg-[#0F172A]">
              {!heroImgFailed ? (
                <img
                  src="/src/assets/images/hero_forensic_desk_1796804459755.jpg"
                  alt="Organized verification desk displaying a midnight navy backpack, brushed silver over-ear headphones, leather wallet, and titanium bottle"
                  referrerPolicy="no-referrer"
                  onError={() => setHeroImgFailed(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center bg-gradient-to-br from-[#0F172A] to-[#131C31]">
                  <ScanSearch className="w-10 h-10 text-cyan-400 mb-3" aria-hidden="true" />
                  <p className="text-sm text-slate-300">TRACE AI Visual Evidence Studio</p>
                </div>
              )}
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#080D1A]/95 via-[#080D1A]/60 to-transparent p-6">
                <p className="text-xs text-slate-300">
                  Gemini multimodal extraction · Explainable contradiction penalties · AES-256-GCM sealed verification
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Four-Stage Architecture Strip */}
      <section aria-labelledby="architecture-heading" className="max-w-7xl mx-auto px-4 sm:px-6">
        <div className="border-t border-slate-800/80 pt-14">
          <div className="max-w-2xl mb-10">
            <h2 id="architecture-heading" className="font-display text-2xl sm:text-3xl font-semibold text-white">
              How TRACE AI separates similarity from verified ownership
            </h2>
            <p className="mt-2 text-sm text-slate-400 leading-relaxed">
              Visual similarity only narrows candidate items. Ownership is verified through private
              owner-only clues and confirmed mutual consent.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-8">
            <div className="space-y-2.5">
              <p className="font-mono text-xs text-cyan-400 tabular-nums">01. Multimodal Fingerprint</p>
              <h3 className="text-base font-semibold text-white">Observations vs. Uncertainty</h3>
              <p className="text-sm text-slate-400 leading-relaxed">
                Gemini analyzes uploaded photographs into validated JSON, separating directly
                visible marks from lighting or logo ambiguities before user confirmation.
              </p>
            </div>
            <div className="space-y-2.5">
              <p className="font-mono text-xs text-cyan-400 tabular-nums">02. Deterministic Matching</p>
              <h3 className="text-base font-semibold text-white">Contradiction Penalties</h3>
              <p className="text-sm text-slate-400 leading-relaxed">
                Hybrid scoring compares category, color family, brand, marks, location, and
                chronology — actively penalizing conflicting details instead of masking them.
              </p>
            </div>
            <div className="space-y-2.5">
              <p className="font-mono text-xs text-violet-400 tabular-nums">03. Sealed Verification</p>
              <h3 className="text-base font-semibold text-white">Hidden Owner-Only Clues</h3>
              <p className="text-sm text-slate-400 leading-relaxed">
                Private details are encrypted server-side and never exposed to finders. Claimants
                answer blind questions evaluated by the backend.
              </p>
            </div>
            <div className="space-y-2.5">
              <p className="font-mono text-xs text-violet-400 tabular-nums">04. Controlled Recovery</p>
              <h3 className="text-base font-semibold text-white">Mutual-Consent Handoff</h3>
              <p className="text-sm text-slate-400 leading-relaxed">
                The Autonomous Recovery Agent orchestrates alerts and stage transitions via
                approved tools while Firestore rules block contact sharing until both parties consent.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Clearly Labelled Fictional Demo Sandbox */}
      <section aria-labelledby="demo-sandbox-heading" className="max-w-7xl mx-auto px-4 sm:px-6">
        <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 sm:p-8 space-y-8">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 border-b border-slate-800 pb-6">
            <div className="space-y-2 max-w-2xl">
              <p className="text-xs font-medium text-violet-300">
                Fictional Sample Cases · Strictly isolated from live user reports
              </p>
              <h2 id="demo-sandbox-heading" className="font-display text-2xl font-semibold text-white">
                Inspect live deterministic match scoring across three outcomes
              </h2>
              <p className="text-sm text-slate-400 leading-relaxed">
                These fictional pairs are never stored in Cloud Firestore and never mixed with real
                reports. Every score below is computed in real time by the TRACE AI matching engine.
              </p>
            </div>

            {/* Interactive Segmented Scenario Selector (WAI-ARIA Tabs with Arrow-key navigation) */}
            <div
              role="tablist"
              aria-label="Fictional sample match scenarios"
              className="flex flex-wrap items-center gap-1 p-1 bg-[#080D1A] border border-slate-800 rounded-lg shrink-0"
            >
              {FICTIONAL_DEMO_CASES.map((scenario, idx) => {
                const selected = scenario.id === activeCase.id;
                return (
                  <button
                    key={scenario.id}
                    ref={(el) => {
                      tabRefs.current[idx] = el;
                    }}
                    id={`demo-tab-${scenario.id}`}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-controls={`demo-panel-${scenario.id}`}
                    tabIndex={selected ? 0 : -1}
                    onKeyDown={(e) => handleTabKeyDown(e, idx)}
                    onClick={() => selectScenario(scenario.id)}
                    className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap min-h-[44px] ${
                      selected
                        ? 'bg-cyan-400/15 text-cyan-200 border border-cyan-400/40'
                        : 'text-slate-300 hover:text-white border border-transparent'
                    }`}
                  >
                    {scenario.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Case Visual + Lost vs Found Comparison */}
          <div
            role="tabpanel"
            id={`demo-panel-${activeCase.id}`}
            aria-labelledby={`demo-tab-${activeCase.id}`}
            tabIndex={0}
            className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start"
          >
            <div className="lg:col-span-4 space-y-4">
              <div className="aspect-[4/3] rounded-lg overflow-hidden border border-slate-800 bg-[#080D1A]">
                {!demoImgFailed[activeCase.id] ? (
                  <img
                    src={activeCase.imageUrl}
                    alt={`${activeCase.label} fictional studio sample`}
                    referrerPolicy="no-referrer"
                    onError={() =>
                      setDemoImgFailed((prev) => ({ ...prev, [activeCase.id]: true }))
                    }
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-xs text-slate-400 p-4">
                    Fictional sample image
                  </div>
                )}
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">{activeCase.demoNote}</p>
            </div>

            <div className="lg:col-span-8 space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pb-6 border-b border-slate-800">
                <div className="space-y-2">
                  <p className="text-xs font-mono text-cyan-300">
                    FICTIONAL LOST REPORT · {activeCase.lostReport.locationZone}
                  </p>
                  <h3 className="text-base font-semibold text-white">
                    {activeCase.lostReport.title}
                  </h3>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    {activeCase.lostReport.description}
                  </p>
                  <p className="text-xs text-slate-400 font-mono tabular-nums">
                    Color: {activeCase.lostReport.fingerprint.primaryColor} · Brand:{' '}
                    {activeCase.lostReport.fingerprint.visibleBrand}
                  </p>
                </div>

                <div className="space-y-2">
                  <p className="text-xs font-mono text-violet-300">
                    FICTIONAL FOUND REPORT · {activeCase.foundReport.locationZone}
                  </p>
                  <h3 className="text-base font-semibold text-white">
                    {activeCase.foundReport.title}
                  </h3>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    {activeCase.foundReport.description}
                  </p>
                  <p className="text-xs text-slate-400 font-mono tabular-nums">
                    Color: {activeCase.foundReport.fingerprint.primaryColor} · Brand:{' '}
                    {activeCase.foundReport.fingerprint.visibleBrand}
                  </p>
                </div>
              </div>

              <ScoreBreakdownPanel evaluation={liveEvaluation} />

              {/* Interactive Demo Verification Walkthrough for Strong Match */}
              {activeCase.sampleVerificationQuestions.length > 0 && (
                <div className="pt-6 border-t border-slate-800 space-y-4">
                  <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
                    <Lock className="w-4 h-4 text-violet-400 shrink-0" aria-hidden="true" />
                    <span>Interactive Fictional Ownership Verification Preview</span>
                  </h3>
                  <p className="text-xs text-slate-300">
                    In production, answers are encrypted server-side (AES-256-GCM) and never sent to
                    the finder. Test this fictional challenge below:
                  </p>
                  <form onSubmit={handleDemoVerificationTest} className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <label className="block space-y-1.5">
                        <span className="text-xs text-slate-200">
                          1. {activeCase.sampleVerificationQuestions[0].prompt}
                        </span>
                        <input
                          type="text"
                          value={demoAns1}
                          onChange={(e) => setDemoAns1(e.target.value)}
                          placeholder="e.g., orange linen luggage tag with E.R."
                          className="w-full px-3.5 py-2.5 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400 min-h-[44px]"
                        />
                      </label>
                      <label className="block space-y-1.5">
                        <span className="text-xs text-slate-200">
                          2. {activeCase.sampleVerificationQuestions[1].prompt}
                        </span>
                        <input
                          type="text"
                          value={demoAns2}
                          onChange={(e) => setDemoAns2(e.target.value)}
                          placeholder="e.g., green library card or USB-C cable"
                          className="w-full px-3.5 py-2.5 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400 min-h-[44px]"
                        />
                      </label>
                    </div>
                    <div className="flex flex-wrap items-center gap-4">
                      <button
                        type="submit"
                        className="px-4 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 rounded-lg hover:bg-cyan-300 transition-colors min-h-[44px]"
                      >
                        Test fictional verification
                      </button>
                      {demoVerdict && (
                        <div
                          role="status"
                          aria-live="polite"
                          aria-atomic="true"
                          className={`flex items-center gap-2 text-xs ${
                            demoVerdict.passed ? 'text-emerald-300' : 'text-rose-300'
                          }`}
                        >
                          {demoVerdict.passed ? (
                            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                          ) : (
                            <XCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                          )}
                          <span>{demoVerdict.message}</span>
                        </div>
                      )}
                    </div>
                  </form>
                </div>
              )}

              {activeCase.outcomeType === 'contradicted' && (
                <div className="pt-4 border-t border-slate-800 flex items-start gap-2.5 text-xs text-rose-300">
                  <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    Recovery Agent Guardrail: Automatic ownership verification is blocked on
                    contradicted candidates to prevent false claims against visually similar items.
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
