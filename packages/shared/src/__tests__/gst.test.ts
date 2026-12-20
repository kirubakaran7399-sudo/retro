import { describe, it, expect } from 'vitest';
import {
  calculateOrderTotals,
  computeBusinessDate,
  computeFyCode,
  normalizeIndianPhone,
  parseRupeesToPaise,
  formatCurrency,
} from '../gst';

describe('calculateOrderTotals', () => {
  it('maintains taxable + cgst + sgst + roundOff === total across 100..5000 paise', () => {
    for (let gross = 100; gross <= 5000; gross += 13) {
      const res = calculateOrderTotals({
        subtotalPaise: gross,
        packagingPaise: 0,
        discountPaise: 0,
        gstLiability: 'RESTAURANT_5PCT',
      });
      expect(
        res.taxablePaise + res.cgstPaise + res.sgstPaise + res.roundOffPaise
      ).toBe(res.totalPaise);
      expect(res.totalPaise % 100).toBe(0);
    }
  });

  it('computes exact 5% GST-inclusive split and rupee round-off for RESTAURANT_5PCT', () => {
    const res = calculateOrderTotals({
      subtotalPaise: 21000,
      packagingPaise: 500,
      discountPaise: 500,
      gstLiability: 'RESTAURANT_5PCT',
    });
    expect(res.grossPaise).toBe(21000);
    expect(res.taxablePaise).toBe(20000);
    expect(res.cgstPaise).toBe(500);
    expect(res.sgstPaise).toBe(500);
    expect(res.roundOffPaise).toBe(0);
    expect(res.totalPaise).toBe(21000);
  });

  it('clamps negative net gross to 0 when discount exceeds subtotal + packaging', () => {
    const res = calculateOrderTotals({
      subtotalPaise: 500,
      packagingPaise: 100,
      discountPaise: 1000,
      gstLiability: 'RESTAURANT_5PCT',
    });
    expect(res.grossPaise).toBe(0);
    expect(res.taxablePaise).toBe(0);
    expect(res.cgstPaise).toBe(0);
    expect(res.sgstPaise).toBe(0);
    expect(res.roundOffPaise).toBe(0);
    expect(res.totalPaise).toBe(0);
  });

  it('clamps negative packagingPaise and discountPaise to >= 0', () => {
    const res = calculateOrderTotals({
      subtotalPaise: 10000,
      packagingPaise: -500,
      discountPaise: -2000,
      gstLiability: 'RESTAURANT_5PCT',
    });
    expect(res.grossPaise).toBe(10000);
    expect(res.totalPaise).toBe(10000);
    expect(
      res.taxablePaise + res.cgstPaise + res.sgstPaise + res.roundOffPaise
    ).toBe(res.totalPaise);
  });

  it('sets zero restaurant GST for SWIGGY/ZOMATO AGGREGATOR_SEC_9_5 and preserves accounting invariant', () => {
    const res = calculateOrderTotals({
      subtotalPaise: 24950,
      packagingPaise: 1000,
      discountPaise: 0,
      gstLiability: 'AGGREGATOR_SEC_9_5',
    });
    expect(res.grossPaise).toBe(25950);
    expect(res.cgstPaise).toBe(0);
    expect(res.sgstPaise).toBe(0);
    expect(res.totalPaise).toBe(26000);
    expect(res.taxablePaise).toBe(25950);
    expect(res.roundOffPaise).toBe(50);
    expect(
      res.taxablePaise + res.cgstPaise + res.sgstPaise + res.roundOffPaise
    ).toBe(res.totalPaise);

    for (let gross = 100; gross <= 5000; gross += 13) {
      const iterRes = calculateOrderTotals({
        subtotalPaise: gross,
        packagingPaise: 0,
        discountPaise: 0,
        gstLiability: 'AGGREGATOR_SEC_9_5',
      });
      expect(
        iterRes.taxablePaise +
          iterRes.cgstPaise +
          iterRes.sgstPaise +
          iterRes.roundOffPaise
      ).toBe(iterRes.totalPaise);
      expect(iterRes.totalPaise % 100).toBe(0);
    }
  });

  it('sets zero GST when gstEnabled is false while preserving round-off invariant', () => {
    const res = calculateOrderTotals({
      subtotalPaise: 21050,
      packagingPaise: 500,
      discountPaise: 100,
      gstLiability: 'RESTAURANT_5PCT',
      gstEnabled: false,
    });
    expect(res.grossPaise).toBe(21450);
    expect(res.taxablePaise).toBe(21450);
    expect(res.cgstPaise).toBe(0);
    expect(res.sgstPaise).toBe(0);
    expect(res.roundOffPaise).toBe(50);
    expect(res.totalPaise).toBe(21500);
  });
});

describe('04:00 AM cutoff & FY rollover', () => {
  it('assigns 2027-04-01 02:15 AM to business_date 2027-03-31 and FY 26-27', () => {
    const bd = computeBusinessDate(new Date(2027, 3, 1, 2, 15, 0), 4);
    expect(bd).toBe('2027-03-31');
    expect(computeFyCode(bd)).toBe('26-27');
  });

  it('assigns 2027-04-01 04:00 AM to business_date 2027-04-01 and FY 27-28', () => {
    const bd = computeBusinessDate(new Date(2027, 3, 1, 4, 0, 0), 4);
    expect(bd).toBe('2027-04-01');
    expect(computeFyCode(bd)).toBe('27-28');
  });

  it('rolls back across year boundary on Jan 1 before cutoff', () => {
    const bd = computeBusinessDate(new Date(2027, 0, 1, 1, 30, 0), 4);
    expect(bd).toBe('2026-12-31');
    expect(computeFyCode(bd)).toBe('26-27');
  });

  it('keeps calendar date when cutoffHour is 0', () => {
    const bd = computeBusinessDate(new Date(2027, 3, 1, 0, 10, 0), 0);
    expect(bd).toBe('2027-04-01');
  });
});

describe('normalizeIndianPhone', () => {
  it('normalizes 10-digit Indian mobile numbers and +91/91/0 prefixes to +91XXXXXXXXXX', () => {
    expect(normalizeIndianPhone('9876543210')).toBe('+919876543210');
    expect(normalizeIndianPhone('+919876543210')).toBe('+919876543210');
    expect(normalizeIndianPhone('919876543210')).toBe('+919876543210');
    expect(normalizeIndianPhone('09876543210')).toBe('+919876543210');
    expect(normalizeIndianPhone('+91 68765-43210')).toBe('+916876543210');
  });

  it('returns null for invalid phone numbers', () => {
    expect(normalizeIndianPhone('12345')).toBeNull();
    expect(normalizeIndianPhone('5876543210')).toBeNull();
    expect(normalizeIndianPhone('987654321012')).toBeNull();
    expect(normalizeIndianPhone('')).toBeNull();
  });
});

describe('formatCurrency', () => {
  it('formats paise using default Rs. symbol and 2 decimals', () => {
    expect(formatCurrency(12500)).toBe('Rs.125.00');
    expect(formatCurrency(0)).toBe('Rs.0.00');
    expect(formatCurrency(-50)).toBe('-Rs.0.50');
  });

  it('supports custom currency symbol like ₹', () => {
    expect(formatCurrency(12550, '₹')).toBe('₹125.50');
  });
});

describe('parseRupeesToPaise', () => {
  it('parses decimal rupee strings with exact integer math and half-up rounding', () => {
    expect(parseRupeesToPaise('1.005')).toBe(101);
    expect(parseRupeesToPaise('0.1')).toBe(10);
    expect(parseRupeesToPaise('19.99')).toBe(1999);
    expect(parseRupeesToPaise('0')).toBe(0);
    expect(parseRupeesToPaise('125')).toBe(12500);
    expect(parseRupeesToPaise('125.')).toBe(12500);
    expect(parseRupeesToPaise('.5')).toBe(50);
    expect(parseRupeesToPaise(' 42.50 ')).toBe(4250);
    expect(parseRupeesToPaise('1.004')).toBe(100);
    expect(parseRupeesToPaise('19.999')).toBe(2000);
  });

  it('returns null for empty, negative, invalid, or unsafe strings', () => {
    expect(parseRupeesToPaise('')).toBeNull();
    expect(parseRupeesToPaise('   ')).toBeNull();
    expect(parseRupeesToPaise('-1')).toBeNull();
    expect(parseRupeesToPaise('-0.50')).toBeNull();
    expect(parseRupeesToPaise('abc')).toBeNull();
    expect(parseRupeesToPaise('1.2.3')).toBeNull();
    expect(parseRupeesToPaise('.')).toBeNull();
    expect(parseRupeesToPaise('1e5')).toBeNull();
    expect(parseRupeesToPaise('999999999999999999')).toBeNull();
  });
});
