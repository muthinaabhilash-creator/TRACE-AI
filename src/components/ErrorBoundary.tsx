import React from 'react';
import { formatAppError } from '../lib/errorUtils.ts';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: formatAppError(error, 'An unexpected application error occurred.'),
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('TRACE AI boundary caught error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="min-h-screen bg-[#080D1A] text-slate-100 flex items-center justify-center p-6"
        >
          <div className="max-w-lg w-full bg-[#0F172A] border border-slate-800 rounded-xl p-8 space-y-5">
            <h1 className="text-xl font-semibold text-white">Something went wrong</h1>
            <p className="text-sm text-slate-300 leading-relaxed break-words">
              {this.state.message}
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, message: '' })}
                className="px-4 py-2.5 text-sm font-medium bg-cyan-500 text-slate-950 rounded-lg hover:bg-cyan-400 transition-colors min-h-[44px]"
              >
                Return to workspace
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="px-4 py-2.5 text-sm font-medium text-slate-200 bg-[#131C31] border border-slate-700 rounded-lg hover:border-slate-500 transition-colors min-h-[44px]"
              >
                Reload page
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
