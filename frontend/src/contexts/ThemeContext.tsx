import type { ReactNode } from 'react';
import { createContext, useContext, useState, useEffect } from 'react';
import {
  BRAND_PRESETS,
  BRAND_STORAGE_KEY,
  DEFAULT_BRAND_PRESET,
  brandPrimary,
  getBrandPreset,
  isBrandPresetId,
  type BrandPreset,
  type BrandPresetId,
} from '../config/brandPresets';

type ThemeType = 'dark' | 'light';

interface ThemeContextType {
  theme: ThemeType;
  toggleTheme: () => void;
  /** 品牌主色 preset（只影响 brand token，不影响状态色） */
  brand: BrandPresetId;
  brandPreset: BrandPreset;
  brandPresets: readonly BrandPreset[];
  setBrand: (id: BrandPresetId) => void;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

/** #rrggbb → "r g b"，供 Tailwind rgb(var(--color-primary-rgb) / <alpha>) 使用 */
function hexToRgbTriplet(hex: string): string {
  const raw = hex.replace('#', '');
  const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
  const n = parseInt(full, 16);
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<ThemeType>(() => {
    const saved = localStorage.getItem('theme');
    // 旧值只有 dark/light；其他脏值按默认 dark，不抛错。
    return saved === 'light' ? 'light' : 'dark';
  });

  // 旧版本没有 theme-brand 键：读到 undefined 时回落 ocean，不迁移、不报错。
  const [brand, setBrandState] = useState<BrandPresetId>(() => {
    const saved = localStorage.getItem(BRAND_STORAGE_KEY);
    return isBrandPresetId(saved) ? saved : DEFAULT_BRAND_PRESET;
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'light') {
      root.setAttribute('data-theme', 'light');
      root.classList.remove('dark');
      document.body.style.background = '#eef2f7';
    } else {
      root.removeAttribute('data-theme');
      root.classList.add('dark');
      document.body.style.background = 'linear-gradient(135deg, #1a2233 0%, #131c2d 100%)';
    }
    localStorage.setItem('theme', theme);
  }, [theme]);

  // 品牌主色写进 CSS 变量，Tailwind 的 primary/bg-primary/text-primary 跟随。
  // 同时写 rgb 三元组，让 bg-primary/10 这类透明度修饰符可用。
  // 状态色变量（--color-success/warning/error/info）不在此处改动。
  useEffect(() => {
    const primary = brandPrimary(brand, theme);
    const root = document.documentElement;
    root.style.setProperty('--color-primary', primary);
    root.style.setProperty('--color-primary-rgb', hexToRgbTriplet(primary));
    localStorage.setItem(BRAND_STORAGE_KEY, brand);
  }, [brand, theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  const setBrand = (id: BrandPresetId) => {
    if (isBrandPresetId(id)) setBrandState(id);
  };

  return (
    <ThemeContext.Provider
      value={{
        theme,
        toggleTheme,
        brand,
        brandPreset: getBrandPreset(brand),
        brandPresets: BRAND_PRESETS,
        setBrand,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (context === undefined) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}
