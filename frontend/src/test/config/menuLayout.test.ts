import { describe, expect, it } from 'vitest';
import { navigationGroups } from '@/config/navigation';
import {
  applyTenantLayout, defaultMenuLayout, filterByUser, mergeMenuLayout,
  toMenuLayout, type MenuLayoutConfig,
} from '@/config/menuLayout';

describe('menuLayout', () => {
  it('无配置时返回静态菜单', () => {
    expect(mergeMenuLayout(null)).toBe(navigationGroups);
  });

  it('默认快照覆盖全部菜单项', () => {
    const cfg = defaultMenuLayout();
    const total = navigationGroups.reduce((n, g) => n + g.items.length, 0);
    expect(cfg.groups.flatMap((g) => g.items)).toHaveLength(total);
    expect(cfg.groups.map((g) => g.key)).toEqual(navigationGroups.map((g) => g.name));
  });

  it('按配置调整顺序与名称，并支持跨组移动', () => {
    const first = navigationGroups[0];
    const second = navigationGroups[1];
    const moved = first.items[0].href;
    const cfg: MenuLayoutConfig = {
      groups: [
        { key: second.name, label: '我的看板', items: [
          { href: moved, label: '首页' },
          ...second.items.map((i) => ({ href: i.href })),
        ] },
        { key: first.name, label: '', items: first.items
          .filter((i) => i.href !== moved)
          .map((i) => ({ href: i.href })) },
      ],
    };
    const merged = mergeMenuLayout(cfg);
    expect(merged[0].name).toBe(second.name);
    expect(merged[0].label).toBe('我的看板');
    expect(merged[0].items[0].href).toBe(moved);
    expect(merged[0].items[0].label).toBe('首页');
    expect(merged[0].items[0].name).toBe(first.items[0].name);
    // 未出现在配置里的分组追加在末尾
    expect(merged.map((g) => g.name)).toContain(navigationGroups[2].name);
  });

  it('旧配置缺项时自动补回，不会让新菜单消失', () => {
    const first = navigationGroups[0];
    const cfg: MenuLayoutConfig = {
      groups: [{
        key: first.name,
        label: '',
        items: first.items.slice(0, 1).map((i) => ({ href: i.href })),
      }],
    };
    const merged = mergeMenuLayout(cfg);
    const hrefs = merged.flatMap((g) => g.items.map((i) => i.href));
    expect(hrefs).toContain(first.items[1].href);
  });

  it('toMenuLayout 保留分组名称与项名称', () => {
    const first = navigationGroups[0];
    const cfg = toMenuLayout([
      { ...first, label: '改名', items: first.items.map((i, idx) => (
        idx === 0 ? { ...i, label: '首项' } : { ...i }
      )) },
    ]);
    expect(cfg.groups[0].label).toBe('改名');
    expect(cfg.groups[0].items[0].label).toBe('首项');
  });
});


describe('applyTenantLayout / filterByUser', () => {
  it('租户配置只做减法：隐藏项不会被补回，未知 href 被忽略', () => {
    const platform = mergeMenuLayout(null);
    const group = platform[0];
    const cfg: MenuLayoutConfig = {
      groups: [{
        key: group.name,
        label: '租户菜单',
        items: [
          { href: group.items[0].href },
          { href: '/not-in-static-menu' },
        ],
      }],
    };
    const out = applyTenantLayout(platform, cfg);
    expect(out).toHaveLength(1);
    expect(out[0].label).toBe('租户菜单');
    expect(out[0].items.map((i) => i.href)).toEqual([group.items[0].href]);
  });

  it('无租户配置时继承平台全量', () => {
    const platform = mergeMenuLayout(null);
    expect(applyTenantLayout(platform, null)).toBe(platform);
  });

  it('平台域只对 admin 可见，viewer 仍看业务域', () => {
    const groups = mergeMenuLayout(null);
    const viewer = filterByUser(groups, { role: 'viewer' });
    expect(viewer.some((g) => g.scope === 'platform')).toBe(false);
    expect(viewer.some((g) => g.scope === 'business')).toBe(true);

    const admin = filterByUser(groups, { role: 'admin' });
    expect(admin.some((g) => g.scope === 'platform')).toBe(true);
  });
});
