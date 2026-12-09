import { CheckCircle2 } from 'lucide-react';
import type { AgentRunApiResponse, ItemReport } from '../../shared/types.ts';

interface ReportSubmissionSummaryProps {
  report: ItemReport;
  agent: AgentRunApiResponse | null;
  matchId?: string;
  createdMatchCount: number;
  note?: string;
  onContinue: () => void;
  onFileAnother: () => void;
}

export function ReportSubmissionSummary({
  report,
  agent,
  matchId,
  createdMatchCount,
  note,
  onContinue,
  onFileAnother,
}: ReportSubmissionSummaryProps) {
  return (
    <section
      aria-labelledby="submission-summary-heading"
      className="max-w-4xl mx-auto px-4 sm:px-6 py-12 space-y-6"
    >
      <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 sm:p-8 space-y-6">
        <div role="status" aria-live="polite" className="flex items-start gap-3">
          <CheckCircle2 className="w-6 h-6 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1 min-w-0">
            <h1
              id="submission-summary-heading"
              className="font-display text-2xl font-semibold text-white"
            >
              Report filed and indexed
            </h1>
            <p className="text-sm text-slate-300 break-words">
              {report.title} · {report.locationZone}
            </p>
          </div>
        </div>

        {note && (
          <p
            role="status"
            aria-live="polite"
            className="text-sm text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg p-4"
          >
            {note}
          </p>
        )}

        {agent && (
          <div className="space-y-4 pt-4 border-t border-slate-800">
            <h2 className="text-sm font-semibold text-violet-300">
              Autonomous Recovery Agent Execution Summary
            </h2>
            <p className="text-sm text-slate-300 leading-relaxed">{agent.agentSummary}</p>
            {agent.executedTools.length > 0 && (
              <ul className="space-y-2 pt-2">
                {agent.executedTools.map((tool, idx) => (
                  <li
                    key={`${tool.toolName}-${idx}`}
                    className="text-xs text-slate-300 flex flex-wrap items-baseline gap-2 border-b border-slate-800/70 pb-2"
                  >
                    <span className="font-mono text-cyan-300">{tool.toolName}</span>
                    <span aria-hidden="true" className="text-slate-400">
                      ·
                    </span>
                    <span>{tool.actionSummary}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3 pt-4">
          <button
            type="button"
            onClick={onContinue}
            className="px-5 py-2.5 text-sm font-semibold text-slate-950 bg-cyan-400 rounded-lg hover:bg-cyan-300 transition-colors min-h-[44px]"
          >
            {matchId
              ? `Open ${createdMatchCount > 1 ? `${createdMatchCount} Matches` : 'Match'} in Recovery Center`
              : 'Search Candidate Matches'}
          </button>
          <button
            type="button"
            onClick={onFileAnother}
            className="px-4 py-2.5 text-sm font-medium text-slate-300 hover:text-white transition-colors min-h-[44px]"
          >
            File another report
          </button>
        </div>
      </div>
    </section>
  );
}
