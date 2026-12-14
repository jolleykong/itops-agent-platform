import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('axios', () => ({ default: { get: vi.fn() } }));
vi.mock('../../../repositories', () => ({
  settingsRepository: {
    getValue: (key: string) => (key === 'CIPIPE_API_BASE' ? 'http://cipipe.local' : null),
  },
}));
vi.mock('../../auth/services/credentialService', () => ({
  credentialService: { getCredential: () => null },
}));

import axios from 'axios';
import { cipipeNativeProvider, registerCipipeCmdbProvider } from './cmdbQueryProvider';
import { getCmdbProvider, resetCmdbProvider } from '../../../core/cmdb';

const get = vi.mocked(axios.get);

describe('cipipe native CMDB objects contract', () => {
  beforeEach(() => {
    get.mockReset();
    resetCmdbProvider();
  });

  it('treats objects as a dict and paginates by total/count', async () => {
    get
      .mockResolvedValueOnce({
        data: {
          ok: true,
          objects: { 'Server::1': { key: 1, class: 'Server', fields: { name: 's1' } } },
          count: 1,
          total: 2,
        },
      } as never)
      .mockResolvedValueOnce({
        data: {
          ok: true,
          objects: { 'Server::2': { key: 2, class: 'Server', fields: { name: 's2' } } },
          count: 1,
          total: 2,
        },
      } as never);

    const res = await cipipeNativeProvider.getObjects('Server', 'SELECT Server', 'name');

    expect(res.success).toBe(true);
    expect(Object.keys(res.data!.objects)).toEqual(['Server::1', 'Server::2']);
    expect(res.data!.count).toBe(2);
    expect(get).toHaveBeenNthCalledWith(1, 'http://cipipe.local/api/v1/cmdb/objects', expect.objectContaining({
      params: expect.objectContaining({ class: 'Server', limit: 5000, offset: 0 }),
    }));
    expect(get).toHaveBeenNthCalledWith(2, 'http://cipipe.local/api/v1/cmdb/objects', expect.objectContaining({
      params: expect.objectContaining({ offset: 1 }),
    }));
  });

  it('stops on an empty page', async () => {
    get.mockResolvedValue({ data: { ok: true, objects: {}, count: 0, total: 10 } } as never);
    const res = await cipipeNativeProvider.getObjects('Server');
    expect(res.success).toBe(true);
    expect(res.data!.count).toBe(0);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('surfaces cipipe errors instead of returning an empty success', async () => {
    get.mockResolvedValue({ data: { ok: false, error: '无权访问' } } as never);
    const res = await cipipeNativeProvider.getObjects('Server');
    expect(res.success).toBe(false);
    expect(res.error).toContain('无权访问');
  });

  it('registers the native provider unconditionally', () => {
    registerCipipeCmdbProvider();
    expect(getCmdbProvider()?.name).toBe('cipipe-native');
  });
});
