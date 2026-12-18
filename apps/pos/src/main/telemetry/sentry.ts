import * as Sentry from '@sentry/electron/main';
import type { Breadcrumb, ElectronMainOptions, ErrorEvent, EventHint } from '@sentry/electron/main';
import {
  DEFAULT_SENTRY_DSN,
  isExpectedPosDomainError,
  sanitizeRecord,
  sanitizeSentryBreadcrumb,
  sanitizeSentryEvent,
  sanitizeSentryTransaction,
} from './sentrySanitizer';

type MainTransactionEvent = Parameters<NonNullable<ElectronMainOptions['beforeSendTransaction']>>[0];

function isTestEnvironment(): boolean {
  return Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
}

export function initMainSentry(appVersion: string, isPackaged: boolean): void {
  if (isTestEnvironment()) {
    return;
  }

  const dsn = process.env.SENTRY_DSN?.trim() || DEFAULT_SENTRY_DSN;

  Sentry.init({
    dsn,
    release: `retro-cafeteria-pos@${appVersion}`,
    environment: isPackaged ? 'production' : 'development',
    tracesSampleRate: isPackaged ? 0.2 : 1.0,
    sendDefaultPii: false,
    beforeSend: (event: ErrorEvent, hint: EventHint) => sanitizeSentryEvent(event, hint),
    beforeBreadcrumb: (breadcrumb: Breadcrumb) => sanitizeSentryBreadcrumb(breadcrumb),
    beforeSendTransaction: (event: MainTransactionEvent) => sanitizeSentryTransaction(event),
  });
}

export function capturePosException(err: unknown, context?: Record<string, unknown>): void {
  if (isTestEnvironment() || isExpectedPosDomainError(err)) {
    return;
  }

  if (context && Object.keys(context).length > 0) {
    const sanitizedContext = sanitizeRecord(context) as Record<string, unknown>;
    Sentry.withScope((scope) => {
      if (typeof sanitizedContext.area === 'string') {
        scope.setTag('area', sanitizedContext.area);
      }
      scope.setExtras(sanitizedContext);
      Sentry.captureException(err);
    });
    return;
  }

  Sentry.captureException(err);
}

export function flushSentry(timeoutMs = 3000): Promise<boolean> {
  if (isTestEnvironment()) {
    return Promise.resolve(true);
  }
  return Sentry.flush(timeoutMs);
}
