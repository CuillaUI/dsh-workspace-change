/**
 * 虚拟文件夹（会话收纳）离线检查
 * 覆盖：index.js 纯函数（名字清洗/新建校验/存储清洗）+ client.js 渲染纪律静态回归
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { normalizeFolderName, validateFolderCreate, normalizeStore } from '../index.js';

const here = dirname(fileURLToPath(import.meta.url));
let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ✗ ${name}\n    ${error instanceof Error ? error.message : String(error)}`);
  }
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
function assertEqual(actual, expected, message) {
  if (actual !== expected) throw new Error(`${message}: 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}

console.log('虚拟文件夹离线检查');

// —— 名字清洗 ——
check('合法名字原样返回', () => assertEqual(normalizeFolderName('早期会话'), '早期会话', '合法名'));
check('去首尾空白并压缩内部空白', () => assertEqual(normalizeFolderName('  a   b  '), 'a b', '空白压缩'));
check('空串返回 undefined', () => assertEqual(normalizeFolderName('   '), undefined, '空名'));
check('超 60 字返回 undefined', () => assertEqual(normalizeFolderName('x'.repeat(61)), undefined, '超长'));
check('恰好 60 字合法', () => assertEqual(normalizeFolderName('x'.repeat(60)), 'x'.repeat(60), '60 字边界'));
check('非字符串返回 undefined', () => assertEqual(normalizeFolderName(null), undefined, 'null 名'));

// —— 新建校验 ——
check('工作区不存在抛错', () => {
  let threw = false;
  try { validateFolderCreate({ workspaceId: 'missing' }, () => false); } catch { threw = true; }
  assert(threw, '应抛错');
});
check('缺省名用默认名', () => assertEqual(validateFolderCreate({ workspaceId: 'ws-1' }, () => true).name, '新建文件夹', '默认名'));
check('名字经清洗后落库', () => assertEqual(validateFolderCreate({ workspaceId: 'ws-1', name: '  旧会话  ' }, () => true).name, '旧会话', '清洗'));
check('空名回退默认名', () => assertEqual(validateFolderCreate({ workspaceId: 'ws-1', name: '  ' }, () => true).name, '新建文件夹', '空名回退'));

// —— 存储清洗 ——
check('坏文件夹记录丢弃', () => {
  const store = normalizeStore({ folders: { f1: { workspaceId: 'ws-1', name: '好' }, f2: { workspaceId: '', name: '坏' }, f3: '垃圾' } });
  assertEqual(Object.keys(store.folders).length, 1, '只剩好记录');
  assertEqual(store.folders.f1.name, '好', '名字保留');
});
check('坏归属记录丢弃', () => {
  const store = normalizeStore({ sessionFolders: { 'session-1': 'f1', 'session-2': 42, 'session-3': '' } });
  assertEqual(Object.keys(store.sessionFolders).length, 1, '只留合法归属');
  assertEqual(store.sessionFolders['session-1'], 'f1', '归属值保留');
});
check('文件夹 createdAt 非法回退 0', () => {
  const store = normalizeStore({ folders: { f1: { workspaceId: 'ws-1', name: '好', createdAt: '垃圾' } } });
  assertEqual(store.folders.f1.createdAt, 0, '回退 0');
});
check('无 folders 字段返回空表', () => {
  const store = normalizeStore({});
  assertEqual(store.folders.f1, undefined, '空表');
  assertEqual(Object.keys(store.sessionFolders).length, 0, '归属空表');
});
check('悬空归属保留（由渲染端过滤）', () => {
  const store = normalizeStore({ folders: {}, sessionFolders: { 'session-1': '已删的文件夹' } });
  assertEqual(store.sessionFolders['session-1'], '已删的文件夹', '悬空归属不过滤，渲染端按 folders 表过滤');
});

// —— client.js 渲染纪律静态回归（防 v1.1.17/22 事故复发）——
const clientSource = await readFile(join(here, '..', 'client.js'), 'utf8');
const hostSource = await readFile(join(here, '..', 'index.js'), 'utf8');
check('渲染入口比对后写（display 守卫存在）', () => {
  assert(clientSource.includes("if (item.style.display !== (hidden ? 'none' : ''))"), 'display 写入须有比对守卫');
});
check('文件夹头注入而非移动原生节点', () => {
  assert(clientSource.includes('block.appendChild(head)'), '文件夹头须沉到父工作区末尾');
  assert(clientSource.includes('cursor.after(head)'), '多个文件夹头按创建时间排列');
  assert(!/insertBefore\((session|row)/.test(clientSource.replace(/insertBefore\(container, host/, '').replace(/insertBefore\(badge/, '')), '不得对原生会话行 insertBefore');
});
check('同父工作区文件夹按创建时间升序', () => {
  assert(clientSource.includes('(a.createdAt ?? 0) - (b.createdAt ?? 0)'), '按 createdAt 排序');
});
check('不强改原生区块布局（无 flex/order 覆写）', () => {
  assert(!clientSource.includes("writeOrder(head"), '不得使用 flex order 排文件夹头');
  assert(!clientSource.includes("block.style.flexDirection = 'column'"), '不得强改 groupSection 为 flex');
});
check('诊断轮代码已清理', () => {
  assert(!clientSource.includes('reportDomDiag'), '客户端不留诊断上报');
  assert(!hostSource.includes("method === 'dom-diag'"), '宿主不留 dom-diag 路由');
  assert(!clientSource.includes("badge.textContent = 'TEST'"), '不留 TEST 徽章');
});
check('拖放用自定义 MIME 隔离原生排序', () => {
  assert(clientSource.includes('application/x-wsc-folder-drop'), '自定义 MIME 常量');
  assert(clientSource.includes('event.dataTransfer.setData(FOLDER_DROP_MIME'), 'dragstart 写自定义 MIME');
});
check('折叠状态 localStorage 持久化', () => {
  assert(clientSource.includes("FOLDER_COLLAPSE_KEY = 'dsh-workspace-change:folderCollapse:v2'"), '折叠持久化键');
  assert(clientSource.includes('function writeFolderCollapsed()'), '折叠写入函数');
});
check('文件夹头右键菜单与默认展开', () => {
  assert(clientSource.includes("head.addEventListener('contextmenu'"), '文件夹头右键监听');
  assert(clientSource.includes("data-dsh-wsc-folder-menu"), '右键菜单 DOM');
  assert(clientSource.includes("item('重命名'"), '右键改名项');
  assert(!clientSource.includes('if (action === \'create\')'), '新建文件夹不再默认折叠');
});
check('文件夹 API 五分支齐全（宿主 dispatch）', () => {
  for (const action of ["action === 'list'", "action === 'create'", "action === 'rename'", "action === 'delete'", "action === 'assign'"]) {
    assert(hostSource.includes(action), `缺 ${action} 分支`);
  }
});

console.log(`\n结果：${passed} 通过，${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
