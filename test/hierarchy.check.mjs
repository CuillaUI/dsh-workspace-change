/**
 * 虚拟父子层级纯函数检查（零依赖，node test/hierarchy.check.mjs）
 * 覆盖：深度计算、子树深度、自引用/环/5 层上限/未知 id 校验、存储归一化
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
check(validateHierarchySet('g', 'd', { ...five, ...half }, [...ids, 'g', 'h']), { ok: true }, '4 层 + 子树 2 层 = 5，允许')
// 把已有 3 层子树挂到第 4 层下：4 + 3 - 1 = 6，拒绝
const three = { g: 'h', i: 'g' }
check(validateHierarchySet('g', 'd', { ...five, ...three }, [...ids, 'g', 'h', 'i']), { ok: false, reason: 'too-deep' }, '4 层 + 子树 3 层 = 6，拒绝')

// —— 存储归一化：hierarchy 字段 ——
const empty = mod.normalizeStore(null) // 空存储
check(empty.hierarchy, {}, '空存储含 hierarchy 字段')
const dirty = mod.normalizeStore({ hierarchy: { a: 'b', c: 123, d: null } }) // 脏数据
check(dirty.hierarchy, { a: 'b' }, 'hierarchy 只保留字符串值')

if (failed > 0) process.exit(1) // 有失败非零退出
console.log('层级纯函数检查全部通过')
