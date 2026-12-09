/**
 * 菜单布局设置（2026-12-07）
 *
 * 允许管理员在 Web 端调整：
 *   · 分组顺序 / 分组名称
 *   · 菜单项顺序 / 菜单项名称
 *   · 菜单项所属分组（层级调整）
 *
 * 只保存「顺序 + 名称 + 分组」，图标与路由仍由 navigation.ts 提供；
 * 配置里缺失的菜单会自动补回，避免升级后新功能“消失”。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  Alert, Button, Card, Empty, Input, Select, Space, Tag, message,
} from 'antd';
import {
  ArrowDown, ArrowUp, RotateCcw, Save,
} from 'lucide-react';
import api from '@/lib/api';
import { navigationGroups } from '@/config/navigation';
import {
  mergeMenuLayout, toMenuLayout, type MenuGroupOverride, type MenuLayoutConfig,
} from '@/config/menuLayout';
import { useAuth } from '@/contexts/AuthContext';

const itemByHref = new Map(
  navigationGroups.flatMap((g) => g.items.map((i) => [i.href, i] as const)),
);
const groupByKey = new Map(navigationGroups.map((g) => [g.name, g] as const));

export default function MenuSettings() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<MenuGroupOverride[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isAdmin = user?.role === 'admin';

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data } = await api.get('/settings/navigation');
      const payload = (data as { data?: { config?: MenuLayoutConfig | null } })?.data
        ?? (data as { config?: MenuLayoutConfig | null });
      const merged = mergeMenuLayout(payload?.config ?? null);
      setDraft(toMenuLayout(merged).groups);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载菜单布局失败');
      setDraft(toMenuLayout(mergeMenuLayout(null)).groups);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const groupOptions = useMemo(
    () => draft.map((g) => ({
      value: g.key,
      label: g.label?.trim() || t(groupByKey.get(g.key)?.name ?? g.key),
    })),
    [draft, t],
  );

  const setGroupLabel = (key: string, label: string) => {
    setDraft((prev) => prev.map((g) => (g.key === key ? { ...g, label } : g)));
  };

  const moveGroup = (index: number, delta: number) => {
    setDraft((prev) => {
      const next = [...prev];
      const to = index + delta;
      if (to < 0 || to >= next.length) return prev;
      [next[index], next[to]] = [next[to], next[index]];
      return next;
    });
  };

  const moveItem = (groupKey: string, index: number, delta: number) => {
    setDraft((prev) => prev.map((g) => {
      if (g.key !== groupKey) return g;
      const items = [...g.items];
      const to = index + delta;
      if (to < 0 || to >= items.length) return g;
      [items[index], items[to]] = [items[to], items[index]];
      return { ...g, items };
    }));
  };

  const setItemLabel = (groupKey: string, href: string, label: string) => {
    setDraft((prev) => prev.map((g) => (
      g.key === groupKey
        ? { ...g, items: g.items.map((i) => (i.href === href ? { ...i, label } : i)) }
        : g
    )));
  };

  const moveItemToGroup = (fromKey: string, href: string, toKey: string) => {
    if (fromKey === toKey) return;
    setDraft((prev) => {
      const next = prev.map((g) => ({ ...g, items: [...g.items] }));
      const from = next.find((g) => g.key === fromKey);
      const to = next.find((g) => g.key === toKey);
      if (!from || !to) return prev;
      const idx = from.items.findIndex((i) => i.href === href);
      if (idx < 0) return prev;
      const [item] = from.items.splice(idx, 1);
      to.items.push(item);
      return next;
    });
  };

  const reset = () => {
    setDraft(toMenuLayout(mergeMenuLayout(null)).groups);
    message.info('已恢复默认布局，点击「保存布局」后生效');
  };

  const save = async () => {
    if (!isAdmin) {
      message.warning('只有管理员可以修改菜单布局');
      return;
    }
    setSaving(true);
    try {
      await api.put('/settings/navigation', { config: { groups: draft } });
      await queryClient.invalidateQueries({ queryKey: ['navigation-layout'] });
      message.success('菜单布局已保存，左侧菜单已即时更新');
    } catch (e) {
      message.error(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <Card loading title="菜单布局" />;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold text-text-primary">菜单布局</h3>
          <p className="text-sm text-text-secondary mt-1">
            调整左侧菜单的显示顺序、名称和所属分组。名称留空表示使用系统默认名称；
            移动分组即调整菜单层级。保存后所有用户的侧边栏立即生效。
          </p>
        </div>
        <Space>
          <Button icon={<RotateCcw size={14} />} onClick={reset}>恢复默认</Button>
          <Button
            type="primary"
            icon={<Save size={14} />}
            loading={saving}
            disabled={!isAdmin}
            onClick={() => void save()}
          >
            保存布局
          </Button>
        </Space>
      </div>

      {!isAdmin && (
        <Alert type="warning" showIcon message="只有管理员可以修改菜单布局，当前为只读预览。" />
      )}
      {error && <Alert type="error" showIcon message={error} />}
      <Alert
        type="info"
        showIcon
        message="配置只保存顺序、名称和所属分组；图标与页面路由仍由系统内置菜单提供。新增功能会自动出现在原分组，不会因旧配置丢失。"
      />

      {draft.length === 0 ? (
        <Empty description="没有可配置的菜单" />
      ) : draft.map((group, gi) => {
        const staticGroup = groupByKey.get(group.key);
        const defaultGroupName = staticGroup ? (staticGroup.label || t(staticGroup.name)) : group.key;
        return (
          <Card
            key={group.key}
            size="small"
            title={(
              <div className="flex flex-wrap items-center gap-2">
                <Tag color="blue">{defaultGroupName}</Tag>
                <Input
                  size="small"
                  style={{ width: 220 }}
                  value={group.label ?? ''}
                  placeholder={`自定义名称（默认：${defaultGroupName}）`}
                  onChange={(e) => setGroupLabel(group.key, e.target.value)}
                  maxLength={50}
                />
                <span className="text-xs text-text-tertiary">{group.items.length} 项</span>
              </div>
            )}
            extra={(
              <Space size={4}>
                <Button
                  size="small"
                  type="text"
                  icon={<ArrowUp size={14} />}
                  disabled={gi === 0}
                  onClick={() => moveGroup(gi, -1)}
                  title="分组上移"
                />
                <Button
                  size="small"
                  type="text"
                  icon={<ArrowDown size={14} />}
                  disabled={gi === draft.length - 1}
                  onClick={() => moveGroup(gi, 1)}
                  title="分组下移"
                />
              </Space>
            )}
          >
            <div className="space-y-1">
              {group.items.map((item, ii) => {
                const staticItem = itemByHref.get(item.href);
                const defaultItemName = staticItem ? (staticItem.label || t(staticItem.name)) : item.href;
                const ItemIcon = staticItem?.icon;
                return (
                  <div
                    key={item.href}
                    className="flex flex-wrap items-center gap-2 rounded-md border border-border/70 px-2 py-1.5"
                  >
                    {ItemIcon && <ItemIcon size={14} className="text-text-secondary shrink-0" />}
                    <div className="min-w-[160px] flex-1">
                      <div className="text-sm text-text-primary">{defaultItemName}</div>
                      <div className="text-[11px] text-text-tertiary font-mono">{item.href}</div>
                    </div>
                    <Input
                      size="small"
                      style={{ width: 200 }}
                      value={item.label ?? ''}
                      placeholder={`自定义名称（默认：${defaultItemName}）`}
                      onChange={(e) => setItemLabel(group.key, item.href, e.target.value)}
                      maxLength={50}
                    />
                    <Select
                      size="small"
                      style={{ width: 180 }}
                      value={group.key}
                      options={groupOptions}
                      onChange={(v) => moveItemToGroup(group.key, item.href, v)}
                    />
                    <Space size={2}>
                      <Button
                        size="small"
                        type="text"
                        icon={<ArrowUp size={13} />}
                        disabled={ii === 0}
                        onClick={() => moveItem(group.key, ii, -1)}
                        title="上移"
                      />
                      <Button
                        size="small"
                        type="text"
                        icon={<ArrowDown size={13} />}
                        disabled={ii === group.items.length - 1}
                        onClick={() => moveItem(group.key, ii, 1)}
                        title="下移"
                      />
                    </Space>
                  </div>
                );
              })}
              {group.items.length === 0 && (
                <div className="text-xs text-text-tertiary py-2">
                  该分组暂无菜单，可从其它分组移入。
                </div>
              )}
            </div>
          </Card>
        );
      })}
    </div>
  );
}
