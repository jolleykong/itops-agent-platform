#!/usr/bin/env node
/**
 * 模块边界登记检查（2026-12-11）
 *
 * 扫描 backend/src/modules/<module>/services/** 里对其他模块 services 的 import。
 * 默认：未登记的跨模块 import 退出 1；已登记但已不存在的条目只 warning。
 * --update：只增不删，生成/补齐登记文件（已有 reason/owner 保留）。
 *
 * 用法：
 *   node scripts/check-module-boundaries.js
 *   node scripts/check-module-boundaries.js --update
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const BACKEND = path.join(ROOT, 'backend');
const SRC = path.join(BACKEND, 'src');
const MODULES = path.join(SRC, 'modules');
const REGISTRY = path.join(BACKEND, 'module-boundaries.json');
const ts = require(path.join(BACKEND, 'node_modules', 'typescript'));

const DEFAULT_REASON = '存量跨模块 service 依赖（待评估）';

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) out.push(full);
  }
  return out;
}

function moduleOf(file) {
  const rel = path.relative(MODULES, file);
  if (rel.startsWith('..')) return null;
  return rel.split(path.sep)[0] || null;
}

function resolveSpecifier(file, spec) {
  if (!spec.startsWith('.') && !spec.startsWith('modules/') && !spec.startsWith('src/modules/')) return null;
  let base;
  if (spec.startsWith('.')) base = path.resolve(path.dirname(file), spec);
  else if (spec.startsWith('modules/')) base = path.resolve(SRC, spec);
  else base = path.resolve(BACKEND, spec);

  const candidates = [base, `${base}.ts`, path.join(base, 'index.ts')];
  const hit = candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
  return path.normalize(hit || `${base}.ts`);
}

function targetModuleOf(target) {
  const rel = path.relative(SRC, target);
  const parts = rel.split(path.sep);
  if (parts[0] !== 'modules' || parts[2] !== 'services') return null;
  return parts[1] || null;
}

function importsOf(file) {
  const source = fs.readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.ES2020, true, ts.ScriptKind.TS);
  const specs = [];
  const add = (node) => {
    if (node && ts.isStringLiteralLike(node) && node.text) specs.push(node.text);
  };
  for (const stmt of sf.statements) {
    if ((ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) && stmt.moduleSpecifier) {
      add(stmt.moduleSpecifier);
    }
  }
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const isDynamic = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      if ((isDynamic || isRequire) && node.arguments.length > 0) add(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return [...new Set(specs)];
}

function scan() {
  const entries = new Map();
  const moduleDirs = fs.readdirSync(MODULES, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => path.join(MODULES, d.name, 'services'))
    .filter((dir) => fs.existsSync(dir));
  const files = moduleDirs.flatMap((dir) => walk(dir));
  for (const file of files) {
    const sourceModule = moduleOf(file);
    if (!sourceModule) continue;
    for (const spec of importsOf(file)) {
      const target = resolveSpecifier(file, spec);
      if (!target) continue;
      const targetModule = targetModuleOf(target);
      if (!targetModule || targetModule === sourceModule) continue;
      const fileRel = path.relative(BACKEND, file).split(path.sep).join('/');
      const targetRel = path.relative(BACKEND, target).split(path.sep).join('/');
      const key = `${sourceModule}|${targetModule}|${fileRel}|${targetRel}`;
      entries.set(key, {
        from: sourceModule,
        to: targetModule,
        file: fileRel,
        target: targetRel,
        reason: DEFAULT_REASON,
        owner: sourceModule,
        status: 'legacy',
      });
    }
  }
  return [...entries.values()].sort((a, b) =>
    a.from.localeCompare(b.from) || a.to.localeCompare(b.to)
    || a.file.localeCompare(b.file) || a.target.localeCompare(b.target));
}

function keyOf(e) {
  return `${e.from}|${e.to}|${e.file}|${e.target}`;
}

function readRegistry() {
  try {
    const parsed = JSON.parse(fs.readFileSync(REGISTRY, 'utf8'));
    return Array.isArray(parsed) ? parsed : (parsed.entries || []);
  } catch {
    return [];
  }
}

function writeRegistry(entries) {
  const body = { version: 1, description: '跨模块 service import 登记（只增不删；新增项需人工确认）', entries };
  fs.writeFileSync(REGISTRY, `${JSON.stringify(body, null, 2)}\n`, 'utf8');
}

function main() {
  const update = process.argv.includes('--update');
  const scanned = scan();
  const registered = readRegistry();

  if (update) {
    const map = new Map(registered.map((e) => [keyOf(e), e]));
    let added = 0;
    for (const e of scanned) {
      if (!map.has(keyOf(e))) {
        map.set(keyOf(e), e);
        added += 1;
      }
    }
    const entries = [...map.values()].sort((a, b) =>
      a.from.localeCompare(b.from) || a.to.localeCompare(b.to)
      || a.file.localeCompare(b.file) || (a.target || '').localeCompare(b.target || ''));
    writeRegistry(entries);
    console.log(`--update 完成：扫描 ${scanned.length} 条，新增 ${added} 条，登记文件共 ${entries.length} 条（未删除失效条目）`);
    return;
  }

  const registeredKeys = new Set(registered.map((e) => keyOf(e)));
  const scannedKeys = new Set(scanned.map((e) => keyOf(e)));
  const missing = scanned.filter((e) => !registeredKeys.has(keyOf(e)));
  const stale = registered.filter((e) => !scannedKeys.has(keyOf(e)));
  const malformed = registered.filter((e) => !e.from || !e.to || !e.file || !e.reason || !e.owner || e.status !== 'legacy');

  console.log(`已登记 ${registered.length} 条；扫描到 ${scanned.length} 条；未登记新增 ${missing.length} 条；已失效 ${stale.length} 条。`);
  if (malformed.length > 0) {
    console.warn(`登记条目字段不完整 ${malformed.length} 条，请补 from/to/file/reason/owner/status=legacy。`);
  }
  if (stale.length > 0) {
    console.warn('已登记但当前代码不再存在的条目（仅 warning，--update 不会删除）：');
    for (const e of stale.slice(0, 20)) console.warn(`  - ${e.from} -> ${e.to} :: ${e.file}`);
  }
  if (missing.length > 0) {
    console.error('发现未登记的跨模块 service import（请先登记并写 reason）：');
    for (const e of missing) {
      console.error(`  - ${e.from} -> ${e.to} :: ${e.file} -> ${e.target}`);
    }
    console.error('先运行 `node scripts/check-module-boundaries.js --update` 生成条目，再人工确认 reason/owner。');
    process.exit(1);
  }
  const byDirection = new Map();
  for (const e of scanned) {
    const k = `${e.from} -> ${e.to}`;
    byDirection.set(k, (byDirection.get(k) || 0) + 1);
  }
  const top = [...byDirection.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  console.log('Top 依赖方向：');
  for (const [k, n] of top) console.log(`  ${k}: ${n}`);
  console.log('模块边界检查通过。');
}

main();
