/**
 * 客户端离线检查（零依赖）：活跃度排序 / 最近对话 / 静态回归
 * 运行：node test/sort.check.mjs
 */
import { readFileSync } from 'node:fs';

globalThis.window = { __ModuleLoader__: { load: (mod) => { globalThis.__plugin = mod; } } };
await import('../client.js');
const { targetOrder, pathHierarchy, maxSessionActivity, isNewActivity, applyOrder, recentSessions, currentWorkspaceRow } = globalThis.__plugin.factory(() => ({})).__algo;

let failed = 0;
function check(actual, expected, label) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { console.log(`✓ ${label}`); return; }
  failed += 1;
  console.error(`✗ ${label}`, { actual, expected });
}

/** 按 DOM insertBefore 语义重排数组（模拟宿主写入） */
function insertBefore(arr, id, before) {
  const from = arr.indexOf(id);
  if (from === -1) return;
  arr.splice(from, 1);
  arr.splice(before === undefined ? arr.length : arr.indexOf(before), 0, id);
}

const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

// —— 静态回归：最近对话模块 ——
check(clientSource.includes('function renderRecentModule()'), true, '最近对话渲染函数存在');
check(clientSource.includes('function injectRecentModule(ctx)'), true, '最近对话注入函数存在');
check(clientSource.includes('let recentContainer = null'), true, '最近对话容器状态存在');

// —— 排序：无会话时按创建时间倒序 ——
const items = [
  { workspaceId: 'a', createdAt: '2026-01-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'b', createdAt: '2026-03-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'c', createdAt: '2026-02-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'd', createdAt: '2026-04-01T00:00:00Z', sessionIds: [] },
];
const emptySessions = { byId: {} };
check(targetOrder(items, emptySessions), ['d', 'b', 'c', 'a'], '无会话时 = 创建时间倒序');

// —— 工作区旧但会话新 → 升到最前 ——
const mixed = [
  { workspaceId: 'a', createdAt: '2026-01-01T00:00:00Z', sessionIds: ['s1'] },
  { workspaceId: 'b', createdAt: '2026-03-01T00:00:00Z', sessionIds: ['s2'] },
  { workspaceId: 'd', createdAt: '2026-04-01T00:00:00Z', sessionIds: [] },
];
const liveSessions = { byId: { s1: { updatedAt: Date.parse('2026-12-07T10:00:00Z') }, s2: { updatedAt: Date.parse('2026-12-06T10:00:00Z') } } };
check(targetOrder(mixed, liveSessions), ['a', 'b', 'd'], '旧工作区 a 因新会话 s1 升到最前');

// —— 区内会话取最新一条参与排名 ——
const multi = [
  { workspaceId: 'x', createdAt: '2026-01-01T00:00:00Z', sessionIds: ['old', 'new'] },
  { workspaceId: 'y', createdAt: '2026-02-01T00:00:00Z', sessionIds: ['mid'] },
];
const multiSessions = { byId: {
  old: { updatedAt: Date.parse('2026-11-01T00:00:00Z') }, new: { updatedAt: Date.parse('2026-12-07T12:00:00Z') }, mid: { updatedAt: Date.parse('2026-12-05T00:00:00Z') },
} };
check(targetOrder(multi, multiSessions), ['x', 'y'], '区内取最新会话参与排名');

// —— 任意当前排列经逆序归位收敛到目标序 ——
const want = targetOrder(items, emptySessions);
for (const start of [['a', 'b', 'c', 'd'], ['d', 'c', 'b', 'a'], ['b', 'd', 'a', 'c']]) {
  const arr = [...start];
  await applyOrder({ insertBefore: async (id, before) => insertBefore(arr, id, before) }, want);
  check(arr, want, `排列 ${start.join('')} 收敛到目标序`);
}

// —— 同活跃度保持当前相对顺序（稳定排序） ——
const tied = [
  { workspaceId: 'x', createdAt: '2026-05-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'y', createdAt: '2026-05-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'z', createdAt: '2026-06-01T00:00:00Z', sessionIds: [] },
];
check(targetOrder(tied, emptySessions), ['z', 'x', 'y'], '同活跃度保持原相对顺序');
check(targetOrder(mixed, undefined), ['d', 'b', 'a'], '会话快照缺失时按创建时间兜底');

// —— 最近对话：全局最新 5 条，过滤 subagent / 归档 / blank ——
const allSessions = { ids: ['s1', 's2', 's3', 's4', 's5', 's6', 's7'], byId: {
  s1: { updatedAt: 100, title: '旧对话' }, s2: { updatedAt: 200, title: '次旧' }, s3: { updatedAt: 300, title: '中间' },
  s4: { updatedAt: 400, title: '新四', origin: 'subagent' }, s5: { updatedAt: 500, title: '新五' },
  s6: { updatedAt: 600, title: '归档的' }, s7: { updatedAt: 700, title: '最新' },
} };
check(recentSessions(allSessions, ['s6']).map((row) => row.id), ['s7', 's5', 's3', 's2', 's1'], '最近对话 = 过滤后按活动倒序取 5 条');
check(recentSessions(allSessions, ['s6'], 3).length, 3, 'limit 参数截断生效');
check(recentSessions({ ids: ['b'], byId: { b: { updatedAt: 1, blank: true } } }, []), [], '空白会话排除');
check(recentSessions(undefined, []), [], '快照缺失返回空');

// —— 子树上卷：父目录随子目录活跃度升顶 / 多层 / 兄弟取最大 / 成环保护 ——
const treeItems = [
  { workspaceId: 'parent', createdAt: '2026-01-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'child', createdAt: '2026-02-01T00:00:00Z', sessionIds: ['hot'] },
  { workspaceId: 'other', createdAt: '2026-03-01T00:00:00Z', sessionIds: [] },
];
check(targetOrder(treeItems, { byId: { hot: { updatedAt: Date.parse('2026-12-13T09:00:00Z') } } }, { child: 'parent' }), ['parent', 'child', 'other'], '父目录随子目录活跃度升顶');

const deepItems = [
  { workspaceId: 'root', createdAt: '2026-01-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'mid', createdAt: '2026-02-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'leaf', createdAt: '2026-03-01T00:00:00Z', sessionIds: ['hot2'] },
  { workspaceId: 'sibling', createdAt: '2026-04-01T00:00:00Z', sessionIds: [] },
];
check(targetOrder(deepItems, { byId: { hot2: { updatedAt: Date.parse('2026-12-13T10:00:00Z') } } }, { mid: 'root', leaf: 'mid' }), ['root', 'mid', 'leaf', 'sibling'], '多层：孙辈活跃度上卷到子与父');

const sibItems = [
  { workspaceId: 'p', createdAt: '2026-01-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'c1', createdAt: '2026-02-01T00:00:00Z', sessionIds: ['warm'] },
  { workspaceId: 'c2', createdAt: '2026-02-01T00:00:00Z', sessionIds: ['hot3'] },
];
check(targetOrder(sibItems, { byId: { warm: { updatedAt: Date.parse('2026-12-01T00:00:00Z') }, hot3: { updatedAt: Date.parse('2026-12-13T11:00:00Z') } } }, { c1: 'p', c2: 'p' })[0], 'p', '兄弟：父取最活跃子目录的活跃度升顶');

const cycleOrder = targetOrder(
  [{ workspaceId: 'a', createdAt: '2026-01-01T00:00:00Z', sessionIds: ['s'] }, { workspaceId: 'b', createdAt: '2026-02-01T00:00:00Z', sessionIds: [] }],
  { byId: { s: { updatedAt: Date.parse('2026-12-13T09:00:00Z') } } },
  { a: 'b', b: 'a' },
);
check([...cycleOrder].sort(), ['a', 'b'], '成环层级不死循环、不丢节点');
check(targetOrder(mixed, liveSessions), ['a', 'b', 'd'], '不传层级时退化为原活跃度排序');

// —— 路径父子：按磁盘路径推导直接父子，隔级不误连 ——
const pathItems = [
  { workspaceId: 'agent', path: 'D:\\Programs\\agent-skill', createdAt: '2026-12-06T00:00:00Z', sessionIds: [] },
  { workspaceId: 'dws', path: 'D:\\Programs\\agent-skill\\dsh-workspace-change', createdAt: '2026-12-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'local-llm', path: 'D:\\Programs\\agent-skill\\local-llm', createdAt: '2026-12-02T00:00:00Z', sessionIds: [] },
  { workspaceId: 'work-profile', path: 'D:\\Programs\\work-profile', createdAt: '2026-12-03T00:00:00Z', sessionIds: [] },
];
const derived = pathHierarchy(pathItems);
check(derived.dws, 'agent', '路径父子：dsh-workspace-change 的父 = agent-skill');
check(derived['local-llm'], 'agent', '路径父子：local-llm 的父 = agent-skill');
check(derived.agent, undefined, '隔级不误连：agent-skill 的父不存在（D:\\Programs 未注册）');
check(derived['work-profile'], undefined, '顶层工作区无父');

// —— 子目录活跃 → 父目录升到同级最顶；不传层级时只有子自己升顶 ——
const hotChildSessions = { byId: { hot: { updatedAt: Date.parse('2026-12-13T09:00:00Z') } } };
const hotItems = pathItems.map((it) => it.workspaceId === 'dws' ? { ...it, sessionIds: ['hot'] } : it);
const hotOrder = targetOrder(hotItems, hotChildSessions, pathHierarchy(hotItems));
check(hotOrder[0], 'agent', '父随子升顶：子 dws 活跃 → 父 agent-skill 排最前');
check(hotOrder.indexOf('agent') < hotOrder.indexOf('work-profile'), true, '父升到其它顶层工作区之前');
check(targetOrder(hotItems, hotChildSessions, {})[0], 'dws', '不传层级时只有子自己升顶（对照：父不动）');

// —— 空白占位会话不抬升工作区、不上卷父目录 ——
const placeholderItems = [
  { workspaceId: 'real', path: 'D:\\Programs\\real', createdAt: '2026-01-01T00:00:00Z', sessionIds: ['s-real'] },
  { workspaceId: 'blank', path: 'D:\\Programs\\blank', createdAt: '2026-01-01T00:00:00Z', sessionIds: ['s-blank'] },
];
const placeholderSessions = { byId: {
  's-real': { updatedAt: Date.parse('2026-12-15T00:54:40Z') },
  's-blank': { updatedAt: Date.parse('2026-12-15T01:03:58Z'), blank: true },
} };
check(targetOrder(placeholderItems, placeholderSessions), ['real', 'blank'], '空白占位会话不抬升工作区');
const placeholderTreeItems = [
  { workspaceId: 'parent', path: 'D:\\Programs\\agent-skill', createdAt: '2026-01-01T00:00:00Z', sessionIds: [] },
  { workspaceId: 'child', path: 'D:\\Programs\\agent-skill\\child', createdAt: '2026-01-01T00:00:00Z', sessionIds: ['s-blank'] },
  { workspaceId: 'other', path: 'D:\\Programs\\other', createdAt: '2026-12-14T00:00:00Z', sessionIds: [] },
];
check(targetOrder(placeholderTreeItems, placeholderSessions, pathHierarchy(placeholderTreeItems)), ['other', 'parent', 'child'], '空白占位会话不上卷到父目录');

// —— 移动到工作区：会话当前所在工作区定位（√ 高亮依据） ——
const moveItems = [
  { workspaceId: 'a', sessionIds: [] }, { workspaceId: 'b', sessionIds: ['s1'] }, { workspaceId: 'c', sessionIds: ['s2'] },
];
check(currentWorkspaceRow(moveItems, 's1')?.workspaceId, 'b', '会话 s1 定位到工作区 b（√ 高亮）');
check(currentWorkspaceRow(moveItems, 's2')?.workspaceId, 'c', '会话 s2 定位到工作区 c');
check(currentWorkspaceRow(moveItems, 's-missing'), undefined, '未分组会话返回 undefined（无 √）');
check(currentWorkspaceRow([], 's1'), undefined, '空工作区列表返回 undefined');
check(currentWorkspaceRow(undefined, 's1'), undefined, '目录缺失容错返回 undefined');

// —— 静态回归：归档面板 / 菜单 / 徽章组件存在 ——
check(clientSource.includes('function ArchiveSection(props)'), true, '归档管理面板组件存在');
check(clientSource.includes('ctx.contextMenus.register'), true, '右键菜单贡献存在');
check(clientSource.includes("'workspace-change.session-actions'"), true, '会话动作菜单 id 存在');
check(clientSource.includes("'workspace-change.workspace-actions'"), true, '工作区动作菜单 id 存在');
check(clientSource.includes('data-wsc-star'), true, '侧栏收藏星标注入存在');

// —— 回归：MoveSessionDialog 的 pending 必须在 ESC useEffect 依赖数组之前（TDZ 崩溃） ——
const moveStart = clientSource.indexOf('function MoveSessionDialog(');
const moveEnd = clientSource.indexOf('function WorkspaceChangeIcon', moveStart);
check(moveStart !== -1 && moveEnd > moveStart, true, 'MoveSessionDialog 组件存在');
const moveSource = clientSource.slice(moveStart, moveEnd);
const pendingDecl = moveSource.indexOf('const pending = useSignal(moveState)');
const escDeps = moveSource.indexOf('}, [pending])');
check(pendingDecl !== -1 && escDeps > pendingDecl, true, 'pending 声明在 ESC 依赖数组之前（防 TDZ 崩溃）');

// —— 静态回归：对话框工作区徽章（composer seat 锚点 / DOM 会话 id / 属性观察） ——
check(clientSource.includes("document.querySelector('[data-composer-seat]')"), true, '对话框徽章锚点 data-composer-seat 存在');
check(clientSource.includes('data-dsh-wsc-composer-badge'), true, '对话框徽章自标记存在');
check(clientSource.includes('function renderComposerBadge()'), true, '对话框徽章渲染函数存在');
check(clientSource.includes('dsh-workspace-change.composer-badge'), true, '对话框徽章卸载清理注册存在');
check(clientSource.includes("seat.closest('[data-conversation-session]')"), true, '徽章从 DOM 拿会话 id（data-conversation-session）');
check(clientSource.includes('(row.sessionIds ?? []).includes(domSessionId)'), true, '徽章按工作区 sessionIds 定位会话所属工作区');
check(clientSource.includes("attributeFilter: ['data-conversation-session']"), true, '观察器监听会话切换属性变化');

// —— 活动探测与解锁 ——
check(maxSessionActivity({ byId: { a: { updatedAt: 100 }, b: { updatedAt: 300 }, c: { updatedAt: 200 } } }), 300, '活动探测：取所有会话 updatedAt 的最大值');
check(maxSessionActivity({ byId: {} }), 0, '活动探测：空快照返回 0');
check(maxSessionActivity({ byId: { a: { updatedAt: 100 }, b: { updatedAt: 'bad' }, c: {} } }), 100, '活动探测：忽略非法/缺失时间戳');
check(maxSessionActivity(undefined), 0, '活动探测：快照缺失返回 0');
check(maxSessionActivity({ byId: { real: { updatedAt: 100 }, blank: { updatedAt: 300, blank: true } } }), 100, '活动探测：忽略空白占位会话');
check(isNewActivity(300, 100), true, '活动解锁：时间前进应解锁');
check(isNewActivity(100, 100), false, '活动解锁：时间相等不触发');
check(isNewActivity(50, 100), false, '活动解锁：时间回退不触发');
check(isNewActivity(undefined, 100), false, '活动解锁：非法值不触发');

if (failed > 0) process.exit(1);
console.log('活跃度 + 最近对话 + 静态回归检查全部通过');
