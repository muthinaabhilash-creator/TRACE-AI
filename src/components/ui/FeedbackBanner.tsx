import { AlertCircle, CheckCircle2, ShieldAlert } from 'lucide-react';

interface FeedbackBannerProps {
  variant: 'error' | 'success' | 'warning';
  message: string;
  onDismiss?: () => void;
  className?: string;
}

const STYLES: Record<FeedbackBannerProps['variant'], string> = {
  error: 'bg-rose-500/10 border-rose-500/30 text-rose-200',
  success: 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200',
  warning: 'bg-amber-500/10 border-amber-500/30 text-amber-200',
};

export function FeedbackBanner({
  variant,
  message,
  onDismiss,
  className = '',
}: FeedbackBannerProps) {
  const Icon =
    variant === 'success' ? CheckCircle2 : variant === 'warning' ? ShieldAlert : AlertCircle;
  const iconColor =
    variant === 'success'
      ? 'text-emerald-400'
      : variant === 'warning'
        ? 'text-amber-400'
        : 'text-rose-400';

  return (
    <div
      role={variant === 'error' ? 'alert' : 'status'}
      aria-live={variant === 'error' ? 'assertive' : 'polite'}
      aria-atomic="true"
      className={`flex items-start justify-between gap-3 p-3.5 text-xs rounded-lg border ${STYLES[variant]} ${className}`}
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${iconColor}`} aria-hidden="true" />
        <span className="leading-relaxed break-words">{message}</span>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notification"
          className="px-2 py-1 underline opacity-90 hover:opacity-100 shrink-0 min-h-[36px]"
        >
          Dismiss
        </button>
      )}
    </div>
  );
}
