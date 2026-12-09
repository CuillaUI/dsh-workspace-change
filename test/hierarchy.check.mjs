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

// —— 客户端半：纯函数与帧调度（伪造模块加载器取出 __algo）——
globalThis.window = { __ModuleLoader__: { load: (loaded) => { globalThis.__pluginClient = loaded } } } // 伪造 DSH 客户端模块加载器
await import('../client.js') // 执行客户端脚本，触发 load 回调
const clientEntry = globalThis.__pluginClient.factory(() => ({})) // 取回模块导出
const { normalizeHierarchy, hierarchyDepths, hiddenByCollapse, hierarchyOrder, createFrameScheduler } = clientEntry.__algo // 待测纯函数

check(normalizeHierarchy({ a: 'b', c: 123, d: null, e: 'e', '': 'b' }), { a: 'b' }, '客户端：映射清洗只留合法字符串且去自引用')
check(normalizeHierarchy(null), {}, '客户端：非对象映射归一为空')

const depths = hierarchyDepths({ b: 'a', c: 'b' }, ['a', 'b', 'c']) // 三层链
check([...depths.entries()], [['a', 1], ['b', 2], ['c', 3]], '客户端：深度按父链计算')
const orphan = hierarchyDepths({ z: 'not-rendered' }, ['z']) // 父不在场
check([...orphan.entries()], [['z', 1]], '客户端：父不在场时按根处理')

check([...hiddenByCollapse({ b: 'a', c: 'b' }, new Set(['a']))], ['b', 'c'], '客户端：折叠根隐藏整棵子树')
check([...hiddenByCollapse({ b: 'a', c: 'b' }, new Set(['b']))], ['c'], '客户端：折叠中间节点只隐藏其下')
check([...hiddenByCollapse({ b: 'a' }, new Set())], [], '客户端：无折叠不隐藏')

check(hierarchyOrder(['a', 'x', 'b'], { b: 'a' }), ['a', 'b', 'x'], '客户端：子级紧跟父级，其它保持原序')
check(hierarchyOrder(['p', 'c1', 'x', 'c2'], { c1: 'p', c2: 'c1' }), ['p', 'c1', 'c2', 'x'], '客户端：多级链按父→子→孙排列')
check(hierarchyOrder(['a', 'b'], { a: 'b', b: 'a' }), ['a', 'b'], '客户端：成环数据不丢节点不死循环')

// —— 帧调度器：一帧只跑一次，跑完再请求顺延到下一帧（卡死回归用例）——
const frames = [] // 待执行帧
let runs = 0 // 实际执行次数
const scheduler = createFrameScheduler((callback) => { frames.push(callback) }, () => { runs += 1 }) // 注入假帧
for (let index = 0; index < 50; index += 1) scheduler.request() // 连续请求 50 次
check(frames.length, 1, '调度器：50 次请求合并为 1 帧')
frames.shift()() // 执行这一帧
check(runs, 1, '调度器：本帧只执行一次')
scheduler.request() // 执行后再请求
check(frames.length, 1, '调度器：执行后可再次排队')
scheduler.flush() // 立即执行
check(runs, 2, '调度器：flush 立即执行一次')
frames.shift()() // 已撤销的那一帧到点后被丢弃
check(runs, 2, '调度器：flush 后到达的旧帧不再重复执行')
scheduler.flush() // 没有排队时也要立即执行（点击折叠箭头依赖这个语义）
check(runs, 3, '调度器：无排队时 flush 也执行一次')

if (failed > 0) process.exit(1) // 有失败非零退出
console.log('层级纯函数检查全部通过')
