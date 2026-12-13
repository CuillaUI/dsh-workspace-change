/**
 * 虚拟父子层级 DOM 冒烟（可选：需要本机装有 jsdom，缺省自动跳过）
 * 用 jsdom 拼出 DSH 原生工作区树结构，验证缩进/折叠/顺序/解除，以及"渲染不自激"
 * 运行：node test/hierarchy.dom.mjs
 * 说明：jsdom 不在本包依赖里，可 npm i -g jsdom，或临时安装后用 WSC_JSDOM 指向 jsdom 包目录（也兼容指向其所在的 node_modules 目录）
 */
import { readFileSync, writeFileSync } from 'node:fs' // 读写文件
import { tmpdir } from 'node:os' // 临时目录
import { join } from 'node:path' // 路径拼接
import { pathToFileURL } from 'node:url' // ESM 导入用 URL

let JSDOM // 延迟加载：缺省无 jsdom 时整份测试跳过；显式指定 WSC_JSDOM 却加载失败则报错退出，避免假绿
try {
  const explicit = process.env.WSC_JSDOM // 用户显式指定的 jsdom 路径（可指包目录或 node_modules 父目录）
  if (explicit === undefined) ({ JSDOM } = await import('jsdom')) // 常规：仓库内装有 jsdom
  else { // 仓库外临时安装：兼容两种路径层级，逐一尝试
    const { createRequire } = await import('node:module')
    const base = join(explicit, 'package.json') // 假设直接指向 jsdom 包目录
    const fromParent = join(explicit, 'jsdom', 'package.json') // 假设指向 node_modules 父目录
    const candidates = [base, fromParent] // 按可能性排序
    let lastError
    for (const candidate of candidates) { // 逐个尝试，取第一个可用的
      try {
        JSDOM = createRequire(candidate)('jsdom').JSDOM // 按包名解析，避免 require('.') 解析到错误的包
        if (JSDOM !== undefined) break // 加载成功
      } catch (error) { lastError = error } // 记下失败，试下一个
    }
    if (JSDOM === undefined) throw lastError ?? new Error('WSC_JSDOM 未指向可用的 jsdom') // 两种路径都失败
  }
} catch (error) {
  if (process.env.WSC_JSDOM === undefined) { // 未显式指定：确实缺依赖，跳过合理
    console.log(`跳过：未安装 jsdom（npm i --no-save jsdom，或用 WSC_JSDOM 指向 jsdom 目录）：${error instanceof Error ? error.message : String(error)}`)
    process.exit(0)
  }
  console.error(`WSC_JSDOM 已指定但 jsdom 加载失败：${error instanceof Error ? error.message : String(error)}`) // 显式路径失败必须报错
  process.exit(1) // 非零退出，杜绝静默假绿
}

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8') // 读真实客户端源码
const hooked = source // 注入测试钩子（只加计数与少量导出，逻辑不动）
  .replace('let hierarchyMap = {} // 当前映射', 'let hierarchyApplyCount = 0 // 测试计数\r\n    let hierarchyMap = {} // 当前映射')
  .replace(
    /function applyHierarchyNow\(\) \{\r?\n(\s+)const tree/,
    (match, indent) => `function applyHierarchyNow() {\r\n${indent}hierarchyApplyCount += 1 // 测试计数\r\n${indent}const tree`,
  )
  .replace(
    'return { apply, inject, __algo: {',
    'return { apply, inject, __test: { mount: mountHierarchy, applyNow: applyHierarchyNow, setMap: (value) => { hierarchyMap = value }, setExpanded: (id, open) => { const row = document.querySelector(`[data-row-key="workspace:${id}"]`); if (row !== null) row.setAttribute("aria-expanded", open ? "true" : "false") }, applyCount: () => hierarchyApplyCount }, __algo: {',
  )
if (!hooked.includes('hierarchyApplyCount += 1')) throw new Error('测试钩子未注入：client.js 结构变了，请同步更新本测试')
const copyPath = join(tmpdir(), `wsc-client-dom-${process.pid}.mjs`) // 临时副本
writeFileSync(copyPath, hooked) // 写出

const dom = new JSDOM(`<!doctype html><html><head></head><body>
  <div data-slot="sidebar.workspaces">
    <div role="tree" id="tree">
      <div class="groupSection" style="--dsh-workspace-indent:0px">
        <span class="anchor"><div data-row-key="workspace:ws1" role="treeitem" aria-expanded="false"><span>folder</span></div></span>
        <span class="hover"><div data-row-key="session:s1" role="treeitem"></div></span>
        <span class="hover"><div data-row-key="session:s3" role="treeitem"></div></span>
        <div data-row-key="overflow:ws1"></div>
      </div>
      <div class="groupSection" style="--dsh-workspace-indent:0px">
        <span class="anchor"><div data-row-key="workspace:ws2" role="treeitem" aria-expanded="false"><span>folder</span></div></span>
        <div data-row-key="session:s2" role="treeitem"></div>
      </div>
      <div class="groupSection" style="--dsh-workspace-indent:0px">
        <span class="anchor"><div data-row-key="workspace:ws3" role="treeitem" aria-expanded="false"><span>folder</span></div></span>
      </div>
    </div>
  </div>
</body></html>`, { pretendToBeVisual: true, url: 'http://localhost/' })

globalThis.window = dom.window // 浏览器全局
globalThis.document = dom.window.document
globalThis.MutationObserver = dom.window.MutationObserver
globalThis.Element = dom.window.Element
globalThis.Node = dom.window.Node
const rafQueue = [] // 手动帧队列：调度完全可控
globalThis.requestAnimationFrame = (callback) => { rafQueue.push(callback); return rafQueue.length } // 自建 rAF
const drain = () => { let runs = 0; while (rafQueue.length > 0) { rafQueue.shift()(); runs += 1 } return runs } // 执行所有排队帧
globalThis.fetch = async () => ({ ok: false, json: async () => ({ ok: false }) }) // 假后端：让启动时的拉取直接失败，避免覆盖测试注入的状态
dom.window.__ModuleLoader__ = { load: (mod) => { globalThis.__plugin = mod } } // 假模块加载器

await import(pathToFileURL(copyPath).href) // 执行客户端脚本

const algo = globalThis.__plugin.factory(() => ({})).__test // 取测试钩子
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

const tree = document.getElementById('tree') // 树容器
const sectionOf = (id) => document.querySelector(`[data-row-key="workspace:${id}"]`).parentElement.parentElement // 区块
const rowOf = (id) => document.querySelector(`[data-row-key="workspace:${id}"]`) // 行

algo.mount() // 挂载
check(drain(), 1, '挂载后排一帧')
check(algo.applyCount(), 1, '挂载后执行一轮渲染')
check(rafQueue.length, 0, '渲染不会自己再排队（不自激）')

algo.setMap({ ws2: 'ws1' }) // ws2 成为 ws1 的子级
algo.applyNow() // 跑一轮
check(sectionOf('ws1').style.getPropertyValue('--dsh-wsc-indent'), '0px', '根工作区额外缩进 0px')
check(sectionOf('ws2').style.getPropertyValue('--dsh-wsc-indent'), '12px', '子工作区额外缩进 12px')
check(sectionOf('ws3').style.getPropertyValue('--dsh-wsc-indent'), '0px', '无关系工作区缩进 0px')
check(tree.style.display, 'flex', '有层级时树改为 flex 列布局')
check(sectionOf('ws1').style.order, '0', '父级排 0')
check(sectionOf('ws2').style.order, '1', '子级紧跟父级排 1')
check(sectionOf('ws3').style.order, '2', '其余工作区顺延')
check(rowOf('ws1').getAttribute('aria-expanded'), 'false', '测试初始为原生默认收起态')
check(document.querySelectorAll('[data-wsc-collapse]').length, 0, '不再注入自制折叠箭头（跟原生走）')
check(document.querySelectorAll('style[data-wsc-style]').length, 1, '样式只注入一次')

// 原生默认收起时，刚拖进来的子级不能被藏起来（用户还没点过这一行）
check(sectionOf('ws2').style.display, '', '用户没点过父行前，子级保持显示')

// 用户点父行 → 原生收起 → 子树一并收起
rowOf('ws1').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })) // 标记为"用户操作过"
rowOf('ws1').setAttribute('aria-expanded', 'false') // 模拟原生收起（真实 DSH 由 React 写）
await new Promise((resolve) => { setTimeout(resolve, 20) }) // 等观察器送达
drain() // 执行对齐
check(sectionOf('ws2').style.display, 'none', '原生收起父行 → 虚拟子级一并收起')
check(sectionOf('ws3').style.display, '', '无关区块不受影响')

// 再点开 → 子树恢复
rowOf('ws1').setAttribute('aria-expanded', 'true') // 模拟原生展开
await new Promise((resolve) => { setTimeout(resolve, 20) }) // 等观察器送达
drain() // 执行对齐
check(sectionOf('ws2').style.display, '', '原生展开父行 → 虚拟子级恢复')

algo.setMap({}) // 解除全部关系
algo.applyNow()
check(tree.style.display, '', '无层级时树恢复原布局')
check(sectionOf('ws1').style.order, '', '无层级时清掉 order')
check(document.querySelectorAll('[data-wsc-collapse]').length, 0, '无层级时移除所有箭头')

algo.setMap({ ws2: 'ws1' }) // 恢复一段关系，验证 React 重渲染后的自愈
algo.applyNow()
const before = algo.applyCount() // 计数基线
tree.appendChild(document.createElement('div')) // 模拟 React 插入节点
await new Promise((resolve) => { setTimeout(resolve, 30) }) // 等观察器送达
check(rafQueue.length, 1, '结构变动只排一帧')
check(drain(), 1, '结构变动后执行一轮')
check(algo.applyCount() - before, 1, '结构变动只触发一轮渲染')
check(rafQueue.length, 0, '这一轮渲染没有再次排队（不会死循环）')
check(sectionOf('ws2').style.getPropertyValue('--dsh-wsc-indent'), '12px', '结构变动后缩进仍正确')

if (failed > 0) process.exit(1) // 有失败非零退出
console.log('DOM 冒烟全部通过')
