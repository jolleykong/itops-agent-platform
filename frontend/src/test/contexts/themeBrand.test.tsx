import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { ThemeProvider, useTheme } from '../../contexts/ThemeContext';
import {
  BRAND_PRESETS,
  DEFAULT_BRAND_PRESET,
  brandPrimary,
  getBrandPreset,
  isBrandPresetId,
} from '../../config/brandPresets';

function installStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  const storage = {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  };
  Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });
  return map;
}

function Probe() {
  const { theme, brand, setBrand } = useTheme();
  return (
    <div>
      <span data-testid="theme">{theme}</span>
      <span data-testid="brand">{brand}</span>
      <button type="button" onClick={() => setBrand('cyan')}>cyan</button>
      <button type="button" onClick={() => setBrand('not-a-preset' as never)}>bad</button>
    </div>
  );
}

describe('brand presets', () => {
  beforeEach(() => {
    document.documentElement.removeAttribute('style');
    document.documentElement.removeAttribute('data-theme');
  });
  afterEach(() => cleanup());

  it('defines the six decision-table presets with light/dark values', () => {
    expect(BRAND_PRESETS.map((p) => p.id)).toEqual(['ocean', 'forest', 'violet', 'indigo', 'cyan', 'amber']);
    for (const p of BRAND_PRESETS) {
      expect(p.light).toMatch(/^#[0-9a-f]{6}$/i);
      expect(p.dark).toMatch(/^#[0-9a-f]{6}$/i);
      expect(p.dark).not.toBe(p.light);
    }
    expect(brandPrimary('amber', 'light')).toBe('#b45309');
    expect(brandPrimary('amber', 'dark')).toBe('#d97706');
  });

  it('falls back to ocean for legacy or unknown values', () => {
    expect(isBrandPresetId('blue')).toBe(false);
    expect(isBrandPresetId(null)).toBe(false);
    expect(getBrandPreset('blue').id).toBe(DEFAULT_BRAND_PRESET);
    expect(getBrandPreset(undefined).id).toBe('ocean');
  });

  it('reads an old theme value and defaults brand without migration', () => {
    installStorage({ theme: 'light' });
    render(<ThemeProvider><Probe /></ThemeProvider>);
    expect(screen.getByTestId('theme').textContent).toBe('light');
    expect(screen.getByTestId('brand').textContent).toBe('ocean');
    expect(document.documentElement.style.getPropertyValue('--color-primary')).toBe('#409eff');
    expect(document.documentElement.style.getPropertyValue('--color-primary-rgb')).toBe('64 158 255');
  });

  it('switches preset, persists it and applies the dark variant', () => {
    const map = installStorage({ theme: 'dark', 'theme-brand': 'violet' });
    render(<ThemeProvider><Probe /></ThemeProvider>);
    expect(screen.getByTestId('brand').textContent).toBe('violet');
    expect(document.documentElement.style.getPropertyValue('--color-primary')).toBe('#a78bfa');
    expect(document.documentElement.style.getPropertyValue('--color-primary-rgb')).toBe('167 139 250');

    fireEvent.click(screen.getByText('cyan'));
    expect(screen.getByTestId('brand').textContent).toBe('cyan');
    expect(map.get('theme-brand')).toBe('cyan');
    expect(document.documentElement.style.getPropertyValue('--color-primary')).toBe('#22d3ee');
    expect(document.documentElement.style.getPropertyValue('--color-primary-rgb')).toBe('34 211 238');

    // 非法值被忽略，不写坏存储
    fireEvent.click(screen.getByText('bad'));
    expect(screen.getByTestId('brand').textContent).toBe('cyan');
  });

  it('never writes status color variables', () => {
    installStorage({ theme: 'dark' });
    render(<ThemeProvider><Probe /></ThemeProvider>);
    fireEvent.click(screen.getByText('cyan'));
    for (const key of ['--color-success', '--color-warning', '--color-error', '--color-info']) {
      expect(document.documentElement.style.getPropertyValue(key)).toBe('');
    }
  });
});
