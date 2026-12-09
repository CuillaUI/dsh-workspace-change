/**
 * 活跃度排序算法离线检查（最小可运行验证，零依赖）
 * 覆盖：创建时间倒序、"工作区旧但会话新"抬升置顶、同分稳定、任意排列收敛
 * 运行：node test/sort.check.mjs
 */
import { readFileSync } from 'node:fs'; // 读取被测插件源码

// —— 捕获插件的模块加载调用，取出 factory ——
globalThis.window = { __ModuleLoader__: { load: (mod) => { globalThis.__plugin = mod; } } }; // 伪造 DSH 模块加载器
await import('../client.js'); // 执行插件脚本，触发 load 回调
const entry = globalThis.__plugin.factory(() => ({})); // 调用 factory 取回模块导出（含算法钩子）
const { targetOrder, applyOrder, sessionTargetOrder, applySessionOrder, recentSessions, hierarchyRows, hiddenByCollapse } = entry.__algo; // 取出待测纯函数

/**
 * 按 DOM insertBefore 语义重排数组（模拟宿主工作区顺序写入）
 * @param {string[]} arr 被重排数组（原地修改）
 * @param {string} id 被移动的元素
 * @param {string} [before] 插入锚点；缺省表示追加到末尾
 * @returns {void}
 */
function insertBefore(arr, id, before) {
  const from = arr.indexOf(id); // 找到被移动元素位置
  if (from === -1) return; // 元素不存在则无操作
  arr.splice(from, 1); // 先从原位置移除（DOM 移动语义）
  const to = before === undefined ? arr.length : arr.indexOf(before); // 移除后重新定位锚点
  arr.splice(to, 0, id); // 插入到锚点之前
}

let failed = 0; // 失败计数
/**
 * 断言相等，失败时记录并累加计数
 * @param {unknown} actual 实际值
 * @param {unknown} expected 期望值
 * @param {string} label 用例名
 * @returns {void}
 */
function check(actual, expected, label) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected); // 序列化比对数组
  if (!ok) {
    failed += 1; // 记录失败
    console.error(`✗ ${label}`, { actual, expected }); // 输出差异
  } else {
    console.log(`✓ ${label}`); // 输出通过
  }
}

// —— 用例 1：无会话参与时退化为创建时间倒序 ——
const items = [ // 构造创建工作区快照（创建时间各不相同、均无会话）
  { workspaceId: 'a', createdAt: '2026-01-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'b', createdAt: '2026-03-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'c', createdAt: '2026-02-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'd', createdAt: '2026-04-01T00:00:00Z', sessionIds: [] },
];
const emptySessions = { byId: {} }; // 空会话快照
check(targetOrder(items, emptySessions), ['d', 'b', 'c', 'a'], '无会话时 = 创建时间倒序');

// —— 用例 2（核心）：工作区旧但会话新 → 该区升到最前 ——
const mixed = [ // a 最旧但挂着今天活跃的会话；d 最新但无会话
  { workspaceId: 'a', createdAt: '2026-01-01T00:00:00Z', sessionIds: ['s1'] },
  { workspaceId: 'b', createdAt: '2026-03-01T00:00:00Z', sessionIds: ['s2'] },
  { workspaceId: 'd', createdAt: '2026-04-01T00:00:00Z', sessionIds: [] },
];
const liveSessions = { byId: { // 会话活动：s1 今天最活跃（12-07），s2 昨天（12-06）
  s1: { updatedAt: Date.parse('2026-12-07T10:00:00Z') },
  s2: { updatedAt: Date.parse('2026-12-06T10:00:00Z') },
} };
check(targetOrder(mixed, liveSessions), ['a', 'b', 'd'], '旧工作区 a 因新会话 s1 升到最前');

// —— 用例 3：区内会话取最新一条参与排名 ——
const multi = [ // 区 x 挂两条会话（旧+新），区 y 挂一条中等活动会话
  { workspaceId: 'x', createdAt: '2026-01-01T00:00:00Z', sessionIds: ['old', 'new'] },
  { workspaceId: 'y', createdAt: '2026-02-01T00:00:00Z', sessionIds: ['mid'] },
];
const multiSessions = { byId: {
  old: { updatedAt: Date.parse('2026-11-01T00:00:00Z') }, // 旧会话不抬升
  new: { updatedAt: Date.parse('2026-12-07T12:00:00Z') }, // 最新会话决定区排名
  mid: { updatedAt: Date.parse('2026-12-05T00:00:00Z') }, // 中等活动
} };
check(targetOrder(multi, multiSessions), ['x', 'y'], '区内取最新会话参与排名');

// —— 用例 4：任意当前排列经逆序归位收敛到目标序 ——
const want = targetOrder(items, emptySessions); // 期望目标序
const permutations = [ // 覆盖多组病态当前排列
  ['a', 'b', 'c', 'd'],
  ['d', 'c', 'b', 'a'],
  ['b', 'd', 'a', 'c'],
];
for (const start of permutations) { // 逐组验证收敛
  const arr = [...start]; // 复制当前排列
  const fake = { insertBefore: async (id, before) => insertBefore(arr, id, before) }; // 假服务：按 DOM 语义重排
  await applyOrder(fake, want); // 执行逆序归位
  check(arr, want, `排列 ${start.join('')} 收敛到目标序`);
}

// —— 用例 5：同活跃度保持当前相对顺序（稳定排序） ——
const tied = [ // 两个同时间戳工作区
  { workspaceId: 'x', createdAt: '2026-05-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'y', createdAt: '2026-05-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'z', createdAt: '2026-06-01T00:00:00Z', sessionIds: [] },
];
check(targetOrder(tied, emptySessions), ['z', 'x', 'y'], '同活跃度保持原相对顺序');

// —— 用例 6：会话快照缺容错（会话未知时按创建时间兜底） ——
check(targetOrder(mixed, undefined), ['d', 'b', 'a'], '会话快照缺失时按创建时间兜底');

// —— 用例 7（G2）：组内会话按 updatedAt 倒序 ——
const wsSessions = ['s-old', 's-new', 's-mid']; // 某工作区挂载的会话（当前序）
const sessionSessions = { byId: { // 会话活动时间
  's-old': { updatedAt: Date.parse('2026-11-01T00:00:00Z') },
  's-new': { updatedAt: Date.parse('2026-12-07T00:00:00Z') },
  's-mid': { updatedAt: Date.parse('2026-12-05T00:00:00Z') },
} };
check(sessionTargetOrder(wsSessions, sessionSessions), ['s-new', 's-mid', 's-old'], '组内会话 = updatedAt 倒序');

// —— 用例 8（G2）：组内逆序归位收敛（insertSessionBefore 语义）——
const group = [...wsSessions]; // 复制当前组内序
const groupFake = { insertSessionBefore: async (workspaceId, sessionId, before) => { // 假服务：按 DOM 语义在组内重排
  const from = group.indexOf(sessionId); // 找到被移动会话
  if (from === -1) return; // 不存在无操作
  group.splice(from, 1); // 移除（DOM 移动语义）
  const to = before === undefined ? group.length : group.indexOf(before); // 重新定位锚点
  group.splice(to, 0, sessionId); // 插入锚点前
} };
await applySessionOrder(groupFake, 'ws-1', sessionTargetOrder(wsSessions, sessionSessions)); // 执行归位
check(group, ['s-new', 's-mid', 's-old'], '组内排列收敛到活动时间倒序');

// —— 用例 9（G2）：未知会话沉底保持稳定 ——
check(sessionTargetOrder(['unknown', 'known'], { byId: { known: { updatedAt: 100 } } }), ['known', 'unknown'], '未知会话沉底');

// —— 用例 10（最近对话）：全局最新 5 条，过滤 subagent/归档/blank ——
const allSessions = { ids: ['s1', 's2', 's3', 's4', 's5', 's6', 's7'], byId: { // 7 个会话
  s1: { updatedAt: 100, title: '旧对话' }, // 最旧
  s2: { updatedAt: 200, title: '次旧' },
  s3: { updatedAt: 300, title: '中间' },
  s4: { updatedAt: 400, title: '新四', origin: 'subagent' }, // 子代理排除
  s5: { updatedAt: 500, title: '新五' },
  s6: { updatedAt: 600, title: '归档的' }, // 归档排除
  s7: { updatedAt: 700, title: '最新' },
} };
check(recentSessions(allSessions, ['s6']).map((row) => row.id), ['s7', 's5', 's3', 's2', 's1'], '最近对话 = 过滤后按活动倒序取 5 条');
check(recentSessions(allSessions, ['s6'], 3).length, 3, 'limit 参数截断生效');
check(recentSessions({ ids: ['b'], byId: { b: { updatedAt: 1, blank: true } } }, []), [], '空白会话排除');
check(recentSessions(undefined, []), [], '快照缺失返回空');

// —— 层级渲染纯函数 ——
const tree = { b: 'a', c: 'b', d: 'a' }; // a 有子 b、d；b 有子 c
check(hierarchyRows(tree), { b: 2, c: 3, d: 2 }, '层级深度：b/d=2，c=3');
check([...hiddenByCollapse(tree, new Set(['a']))].sort(), ['b', 'c', 'd'], '折叠 a 隐藏其全部后代');
check([...hiddenByCollapse(tree, new Set(['b']))].sort(), ['c'], '折叠 b 只隐藏 c');
check([...hiddenByCollapse(tree, new Set())], [], '无折叠不隐藏');

if (failed > 0) process.exit(1); // 有失败则以非零码退出，供 CI/验收拦截
console.log('活跃度 + 组内会话 + 最近对话算法检查全部通过'); // 全部通过时输出总结
