/**
 * 品牌色预设池（2026-12-14，对应《界面风格选择器可行性与方案》§6.5）
 *
 * 只用于 brand 语义 token（antd colorPrimary + CSS --color-primary）。
 * 状态色 success/warning/error/info 不在此处，任何 preset 都不得改变状态语义。
 *
 * light/dark 两档：浅色背景用 light 值，深色背景用 dark 值（更亮的同色相）。
 * amber 只作主色，不用作状态标识（避免与告警黄混淆）。
 */

export type BrandPresetId = 'ocean' | 'forest' | 'violet' | 'indigo' | 'cyan' | 'amber';

export interface BrandPreset {
  id: BrandPresetId;
  /** 中文名（选择器展示） */
  name: string;
  /** 英文名 */
  nameEn: string;
  /** 浅色模式主色 */
  light: string;
  /** 深色模式主色（提亮） */
  dark: string;
}

export const BRAND_PRESETS: readonly BrandPreset[] = [
  { id: 'ocean', name: '经典蓝', nameEn: 'Ocean', light: '#409eff', dark: '#69b1ff' },
  { id: 'forest', name: '科技绿', nameEn: 'Forest', light: '#00b578', dark: '#34d399' },
  { id: 'violet', name: '商务紫', nameEn: 'Violet', light: '#7c3aed', dark: '#a78bfa' },
  { id: 'indigo', name: '靛青', nameEn: 'Indigo', light: '#4f46e5', dark: '#818cf8' },
  { id: 'cyan', name: '青碧', nameEn: 'Cyan', light: '#0891b2', dark: '#22d3ee' },
  { id: 'amber', name: '琥珀', nameEn: 'Amber', light: '#b45309', dark: '#d97706' },
] as const;

export const DEFAULT_BRAND_PRESET: BrandPresetId = 'ocean';

/** localStorage 键：theme 键保持原样（dark/light），品牌色单独一键 */
export const BRAND_STORAGE_KEY = 'theme-brand';

/** 旧值/脏值兼容：不认识的一律回落默认 ocean，不抛错 */
export function isBrandPresetId(value: unknown): value is BrandPresetId {
  return typeof value === 'string' && BRAND_PRESETS.some((p) => p.id === value);
}

export function getBrandPreset(id: string | null | undefined): BrandPreset {
  return BRAND_PRESETS.find((p) => p.id === id) ?? BRAND_PRESETS[0];
}

/** 当前主题下应使用的品牌主色 */
export function brandPrimary(id: string | null | undefined, theme: 'dark' | 'light'): string {
  const preset = getBrandPreset(id);
  return theme === 'dark' ? preset.dark : preset.light;
}
