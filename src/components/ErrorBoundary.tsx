import React from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  scope?: 'app' | 'page';
  sectionName?: string;
  resetKey?: string | number;
  onRecover?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  recoveryKey: number;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
      recoveryKey: 0,
    };
  }

  static getDerivedStateFromError(error: unknown): Partial<ErrorBoundaryState> {
    const msg = error instanceof Error ? error.message : String(error || '');
    return {
      hasError: true,
      errorMessage: msg,
    };
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  componentDidCatch(error: unknown): void {
    if (import.meta.env.DEV) {
      console.error(`[KASHI POS ErrorBoundary:${this.props.sectionName || 'root'}]`, error);
    }
  }

  handleRecoverNow = () => {
    this.setState((prev) => ({
      hasError: false,
      errorMessage: '',
      recoveryKey: prev.recoveryKey + 1,
    }));
    try {
      this.props.onRecover?.();
    } catch {
      // ignore non-critical recovery callback failures
    }
  };

  render() {
    if (this.state.hasError) {
      const isPageScope = this.props.scope === 'page';

      return (
        <div
          dir="rtl"
          className={
            isPageScope
              ? 'py-8 px-4 flex items-center justify-center animate-pos-view'
              : 'min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4 font-sans'
          }
        >
          <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-2xl p-6 sm:p-7 shadow-sm space-y-5 text-center">
            <div className="w-12 h-12 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center mx-auto">
              <ShieldCheck className="w-6 h-6" />
            </div>

            <div className="space-y-2">
              <h1 className="text-lg font-extrabold text-slate-900">
                حدث خطأ بسيط وتم احتواؤه
              </h1>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                {this.props.sectionName
                  ? `تم احتواء خلل مؤقت في شاشة «${this.props.sectionName}» مع الحفاظ التام على جلستك الحالية والوردية المفتوحة وسلة المبيعات.`
                  : 'تم احتواء خلل مؤقت في العرض دون المساس بجلستك الحالية أو الوردية المفتوحة أو سلة المبيعات المحفوظة.'}
              </p>
            </div>

            {this.state.errorMessage && (
              <div
                dir="ltr"
                className="p-3 rounded-xl bg-slate-50 border border-[#E2E8F0] text-xs text-slate-600 font-mono-num break-words text-left max-h-24 overflow-y-auto"
              >
                {this.state.errorMessage}
              </div>
            )}

            <button
              type="button"
              onClick={this.handleRecoverNow}
              className="w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#064E3B] to-[#0F766E] hover:from-[#064E3B] hover:to-[#065F46] text-white text-sm font-semibold flex items-center justify-center gap-2 touch-press shadow-xs"
            >
              <RefreshCw className="w-4 h-4" />
              <span>استعادة الشاشة فوراً</span>
            </button>
          </div>
        </div>
      );
    }

    return <React.Fragment key={this.state.recoveryKey}>{this.props.children}</React.Fragment>;
  }
}
