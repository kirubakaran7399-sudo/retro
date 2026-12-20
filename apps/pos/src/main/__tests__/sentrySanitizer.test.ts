import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SENTRY_DSN,
  isExpectedPosDomainError,
  sanitizeRecord,
  sanitizeSentryBreadcrumb,
  sanitizeSentryEvent,
  sanitizeSentryTransaction,
  scrubString,
} from '../telemetry/sentrySanitizer';

describe('sentrySanitizer', () => {
  it('exports the configured default Sentry DSN', () => {
    expect(DEFAULT_SENTRY_DSN).toMatch(/^https:\/\/.+@o\d+\.ingest\.de\.sentry\.io\/\d+$/);
  });

  describe('isExpectedPosDomainError', () => {
    it('returns true for expected POS domain error codes and prefixed messages', () => {
      expect(isExpectedPosDomainError('INVALID_OWNER_PIN')).toBe(true);
      expect(isExpectedPosDomainError(new Error('PIN_RATE_LIMITED: lockout'))).toBe(true);
      expect(isExpectedPosDomainError(new Error('TABLE_ALREADY_OCCUPIED: T4'))).toBe(true);
      expect(
        isExpectedPosDomainError(
          new Error("Error invoking remote method 'orders:settle': Error: ORDER_ALREADY_SETTLED"),
        ),
      ).toBe(true);
      expect(isExpectedPosDomainError('INVALID_CUSTOMER_PHONE')).toBe(true);
      expect(isExpectedPosDomainError('ORDER_NOT_OPEN')).toBe(true);
      expect(isExpectedPosDomainError('OWNER_PIN_REQUIRED')).toBe(true);
      expect(isExpectedPosDomainError('STAFF_NOT_FOUND')).toBe(true);
      expect(isExpectedPosDomainError('ORDER_NOT_FOUND')).toBe(false);
      expect(isExpectedPosDomainError('INVALID_MENU_PAYLOAD')).toBe(false);
    });

    it('returns false for unexpected runtime or SQLite errors', () => {
      expect(isExpectedPosDomainError(new Error('SQLITE_CORRUPT: database disk image is malformed'))).toBe(false);
      expect(isExpectedPosDomainError(new TypeError('Cannot read properties of undefined'))).toBe(false);
      expect(isExpectedPosDomainError('ECONNRESET')).toBe(false);
      expect(isExpectedPosDomainError(null)).toBe(false);
    });
  });

  describe('scrubString & sanitizeRecord', () => {
    it('redacts Indian mobile numbers and secret headers while preserving non-phone numbers', () => {
      const scrubbed = scrubString(
        'Customer +919876543210 failed with X-Relay-Secret: supersecret123 and Bearer tok_abc at 1765432109876',
      );
      expect(scrubbed).toContain('[REDACTED_PHONE]');
      expect(scrubbed).not.toContain('9876543210');
      expect(scrubbed).toContain('X-Relay-Secret:[Filtered]');
      expect(scrubbed).not.toContain('supersecret123');
      expect(scrubbed).toContain('Bearer:[Filtered]');
      expect(scrubbed).not.toContain('tok_abc');
      expect(scrubbed).toContain('1765432109876');

      const spacedPhoneAndJson = scrubString(
        'Calls 09876543210 and +91 98765 43210 with {"x-relay-secret": "my-json-secret"}',
      );
      expect(spacedPhoneAndJson).not.toContain('9876543210');
      expect(spacedPhoneAndJson).not.toContain('98765 43210');
      expect(spacedPhoneAndJson).not.toContain('my-json-secret');
    });

    it('recursively filters sensitive keys while preserving benign keys containing pin/token substrings', () => {
      const result = sanitizeRecord({
        ownerPin: '1234',
        relay_secret: 'abc',
        customerName: 'Priya',
        gstin: '27ABCDE1234F1Z5',
        address: 'Shop 12',
        sql: 'SELECT * FROM orders',
        daily_token: 42,
        shipping: 'express',
        pingMs: 12,
        nested: {
          customerPhone: '9876543210',
          phone_e164: '+919876543210',
          authorization: 'Bearer xyz',
          safeNote: 'Order for +91 9876543210',
        },
      }) as Record<string, unknown>;

      expect(result.ownerPin).toBe('[Filtered]');
      expect(result.relay_secret).toBe('[Filtered]');
      expect(result.customerName).toBe('[Filtered]');
      expect(result.gstin).toBe('[Filtered]');
      expect(result.address).toBe('[Filtered]');
      expect(result.sql).toBe('[Filtered]');
      expect(result.daily_token).toBe(42);
      expect(result.shipping).toBe('express');
      expect(result.pingMs).toBe(12);
      const nested = result.nested as Record<string, unknown>;
      expect(nested.customerPhone).toBe('[Filtered]');
      expect(nested.phone_e164).toBe('[Filtered]');
      expect(nested.authorization).toBe('[Filtered]');
      expect(nested.safeNote).toBe('Order for [REDACTED_PHONE]');
    });
  });

  describe('sanitizeSentryEvent', () => {
    it('drops expected POS domain errors', () => {
      const droppedByHint = sanitizeSentryEvent(
        { message: 'Something happened' },
        { originalException: new Error('INVALID_OWNER_PIN') },
      );
      expect(droppedByHint).toBeNull();

      const droppedByExceptionValue = sanitizeSentryEvent({
        exception: { values: [{ type: 'Error', value: 'TABLE_ALREADY_OCCUPIED: T4' }] },
      });
      expect(droppedByExceptionValue).toBeNull();
    });

    it('scrubs ownerPin, relay_secret, X-Relay-Secret, Indian phone, and user PII', () => {
      const sanitized = sanitizeSentryEvent({
        message: 'Dispatch failed for +919876543210 with X-Relay-Secret=my-relay-secret',
        user: {
          id: 'staff-1',
          email: 'owner@retro.test',
          ip_address: '192.168.1.50',
          username: '+919876543210',
        },
        extra: {
          ownerPin: '1234',
          relay_secret: 'top-secret-value',
          orderNumber: 'RC/26-27/001',
        },
        request: {
          url: 'https://relay.example/send',
          cookies: 'session=secret',
          headers: {
            'X-Relay-Secret': 'top-secret-value',
            'Content-Type': 'application/json',
          },
          data: {
            phone: '+919876543210',
          },
        },
        exception: {
          values: [{ type: 'Error', value: 'Relay error for +919876543210' }],
        },
      });

      expect(sanitized).not.toBeNull();
      expect(sanitized?.message).toBe(
        'Dispatch failed for [REDACTED_PHONE] with X-Relay-Secret:[Filtered]',
      );
      expect(sanitized?.user).toEqual({ id: 'staff-1' });
      expect(sanitized?.extra).toEqual({
        ownerPin: '[Filtered]',
        relay_secret: '[Filtered]',
        orderNumber: 'RC/26-27/001',
      });
      expect(sanitized?.request).toEqual({
        url: 'https://relay.example/send',
        cookies: '[Filtered]',
        headers: {
          'X-Relay-Secret': '[Filtered]',
          'Content-Type': 'application/json',
        },
        data: {
          phone: '[Filtered]',
        },
      });
      expect(sanitized?.exception?.values?.[0]?.value).toBe('Relay error for [REDACTED_PHONE]');
    });
  });

  describe('sanitizeSentryBreadcrumb', () => {
    it('strips X-Relay-Secret header, HTTP bodies, and phone numbers', () => {
      const bc = sanitizeSentryBreadcrumb({
        category: 'http',
        type: 'http',
        message: 'POST relay for +919876543210',
        data: {
          url: 'https://relay.example/whatsapp',
          headers: {
            'X-Relay-Secret': 'relay-key-999',
            Authorization: 'Bearer secret-token',
          },
          request_body: '{"phone":"+919876543210"}',
          response_body: '{"ok":false}',
          status_code: 500,
        },
      });

      expect(bc).not.toBeNull();
      expect(bc?.message).toBe('POST relay for [REDACTED_PHONE]');
      expect(bc?.data).toEqual({
        url: 'https://relay.example/whatsapp',
        headers: {
          'X-Relay-Secret': '[Filtered]',
          Authorization: '[Filtered]',
        },
        status_code: 500,
      });
    });
  });

  describe('sanitizeSentryTransaction', () => {
    it('scrubs span descriptions, request headers, and phone numbers', () => {
      const tx = sanitizeSentryTransaction({
        type: 'transaction',
        transaction: 'POST /whatsapp/+919876543210',
        request: {
          headers: {
            'X-Relay-Secret': 'secret-abc',
          },
        },
        spans: [
          {
            description: 'fetch https://relay.example?phone=+919876543210',
            data: {
              'http.headers.x-relay-secret': 'secret-abc',
            },
          },
        ],
      });

      expect(tx).not.toBeNull();
      expect(tx?.transaction).toBe('POST /whatsapp/[REDACTED_PHONE]');
      expect(tx?.request).toEqual({
        headers: {
          'X-Relay-Secret': '[Filtered]',
        },
      });
      expect(tx?.spans?.[0]).toEqual({
        description: 'fetch https://relay.example?phone=[REDACTED_PHONE]',
        data: {
          'http.headers.x-relay-secret': '[Filtered]',
        },
      });
    });
  });
});
