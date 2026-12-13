import { Component, ReactNode } from 'react';
import { supabase } from '@/integrations/supabase/client';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  isChunkError: boolean;
}

const isChunkLoadError = (error: Error): boolean => {
  const message = error?.message ?? '';
  return (
    message.includes('dynamically imported module') ||
    message.includes('Importing a module script failed')
  );
};

let sessionReports = 0;

// Shared by the boundary and global listeners; failures never propagate to the UI.
export function reportClientError(value: unknown): void {
  try {
    const error = value instanceof Error ? value : new Error(typeof value === 'string' ? value : 'Unknown client error');
    if (isChunkLoadError(error)) return;
    const saved = Number(sessionStorage.getItem('client-error-reports') || '0');
    sessionReports = Math.max(sessionReports, Number.isFinite(saved) ? saved : 3);
    if (sessionReports >= 3) return;
    sessionReports += 1;
    sessionStorage.setItem('client-error-reports', String(sessionReports));
    void supabase.functions.invoke('log-client-error', {
      body: {
        message: (error.message || 'Unknown client error').slice(0, 500),
        stack: error.stack?.slice(0, 2000),
        path: window.location.pathname.slice(0, 200),
        user_agent: navigator.userAgent.slice(0, 200),
      },
    }).catch(() => { /* Reporting must never trigger another error. */ });
  } catch { /* Storage access and error inspection can fail; skip reporting. */ }
}

export default class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, isChunkError: false };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, isChunkError: isChunkLoadError(error) };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    reportClientError(error);
    console.error('ErrorBoundary caught:', error, info);
    // After a deploy, open tabs can fail to load old lazy chunks.
    // Reload once, guarded by a sessionStorage flag to avoid loops.
    if (isChunkLoadError(error)) {
      try {
        if (sessionStorage.getItem('chunk-reload') !== '1') {
          sessionStorage.setItem('chunk-reload', '1');
          window.location.reload();
        }
      } catch {
        window.location.reload();
      }
    }
  }

  handleRetry = () => {
    this.setState({ hasError: false, isChunkError: false });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-cream px-4">
          <div className="text-center max-w-md">
            <p className="text-5xl mb-4">😔</p>
            <h1 className="font-display text-2xl font-bold text-espresso">
              Ocurrió un error inesperado
            </h1>
            <p className="text-warm-gray mt-3">
              Lo sentimos, algo salió mal. Por favor intentá de nuevo.
            </p>
            <div className="mt-6 flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={this.handleRetry}
                className="inline-block rounded-full bg-dusty-pink-deep text-white px-8 py-3 text-sm font-semibold uppercase tracking-[0.08em] hover:bg-espresso transition-all active:scale-95"
              >
                Reintentar
              </button>
              <a
                href="/"
                className="inline-block rounded-full border border-dusty-pink-deep text-dusty-pink-deep px-8 py-3 text-sm font-semibold uppercase tracking-[0.08em] hover:bg-dusty-pink/10 transition-all active:scale-95"
              >
                Volver al inicio
              </a>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
