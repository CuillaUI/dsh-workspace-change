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
const { targetOrder, rollupActivity, pathHierarchy, maxSessionActivity, isNewActivity, applyOrder, recentSessions, currentWorkspaceRow } = entry.__algo; // 取出待测纯函数（工作区排序 + 活动解锁 + 最近对话 + 当前工作区定位）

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

// —— 粗粒度回归：最近对话模块实现不能被精简误删（apply 里仍在调用）——
const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8'); // 读客户端源码
check(clientSource.includes('function renderRecentModule()'), true, '最近对话渲染函数存在'); // 渲染入口
check(clientSource.includes('function injectRecentModule(ctx)'), true, '最近对话注入函数存在'); // 注入入口
check(clientSource.includes('let recentContainer = null'), true, '最近对话容器状态存在'); // 容器状态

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

// —— 用例 7（最近对话）：全局最新 5 条，过滤 subagent/归档/blank ——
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

// —— 用例 11（子树上卷）：父目录自身旧且无会话，但子目录有新会话 → 父升到最前 ——
const treeItems = [ // parent 最旧无会话；child 是它的虚拟子级，挂着今天活跃的会话；other 中等
  { workspaceId: 'parent', createdAt: '2026-01-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'child', createdAt: '2026-02-01T00:00:00Z', sessionIds: ['hot'] },
  { workspaceId: 'other', createdAt: '2026-03-01T00:00:00Z', sessionIds: [] },
];
const treeHierarchy = { child: 'parent' }; // child 的虚拟父是 parent
const treeSessions = { byId: { hot: { updatedAt: Date.parse('2026-12-13T09:00:00Z') } } };
check(targetOrder(treeItems, treeSessions, treeHierarchy), ['parent', 'child', 'other'], '父目录随子目录活跃度升顶');

// —— 用例 12（多层上卷）：孙辈活跃 → 子与父都升上来 ——
const deepItems = [ // root 最旧无会话；mid 是子；leaf 是孙且挂新会话；sibling 中等
  { workspaceId: 'root', createdAt: '2026-01-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'mid', createdAt: '2026-02-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'leaf', createdAt: '2026-03-01T00:00:00Z', sessionIds: ['hot2'] },
  { workspaceId: 'sibling', createdAt: '2026-04-01T00:00:00Z', sessionIds: [] },
];
const deepHierarchy = { mid: 'root', leaf: 'mid' }; // 两层链：leaf → mid → root
const deepSessions = { byId: { hot2: { updatedAt: Date.parse('2026-12-13T10:00:00Z') } } };
check(targetOrder(deepItems, deepSessions, deepHierarchy), ['root', 'mid', 'leaf', 'sibling'], '多层：孙辈活跃度上卷到子与父');

// —— 用例 13（兄弟取最大）：父的两个子，取更活跃那个贡献 ——
const sibItems = [
  { workspaceId: 'p', createdAt: '2026-01-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'c1', createdAt: '2026-02-01T00:00:00Z', sessionIds: ['warm'] },
  { workspaceId: 'c2', createdAt: '2026-02-01T00:00:00Z', sessionIds: ['hot3'] },
];
const sibHierarchy = { c1: 'p', c2: 'p' }; // 两个子同属 p
const sibSessions = { byId: {
  warm: { updatedAt: Date.parse('2026-12-01T00:00:00Z') }, // 较旧
  hot3: { updatedAt: Date.parse('2026-12-13T11:00:00Z') }, // 最新
} };
const sibOrder = targetOrder(sibItems, sibSessions, sibHierarchy); // 上卷后 p 应含 hot3 的活跃度
check(sibOrder[0], 'p', '兄弟：父取最活跃子目录的活跃度升顶');

// —— 用例 14（成环保护）：层级成环不死循环，且不崩溃、返回全部 id ——
const cycleItems = [
  { workspaceId: 'a', createdAt: '2026-01-01T00:00:00Z', sessionIds: ['s'] },
  { workspaceId: 'b', createdAt: '2026-02-01T00:00:00Z', sessionIds: [] },
];
const cycleHierarchy = { a: 'b', b: 'a' }; // a↔b 成环
const cycleSessions = { byId: { s: { updatedAt: Date.parse('2026-12-13T09:00:00Z') } } };
const cycleOrder = targetOrder(cycleItems, cycleSessions, cycleHierarchy); // 应正常返回
check([...cycleOrder].sort(), ['a', 'b'], '成环层级不死循环、不丢节点');

// —— 用例 15（向后兼容）：不传 hierarchy 时与原行为一致 ——
check(targetOrder(mixed, liveSessions), ['a', 'b', 'd'], '不传层级时退化为原活跃度排序');

// —— 用例 16（路径父子）：按磁盘路径推导直接父子，隔级不误连 ——
const pathItems = [ // 模拟真实的 D:\Programs 结构（dws 是 agent-skill 的直接子，D:\Programs 未注册）
  { workspaceId: 'agent', path: 'D:\\Programs\\agent-skill', createdAt: '2026-12-06T00:00:00Z', sessionIds: [] },
  { workspaceId: 'dws', path: 'D:\\Programs\\agent-skill\\dsh-workspace-change', createdAt: '2026-12-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'local-llm', path: 'D:\\Programs\\agent-skill\\local-llm', createdAt: '2026-12-02T00:00:00Z', sessionIds: [] },
  { workspaceId: 'work-profile', path: 'D:\\Programs\\work-profile', createdAt: '2026-12-03T00:00:00Z', sessionIds: [] },
];
const derived = pathHierarchy(pathItems); // 期望 dws→agent、local-llm→agent；agent 无父（D:\Programs 未注册）
check(derived.dws, 'agent', '路径父子：dsh-workspace-change 的父 = agent-skill');
check(derived['local-llm'], 'agent', '路径父子：local-llm 的父 = agent-skill');
check(derived.agent, undefined, '隔级不误连：agent-skill 的父不存在（D:\\Programs 未注册）');
check(derived['work-profile'], undefined, '顶层工作区无父');

// —— 用例 17（核心回归）：子目录活跃 → 父目录升到同级最顶 ——
const hotChildSessions = { byId: { hot: { updatedAt: Date.parse('2026-12-13T09:00:00Z') } } };
const hotItems = pathItems.map((it) => it.workspaceId === 'dws' ? { ...it, sessionIds: ['hot'] } : it); // 只让子 dws 有活跃会话
const hotOrder = targetOrder(hotItems, hotChildSessions, pathHierarchy(hotItems)); // 走完整的路径推导 + 上卷
check(hotOrder[0], 'agent', '父随子升顶：子 dws 活跃 → 父 agent-skill 排最前');
check(hotOrder.indexOf('agent') < hotOrder.indexOf('work-profile'), true, '父升到其它顶层工作区之前');

// —— 用例 18（兄弟互不串）：子的活跃不误抬到同级另一个顶层工作区 ——
check(targetOrder(hotItems, hotChildSessions, {})[0], 'dws', '不传层级时只有子自己升顶（对照：父不动）');

// —— 用例 18b（rc.2 占位会话）：新建空白会话只是占位，创建时间不算工作区活跃度 ——
const placeholderItems = [ // 两个顶层工作区：real 有真实对话，blank 只有新建空白占位会话
  { workspaceId: 'real', path: 'D:\\Programs\\real', createdAt: '2026-01-01T00:00:00Z', sessionIds: ['s-real'] }, // 有真实会话
  { workspaceId: 'blank', path: 'D:\\Programs\\blank', createdAt: '2026-01-01T00:00:00Z', sessionIds: ['s-blank'] }, // 只有空白占位
];
const placeholderSessions = { byId: {
  's-real': { updatedAt: Date.parse('2026-12-15T00:54:40Z') }, // 真实会话：用户刚发过消息
  's-blank': { updatedAt: Date.parse('2026-12-15T01:03:58Z'), blank: true }, // 空白占位：时间更晚但没有真实活动
} };
check(targetOrder(placeholderItems, placeholderSessions), ['real', 'blank'], '空白占位会话不抬升工作区');

// —— 用例 18c（rc.2 占位会话）：空白占位也不应沿着路径上卷、抬升父目录 ——
const placeholderTreeItems = [ // 父目录下有一个只有空白占位会话的子目录，对照顶层工作区 other
  { workspaceId: 'parent', path: 'D:\\Programs\\agent-skill', createdAt: '2026-01-01T00:00:00Z', sessionIds: [] }, // 父目录
  { workspaceId: 'child', path: 'D:\\Programs\\agent-skill\\child', createdAt: '2026-01-01T00:00:00Z', sessionIds: ['s-blank'] }, // 只有空白占位
  { workspaceId: 'other', path: 'D:\\Programs\\other', createdAt: '2026-12-14T00:00:00Z', sessionIds: [] }, // 较早的真实创建时间
];
check(targetOrder(placeholderTreeItems, placeholderSessions, pathHierarchy(placeholderTreeItems)), ['other', 'parent', 'child'], '空白占位会话不上卷到父目录');

// —— 用例 21（移动到工作区）：会话当前所在工作区定位（√ 高亮依据）——
const moveItems = [ // 三个工作区：b 挂载 s1，a 与 c 无会话
  { workspaceId: 'a', sessionIds: [] },
  { workspaceId: 'b', sessionIds: ['s1'] },
  { workspaceId: 'c', sessionIds: ['s2'] },
];
check(currentWorkspaceRow(moveItems, 's1')?.workspaceId, 'b', '会话 s1 定位到工作区 b（√ 高亮）');
check(currentWorkspaceRow(moveItems, 's2')?.workspaceId, 'c', '会话 s2 定位到工作区 c');
check(currentWorkspaceRow(moveItems, 's-missing'), undefined, '未分组会话返回 undefined（无 √）');
check(currentWorkspaceRow([], 's1'), undefined, '空工作区列表返回 undefined');
check(currentWorkspaceRow(undefined, 's1'), undefined, '目录缺失容错返回 undefined');

// —— 用例 22（归档面板）：静态回归——归档管理组件与菜单动作存在 ——
check(clientSource.includes('function ArchiveSection(props)'), true, '归档管理面板组件存在');
check(clientSource.includes("target: 'session'"), true, '会话右键菜单贡献存在');
check(clientSource.includes("id: 'workspace-change.session-actions'"), true, '会话动作菜单 id 存在');
check(clientSource.includes("id: 'workspace-change.workspace-actions'"), true, '工作区动作菜单 id 存在');
check(clientSource.includes('data-wsc-star'), true, '侧栏收藏星标注入存在');
// —— 用例 25（回归）：MoveSessionDialog 的 pending 声明必须在 ESC useEffect 依赖数组之前（TDZ 崩溃回归）——
const moveDialogStart = clientSource.indexOf('function MoveSessionDialog(props)') // 组件起点
const moveDialogEnd = clientSource.indexOf('function WorkspaceChangeIcon', moveDialogStart) // 组件终点（下一个组件）
check(moveDialogStart !== -1 && moveDialogEnd > moveDialogStart, true, 'MoveSessionDialog 组件存在')
const moveDialogSource = clientSource.slice(moveDialogStart, moveDialogEnd) // 组件源码段
const pendingDecl = moveDialogSource.indexOf('const pending = moveState.getSnapshot()') // pending 声明位
const escDeps = moveDialogSource.indexOf('}, [pending])') // ESC useEffect 依赖数组位
check(pendingDecl !== -1 && escDeps > pendingDecl, true, 'pending 声明在 ESC 依赖数组之前（防 TDZ 崩溃）')

// —— 用例 23（活动探测）：maxSessionActivity 正确识别会话活动时间前进 ——
check(maxSessionActivity({ byId: { a: { updatedAt: 100 }, b: { updatedAt: 300 }, c: { updatedAt: 200 } } }), 300, '活动探测：取所有会话 updatedAt 的最大值');
check(maxSessionActivity({ byId: {} }), 0, '活动探测：空快照返回 0');
check(maxSessionActivity({ byId: { a: { updatedAt: 100 }, b: { updatedAt: 'bad' }, c: {} } }), 100, '活动探测：忽略非法/缺失时间戳');
check(maxSessionActivity(undefined), 0, '活动探测：快照缺失返回 0');
check(maxSessionActivity({ byId: { real: { updatedAt: 100 }, blank: { updatedAt: 300, blank: true } } }), 100, '活动探测：忽略空白占位会话');

// —— 用例 24（活动解锁）：活动前进才解锁重排，相等/回退不触发 ——
check(isNewActivity(300, 100), true, '活动解锁：时间前进应解锁');
check(isNewActivity(100, 100), false, '活动解锁：时间相等不触发');
check(isNewActivity(50, 100), false, '活动解锁：时间回退不触发');
check(isNewActivity(undefined, 100), false, '活动解锁：非法值不触发');

if (failed > 0) process.exit(1); // 有失败则以非零码退出，供 CI/验收拦截
console.log('活跃度 + 组内会话 + 最近对话算法检查全部通过'); // 全部通过时输出总结
