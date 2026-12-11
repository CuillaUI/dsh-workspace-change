/**
 * 虚拟文件夹检查（零依赖，node test/folders.check.mjs）
 * 覆盖：文件夹名清洗、新建校验、存储清洗（悬空引用）、显示顺序与折叠隐藏
 */
const host = await import('../index.js') // 宿主半
const { FOLDER_NAME_MAX, normalizeFolderName, validateFolderCreate, normalizeStore } = host // 待测宿主函数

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

// —— 宿主半：名字与新建校验 ——
check(FOLDER_NAME_MAX, 60, '名字长度上限 60')
check(normalizeFolderName('  资料  归档 '), '资料 归档', '名字去首尾空白并折叠内部空白')
check(normalizeFolderName('   '), undefined, '纯空白名字拒绝')
check(normalizeFolderName('x'.repeat(61)), undefined, '超长名字拒绝')
check(normalizeFolderName(123), undefined, '非字符串名字拒绝')
check(validateFolderCreate('w1', undefined, ['w1']), { ok: true, name: '新建文件夹' }, '缺省名用“新建文件夹”')
check(validateFolderCreate('w1', '  旧  ', ['w1']), { ok: true, name: '旧' }, '正常名字通过')
check(validateFolderCreate('w9', 'x', ['w1']), { ok: false, reason: 'workspace-not-found' }, '工作区不存在拒绝')
check(validateFolderCreate('w1', '  ', ['w1']), { ok: false, reason: 'bad-name' }, '空白名字拒绝')

// —— 宿主半：存储清洗 ——
const dirty = normalizeStore({
  folders: {
    f1: { workspaceId: 'w1', name: '  归档 ', createdAt: '2026-12-10T00:00:00.000Z' }, // 合法
    f2: { workspaceId: '', name: '坏' }, // 缺工作区 → 丢
    f3: { workspaceId: 'w1', name: '   ' }, // 名字空白 → 丢
  },
  sessionFolders: { s1: 'f1', s2: 'f-missing', s3: 42 }, // s2 悬空、s3 非字符串 → 丢
})
check(Object.keys(dirty.folders), ['f1'], '文件夹表只留合法条目')
check(dirty.folders.f1.name, '归档', '文件夹名清洗后写入')
check(dirty.sessionFolders, { s1: 'f1' }, '会话归属丢弃悬空与非字符串')
check(normalizeStore(null).folders, {}, '空存储含 folders 字段')
check(normalizeStore(null).sessionFolders, {}, '空存储含 sessionFolders 字段')

// —— 宿主半：嵌套文件夹清洗（parentId 成环/跨工作区退回顶层）——
const nested = normalizeStore({ folders: {
  a: { workspaceId: 'w1', name: 'A', parentId: null },
  b: { workspaceId: 'w1', name: 'B', parentId: 'a' },
  c: { workspaceId: 'w1', name: 'C', parentId: 'b' },
  bad: { workspaceId: 'w1', name: '自引用', parentId: 'bad' },
  cross: { workspaceId: 'w2', name: '跨工作区', parentId: 'a' },
} })
check(nested.folders.a.parentId, null, '顶层文件夹 parentId 为 null')
check(nested.folders.b.parentId, 'a', '合法父子关系保留')
check(nested.folders.c.parentId, 'b', '多级嵌套保留')
check(nested.folders.bad.parentId, null, '自引用退回顶层')
check(nested.folders.cross.parentId, null, '跨工作区父引用退回顶层')
check(host.FOLDER_DEPTH_MAX, 5, '文件夹最大深度 5')

// —— 客户端半：纯函数 ——
globalThis.window = { __ModuleLoader__: { load: (loaded) => { globalThis.__pluginClient = loaded } } } // 伪造加载器
await import('../client.js') // 执行客户端脚本
const client = globalThis.__pluginClient.factory(() => ({})) // 取模块
const { normalizeFolders, normalizeSessionFolders, folderLayout } = client.__algo // 待测函数

check(normalizeFolders({ a: { workspaceId: 'w', name: 'A' }, b: { workspaceId: '', name: 'B' } }).a.parentId, null, '客户端：无 parentId 的文件夹 parentId 为 null')
check(normalizeFolders({ a: { workspaceId: 'w', name: 'A', parentId: 'a' } }).a.parentId, null, '客户端：自引用退回顶层')
check(normalizeFolders({ a: { workspaceId: 'w', name: 'A', parentId: 'b' }, b: { workspaceId: 'w', name: 'B' } }).a.parentId, 'b', '客户端：合法父子保留')
check(normalizeSessionFolders({ s1: 'a', s2: 'gone' }, { a: {} }), { s1: 'a' }, '客户端：归属表丢弃文件夹不存在的条目')

const folders = [{ id: 'f1' }, { id: 'f2' }] // 两个文件夹
const sessions = ['s1', 's2', 's3', 's4'] // 原生顺序
const assign = { s3: 'f1', s2: 'f2' } // s3 在 f1，s2 在 f2，其余未归组
const layout = folderLayout(folders, sessions, assign, new Set()) // 未折叠
check(layout.order, ['folder:f1', 'session:s3', 'folder:f2', 'session:s2', 'session:s1', 'session:s4'], '文件夹在前、其会话紧随、未归组排最后')
check([...layout.hidden], [], '未折叠不隐藏')

const collapsed = folderLayout(folders, sessions, assign, new Set(['f1'])) // 折叠 f1
check([...collapsed.hidden], ['s3'], '折叠只隐藏该文件夹下的会话')
check(collapsed.order.includes('folder:f1'), true, '折叠后文件夹头仍显示')

const dangling = folderLayout(folders, ['s9'], { s9: 'f-deleted' }, new Set()) // 归属指向已删文件夹
check(dangling.order, ['folder:f1', 'folder:f2', 'session:s9'], '悬空归属按未归组处理')

// —— 嵌套文件夹显示顺序 ——
const tree = [ // 父 a 下有子 b，b 下有子 c
  { id: 'a', parentId: null },
  { id: 'c', parentId: 'b' },
  { id: 'b', parentId: 'a' },
]
const nestedLayout = folderLayout(tree, ['s1', 's2', 's3'], { s1: 'a', s2: 'b', s3: 'c' }, new Set())
check(nestedLayout.order, ['folder:a', 'session:s1', 'folder:b', 'session:s2', 'folder:c', 'session:s3'], '嵌套：父→子→孙依次展开，会话紧跟各自文件夹')

// 折叠父文件夹 a：子文件夹头和所有后代会话隐藏
const nestedCollapsed = folderLayout(tree, ['s1', 's2', 's3'], { s1: 'a', s2: 'b', s3: 'c' }, new Set(['a']))
check([...nestedCollapsed.hidden].sort(), ['s1', 's2', 's3'], '嵌套：折叠父文件夹隐藏整棵子树的会话')
check([...nestedCollapsed.hiddenFolders].sort(), ['b', 'c'], '嵌套：折叠父文件夹隐藏子文件夹头')

// 折叠中间层 b：只隐藏 b 及其子树的会话，a 保留
const midCollapsed = folderLayout(tree, ['s1', 's2', 's3'], { s1: 'a', s2: 'b', s3: 'c' }, new Set(['b']))
check([...midCollapsed.hidden].sort(), ['s2', 's3'], '嵌套：折叠中间文件夹只隐藏其下会话')
check([...midCollapsed.hiddenFolders], ['c'], '嵌套：折叠中间文件夹只隐藏其子文件夹头')

// —— 最新未归组会话提顶（新会话置顶到所有文件夹之上）——
const activity = new Map([['s1', 100], ['s4', 500]]) // s4 活动时间最新
const topLayout = folderLayout(folders, sessions, assign, new Set(), activity)
check(topLayout.order, ['session:s4', 'folder:f1', 'session:s3', 'folder:f2', 'session:s2', 'session:s1'], '最新未归组会话提到所有文件夹之前')
check(folderLayout(folders, sessions, assign, new Set(), undefined).order, layout.order, '无活动数据保持旧布局（向后兼容）')
check(folderLayout(folders, sessions, assign, new Set(), new Map()).order, layout.order, '空活动表保持旧布局')
const inFolder = new Map([['s2', 999]]) // s2 在 f2 内且最新，但提顶只作用于未归组会话
check(folderLayout(folders, sessions, assign, new Set(), inFolder).order, layout.order, '最新会话在文件夹内时不提顶（提顶只作用于未归组）')

if (failed > 0) process.exit(1) // 有失败非零退出
console.log('虚拟文件夹检查通过')
