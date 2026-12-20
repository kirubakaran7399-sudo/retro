export const DEFAULT_SENTRY_DSN =
  'https://b5654096f180da7043f435f0b2310f8e@o4512621970194432.ingest.de.sentry.io/4512622232076368';

const EXPECTED_POS_ERROR_CODES = [
  'PIN_RATE_LIMITED',
  'PIN_ALREADY_IN_USE',
  'INVALID_PIN_FORMAT',
  'INVALID_OWNER_PIN',
  'OWNER_PIN_REQUIRED',
  'STAFF_NOT_FOUND',
  'INVALID_PIN',
  'INVENTORY_ITEM_ALREADY_EXISTS',
  'SHORT_CODE_ALREADY_EXISTS',
  'MENU_ITEM_ALREADY_EXISTS',
  'CATEGORY_ALREADY_EXISTS',
  'VARIANT_ALREADY_EXISTS',
  'ADDON_ALREADY_EXISTS',
  'ORDER_ALREADY_SETTLED',
  'ORDER_VOIDED',
  'ORDER_CANCELLED',
  'OWNER_PIN_REQUIRED_FOR_DISCOUNT',
  'INVALID_AGGREGATOR_ID',
  'CANNOT_MOVE_OR_MERGE_PAID',
  'INSUFFICIENT_STOCK',
  'INVALID_LOGO_BMP',
  'POSITIVE_PRICE_REQUIRED',
  'OUTBOX_NOT_FOUND',
  'KOT_NOT_FOUND',
  'CREDIT_NOTE_NOT_FOUND',
  'ORDER_NOT_SETTLED',
  'ORDER_NOT_INVOICED',
  'OUTBOX_ALREADY_SENT',
  'OUTBOX_PROCESSING',
  'OUTBOX_ORDER_VOIDED',
  'OUTBOX_NOT_APPLICABLE',
  'VOID_REASON_REQUIRED',
  'CANCEL_REASON_REQUIRED',
  'MENU_ITEM_UNAVAILABLE',
  'TABLE_ALREADY_OCCUPIED',
  'MENU_ITEM_NAME_REQUIRED',
  'CATEGORY_NAME_REQUIRED',
  'VARIANT_NAME_REQUIRED',
  'ADDON_NAME_REQUIRED',
  'INVENTORY_NAME_REQUIRED',
  'INVALID_MOVEMENT_QTY',
  'INVALID_UNIT_COST',
  'INVALID_LOW_STOCK_THRESHOLD',
  'INVENTORY_ITEM_NOT_FOUND',
  'INVALID_INVOICE_PREFIX',
  'INVALID_CREDIT_NOTE_PREFIX',
  'INVALID_AGGREGATOR_PREFIX',
  'INVALID_CUSTOMER_PHONE',
  'ORDER_NOT_OPEN',
] as const;

const EXPECTED_POS_ERROR_RE = new RegExp(`\\b(?:${EXPECTED_POS_ERROR_CODES.join('|')})\\b`);
const INDIAN_PHONE_RE = /(?<!\d)(?:(?:\+?91|0)[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g;
const HEADER_SECRET_RE = /(X-Relay-Secret|Bearer)(?:\s*["']?\s*[:=]\s*["']?|\s+)[^\s"',}]+/gi;
const SENSITIVE_KEY_RE =
  /\b(?:pin|token)\b|owner_?pin|staff_?pin|auth_?token|access_?token|secret|password|authorization|x-relay-secret|phone|mobile|e164|customer(?:_?name)?|gstin|fssai(?:_?license)?|address|relay_?url|\b(?:sql|query)\b/i;

function extractErrorText(errOrMessage: unknown): string {
  if (typeof errOrMessage === 'string') return errOrMessage;
  if (errOrMessage instanceof Error) return errOrMessage.message;
  if (errOrMessage && typeof errOrMessage === 'object') {
    const record = errOrMessage as Record<string, unknown>;
    if (typeof record.message === 'string') return record.message;
    if (typeof record.value === 'string') return record.value;
  }
  return '';
}

export function isExpectedPosDomainError(errOrMessage: unknown): boolean {
  const text = extractErrorText(errOrMessage);
  if (!text) return false;
  return EXPECTED_POS_ERROR_RE.test(text);
}

export function scrubString(input: string): string {
  return input
    .replace(HEADER_SECRET_RE, '$1:[Filtered]')
    .replace(INDIAN_PHONE_RE, '[REDACTED_PHONE]');
}

export function sanitizeRecord(obj: unknown, depth = 0): unknown {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'string') return scrubString(obj);
  if (typeof obj !== 'object') return obj;
  if (depth > 8) return '[Truncated]';

  if (Array.isArray(obj)) {
    return obj.map((item) => sanitizeRecord(item, depth + 1));
  }

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      out[key] = '[Filtered]';
    } else {
      out[key] = sanitizeRecord(value, depth + 1);
    }
  }
  return out;
}

function sanitizeUser(user: unknown): Record<string, unknown> | undefined {
  if (!user || typeof user !== 'object' || Array.isArray(user)) return undefined;
  const copy = { ...(user as Record<string, unknown>) };
  delete copy.email;
  delete copy.ip_address;
  delete copy.name;
  if (typeof copy.username === 'string' && new RegExp(INDIAN_PHONE_RE.source).test(copy.username)) {
    delete copy.username;
  }
  return sanitizeRecord(copy) as Record<string, unknown>;
}

function sanitizeRequest(request: unknown): Record<string, unknown> | undefined {
  if (!request || typeof request !== 'object' || Array.isArray(request)) return undefined;
  const copy = { ...(request as Record<string, unknown>) };
  if ('cookies' in copy) {
    copy.cookies = '[Filtered]';
  }
  return sanitizeRecord(copy) as Record<string, unknown>;
}

function hasExpectedErrorInEvent(
  ev: Record<string, unknown>,
  hint?: { originalException?: unknown },
): boolean {
  if (hint?.originalException !== undefined && isExpectedPosDomainError(hint.originalException)) {
    return true;
  }
  if (typeof ev.message === 'string' && isExpectedPosDomainError(ev.message)) {
    return true;
  }
  const logentry = ev.logentry as Record<string, unknown> | undefined;
  if (logentry && typeof logentry.message === 'string' && isExpectedPosDomainError(logentry.message)) {
    return true;
  }
  const exception = ev.exception as { values?: Array<Record<string, unknown>> } | undefined;
  if (Array.isArray(exception?.values)) {
    for (const item of exception.values) {
      if (isExpectedPosDomainError(item)) {
        return true;
      }
    }
  }
  return false;
}

export function sanitizeSentryBreadcrumb<T extends object>(breadcrumb: T): T | null {
  const bc = { ...(breadcrumb as Record<string, unknown>) };
  if (typeof bc.message === 'string') {
    bc.message = scrubString(bc.message);
  }

  const category = typeof bc.category === 'string' ? bc.category.toLowerCase() : '';
  const type = typeof bc.type === 'string' ? bc.type.toLowerCase() : '';
  const isHttp =
    type === 'http' ||
    category === 'http' ||
    category === 'fetch' ||
    category === 'xhr' ||
    category.startsWith('http.');

  if (bc.data && typeof bc.data === 'object' && !Array.isArray(bc.data)) {
    const dataCopy = { ...(bc.data as Record<string, unknown>) };
    if (isHttp) {
      delete dataCopy.request_body;
      delete dataCopy.response_body;
      delete dataCopy.requestBody;
      delete dataCopy.responseBody;
      delete dataCopy.body;
    }
    bc.data = sanitizeRecord(dataCopy);
  } else if (bc.data !== undefined) {
    bc.data = sanitizeRecord(bc.data);
  }

  return bc as T;
}

export function sanitizeSentryEvent<T extends object>(
  event: T,
  hint?: { originalException?: unknown },
): T | null {
  const ev = { ...(event as Record<string, unknown>) };

  if (hasExpectedErrorInEvent(ev, hint)) {
    return null;
  }

  if (typeof ev.message === 'string') {
    ev.message = scrubString(ev.message);
  }
  if (ev.logentry !== undefined) {
    ev.logentry = sanitizeRecord(ev.logentry);
  }
  if (ev.user !== undefined) {
    const sanitizedUser = sanitizeUser(ev.user);
    if (sanitizedUser) {
      ev.user = sanitizedUser;
    } else {
      delete ev.user;
    }
  }
  if (ev.request !== undefined) {
    const sanitizedRequest = sanitizeRequest(ev.request);
    if (sanitizedRequest) {
      ev.request = sanitizedRequest;
    } else {
      delete ev.request;
    }
  }
  if (ev.extra !== undefined) {
    ev.extra = sanitizeRecord(ev.extra);
  }
  if (ev.contexts !== undefined) {
    ev.contexts = sanitizeRecord(ev.contexts);
  }
  if (ev.tags !== undefined) {
    ev.tags = sanitizeRecord(ev.tags);
  }
  if (Array.isArray(ev.breadcrumbs)) {
    ev.breadcrumbs = ev.breadcrumbs
      .map((bc) => (bc && typeof bc === 'object' ? sanitizeSentryBreadcrumb(bc as object) : bc))
      .filter((bc): bc is NonNullable<typeof bc> => bc !== null);
  }
  const exception = ev.exception as { values?: Array<Record<string, unknown>> } | undefined;
  if (exception && Array.isArray(exception.values)) {
    ev.exception = {
      ...exception,
      values: exception.values.map((item) => {
        const next = { ...item };
        if (typeof next.value === 'string') {
          next.value = scrubString(next.value);
        }
        if (next.mechanism !== undefined) {
          next.mechanism = sanitizeRecord(next.mechanism);
        }
        return next;
      }),
    };
  }

  return ev as T;
}

export function sanitizeSentryTransaction<T extends object>(event: T): T | null {
  const ev = { ...(event as Record<string, unknown>) };

  if (typeof ev.transaction === 'string') {
    ev.transaction = scrubString(ev.transaction);
  }
  if (ev.user !== undefined) {
    const sanitizedUser = sanitizeUser(ev.user);
    if (sanitizedUser) {
      ev.user = sanitizedUser;
    } else {
      delete ev.user;
    }
  }
  if (ev.request !== undefined) {
    const sanitizedRequest = sanitizeRequest(ev.request);
    if (sanitizedRequest) {
      ev.request = sanitizedRequest;
    } else {
      delete ev.request;
    }
  }
  if (ev.contexts !== undefined) {
    ev.contexts = sanitizeRecord(ev.contexts);
  }
  if (ev.extra !== undefined) {
    ev.extra = sanitizeRecord(ev.extra);
  }
  if (ev.tags !== undefined) {
    ev.tags = sanitizeRecord(ev.tags);
  }
  if (Array.isArray(ev.spans)) {
    ev.spans = ev.spans.map((span) => {
      if (!span || typeof span !== 'object') return span;
      const next = { ...(span as Record<string, unknown>) };
      if (typeof next.description === 'string') {
        next.description = scrubString(next.description);
      }
      if (next.data !== undefined) {
        next.data = sanitizeRecord(next.data);
      }
      if (next.tags !== undefined) {
        next.tags = sanitizeRecord(next.tags);
      }
      return next;
    });
  }

  return ev as T;
}
