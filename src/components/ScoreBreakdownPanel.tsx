import { AlertTriangle, CheckCircle2, HelpCircle, ShieldAlert } from 'lucide-react';
import type { MatchBand, MatchEvaluationResult } from '../shared/types.ts';

interface ScoreBreakdownPanelProps {
  evaluation: MatchEvaluationResult;
  compact?: boolean;
}

const BAND_META: Record<
  MatchBand,
  { label: string; textClass: string; barClass: string }
> = {
  strong_candidate: {
    label: 'Strong candidate alignment',
    textClass: 'text-emerald-400',
    barClass: 'bg-emerald-400',
  },
  moderate_candidate: {
    label: 'Moderate candidate alignment',
    textClass: 'text-cyan-300',
    barClass: 'bg-cyan-400',
  },
  uncertain: {
    label: 'Uncertain alignment',
    textClass: 'text-amber-300',
    barClass: 'bg-amber-400',
  },
  contradicted: {
    label: 'Contradictory attributes detected',
    textClass: 'text-rose-400',
    barClass: 'bg-rose-500',
  },
};

export function ScoreBreakdownPanel({ evaluation, compact = false }: ScoreBreakdownPanelProps) {
  const meta = BAND_META[evaluation.band];
  const { scoreBreakdown } = evaluation;

  const dimensions = [
    { label: 'Category', value: scoreBreakdown.categoryScore, weight: '20%' },
    { label: 'Visual fingerprint', value: scoreBreakdown.visualAttributeScore, weight: '28%' },
    { label: 'Marks & description', value: scoreBreakdown.marksScore, weight: '27%' },
    { label: 'Approx. location', value: scoreBreakdown.locationScore, weight: '13%' },
    { label: 'Timestamp window', value: scoreBreakdown.timeScore, weight: '12%' },
  ];

  return (
    <div className="space-y-5">
      {/* Header score line — unboxed typography with tabular numerals */}
      <div className="flex flex-wrap items-baseline justify-between gap-4 pb-4 border-b border-slate-800">
        <div>
          <p className="text-xs text-slate-400">Attribute alignment score (not ownership probability)</p>
          <div className="mt-1 flex flex-wrap items-baseline gap-3">
            <span className="font-mono text-3xl font-semibold text-white tabular-nums">
              {evaluation.score}
              <span className="text-base text-slate-400">/100</span>
            </span>
            <span className={`text-sm font-medium ${meta.textClass}`}>{meta.label}</span>
          </div>
        </div>
        {scoreBreakdown.contradictionPenalty > 0 && (
          <div className="flex items-center gap-2 text-xs font-mono text-rose-300 tabular-nums">
            <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Contradiction penalty: -{scoreBreakdown.contradictionPenalty} pts</span>
          </div>
        )}
      </div>

      {/* Dimension breakdown */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        {dimensions.map((dim) => (
          <div key={dim.label} className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-300">{dim.label}</span>
              <span className="font-mono text-slate-100 tabular-nums">{dim.value}</span>
            </div>
            <div
              className="h-1.5 w-full bg-slate-800 rounded-full overflow-hidden"
              role="progressbar"
              aria-valuenow={dim.value}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuetext={`${dim.value} out of 100`}
              aria-label={`${dim.label} alignment score`}
            >
              <div
                className={`h-full rounded-full ${meta.barClass}`}
                style={{ width: `${Math.min(100, Math.max(0, dim.value))}%` }}
              />
            </div>
            <p className="text-xs font-mono text-slate-400 tabular-nums">Weight {dim.weight}</p>
          </div>
        ))}
      </div>

      {/* Plain-English explanation */}
      <p className="text-sm text-slate-200 leading-relaxed">{evaluation.explanation}</p>

      {/* Evidence lists */}
      {!compact && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-3 border-t border-slate-800/80">
          <div className="space-y-2">
            <h4 className="flex items-center gap-2 text-xs font-medium text-emerald-300">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Matching signals ({evaluation.matchingSignals.length})</span>
            </h4>
            {evaluation.matchingSignals.length === 0 ? (
              <p className="text-xs text-slate-400">No strong shared signals recorded.</p>
            ) : (
              <ul className="space-y-1.5 text-xs text-slate-300">
                {evaluation.matchingSignals.map((sig, i) => (
                  <li key={i} className="leading-relaxed">
                    {sig}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="space-y-2">
            <h4 className="flex items-center gap-2 text-xs font-medium text-rose-300">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Contradictions ({evaluation.contradictions.length})</span>
            </h4>
            {evaluation.contradictions.length === 0 ? (
              <p className="text-xs text-slate-400">No contradictory unique attributes detected.</p>
            ) : (
              <ul className="space-y-1.5 text-xs text-rose-200">
                {evaluation.contradictions.map((c, i) => (
                  <li key={i} className="leading-relaxed">
                    {c}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="space-y-2">
            <h4 className="flex items-center gap-2 text-xs font-medium text-amber-300">
              <HelpCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Uncertainties ({evaluation.uncertainties.length})</span>
            </h4>
            {evaluation.uncertainties.length === 0 ? (
              <p className="text-xs text-slate-400">No major visual ambiguities flagged.</p>
            ) : (
              <ul className="space-y-1.5 text-xs text-slate-300">
                {evaluation.uncertainties.map((u, i) => (
                  <li key={i} className="leading-relaxed">
                    {u}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
