import React, { Component, type ErrorInfo, type ReactNode } from 'react';
import ReactDOM from 'react-dom/client';
import * as Sentry from '@sentry/electron/renderer';
import type { Breadcrumb, BrowserOptions, ErrorEvent, EventHint } from '@sentry/electron/renderer';
import {
  sanitizeSentryBreadcrumb,
  sanitizeSentryEvent,
  sanitizeSentryTransaction,
} from '../main/telemetry/sentrySanitizer';
import App from './App';
import './index.css';

type RendererTransactionEvent = Parameters<NonNullable<BrowserOptions['beforeSendTransaction']>>[0];

const isTestMode = import.meta.env.MODE === 'test';

if (!isTestMode) {
  const releaseVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.1.7';
  Sentry.init({
    release: `retro-cafeteria-pos@${releaseVersion}`,
    environment: import.meta.env.PROD ? 'production' : 'development',
    tracesSampleRate: import.meta.env.PROD ? 0.2 : 1.0,
    sendDefaultPii: false,
    integrations: [Sentry.browserTracingIntegration()],
    beforeSend: (event: ErrorEvent, hint: EventHint) => sanitizeSentryEvent(event, hint),
    beforeBreadcrumb: (breadcrumb: Breadcrumb) => sanitizeSentryBreadcrumb(breadcrumb),
    beforeSendTransaction: (event: RendererTransactionEvent) => sanitizeSentryTransaction(event),
  });
}

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class PosErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    if (!isTestMode) {
      Sentry.captureException(error, {
        extra: {
          componentStack: info.componentStack,
        },
      });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#FBF6EE] text-[#2B1E16] flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-2xl border border-[#E3D7C5] bg-white p-6 shadow-sm text-center space-y-4">
            <h1 className="text-lg font-bold tracking-tight">Something went wrong</h1>
            <p className="text-sm text-[#6E5A4B]">
              The POS interface encountered an unexpected error. Reload to resume billing safely.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-lg bg-[#D98A1F] hover:bg-[#C47A16] text-white text-sm font-semibold transition-colors"
            >
              Reload POS
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <PosErrorBoundary>
      <App />
    </PosErrorBoundary>
  </React.StrictMode>,
);
