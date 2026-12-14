import { describe, it, expect } from 'vitest';
import {
  normalizeBySource,
  normalizeCoverage,
  normalizeCurrencies,
} from './billingNormalize';

// cipipe 0.11.5 实测契约（2026-12-14，org-02b3f79182，2026-12）
const SUMMARY = {
  currency: 'CNY',
  amount: '17658.268301',
  rows: 1744,
  by_currency: [{ currency: 'CNY', amount: '17658.268301', rows: 1744 }],
  by_source: [
    {
      source_id: 'alyun', provider: 'aliyun', account: 'ops', region: 'cn-beijing',
      currency: 'CNY', amount: '16278.338301', rows: 1664,
    },
    {
      source_id: 'hwyun', provider: 'huawei', account: 'ops', region: 'cn-north-4',
      currency: 'CNY', amount: '1379.930000', rows: 80,
    },
  ],
};

describe('billing by_source contract (cipipe 0.11.5)', () => {
  it('normalizes source_id/provider/account/region/currency/amount/rows', () => {
    const bySource = normalizeBySource(SUMMARY.by_source);
    expect(bySource).toHaveLength(2);
    expect(bySource[0]).toEqual({
      source_id: 'alyun', provider: 'aliyun', account: 'ops', region: 'cn-beijing',
      currency: 'CNY', amount: '16278.338301', rows: 1664,
    });
    expect(bySource[1].source_id).toBe('hwyun');
    expect(bySource[1].provider).toBe('huawei');
  });

  it('keeps per-source amounts equal to the org total', () => {
    const bySource = normalizeBySource(SUMMARY.by_source);
    const sum = bySource.reduce((acc, s) => acc + Number(s.amount), 0);
    expect(sum).toBeCloseTo(Number(SUMMARY.amount), 6);
    expect(bySource.reduce((acc, s) => acc + s.rows, 0)).toBe(SUMMARY.rows);
  });

  it('does not merge currencies across sources', () => {
    const bySource = normalizeBySource([
      { source_id: 'a', currency: 'CNY', amount: '10', rows: 1 },
      { source_id: 'b', currency: 'USD', amount: '5', rows: 1 },
    ]);
    // 只排序/保留，不做跨币种合计
    expect(bySource.map((s) => s.currency)).toEqual(['CNY', 'USD']);
    expect(bySource.map((s) => s.amount)).toEqual(['10', '5']);
  });

  it('passes by_source through coverage with per-source percent', () => {
    const coverage = normalizeCoverage(
      [{ coverage: 'mapped', currency: 'CNY', amount: '100', rows: 10 }],
      'CNY',
      [{ source_id: 'hwyun', coverage: 'mapped', currency: 'CNY', amount: '766.45', rows: 75, ratio_percent: '55.54' }],
    );
    expect(coverage.available).toBe(true);
    expect(coverage.bySource).toEqual([
      { source_id: 'hwyun', coverage: 'mapped', currency: 'CNY', amount: '766.45', rows: 75, percent: 55.54 },
    ]);
  });

  it('drops coverage rows from other currencies', () => {
    const coverage = normalizeCoverage([], 'CNY', [
      { source_id: 'a', coverage: 'mapped', currency: 'USD', amount: '1', rows: 1 },
    ]);
    expect(coverage.bySource).toEqual([]);
  });

  it('reads multi-currency totals from by_currency', () => {
    const currencies = normalizeCurrencies({
      currency: 'MIXED',
      amount: 'MIXED',
      by_currency: [
        { currency: 'cny', amount: '10', rows: 2 },
        { currency: 'usd', amount: '3', rows: 1 },
      ],
    });
    expect(currencies.map((c) => c.currency)).toEqual(['CNY', 'USD']);
    expect(currencies[0].amount).toBe('10');
  });
});
