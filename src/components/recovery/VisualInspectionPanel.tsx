import { Images, Loader2, Sparkles } from 'lucide-react';
import type { ItemReport, VisualComparisonResult } from '../../shared/types.ts';
import { isSafeImagePreviewUrl } from '../../shared/validation.ts';

interface VisualInspectionPanelProps {
  lostReport: ItemReport | null;
  foundReport: ItemReport | null;
  visualComparison?: VisualComparisonResult;
  isTerminal: boolean;
  busy: boolean;
  disabled: boolean;
  onComparePhotos: () => void;
}

export function VisualInspectionPanel({
  lostReport,
  foundReport,
  visualComparison,
  isTerminal,
  busy,
  disabled,
  onComparePhotos,
}: VisualInspectionPanelProps) {
  const hasLostPhoto = isSafeImagePreviewUrl(lostReport?.imagePreviewUrl);
  const hasFoundPhoto = isSafeImagePreviewUrl(foundReport?.imagePreviewUrl);

  if (!hasLostPhoto && !hasFoundPhoto && !visualComparison) {
    return null;
  }

  return (
    <section
      aria-labelledby="visual-inspection-heading"
      className="pt-6 border-t border-slate-800 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Images className="w-4 h-4 text-cyan-400" aria-hidden="true" />
          <h3 id="visual-inspection-heading" className="text-base font-semibold text-white">
            Side-by-Side Visual Inspection
          </h3>
        </div>
        {hasLostPhoto && hasFoundPhoto && !isTerminal && (
          <button
            type="button"
            disabled={disabled}
            aria-busy={busy}
            onClick={onComparePhotos}
            className="px-3.5 py-2 text-xs font-medium text-cyan-200 bg-[#131C31] border border-cyan-500/40 rounded-lg hover:border-cyan-400 transition-colors inline-flex items-center gap-1.5 min-h-[44px] disabled:opacity-50"
          >
            {busy ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                <span>Comparing photos...</span>
              </>
            ) : (
              <>
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  {visualComparison
                    ? 'Re-run Gemini Photo Comparison'
                    : 'Compare Photos with Gemini'}
                </span>
              </>
            )}
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="bg-[#080D1A] border border-slate-800 rounded-lg p-3.5 space-y-2">
          <p className="text-xs font-mono text-cyan-300">LOST ITEM PHOTO</p>
          {hasLostPhoto ? (
            <img
              src={lostReport!.imagePreviewUrl}
              alt={`Lost item: ${lostReport!.title}`}
              className="w-full h-40 object-contain rounded bg-slate-950/60"
            />
          ) : (
            <div className="h-40 flex items-center justify-center text-xs text-slate-400 border border-dashed border-slate-800 rounded">
              No photo attached to lost report
            </div>
          )}
          {lostReport && (
            <p className="text-xs text-slate-400 truncate">
              {lostReport.locationZone} · {new Date(lostReport.eventDate).toLocaleDateString()}
            </p>
          )}
        </div>

        <div className="bg-[#080D1A] border border-slate-800 rounded-lg p-3.5 space-y-2">
          <p className="text-xs font-mono text-violet-300">FOUND ITEM PHOTO</p>
          {hasFoundPhoto ? (
            <img
              src={foundReport!.imagePreviewUrl}
              alt={`Found item: ${foundReport!.title}`}
              className="w-full h-40 object-contain rounded bg-slate-950/60"
            />
          ) : (
            <div className="h-40 flex items-center justify-center text-xs text-slate-400 border border-dashed border-slate-800 rounded">
              No photo attached to found report
            </div>
          )}
          {foundReport && (
            <p className="text-xs text-slate-400 truncate">
              {foundReport.locationZone} · {new Date(foundReport.eventDate).toLocaleDateString()}
            </p>
          )}
        </div>
      </div>

      {visualComparison && (
        <div
          role="status"
          aria-live="polite"
          className="bg-[#080D1A] border border-slate-800 rounded-lg p-4 space-y-3 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-semibold text-white">Gemini Multimodal Comparison</h4>
            <span className="font-mono text-slate-400">{visualComparison.modelUsed}</span>
          </div>
          <p className="text-slate-300 leading-relaxed">{visualComparison.summary}</p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
            {visualComparison.visualConsistencies.length > 0 && (
              <div className="space-y-1">
                <p className="font-medium text-emerald-300">Consistencies</p>
                <ul className="list-disc pl-4 space-y-0.5 text-slate-300">
                  {visualComparison.visualConsistencies.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
            {visualComparison.visualDiscrepancies.length > 0 && (
              <div className="space-y-1">
                <p className="font-medium text-rose-300">Discrepancies</p>
                <ul className="list-disc pl-4 space-y-0.5 text-slate-300">
                  {visualComparison.visualDiscrepancies.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
            {visualComparison.visualUncertainties.length > 0 && (
              <div className="space-y-1">
                <p className="font-medium text-amber-300">Uncertainties</p>
                <ul className="list-disc pl-4 space-y-0.5 text-slate-300">
                  {visualComparison.visualUncertainties.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
