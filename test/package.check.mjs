/**
 * 包元数据检查（零依赖，node test/package.check.mjs）
 * 复盘教训：2026-12-10 用 PowerShell Set-Content 改版本时给 package.json 写入了 BOM，
 * DSH 解析 JSON 直接报 "Unexpected token '﻿'"，插件显示"包不可用"、不加载。
 * 这里把 BOM、JSON 可解析、版本一致性、files 清单都钉死。
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs' // 文件读取
import { fileURLToPath } from 'node:url' // URL → 路径
import { join, extname, sep } from 'node:path' // 路径工具

const root = fileURLToPath(new URL('..', import.meta.url)) // 仓库根目录
let failed = 0 // 失败计数
/**
 * 断言相等
 * @param {unknown} actual 实际值
 * @param {unknown} expected 期望值
 * @param {string} label 用例名
 * @returns {void}
 */
function check(actual, expected, label) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected) // 序列化比对
  if (!ok) { failed += 1; console.error(`✗ ${label}`, { actual, expected }) } // 失败记录
  else console.log(`✓ ${label}`) // 通过
}

/**
 * 判断文件是否以 UTF-8 BOM 开头
 * @param {string} path 文件路径
 * @returns {boolean} 有 BOM 返回 true
 */
function hasBom(path) {
  const bytes = readFileSync(path) // 读原始字节
  return bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF // BOM 三字节
}

/**
 * 递归收集文本文件（跳过 .git 与 node_modules）
 * @param {string} dir 目录
 * @returns {string[]} 文件路径
 */
function collect(dir) {
  const out = [] // 结果
  for (const entry of readdirSync(dir)) { // 遍历目录项
    if (entry === '.git' || entry === 'node_modules') continue // 跳过
    const path = join(dir, entry) // 完整路径
    const stat = statSync(path) // 元信息
    if (stat.isDirectory()) out.push(...collect(path)) // 递归
    else if (['.json', '.js', '.mjs', '.md', '.yml', '.yaml'].includes(extname(entry))) out.push(path) // 只收文本类
  }
  return out // 返回
}

// —— 1. 全仓库文本文件不得带 BOM ——
const bomFiles = collect(root)
  .filter((path) => hasBom(path))
  .map((path) => path.slice(root.length).replaceAll(sep, '/')) // 相对路径便于阅读
check(bomFiles, [], '所有文本文件无 BOM')

// —— 2. package.json 可解析、版本与 VERSION 一致 ——
const manifestText = readFileSync(join(root, 'package.json'), 'utf8') // 原始文本
let manifest // 解析结果
try {
  manifest = JSON.parse(manifestText) // 解析
} catch (error) {
  check(`解析失败: ${error instanceof Error ? error.message : String(error)}`, '可解析', 'package.json 可被 JSON.parse')
  process.exit(1) // 后面的检查失去意义
}
const versionFile = readFileSync(join(root, 'VERSION'), 'utf8').trim() // VERSION 文件
check(manifest.version, versionFile, 'package.json 版本与 VERSION 一致')
check(manifestText.startsWith('\uFEFF'), false, 'package.json 首字符不是 BOM')

// —— 3. files 清单里的文件都存在（npm 包不会漏文件）——
const missing = (manifest.files ?? []).filter((name) => !existsSync(join(root, name))) // 缺失项
check(missing, [], 'files 清单中的文件都存在')

// —— 4. 包入口存在（main / exports 指向真实文件）——
check(existsSync(join(root, manifest.main ?? 'index.js')), true, 'main 入口存在')
check(existsSync(join(root, 'client.js')), true, 'client.js 存在')

if (failed > 0) process.exit(1) // 有失败非零退出
console.log('包元数据检查通过')
