/**
 * 菜单布局合并（2026-12-07）
 *
 * 静态 `navigationGroups` 仍是路由/图标/默认名称的唯一来源；后端只保存
 * 「顺序 + 自定义名称 + 所属分组」。合并时按 href 匹配，配置里缺失的菜单
 * 会自动补回，避免以后新增功能因为旧配置而不显示。
 */
import { navigationGroups, type NavGroup, type NavItem } from './navigation';

export interface MenuItemOverride {
  href: string;
  label?: string;
}

export interface MenuGroupOverride {
  key: string;
  label?: string;
  items: MenuItemOverride[];
}

export interface MenuLayoutConfig {
  groups: MenuGroupOverride[];
}

/** 静态菜单的默认布局（保存时作为完整快照） */
export function defaultMenuLayout(): MenuLayoutConfig {
  return {
    groups: navigationGroups.map((g) => ({
      key: g.name,
      label: '',
      items: g.items.map((i) => ({ href: i.href, label: '' })),
    })),
  };
}

function cleanLabel(v: string | undefined): string | undefined {
  const s = (v ?? '').trim();
  return s || undefined;
}

/**
 * 把后端配置合并到静态菜单。
 *
 * - groups 顺序按配置；配置里没有的静态分组追加在末尾
 * - item 的所属分组以配置为准（支持跨组移动）
 * - 配置里没有的静态 item 回到它原本的分组，不会消失
 */
export function mergeMenuLayout(config?: MenuLayoutConfig | null): NavGroup[] {
  if (!config || !Array.isArray(config.groups) || config.groups.length === 0) {
    return navigationGroups;
  }
  const staticItemByHref = new Map<string, { item: NavItem; origin: string }>();
  for (const g of navigationGroups) {
    for (const item of g.items) staticItemByHref.set(item.href, { item, origin: g.name });
  }
  const staticGroupByKey = new Map(navigationGroups.map((g) => [g.name, g]));

  // 显式放置：href -> 目标分组 + 顺序 + 名称
  const placement = new Map<string, { group: string; order: number; label?: string }>();
  for (const g of config.groups) {
    if (!staticGroupByKey.has(g.key)) continue;
    (g.items ?? []).forEach((it, idx) => {
      if (!staticItemByHref.has(it.href)) return;
      placement.set(it.href, {
        group: g.key,
        order: idx,
        label: cleanLabel(it.label),
      });
    });
  }

  const result: NavGroup[] = [];
  const used = new Set<string>();
  const orderedKeys = [
    ...config.groups.map((g) => g.key).filter((k) => staticGroupByKey.has(k)),
    ...navigationGroups.map((g) => g.name).filter((k) => !config.groups.some((c) => c.key === k)),
  ];

  for (const key of orderedKeys) {
    const sg = staticGroupByKey.get(key);
    if (!sg) continue;
    const cfg = config.groups.find((g) => g.key === key);
    const explicit = (cfg?.items ?? [])
      .filter((it) => staticItemByHref.has(it.href)
        && placement.get(it.href)?.group === key)
      .sort((a, b) => (placement.get(a.href)?.order ?? 0) - (placement.get(b.href)?.order ?? 0));

    const items: NavItem[] = [];
    for (const it of explicit) {
      const found = staticItemByHref.get(it.href);
      if (!found || used.has(it.href)) continue;
      used.add(it.href);
      items.push({ ...found.item, label: placement.get(it.href)?.label });
    }
    // 配置未覆盖的静态项：留在原分组（也覆盖“旧配置缺项”的升级场景）
    for (const orig of sg.items) {
      if (used.has(orig.href)) continue;
      const p = placement.get(orig.href);
      if (p && p.group !== key) continue; // 已被显式移动到别的组
      used.add(orig.href);
      items.push({ ...orig });
    }
    result.push({
      ...sg,
      label: cleanLabel(cfg?.label),
      items,
    });
  }

  // 兜底：配置里完全没出现、但静态分组存在且未处理的 item（理论上不会发生）
  for (const g of navigationGroups) {
    const target = result.find((r) => r.name === g.name);
    if (!target) continue;
    for (const item of g.items) {
      if (!used.has(item.href)) {
        target.items.push({ ...item });
        used.add(item.href);
      }
    }
  }
  return result;
}

/** 把合并后的菜单转成可保存的快照（带当前所有项） */
export function toMenuLayout(groups: NavGroup[]): MenuLayoutConfig {
  return {
    groups: groups.map((g) => ({
      key: g.name,
      label: g.label ?? '',
      items: g.items.map((i) => ({ href: i.href, label: i.label ?? '' })),
    })),
  };
}
