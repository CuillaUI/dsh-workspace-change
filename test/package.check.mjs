/**
 * 包元数据检查（零依赖，node test/package.check.mjs）
 * 钉死：无 BOM（2026-12-10 Set-Content 写 BOM 致 DSH 报"包不可用"的教训）、JSON 可解析、版本一致、files 齐全
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, extname, sep } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
let failed = 0;
function check(actual, expected, label) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { console.log(`✓ ${label}`); return; }
  failed += 1;
  console.error(`✗ ${label}`, { actual, expected });
}

const hasBom = (path) => {
  const bytes = readFileSync(path);
  return bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF;
};
function collect(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === '.git' || entry === 'node_modules') continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...collect(path));
    else if (['.json', '.js', '.mjs', '.md', '.yml', '.yaml'].includes(extname(entry))) out.push(path);
  }
  return out;
}

// —— 全仓库文本文件不得带 BOM ——
const bomFiles = collect(root).filter(hasBom).map((path) => path.slice(root.length).replaceAll(sep, '/'));
check(bomFiles, [], '所有文本文件无 BOM');

// —— package.json 可解析、版本与 VERSION 一致 ——
const manifestText = readFileSync(join(root, 'package.json'), 'utf8');
let manifest;
try { manifest = JSON.parse(manifestText); }
catch (error) {
  check(`解析失败: ${error instanceof Error ? error.message : String(error)}`, '可解析', 'package.json 可被 JSON.parse');
  process.exit(1);
}
check(manifest.version, readFileSync(join(root, 'VERSION'), 'utf8').trim(), 'package.json 版本与 VERSION 一致');
check(manifestText.startsWith('\uFEFF'), false, 'package.json 首字符不是 BOM');

// —— files 清单与入口存在 ——
check((manifest.files ?? []).filter((name) => !existsSync(join(root, name))), [], 'files 清单中的文件都存在');
check(existsSync(join(root, manifest.main ?? 'index.js')), true, 'main 入口存在');
check(existsSync(join(root, 'client.js')), true, 'client.js 存在');

if (failed > 0) process.exit(1);
console.log('包元数据检查通过');
