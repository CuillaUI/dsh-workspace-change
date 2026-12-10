---
display_name: DSH 工作区统一设置插件
display_name_en: DSH Workspace Change
description_zh: DSH 工作区插件：按活跃度自动排序、每工作区会话设置、最近对话、虚拟父子工作区层级（只改显示不动磁盘路径）
description_en: A DSH workspace plugin: activity-based auto-sorting, per-workspace session defaults, recent dialogs, and a virtual parent-child workspace hierarchy (display-only, no disk path changes)
author: CuillaUI
homepage: cuillaui.github.io
---

# 虚拟父子工作区（最多 5 层）实现计划

> ⚠️ **历史计划，实现已修订（2026-12-10）**：本文中"行加 padding-left / 插自制折叠箭头 / 观察器里直接 applyHierarchyDom"等写法会造成观察器自激死循环，已于 v1.1.18 全部重写；实际实现以 `docs/superpowers/specs/2026-12-10-virtual-workspace-hierarchy-design.md` 第 7 节"实现修订"为准。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让用户把已注册工作区拖放到另一个工作区下，形成最多 5 层的虚拟父子显示层级，磁盘路径零改动。

**Architecture:** 宿主侧在既有 JSON 存储新增 `hierarchy` 映射表（子 id → 父 id），配 `/api/workspace-change/hierarchy` 路由做增删查与合法性校验（自引用/环/5 层深度）；客户端侧沿用"最近对话"的 DOM 注入 + MutationObserver 模式，按层级给原生工作区行加缩进与折叠箭头，并用自定义 MIME 隔离原生拖放实现拖入。

**Tech Stack:** Node.js ESM（宿主半，零依赖）、浏览器 DOM（客户端半，`window.__ModuleLoader__`）、Node 内置 `node --test` 风格自写断言（项目现有 `test/*.mjs` 模式）。

**Spec:** `docs/superpowers/specs/2026-12-10-virtual-workspace-hierarchy-design.md`

## Global Constraints

- 磁盘路径零改动：任何代码都不得写 `workspace.json`、不得调用 `insertBefore`/`insertSessionBefore` 之外的排序命令，**不得移动目录**。
- 层级上限 5 层（`MAX_HIERARCHY_DEPTH = 5`）。
- 树结构：一个子只有一个父，一个父可有多个子；禁止环。
- 只作用于原生"工作区"视图（行标记 `data-row-key="workspace:<id>"`）；"文件夹浏览"模式不生效。
- 全部新增/修改代码每行必须有中文注释（项目全局规则）。
- 版本号按规则 +0.0.1；改代码前先备份到 `D:\Programs\_backup\`。
- 不得破坏现有功能：G1/G2 排序、最近对话、设置中心、右键菜单。

---

### Task 1: 层级纯函数（深度、子树深度、set 校验）

**Files:**
- Modify: `index.js`（在 `normalizeStore` 之后新增纯函数并导出）
- Test: `test/hierarchy.check.mjs`（新建）

**Interfaces:**
- Produces:
  - `MAX_HIERARCHY_DEPTH: 5`
  - `depthOf(id: string, hierarchy: Record<string,string>): number` — 该节点深度，根 = 1
  - `subtreeDepth(id: string, hierarchy: Record<string,string>): number` — 该节点子树最大深度，自身算 1
  - `validateHierarchySet(childId: string, parentId: string|null, hierarchy: Record<string,string>, knownIds: readonly string[]): { ok: true } | { ok: false, reason: 'child-not-found'|'parent-not-found'|'self-reference'|'cycle'|'too-deep' }`

- [ ] **Step 1: 写失败测试**

创建 `test/hierarchy.check.mjs`：

```js
/**
 * 虚拟父子层级纯函数检查（零依赖，node test/hierarchy.check.mjs）
 * 覆盖：深度计算、子树深度、自引用/环/5 层上限/未知 id 校验
 */
const mod = await import('../index.js') // 加载宿主半模块
const { MAX_HIERARCHY_DEPTH, depthOf, subtreeDepth, validateHierarchySet } = mod // 取出待测函数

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

check(MAX_HIERARCHY_DEPTH, 5, '层级上限为 5')

// 链：a → b → c（c 是 a 的孙）
const chain = { b: 'a', c: 'b' }
check(depthOf('a', chain), 1, '根节点深度 1')
check(depthOf('b', chain), 2, '第二层深度 2')
check(depthOf('c', chain), 3, '第三层深度 3')
check(subtreeDepth('a', chain), 3, 'a 子树深度 3')
check(subtreeDepth('c', chain), 1, '叶子子树深度 1')

// 好数据
const ids = ['a', 'b', 'c', 'd', 'e', 'f']
check(validateHierarchySet('b', 'a', {}, ids), { ok: true }, '正常设置父子')
check(validateHierarchySet('a', null, chain, ids), { ok: true }, '解除映射合法')
// 坏数据
check(validateHierarchySet('x', 'a', {}, ids), { ok: false, reason: 'child-not-found' }, '子不存在拒绝')
check(validateHierarchySet('a', 'x', {}, ids), { ok: false, reason: 'parent-not-found' }, '父不存在拒绝')
check(validateHierarchySet('a', 'a', {}, ids), { ok: false, reason: 'self-reference' }, '自引用拒绝')
check(validateHierarchySet('a', 'c', chain, ids), { ok: false, reason: 'cycle' }, '成环拒绝（a 挂到自己的孙下）')

// 深度：a→b→c→d→e 已 5 层，把 f 挂到 e 下会变 6 层 → 拒绝
const five = { b: 'a', c: 'b', d: 'c', e: 'd' }
check(depthOf('e', five), 5, '五层链深度 5')
check(validateHierarchySet('f', 'e', five, ids), { ok: false, reason: 'too-deep' }, '超过 5 层拒绝')
// 把已有 2 层子树挂到第 4 层下：4 + 2 - 1 = 5，刚好合法
const half = { g: 'h' }
check(validateHierarchySet('g', 'd', five, [...ids, 'g', 'h']), { ok: true }, '4 层 + 子树 2 层 = 5，允许')
// 把已有 3 层子树挂到第 4 层下：4 + 3 - 1 = 6，拒绝
const three = { g: 'h', i: 'g' }
check(validateHierarchySet('g', 'd', { ...five, ...three }, [...ids, 'g', 'h', 'i']), { ok: false, reason: 'too-deep' }, '4 层 + 子树 3 层 = 6，拒绝')

if (failed > 0) process.exit(1) // 有失败非零退出
console.log('层级纯函数检查全部通过')
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd dsh-workspace-change && node test/hierarchy.check.mjs`
Expected: FAIL — `MAX_HIERARCHY_DEPTH is not defined` / TypeError（模块未导出）

- [ ] **Step 3: 在 `index.js` 实现纯函数**

在 `normalizeStore` 函数之后插入：

```js
/** 虚拟父子层级允许的最大深度（根算第 1 层） */
export const MAX_HIERARCHY_DEPTH = 5

/**
 * 计算节点在层级树中的深度（根 = 1）
 * @param {string} id 工作区 id
 * @param {Record<string, string>} hierarchy 子 id → 父 id 映射
 * @returns {number} 深度；未知节点按 1（视为根）
 */
export function depthOf(id, hierarchy) {
  let depth = 1 // 自身算第 1 层
  let cursor = id // 向上游标
  const seen = new Set() // 防御脏数据成环死循环
  while (hierarchy[cursor] !== undefined && !seen.has(cursor)) {
    seen.add(cursor) // 记录已访问
    cursor = hierarchy[cursor] // 上移到父
    depth += 1 // 层数递增
  }
  return depth // 返回深度
}

/**
 * 计算节点子树的最大深度（自身算 1）
 * @param {string} id 工作区 id
 * @param {Record<string, string>} hierarchy 子 id → 父 id 映射
 * @returns {number} 子树深度；无子节点返回 1
 */
export function subtreeDepth(id, hierarchy) {
  let max = 1 // 自身算 1
  for (const child of Object.keys(hierarchy)) { // 遍历所有有父的节点
    let cursor = child // 从候选子节点向上走
    let layers = 1 // 候选子节点相对自身的层数
    const seen = new Set() // 防环
    while (hierarchy[cursor] !== undefined && !seen.has(cursor)) {
      seen.add(cursor) // 记录
      if (hierarchy[cursor] === id) { // 该链经过目标节点
        max = Math.max(max, layers + 1) // 更新最大深度
        break // 无需继续该链
      }
      cursor = hierarchy[cursor] // 上移
      layers += 1 // 层数递增
    }
  }
  return max // 返回子树最大深度
}

/**
 * 校验一次层级设置是否合法
 * @param {string} childId 子工作区 id
 * @param {string|null} parentId 父工作区 id；null 表示解除
 * @param {Record<string, string>} hierarchy 当前映射
 * @param {readonly string[]} knownIds 已注册工作区 id 列表
 * @returns {{ok: true}|{ok: false, reason: string}} 校验结果
 */
export function validateHierarchySet(childId, parentId, hierarchy, knownIds) {
  if (!knownIds.includes(childId)) return { ok: false, reason: 'child-not-found' } // 子不存在
  if (parentId === null) return { ok: true } // 解除映射无需更多校验
  if (!knownIds.includes(parentId)) return { ok: false, reason: 'parent-not-found' } // 父不存在
  if (childId === parentId) return { ok: false, reason: 'self-reference' } // 自引用
  let cursor = parentId // 从目标父向上走
  const seen = new Set() // 防环
  while (cursor !== undefined && !seen.has(cursor)) {
    if (cursor === childId) return { ok: false, reason: 'cycle' } // 目标父在子的子树里 → 成环
    seen.add(cursor) // 记录
    cursor = hierarchy[cursor] // 上移
  }
  const parentDepth = depthOf(parentId, hierarchy) // 目标父的深度
  const childSpan = subtreeDepth(childId, hierarchy) // 子的子树深度
  if (parentDepth + childSpan > MAX_HIERARCHY_DEPTH) return { ok: false, reason: 'too-deep' } // 合并超限
  return { ok: true } // 合法
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd dsh-workspace-change && node test/hierarchy.check.mjs`
Expected: PASS，全部 `✓`

- [ ] **Step 5: 提交**

```bash
git add index.js test/hierarchy.check.mjs
git commit -m "feat: 虚拟父子层级纯函数与校验"
```

---

### Task 2: 存储字段 + hierarchy API

**Files:**
- Modify: `index.js`（`emptyStore`、`normalizeStore`、`dispatch`、`routes`）
- Test: `test/hierarchy.check.mjs`（追加存储归一化用例）

**Interfaces:**
- Consumes: Task 1 的 `validateHierarchySet`、`MAX_HIERARCHY_DEPTH`
- Produces:
  - 存储结构新增 `hierarchy: Record<string,string>`
  - `POST /api/workspace-change/hierarchy`，body `{ action: 'list' }` → `{ ok: true, value: { hierarchy, maxDepth: 5 } }`
  - `POST /api/workspace-change/hierarchy`，body `{ action: 'set', childId, parentId|null }` → `{ ok: true, value: { hierarchy, maxDepth: 5 } }`；非法时 `{ ok: false, error: { code, message } }`

- [ ] **Step 1: 追加失败测试**

在 `test/hierarchy.check.mjs` 的 `if (failed > 0)` 之前插入：

```js
// —— 存储归一化：hierarchy 字段 ——
const empty = mod.normalizeStore(null) // 空存储
check(empty.hierarchy, {}, '空存储含 hierarchy 字段')
const dirty = mod.normalizeStore({ hierarchy: { a: 'b', c: 123, d: null } }) // 脏数据
check(dirty.hierarchy, { a: 'b' }, 'hierarchy 只保留字符串值')
```

- [ ] **Step 2: 运行确认失败**

Run: `cd dsh-workspace-change && node test/hierarchy.check.mjs`
Expected: FAIL — `empty.hierarchy` 为 `undefined`

- [ ] **Step 3: 改 `emptyStore` 与 `normalizeStore`**

`emptyStore` 改为：

```js
function emptyStore() {
  return { version: STORE_VERSION, workspaces: {}, sessions: {}, hierarchy: {} } // hierarchy：子 id → 父 id
}
```

在 `normalizeStore` 的 `return store` 之前插入：

```js
  const hierarchy = raw.hierarchy // 虚拟父子映射
  if (hierarchy !== null && typeof hierarchy === 'object' && !Array.isArray(hierarchy)) {
    for (const [childId, parentId] of Object.entries(hierarchy)) { // 逐条清洗
      if (typeof childId !== 'string' || typeof parentId !== 'string') continue // 非字符串丢弃
      if (childId === '' || parentId === '' || childId === parentId) continue // 空值/自引用丢弃
      store.hierarchy[childId] = parentId // 保留有效映射
    }
  }
```

- [ ] **Step 4: 实现 hierarchy 路由**

在 `dispatch` 函数内、`if (method === 'load-models')` 之前插入：

```js
    if (method === 'hierarchy') { // 虚拟父子映射读写
      const request = payload !== null && typeof payload === 'object' ? payload : {} // 容错
      const action = typeof request.action === 'string' ? request.action : 'list' // 动作
      const data = await store() // 当前存储
      if (action === 'list') return { hierarchy: { ...data.hierarchy }, maxDepth: MAX_HIERARCHY_DEPTH } // 只读返回
      if (action !== 'set') throw new ApiError('bad-request', `unknown hierarchy action "${action}"`) // 未知动作
      const childId = typeof request.childId === 'string' ? request.childId.trim() : '' // 子 id
      if (childId === '') throw new ApiError('bad-request', 'childId is required') // 必填
      const parentId = request.parentId === null || request.parentId === undefined
        ? null
        : String(request.parentId).trim() // 父 id（null = 解除）
      const registry = ctx.get('workspaceRegistry') // 注册表
      const knownIds = (registry?.list?.() ?? []).map((row) => String(row.id)) // 已注册工作区 id
      const verdict = validateHierarchySet(childId, parentId === '' ? null : parentId, data.hierarchy, knownIds) // 校验
      if (verdict.ok === false) throw new ApiError(verdict.reason, `cannot set hierarchy: ${verdict.reason}`) // 拒绝
      if (parentId === null || parentId === '') delete data.hierarchy[childId] // 解除映射
      else data.hierarchy[childId] = parentId // 写入映射
      await persist() // 落盘
      return { hierarchy: { ...data.hierarchy }, maxDepth: MAX_HIERARCHY_DEPTH } // 返回最新映射
    }
```

在 `routes` 数组追加一行：

```js
    { method: 'hierarchy', path: `${API_PREFIX}/hierarchy` },
```

- [ ] **Step 5: 运行测试确认通过**

Run: `cd dsh-workspace-change && node test/hierarchy.check.mjs && node test/host.check.mjs`
Expected: 两个文件全 PASS

- [ ] **Step 6: 提交**

```bash
git add index.js test/hierarchy.check.mjs
git commit -m "feat: hierarchy 存储字段与 API 路由"
```

---

### Task 3: 客户端按层级渲染缩进与折叠

**Files:**
- Modify: `client.js`（新增层级渲染模块，`apply()` 中启动）
- Test: 复用 `test/sort.check.mjs`（追加纯函数用例）

**Interfaces:**
- Consumes: `/api/workspace-change/hierarchy`（Task 2）
- Produces:
  - `hierarchyRows(hierarchy: Record<string,string>): Record<string, number>` — 每个工作区 id → 层级深度（1..5），供缩进使用
  - `hiddenByCollapse(hierarchy, collapsed: Set<string>): Set<string>` — 计算被折叠隐藏的所有后代 id

- [ ] **Step 1: 追加纯函数测试**

在 `test/sort.check.mjs` 的 `if (failed > 0)` 之前插入：

```js
// —— 层级渲染纯函数 ——
const { hierarchyRows, hiddenByCollapse } = entry.__algo // 取出新增纯函数
const tree = { b: 'a', c: 'b', d: 'a' } // a 有子 b、d；b 有子 c
check(hierarchyRows(tree), { b: 2, c: 3, d: 2 }, '层级深度：b/d=2，c=3')
check([...hiddenByCollapse(tree, new Set(['a']))].sort(), ['b', 'c', 'd'], '折叠 a 隐藏其全部后代')
check([...hiddenByCollapse(tree, new Set(['b']))].sort(), ['c'], '折叠 b 只隐藏 c')
check([...hiddenByCollapse(tree, new Set())], [], '无折叠不隐藏')
```

- [ ] **Step 2: 运行确认失败**

Run: `cd dsh-workspace-change && node test/sort.check.mjs`
Expected: FAIL — `hierarchyRows is not a function`

- [ ] **Step 3: 实现两个纯函数**

在 `client.js` 的 `recentSessions` 之后插入：

```js
    /**
     * 计算每个工作区的层级深度（根 = 1）
     * @param {Record<string, string>} hierarchy 子 id → 父 id 映射
     * @returns {Record<string, number>} 工作区 id → 深度
     */
    function hierarchyRows(hierarchy) {
      const rows = {} // 结果表
      for (const id of Object.keys(hierarchy)) { // 每个有父的节点
        let depth = 2 // 有父至少第 2 层
        let cursor = hierarchy[id] // 向上游标
        const seen = new Set([id]) // 防环
        while (hierarchy[cursor] !== undefined && !seen.has(cursor)) {
          seen.add(cursor) // 记录
          depth += 1 // 层数递增
          cursor = hierarchy[cursor] // 上移
        }
        rows[id] = depth // 写入深度
      }
      return rows // 返回
    }

    /**
     * 计算被折叠节点隐藏的所有后代 id
     * @param {Record<string, string>} hierarchy 子 id → 父 id 映射
     * @param {Set<string>} collapsed 已折叠的节点集合
     * @returns {Set<string>} 应隐藏的工作区 id 集合
     */
    function hiddenByCollapse(hierarchy, collapsed) {
      const hidden = new Set() // 结果集合
      for (const childId of Object.keys(hierarchy)) { // 每个有父的节点
        let cursor = hierarchy[childId] // 从其父开始向上
        const seen = new Set([childId]) // 防环
        while (cursor !== undefined && !seen.has(cursor)) {
          if (collapsed.has(cursor)) { hidden.add(childId); break } // 祖先被折叠 → 隐藏
          seen.add(cursor) // 记录
          cursor = hierarchy[cursor] // 上移
        }
      }
      return hidden // 返回
    }
```

并把导出行改为包含新函数：

```js
    return { apply, inject, __algo: { targetOrder, applyOrder, sessionTargetOrder, applySessionOrder, recentSessions, hierarchyRows, hiddenByCollapse } };
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd dsh-workspace-change && node test/sort.check.mjs`
Expected: PASS

- [ ] **Step 5: 客户端 DOM 应用层级**

在 `client.js` 中新增模块状态与渲染函数（放在 `injectRecentModule` 之后）：

```js
    // —— 虚拟父子层级：状态 ——
    let hierarchyMap = {} // 当前映射（子 id → 父 id），由 API 同步
    let hierarchyCollapsed = new Set() // 折叠节点集合（仅本次会话）
    let hierarchyObserver = null // 工作区树观察器

    /**
     * 从宿主拉取最新层级映射
     * @returns {Promise<void>} 拉取完成
     */
    async function refreshHierarchy() {
      try {
        const response = await fetch('/api/workspace-change/hierarchy', { // 查询路由
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'list' }),
        })
        const body = await response.json() // 解析
        if (body.ok !== false && body.value?.hierarchy !== undefined) hierarchyMap = body.value.hierarchy // 更新映射
      } catch { /* 网络失败保留旧映射 */ }
    }

    /**
     * 把层级样式应用到原生工作区行（缩进 + 折叠箭头 + 折叠隐藏）
     * @returns {void}
     */
    function applyHierarchyDom() {
      const treeRoot = document.querySelector('[data-slot="sidebar.workspaces"]') // 工作区区域
      if (treeRoot === null) return // 未渲染
      const depths = hierarchyRows(hierarchyMap) // 各节点深度
      const hidden = hiddenByCollapse(hierarchyMap, hierarchyCollapsed) // 应隐藏节点
      const rows = treeRoot.querySelectorAll('[data-row-key^="workspace:"]') // 所有工作区行
      for (const row of rows) {
        const key = row.getAttribute('data-row-key') ?? '' // 行标记
        const id = key.slice('workspace:'.length) // 提取工作区 id
        const depth = depths[id] ?? 1 // 深度（根为 1）
        const indent = (depth - 1) * 16 // 缩进像素
        row.style.paddingLeft = indent > 0 ? `${indent}px` : '' // 应用缩进
        row.style.borderLeft = indent > 0 ? '2px solid var(--dsw-alias-border-l3,#d0d7de)' : '' // 层级竖线
        if (hidden.has(id)) row.style.display = 'none' // 折叠时隐藏
        else row.style.display = '' // 否则显示
        // 折叠箭头：有子节点才加
        const hasChildren = Object.values(hierarchyMap).includes(id) // 是否是某个节点的父
        const existing = row.querySelector('[data-wsc-collapse]') // 已有箭头
        if (hasChildren === false) { existing?.remove(); continue } // 无子移除箭头
        if (existing !== null) { // 有子：更新箭头
          existing.textContent = hierarchyCollapsed.has(id) ? '▸' : '▾' // 状态字形
          continue
        }
        const arrow = document.createElement('span') // 新建箭头
        arrow.setAttribute('data-wsc-collapse', id) // 标记目标 id
        arrow.textContent = hierarchyCollapsed.has(id) ? '▸' : '▾' // 初始字形
        arrow.style.cssText = 'cursor:pointer;margin-right:4px;opacity:0.6;font-size:10px;' // 样式
        arrow.addEventListener('click', (event) => { // 点击切换折叠
          event.stopPropagation() // 不触发原生展开/收起
          event.preventDefault() // 不触发导航
          if (hierarchyCollapsed.has(id)) hierarchyCollapsed.delete(id) // 展开
          else hierarchyCollapsed.add(id) // 折叠
          applyHierarchyDom() // 重新应用
        })
        row.insertBefore(arrow, row.firstChild) // 插到行首
      }
    }

    /**
     * 启动层级渲染：拉映射 + 观察工作区树变动
     * @returns {void}
     */
    function mountHierarchy() {
      void refreshHierarchy().then(() => { applyHierarchyDom() }) // 首次拉取并渲染
      const target = document.querySelector('[data-slot="sidebar.workspaces"]') // 观察根
      if (target === null) return // 未就绪，靠 MutationObserver 后续兜底（见 apply）
      hierarchyObserver = new MutationObserver(() => { applyHierarchyDom() }) // 树变动即重应用
      hierarchyObserver.observe(target, { childList: true, subtree: true }) // 深度观察
    }
```

在 `apply(ctx)` 的"最近对话"块之后、`ctx.effect` 清理之前加入：

```js
      // —— 虚拟父子层级：启动渲染并观察树变动 ——
      try {
        recentRenderCtx = ctx // 复用模块上下文（记录插件上下文）
        mountHierarchy() // 首次挂载
        const hierarchyRetry = setInterval(() => { // 树可能晚就绪，重试 10 次
          if (document.querySelector('[data-slot="sidebar.workspaces"]') !== null) {
            clearInterval(hierarchyRetry) // 已就绪
            mountHierarchy() // 重新挂载（拿到观察根）
            applyHierarchyDom() // 补一次渲染
          }
        }, 200)
        ctx.effect(() => () => { // 卸载清理
          clearInterval(hierarchyRetry) // 清定时器
          hierarchyObserver?.disconnect() // 停观察
          hierarchyObserver = null // 复位
          for (const el of document.querySelectorAll('[data-wsc-collapse]')) el.remove() // 移除注入箭头
        }, 'dsh-workspace-change.hierarchy')
      } catch (error) {
        console.warn('[dsh-workspace-change] 层级模块初始化失败：', error) // 诊断
      }
```

- [ ] **Step 6: 语法检查并提交**

Run: `cd dsh-workspace-change && node --check client.js && node test/sort.check.mjs`
Expected: 无语法错误，测试 PASS

```bash
git add client.js test/sort.check.mjs
git commit -m "feat: 工作区层级缩进与折叠渲染"
```

---

### Task 4: 拖放设置父子关系

**Files:**
- Modify: `client.js`（拖放监听，挂到 `apply()`）

**Interfaces:**
- Consumes: Task 2 的 `/hierarchy` set 动作、Task 3 的 `refreshHierarchy`/`applyHierarchyDom`
- Produces: 拖放交互；无新导出

- [ ] **Step 1: 实现拖放（含 5 层拒绝反馈）**

在 `client.js` 的 `mountHierarchy` 之后插入：

```js
    /** 拖放使用的自定义 MIME（隔离原生会话排序使用的 text/plain） */
    const HIERARCHY_MIME = 'application/x-wsc-workspace'

    /**
     * 给工作区行绑定拖放：拖子行到父行即建立层级
     * @returns {void}
     */
    function bindHierarchyDrag() {
      const treeRoot = document.querySelector('[data-slot="sidebar.workspaces"]') // 工作区区域
      if (treeRoot === null) return // 未渲染
      if (treeRoot.dataset.wscDragBound === '1') return // 已绑定，避免重复
      treeRoot.dataset.wscDragBound = '1' // 标记
      treeRoot.addEventListener('dragstart', (event) => { // 拖起
        const row = event.target?.closest?.('[data-row-key^="workspace:"]') // 找到工作区行
        if (row === null || row === undefined) return // 不是工作区行
        const id = (row.getAttribute('data-row-key') ?? '').slice('workspace:'.length) // 工作区 id
        if (id === '') return // 无 id
        event.dataTransfer?.setData(HIERARCHY_MIME, id) // 写入自定义 MIME（原生读不到）
        event.dataTransfer?.setData('text/plain', '') // 清空原生通道，避免被当成会话拖动
      }, true) // 捕获阶段先执行，抢在原生之前
      treeRoot.addEventListener('dragover', (event) => { // 悬停
        const row = event.target?.closest?.('[data-row-key^="workspace:"]') // 目标行
        if (row === null || row === undefined) return // 非目标
        if (!event.dataTransfer?.types?.includes(HIERARCHY_MIME)) return // 不是我们的拖动
        event.preventDefault() // 允许 drop
        row.style.outline = '2px dashed var(--dsw-alias-state-business-primary,#3975ea)' // 高亮
      }, true)
      treeRoot.addEventListener('dragleave', (event) => { // 离开
        const row = event.target?.closest?.('[data-row-key^="workspace:"]') // 目标行
        if (row !== null && row !== undefined) row.style.outline = '' // 取消高亮
      }, true)
      treeRoot.addEventListener('drop', (event) => { // 放下
        const row = event.target?.closest?.('[data-row-key^="workspace:"]') // 目标行
        if (row === null || row === undefined) return // 非目标
        const childId = event.dataTransfer?.getData(HIERARCHY_MIME) ?? '' // 读子 id
        if (childId === '') return // 不是我们的拖动
        event.preventDefault() // 阻止原生处理
        event.stopPropagation() // 阻止冒泡
        row.style.outline = '' // 取消高亮
        const parentId = (row.getAttribute('data-row-key') ?? '').slice('workspace:'.length) // 父 id
        void setHierarchy(childId, parentId) // 异步设置
      }, true)
    }

    /**
     * 调用 API 设置父子关系并刷新显示
     * @param {string} childId 子工作区 id
     * @param {string} parentId 父工作区 id
     * @returns {Promise<void>} 完成
     */
    async function setHierarchy(childId, parentId) {
      try {
        const response = await fetch('/api/workspace-change/hierarchy', { // 设置路由
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'set', childId, parentId: childId === parentId ? null : parentId }),
        })
        const body = await response.json() // 解析
        if (body.ok === false) { // 被拒绝
          console.warn('[dsh-workspace-change] 层级设置被拒绝：', body.error?.message) // 诊断
          return // 不改映射
        }
        hierarchyMap = body.value.hierarchy ?? hierarchyMap // 更新映射
        applyHierarchyDom() // 立即重绘
      } catch (error) {
        console.warn('[dsh-workspace-change] 层级设置失败：', error) // 诊断
      }
    }
```

在 `apply()` 的层级块末尾追加调用：

```js
        bindHierarchyDrag() // 绑定拖放
```

并在层级重试定时器回调里补 `bindHierarchyDrag()`。

- [ ] **Step 2: 语法检查**

Run: `cd dsh-workspace-change && node --check client.js`
Expected: 无输出（通过）

- [ ] **Step 3: 回归测试**

Run: `cd dsh-workspace-change && node test/sort.check.mjs && node test/host.check.mjs && node test/hierarchy.check.mjs`
Expected: 三个全 PASS

- [ ] **Step 4: 提交**

```bash
git add client.js
git commit -m "feat: 工作区拖放建立虚拟父子关系"
```

---

### Task 5: 版本、文档、装机与推送

**Files:**
- Modify: `VERSION`、`package.json`、`README.md`、`HANDOFF.md`、`CHANGELOG.md`
- Copy: 三份代码文件到 profile 副本

**Interfaces:** 无

- [ ] **Step 1: 备份并升版本**

```bash
TS=$(date +%s); mkdir -p "/d/Programs/_backup/dsh-workspace-change-bak-$TS"
cp /d/Programs/agent-skill/dsh-workspace-change/{index.js,client.js,package.json,VERSION} "/d/Programs/_backup/dsh-workspace-change-bak-$TS/"
python /d/Programs/_backup/prune/prune_backups.py
```

把 `VERSION` 与 `package.json` 的 `version` 从当前值 +0.0.1。

- [ ] **Step 2: 更新 README 功能块**

在「最近对话」小节后追加：

```markdown
### 工作区层级

- 把工作区行**拖到**另一个工作区行上，即成为其子工作区（最多 5 层），显示缩进与层级线
- 父行左侧箭头可折叠整棵子树
- 纯显示层级：**磁盘路径、会话归属全部不变**，删除映射即恢复平铺
- 仅原生"工作区"视图生效；"文件夹浏览"模式暂不支持
```

- [ ] **Step 3: 更新 CHANGELOG 与 HANDOFF**

各追加一行（北京时间），说明层级功能落地、5 层上限、仅原生视图。

- [ ] **Step 4: 同步 profile 副本**

```bash
cp index.js client.js package.json /c/Users/zuime/.dsh/profiles/desktop/node_modules/dsh-workspace-change/
```

- [ ] **Step 5: 提交并推送**

```bash
git add -A && git commit -m "docs: 工作区层级功能文档与版本"
TOKEN=$(tr -d '\r\n' < /d/Programs/git-update/token.txt)
git push "https://CuillaUI:${TOKEN}@github.com/CuillaUI/dsh-workspace-change.git" main
```

- [ ] **Step 6: 提示用户重启 DSH 并实景验收**

验收清单：
1. 原生工作区视图下，把 DS BOT 拖到 agent-skill 上 → 出现缩进与层级线
2. 点父行箭头 → 子树折叠/展开
3. 重启 DSH → 层级保持
4. 对比 `~/.dsh/storages/workspace.json` 的 `path` 字段 → 完全未变
5. 拖到第 6 层 → 被拒绝（控制台有日志），层级不变

---

## 自审结果

- **规格覆盖**：3.1 数据层 → Task 1/2；3.2 显示层 → Task 3；3.3 交互层 → Task 4；3.4 边界（仅原生视图）→ Task 3 选择器限定 `[data-row-key^="workspace:"]`；测试要求 → Task 1/2/3/4 均有；文档与版本 → Task 5。
- **占位符扫描**：无 TBD/TODO，每个代码步骤都有完整代码。
- **类型一致性**：`hierarchyRows`/`hiddenByCollapse`/`validateHierarchySet`/`depthOf`/`subtreeDepth` 在定义与调用处签名一致；API 动作名 `list`/`set` 前后统一。
