import type React from 'react';
import { Loader2, ScanSearch, Sparkles, Upload } from 'lucide-react';
import type { StructuredFingerprint } from '../../shared/types.ts';
import { FeedbackBanner } from '../ui/FeedbackBanner.tsx';

interface FingerprintEditorSectionProps {
  rawBase64: string;
  previewDataUrl: string;
  analyzing: boolean;
  analysisError: string | null;
  fingerprint: StructuredFingerprint;
  secondaryColorsInput: string;
  accessoriesInput: string;
  hasAnalyzedPhoto: boolean;
  hasAnalyzedDescription: boolean;
  onFileChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onAnalyzePhoto: () => void;
  onFingerprintChange: (updater: (fp: StructuredFingerprint) => StructuredFingerprint) => void;
  onSecondaryColorsChange: (value: string) => void;
  onAccessoriesChange: (value: string) => void;
}

export function FingerprintEditorSection({
  rawBase64,
  previewDataUrl,
  analyzing,
  analysisError,
  fingerprint,
  secondaryColorsInput,
  accessoriesInput,
  hasAnalyzedPhoto,
  hasAnalyzedDescription,
  onFileChange,
  onAnalyzePhoto,
  onFingerprintChange,
  onSecondaryColorsChange,
  onAccessoriesChange,
}: FingerprintEditorSectionProps) {
  return (
    <section
      aria-labelledby="step-1-heading"
      className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 sm:p-8 space-y-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 id="step-1-heading" className="text-lg font-semibold text-white">
            01. Photograph &amp; Gemini Multimodal Analysis
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Upload a JPEG, PNG, or WebP up to 4 MB. Gemini automatically analyzes the photograph,
            extracts observable attributes as JSON, and auto-fills item details below.
          </p>
        </div>
        <button
          type="button"
          onClick={onAnalyzePhoto}
          disabled={!rawBase64 || analyzing}
          aria-busy={analyzing}
          className="px-4 py-2.5 text-xs font-semibold text-slate-950 bg-cyan-400 rounded-lg hover:bg-cyan-300 transition-colors inline-flex items-center gap-2 min-h-[44px] disabled:opacity-50"
        >
          {analyzing ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              <span>Analyzing &amp; auto-filling...</span>
            </>
          ) : (
            <>
              <Sparkles className="w-4 h-4" aria-hidden="true" />
              <span>{hasAnalyzedPhoto ? 'Re-analyze & Auto-Fill' : 'Analyze & Auto-Fill'}</span>
            </>
          )}
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
        <div className="md:col-span-5">
          <label className="flex flex-col items-center justify-center min-h-[210px] border border-dashed border-slate-700 rounded-lg bg-[#080D1A] hover:border-cyan-400/60 focus-within:ring-2 focus-within:ring-cyan-400 focus-within:border-cyan-400 transition-colors cursor-pointer overflow-hidden p-4 text-center">
            {previewDataUrl ? (
              <div className="space-y-2">
                <img
                  src={previewDataUrl}
                  alt="Uploaded item preview"
                  className="max-h-52 w-auto object-contain rounded mx-auto"
                />
                <span className="block text-xs text-slate-300">
                  Select or press Enter to replace photograph
                </span>
              </div>
            ) : (
              <div className="space-y-2 py-6">
                <Upload className="w-7 h-7 text-slate-400 mx-auto" aria-hidden="true" />
                <p className="text-sm font-medium text-slate-200">Select item photograph</p>
                <p className="text-xs text-slate-400">JPEG, PNG, or WebP · Max 4 MB</p>
              </div>
            )}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              aria-label="Upload item photograph (JPEG, PNG, or WebP, max 4 MB)"
              onChange={onFileChange}
              className="sr-only"
            />
          </label>
        </div>

        <div className="md:col-span-7 space-y-4">
          {analysisError && <FeedbackBanner variant="error" message={analysisError} />}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">Primary color *</span>
              <input
                type="text"
                required
                aria-required="true"
                maxLength={40}
                value={fingerprint.primaryColor}
                onChange={(e) =>
                  onFingerprintChange((fp) => ({ ...fp, primaryColor: e.target.value }))
                }
                placeholder="e.g., Midnight Navy"
                className="w-full px-3.5 py-2.5 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400 min-h-[44px]"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">Visible brand</span>
              <input
                type="text"
                maxLength={80}
                value={fingerprint.visibleBrand}
                onChange={(e) =>
                  onFingerprintChange((fp) => ({ ...fp, visibleBrand: e.target.value }))
                }
                placeholder="Unbranded / Not visible"
                className="w-full px-3.5 py-2.5 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400 min-h-[44px]"
              />
            </label>

            <label className="block space-y-1.5 sm:col-span-2">
              <span className="text-xs font-medium text-slate-300">Shape / form factor *</span>
              <input
                type="text"
                required
                aria-required="true"
                maxLength={80}
                value={fingerprint.shape}
                onChange={(e) => onFingerprintChange((fp) => ({ ...fp, shape: e.target.value }))}
                placeholder="e.g., Structured rectangular canvas laptop backpack"
                className="w-full px-3.5 py-2.5 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400 min-h-[44px]"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">
                Secondary colors (comma-separated)
              </span>
              <input
                type="text"
                value={secondaryColorsInput}
                onChange={(e) => onSecondaryColorsChange(e.target.value)}
                placeholder="e.g., Charcoal, Brass"
                className="w-full px-3.5 py-2.5 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400 min-h-[44px]"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">
                Visible accessories (comma-separated)
              </span>
              <input
                type="text"
                value={accessoriesInput}
                onChange={(e) => onAccessoriesChange(e.target.value)}
                placeholder="e.g., Matte black carabiner, USB-C cable"
                className="w-full px-3.5 py-2.5 text-sm bg-[#080D1A] border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-cyan-400 min-h-[44px]"
              />
            </label>
          </div>

          <div className="pt-3 border-t border-slate-800 space-y-2.5">
            <div
              role="status"
              aria-live="polite"
              className="flex flex-wrap items-center justify-between gap-2 text-xs"
            >
              <span className="text-slate-300 font-medium inline-flex items-center gap-1.5">
                <ScanSearch className="w-3.5 h-3.5 text-cyan-400" aria-hidden="true" />
                <span>
                  {hasAnalyzedPhoto
                    ? `Gemini visual extraction (${fingerprint.analysisConfidence} confidence)`
                    : hasAnalyzedDescription
                      ? `Gemini description extraction (${fingerprint.analysisConfidence} confidence)`
                      : 'Manual fingerprint (analyze a photo or description with Gemini)'}
                </span>
              </span>
              <span className="font-mono text-slate-400">{fingerprint.modelUsed}</span>
            </div>

            {fingerprint.uncertainties.length > 0 && (
              <div className="text-xs text-amber-200/90 space-y-1">
                <p className="text-amber-300 font-medium">Recorded uncertainties:</p>
                <ul className="list-disc pl-4 space-y-0.5 text-slate-300">
                  {fingerprint.uncertainties.map((u, i) => (
                    <li key={i}>{u}</li>
                  ))}
                </ul>
              </div>
            )}

            <label className="flex items-start gap-2.5 pt-2 cursor-pointer min-h-[44px]">
              <input
                type="checkbox"
                checked={fingerprint.userConfirmed}
                onChange={(e) =>
                  onFingerprintChange((fp) => ({ ...fp, userConfirmed: e.target.checked }))
                }
                className="mt-1 h-4 w-4 rounded border-slate-600 bg-[#080D1A] text-cyan-400 focus:ring-cyan-400 shrink-0"
              />
              <span className="text-xs text-slate-300 leading-relaxed">
                I confirm these structured fingerprint attributes accurately reflect the item and
                that any listed uncertainties remain unverified.
              </span>
            </label>
          </div>
        </div>
      </div>
    </section>
  );
}
