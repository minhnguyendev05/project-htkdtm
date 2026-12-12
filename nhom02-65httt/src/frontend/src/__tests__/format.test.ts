import { describe, expect, it } from 'vitest';
import {
  EM_DASH,
  dateOnly,
  dateTime,
  freshness,
  money,
  percent,
  quantity,
  signedPercent,
} from '@/lib/format';

describe('format helpers', () => {
  it('formats VND money and handles missing values', () => {
    expect(money(null)).toBe(EM_DASH);
    expect(money(undefined)).toBe(EM_DASH);
    expect(money(0)).toContain('0');
    expect(money(250000)).toContain('250.000');
  });

  it('formats percentages and signed deltas accurately', () => {
    expect(percent(0.185, 1)).toBe('18.5%');
    expect(percent(null)).toBe(EM_DASH);
    expect(signedPercent(0.05, 1)).toBe('+5.0%');
    expect(signedPercent(-0.032, 1)).toBe('-3.2%');
    expect(signedPercent(0, 1)).toBe('0.0%');
  });

  it('formats quantities and dates safely', () => {
    expect(quantity(45462)).toBe('45.462');
    expect(quantity(null)).toBe(EM_DASH);
    expect(dateOnly(null)).toBe(EM_DASH);
    expect(dateTime('invalid-date')).toBe(EM_DASH);
    expect(dateOnly('2026-12-12T10:00:00Z')).toMatch(/\d{2}\/\d{2}\/2026/);
  });

  it('evaluates data freshness relative to cutoff hours', () => {
    const recent = new Date(Date.now() - 2 * 3600_000).toISOString();
    const old = new Date(Date.now() - 48 * 3600_000).toISOString();
    expect(freshness(recent, 24).stale).toBe(false);
    expect(freshness(old, 24).stale).toBe(true);
    expect(freshness(null, 24).stale).toBe(true);
  });
});
