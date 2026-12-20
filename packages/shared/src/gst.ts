import type { TaxBreakdown, TaxInput } from './types';

/**
 * Computes integer-paise GST breakdown and Rs.1 round-off using Spec Section 5 rules.
 * - RESTAURANT_5PCT: menu prices are 5% GST-inclusive (2.5% CGST + 2.5% SGST).
 * - AGGREGATOR_SEC_9_5: restaurant GST is 0; aggregator collects & remits GST.
 */
export function calculateOrderTotals(input: TaxInput): TaxBreakdown {
  const subtotalPaise = Math.max(0, Math.round(input.subtotalPaise));
  const packagingPaise = Math.max(0, Math.round(input.packagingPaise));
  const discountPaise = Math.max(0, Math.round(input.discountPaise));
  const grossPaise = Math.max(0, subtotalPaise + packagingPaise - discountPaise);
  const totalPaise = Math.round(grossPaise / 100) * 100;
  const roundOffPaise = totalPaise - grossPaise;

  if (input.gstLiability === 'AGGREGATOR_SEC_9_5' || input.gstEnabled === false) {
    return {
      grossPaise,
      taxablePaise: grossPaise,
      cgstPaise: 0,
      sgstPaise: 0,
      roundOffPaise,
      totalPaise,
    };
  }

  const taxablePaise = Math.round((grossPaise * 100) / 105);
  const totalGstPaise = grossPaise - taxablePaise;
  const cgstPaise = Math.floor(totalGstPaise / 2);
  const sgstPaise = totalGstPaise - cgstPaise;

  return {
    grossPaise,
    taxablePaise,
    cgstPaise,
    sgstPaise,
    roundOffPaise,
    totalPaise,
  };
}

/**
 * Resolves the operational YYYY-MM-DD business date in local time.
 * Timestamps before cutoffHour belong to the previous calendar day.
 */
export function computeBusinessDate(date: Date, cutoffHour: number): string {
  const localDay = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() - (date.getHours() < cutoffHour ? 1 : 0)
  );

  const yyyy = localDay.getFullYear();
  const mm = String(localDay.getMonth() + 1).padStart(2, '0');
  const dd = String(localDay.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Computes the Indian Financial Year code (Apr 1 - Mar 31), e.g. '26-27'.
 */
export function computeFyCode(businessDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(businessDate);
  if (!match) {
    throw new Error(`Invalid businessDate format: "${businessDate}". Expected YYYY-MM-DD.`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const startYear = month >= 4 ? year : year - 1;
  const endYear = startYear + 1;

  return `${String(startYear % 100).padStart(2, '0')}-${String(endYear % 100).padStart(2, '0')}`;
}

/**
 * Normalizes a 10-digit Indian mobile number (with optional +91, 91, or 0 prefix) to +91XXXXXXXXXX.
 * Returns null if invalid.
 */
export function normalizeIndianPhone(raw: string): string | null {
  const cleaned = raw.replace(/[\s\-().]/g, '');
  const match = /^(?:\+?91|0)?([6-9]\d{9})$/.exec(cleaned);
  return match ? `+91${match[1]}` : null;
}

/**
 * Parses a non-negative decimal rupee string (e.g. "19.99", "0.1", "1.005", ".5") into integer paise
 * without floating-point `* 100` math. Uses half-up rounding beyond 2 decimal places.
 * Returns null for empty, negative, or invalid strings.
 */
export function parseRupeesToPaise(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = /^(?:(\d+)(?:\.(\d*))?|\.(\d+))$/.exec(trimmed);
  if (!match) return null;

  const rupeesPart = match[1] ?? '0';
  const fracPart = match[2] ?? match[3] ?? '';
  const paiseDigits = `${fracPart}00`.slice(0, 2);
  let paise = Number(rupeesPart) * 100 + Number(paiseDigits);
  if (fracPart.length > 2 && fracPart.charCodeAt(2) >= 53) {
    paise += 1;
  }
  return Number.isSafeInteger(paise) ? paise : null;
}

/**
 * Formats integer paise as currency with 2 decimal places (default symbol 'Rs.').
 */
export function formatCurrency(paise: number, symbol = 'Rs.'): string {
  const rounded = Math.round(paise);
  const sign = rounded < 0 ? '-' : '';
  const absPaise = Math.abs(rounded);
  const rupees = Math.floor(absPaise / 100);
  const remPaise = String(absPaise % 100).padStart(2, '0');
  return `${sign}${symbol}${rupees}.${remPaise}`;
}
