import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('axios', () => ({
  default: { post: vi.fn() },
}));

import axios from 'axios';
import { zabbixService } from './zabbixService';

const post = vi.mocked(axios.post);
const OPTS = { url: 'http://zabbix.local/api_jsonrpc.php' };

describe('Zabbix JSON-RPC contract', () => {
  beforeEach(() => {
    post.mockReset();
  });

  it('unwraps result from a 200 envelope', async () => {
    post.mockResolvedValue({
      status: 200,
      data: { jsonrpc: '2.0', result: [{ hostid: '1', host: 'h1' }], id: 1 },
    } as never);
    const res = await zabbixService.getHosts('auth', {}, OPTS);
    expect(res.success).toBe(true);
    expect(res.data).toEqual([{ hostid: '1', host: 'h1' }]);
    expect(post).toHaveBeenCalledWith(OPTS.url, expect.objectContaining({ method: 'host.get' }), expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer auth' }),
    }));
  });

  it('turns JSON-RPC error into success:false', async () => {
    post.mockResolvedValue({
      status: 200,
      data: { jsonrpc: '2.0', error: { code: -32602, message: 'Invalid params', data: 'bad' }, id: 1 },
    } as never);
    const res = await zabbixService.getHosts('auth', {}, OPTS);
    expect(res.success).toBe(false);
    expect(res.error).toContain('Invalid params');
  });

  it('reports HTTP 5xx instead of parsing body', async () => {
    post.mockResolvedValue({ status: 502, data: 'bad gateway' } as never);
    const res = await zabbixService.getHosts('auth', {}, OPTS);
    expect(res.success).toBe(false);
    expect(res.error).toContain('HTTP 502');
  });

  it('distinguishes timeout from other network errors', async () => {
    post.mockRejectedValue({ code: 'ECONNABORTED', message: 'timeout' });
    const res = await zabbixService.getHosts('auth', {}, OPTS);
    expect(res.success).toBe(false);
    expect(res.error).toContain('超时');
  });

  it('does not call Zabbix when url is missing', async () => {
    const res = await zabbixService.getHosts('auth', {}, { url: '' });
    expect(res.success).toBe(false);
    expect(post).not.toHaveBeenCalled();
  });
});
