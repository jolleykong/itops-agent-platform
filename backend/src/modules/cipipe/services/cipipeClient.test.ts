import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('axios', () => ({
  default: { get: vi.fn() },
}));

import axios from 'axios';
import {
  billingSummary,
  billingCoverage,
  billingGaps,
  billingFacts,
} from './cipipeClient';

const get = vi.mocked(axios.get);

describe('cipipe billing client parameters', () => {
  beforeEach(() => {
    get.mockReset();
    get.mockResolvedValue({ data: { ok: true }, status: 200 } as never);
  });

  it('passes source alongside org and date window to summary/coverage', async () => {
    await billingSummary({ org: 'org-1', dateFrom: '2026-12-01', dateTo: '2026-12-31', source: 'hwyun' });
    await billingCoverage({ org: 'org-1', dateFrom: '2026-12-01', dateTo: '2026-12-31', source: 'hwyun' });

    expect(get).toHaveBeenNthCalledWith(1, expect.stringMatching(/\/api\/v1\/billing\/summary$/), expect.objectContaining({
      params: { org: 'org-1', date_from: '2026-12-01', date_to: '2026-12-31', source: 'hwyun' },
    }));
    expect(get).toHaveBeenNthCalledWith(2, expect.stringMatching(/\/api\/v1\/billing\/coverage$/), expect.objectContaining({
      params: expect.objectContaining({ source: 'hwyun' }),
    }));
  });

  it('supports group=source and source for gaps', async () => {
    await billingGaps({ group: 'source', source: 'alyun,hwyun', org: 'org-1' });
    expect(get).toHaveBeenCalledWith(expect.stringMatching(/\/billing\/gaps$/), expect.objectContaining({
      params: expect.objectContaining({ group: 'source', source: 'alyun,hwyun', org: 'org-1' }),
    }));
  });

  it('passes source to facts', async () => {
    await billingFacts({ productCode: 'ecs', source: 'alyun', limit: 500, offset: 0 });
    expect(get).toHaveBeenCalledWith(expect.stringMatching(/\/billing\/facts$/), expect.objectContaining({
      params: expect.objectContaining({ product_code: 'ecs', source: 'alyun' }),
    }));
  });

  it('surfaces HTTP 403 instead of returning empty data', async () => {
    get.mockRejectedValue({ response: { status: 403, data: { ok: false, error: 'denied' } } });
    const res = await billingSummary({ org: 'org-1' });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(403);
    expect(res.error).toContain('403');
  });

  it('returns ok:true with cipipe payload for 200', async () => {
    get.mockResolvedValue({ data: { ok: true, by_source: [] }, status: 200 } as never);
    const res = await billingSummary({});
    expect(res).toMatchObject({ ok: true, status: 200 });
  });
});
