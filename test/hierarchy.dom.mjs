/**
 * 虚拟父子层级 DOM 冒烟（可选：需要本机装有 jsdom，缺省自动跳过）
 * 用 jsdom 拼出 DSH 原生工作区树结构，验证缩进/折叠/顺序/解除，以及"渲染不自激"
 * 运行：node test/hierarchy.dom.mjs
 * 说明：jsdom 不在本包依赖里，可用 npm i -g jsdom 或在本仓库外临时安装后设置 NODE_PATH
 */
import { readFileSync, writeFileSync } from 'node:fs' // 读写文件
import { tmpdir } from 'node:os' // 临时目录
import { join } from 'node:path' // 路径拼接
import { pathToFileURL } from 'node:url' // ESM 导入用 URL

let JSDOM // 延迟加载：缺 jsdom 时整份测试跳过
try {
  if (process.env.WSC_JSDOM === undefined) ({ JSDOM } = await import('jsdom')) // 常规：仓库内装有 jsdom
  else { // 仓库外临时安装：从指定 jsdom 目录用 CJS 方式加载
    const { createRequire } = await import('node:module')
    JSDOM = createRequire(join(process.env.WSC_JSDOM, 'package.json'))('.').JSDOM
  }
} catch (error) {
  console.log(`跳过：未安装 jsdom（npm i --no-save jsdom，或用 WSC_JSDOM 指向 jsdom 目录）：${error instanceof Error ? error.message : String(error)}`)
  process.exit(0)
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
    'return { apply, inject, __test: { mount: mountHierarchy, applyNow: applyHierarchyNow, setMap: (value) => { hierarchyMap = value }, setFolders: (folders, assign) => { folderMap = folders; sessionFolderMap = assign }, setExpanded: (id, open) => { const row = document.querySelector(`[data-row-key="workspace:${id}"]`); if (row !== null) row.setAttribute("aria-expanded", open ? "true" : "false") }, collapse: (id) => { folderCollapsed.add(id) }, expand: (id) => { folderCollapsed.delete(id) }, applyCount: () => hierarchyApplyCount }, __algo: {',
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

// —— 虚拟文件夹：文件夹头、顺序、折叠、删除 ——
algo.setMap({}) // 先关掉层级，避免干扰顺序断言
algo.setFolders({ f1: { id: 'f1', workspaceId: 'ws1', name: '归档', createdAt: '2026-10-01T00:00:00.000Z', parentId: null } }, { s3: 'f1' }) // 建一个文件夹，s3 放进去
algo.applyNow()
const section1 = sectionOf('ws1') // ws1 区块
const header1 = section1.querySelector('[data-wsc-folder-header="f1"]') // 文件夹头行
check(header1 !== null, true, '工作区下出现文件夹头行')
check(header1.querySelector('[data-wsc-folder-name]').textContent, '归档', '文件夹名渲染正确')
check(header1.className, 'wsc-folder-row', '文件夹头使用原生对齐的样式类')
check(header1.querySelector('.wsc-folder-glyph') !== null, true, '文件夹图标渲染（原生文件夹形状）')
check(header1.querySelector('[data-wsc-folder-chevron]').classList.contains('wsc-folder-open'), true, '默认展开态三角朝下')
check(header1.querySelector('[data-wsc-folder-count]').textContent, '1', '文件夹显示会话数')
check(section1.style.display, 'flex', '有文件夹时区块改为 flex（order 才生效）')
check(header1.style.order, '1', '文件夹排在区块头行之后')
check(document.querySelector('[data-row-key="session:s3"]').parentElement.style.order, '2', '归组会话紧跟其文件夹（order 写在包裹 span 上）')
check(document.querySelector('[data-row-key="session:s1"]').parentElement.style.order, '3', '未归组会话排在文件夹之后')
check(document.querySelector('[data-row-key="overflow:ws1"]').style.order, '4', '“显示更多会话”按钮排最后')

algo.collapse('f1') // 折叠文件夹
algo.applyNow()
check(document.querySelector('[data-row-key="session:s3"]').parentElement.style.display, 'none', '折叠文件夹隐藏其会话（display 写在包裹 span 上）')
check(header1.querySelector('[data-wsc-folder-chevron]').classList.contains('wsc-folder-open'), false, '折叠后三角去掉展开类（朝右）')
algo.expand('f1') // 展开
algo.applyNow()
check(document.querySelector('[data-row-key="session:s3"]').parentElement.style.display, '', '展开后会话恢复显示')

// 原生工作区收起/展开 → 文件夹头跟随（用户报告：点收起 agent-skill 时新建文件夹没收起）
algo.setExpanded('ws1', false)
algo.applyNow()
check(header1.style.display, 'none', '原生收起工作区 → 文件夹头隐藏')
algo.setExpanded('ws1', true)
algo.applyNow()
check(header1.style.display, '', '原生展开工作区 → 文件夹头恢复')

algo.setFolders({}, {}) // 删除全部文件夹
algo.applyNow()
check(section1.querySelectorAll('[data-wsc-folder-header]').length, 0, '删除后移除文件夹头行')
check(section1.style.display, '', '无文件夹时区块恢复原生布局')
check(document.querySelector('[data-row-key="session:s3"]').parentElement.style.display, '', '删除后会话 display 还原')

// —— 嵌套文件夹：子文件夹跟随父级、缩进、折叠隐藏 ——
algo.setFolders({
  f1: { id: 'f1', workspaceId: 'ws1', name: '父', createdAt: '2026-10-01T00:00:00.000Z', parentId: null },
  f2: { id: 'f2', workspaceId: 'ws1', name: '子', createdAt: '2026-10-02T00:00:00.000Z', parentId: 'f1' },
}, { s1: 'f1', s3: 'f2' })
algo.applyNow()
const parentHeader = section1.querySelector('[data-wsc-folder-header="f1"]')
const childHeader = section1.querySelector('[data-wsc-folder-header="f2"]')
check(childHeader !== null, true, '子文件夹头渲染出来')
check(parentHeader.style.order, '1', '父文件夹排在前面')
check(Number(childHeader.style.order) === Number(parentHeader.style.order) + 2, true, '子文件夹紧跟父文件夹（间隔父的会话 s1）')
check(childHeader.style.getPropertyValue('--dsh-wsc-indent'), '12px', '子文件夹缩进 12px')
check(document.querySelector('[data-row-key="session:s3"]').parentElement.style.order, String(Number(childHeader.style.order) + 1), '子文件夹的会话紧跟其后')

algo.collapse('f1') // 折叠父文件夹
algo.applyNow()
check(childHeader.style.display, 'none', '折叠父文件夹后子文件夹头隐藏')
check(document.querySelector('[data-row-key="session:s3"]').parentElement.style.display, 'none', '折叠父文件夹后子文件夹会话隐藏')
algo.expand('f1')
algo.applyNow()
check(childHeader.style.display, '', '展开父文件夹后子文件夹头恢复')

if (failed > 0) process.exit(1) // 有失败非零退出
console.log('DOM 冒烟全部通过')
