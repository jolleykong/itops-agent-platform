/**
 * POSIX shell 单引号转义。
 *
 * 只用于「固定模板 + 用户参数」的只读诊断命令，避免参数里的
 * `; | && $() \`` 等字符把只读工具变成任意命令执行。
 */
export function shellQuote(value: unknown): string {
  return `'${String(value ?? '').replace(/'/g, `'\\''`)}'`;
}

/** 数字参数只接受有限数值 */
export function shellNumber(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** 文件/目录参数：防止以 - 开头被当成命令选项，再按 POSIX 单引号转义 */
export function shellPath(value: unknown): string {
  const raw = String(value ?? '');
  return shellQuote(raw.startsWith('-') ? `./${raw}` : raw);
}
