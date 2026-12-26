/**
 * 宿主半离线检查（零依赖）：路径 / 模型 / 设置校验 / 存储归一化 / 归档判定 / 引用重定向
 * 运行：node test/host.check.mjs
 */
import {
  normalizePathKey, normalizeModel, normalizeRequestedSettings, normalizeStore,
  mayApplyValue, idleArchiveCandidate, rewriteSessionReferences, summaryProjectionsOf,
  canOrganizeSession, hostSessionSnapshot,
  pickModelCatalogService,
  validateWorkspacePath, findWorkspaceByPath, projectKey, scanZstdFrames,
} from '../index.js';
import { constants as zlibConstants, zstdCompressSync } from 'node:zlib';

let failed = 0;
function check(actual, expected, label) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { console.log(`✓ ${label}`); return; }
  failed += 1;
  console.error(`✗ ${label}`, { actual, expected });
}
function throws(fn, label) {
  let threw = false;
  try { fn(); } catch { threw = true; }
  check(threw, true, label);
}

// —— 路径规范化 ——
check(normalizePathKey('D:\\Programs\\Stock\\'), 'd:\\programs\\stock', '去尾分隔符 + 小写');
check(normalizePathKey(' D:/Programs/Stock'), 'd:\\programs\\stock', '正斜杠与首尾空白归一');
check(normalizePathKey(''), undefined, '空串拒绝');
check(normalizePathKey(undefined), undefined, '非字符串拒绝');

// —— 模型形状校验 ——
check(normalizeModel(null), null, 'null = 继承默认');
check(normalizeModel({ provider: 'p', model: 'm' }), { provider: 'p', model: 'm' }, '无力度');
check(normalizeModel({ provider: 'p', model: 'm', reasoningEffort: 'high' }), { provider: 'p', model: 'm', reasoningEffort: 'high' }, '带力度');
check(normalizeModel({ provider: '', model: 'm' }), undefined, 'provider 空拒绝');
check(normalizeModel({ provider: 'p' }), undefined, '缺 model 拒绝');
check(normalizeModel('str'), undefined, '非对象拒绝');

// —— 设置文档校验（对照目录） ——
const catalog = {
  presets: [{ id: 'standard' }, { id: 'creator', isDefault: true }],
  permissions: [{ value: 'workspace-write' }, { value: 'full-access' }],
  models: [{ provider: 'deepseek', model: 'chat', efforts: [{ id: 'high' }, { id: 'low' }] }],
};
check(normalizeRequestedSettings(null, catalog), { preset: null, permission: null, model: null }, '空请求 = 全继承');
check(normalizeRequestedSettings({ preset: 'standard' }, catalog), { preset: 'standard', permission: null, model: null }, '只配 preset');
check(normalizeRequestedSettings({ model: { provider: 'deepseek', model: 'chat', reasoningEffort: 'high' } }, catalog), { preset: null, permission: null, model: { provider: 'deepseek', model: 'chat', reasoningEffort: 'high' } }, '模型+力度通过');
throws(() => normalizeRequestedSettings({ preset: 'nope' }, catalog), '未知 preset 拒绝');
throws(() => normalizeRequestedSettings({ model: { provider: 'x', model: 'y' } }, catalog), '未知模型拒绝');
throws(() => normalizeRequestedSettings({ model: { provider: 'deepseek', model: 'chat', reasoningEffort: 'ultra' } }, catalog), '不支持的推理力度拒绝');

// —— 存储归一化（坏记录丢弃、有效保留） ——
const loaded = normalizeStore({
  version: 1,
  workspaces: {
    'D:\\Programs\\Stock': { path: 'D:\\Programs\\Stock', preset: 'standard', permission: 'workspace-write', model: { provider: 'deepseek', model: 'chat' }, updatedAt: '2026-12-07T00:00:00Z' },
    bad1: { preset: 123 },
    bad2: { model: { provider: '' } },
  },
  sessions: { s1: { preset: 'standard', at: Date.now() }, s2: { at: Date.now() - 8 * 24 * 60 * 60 * 1000 } },
});
check(Object.keys(loaded.workspaces).length, 2, '模型不可用记录丢弃、其余保留（canonical 键）');
check(loaded.workspaces['d:\\programs\\stock'].preset, 'standard', '字段保留');
check(loaded.workspaces[normalizePathKey('bad1')].preset, null, '坏 preset 清洗为继承默认');
check(Object.keys(loaded.sessions), ['s1'], '超期会话缓存丢弃');

// —— 覆盖判定（不 stomping 用户显式选择） ——
check(mayApplyValue(undefined, 'standard', undefined), true, '无当前值 → 应用');
check(mayApplyValue('standard', 'standard', undefined), true, '当前=全局默认 → 应用');
check(mayApplyValue('creator', 'standard', 'creator'), true, '当前=上次应用值 → 重应用');
check(mayApplyValue('creator', 'standard', undefined), false, '用户显式选择 → 尊重');

// —— 闲置归档候选判定 ——
const now = Date.parse('2026-12-19T00:00:00Z');
const fav = new Set(['fav-1']);
const mk = (id, updatedAt, extra = {}) => ({ id, updatedAt, ...extra });
check(idleArchiveCandidate(mk('idle-1', now - 30 * 86_400_000), { days: 7, favorites: fav, now }), true, '闲置 30 天且非收藏 → 候选');
check(idleArchiveCandidate(mk('fav-1', now - 100 * 86_400_000), { days: 7, favorites: fav, now }), false, '已收藏 → 保护');
check(idleArchiveCandidate(mk('current', now - 100 * 86_400_000), { days: 7, favorites: fav, currentId: 'current', now }), false, '当前会话 → 保护');
check(idleArchiveCandidate(mk('open', now - 100 * 86_400_000, { retainedBy: { mainView: 1 } }), { days: 7, favorites: fav, now }), false, '打开中 → 保护');
check(idleArchiveCandidate(mk('busy', now - 100 * 86_400_000, { running: true }), { days: 7, favorites: fav, now }), false, '运行中 → 保护');
check(idleArchiveCandidate(mk('fresh', now - 3 * 86_400_000), { days: 7, favorites: fav, now }), false, '仅闲置 3 天 → 非候选');
check(idleArchiveCandidate(mk('x', now - 100 * 86_400_000), { days: 0, favorites: fav, now }), false, '天数非法 → 非候选');

// —— delivery-accepted 引用重定向 ——
const log = [
  { type: 'session-log-deepseek/delivery-accepted', data: { sessionId: 'old-1' } },
  { type: 'session-log-deepseek/delivery-accepted', data: { sessionId: 'other' } },
  { type: 'user/message', data: { message: { content: '内容' } } },
];
check(rewriteSessionReferences(log, 'old-1', 'new-1')[0], { type: 'session-log-deepseek/delivery-accepted', data: { sessionId: 'new-1' } }, '源标记重定向到新会话');
check(rewriteSessionReferences(log, 'old-1', 'new-1')[1].data.sessionId, 'other', '他会话标记不动');
check(rewriteSessionReferences(log, 'old-1', 'new-1')[2].type, 'user/message', '普通事件不动');
const noHit = rewriteSessionReferences(log, 'absent', 'new-1');
check(noHit === log, true, '无命中事件时复用原事件数组（零拷贝）');
const hit = rewriteSessionReferences(log, 'old-1', 'new-1');
check(hit !== log && hit[0].data.sessionId === 'new-1' && hit[1] === log[1], true, '命中时仅复制命中事件对象');

// —— 列表摘要投影（移动后客户端列表立即显示会话名） ——
const proj = summaryProjectionsOf([
  { type: 'turn/start', seq: 5, time: 100 },
  { type: 'user/message', seq: 9, time: 200, data: { source: { kind: 'user' } } },
  { type: 'session/title', seq: 12, time: 300, data: { title: '旧标题' } },
  { type: 'session/title', seq: 20, time: 400, data: { title: '新标题' } },
  { type: 'user/message', seq: 21, time: 500, data: { source: { kind: 'system' } } },
]);
check(proj.kind, 'cached', '列表投影 kind=cached');
check(proj.asOfSeq, 21, '列表投影水位=最大 seq');
check(proj.values.title, '新标题', '列表投影取最后一条 session/title');
check(proj.values.sessionListMetadata, { blank: false, lastPromptAt: 200 }, '列表元数据 blank=false + 最近人类提示时间');
const emptyProj = summaryProjectionsOf([]);
check(emptyProj.values.title, undefined, '无标题事件不带 title 键');
check(emptyProj.values.sessionListMetadata, { blank: true, lastPromptAt: null }, '空日志：blank=true/lastPromptAt=null');

// —— 批次操作准入（未归档会话可直接删除） ——
const snap = { byId: { live: { id: 'live' } } };
check(canOrganizeSession('delete', 'live', [], snap), true, '未归档会话允许删除');
check(canOrganizeSession('delete', 'live', ['live'], snap), true, '已归档会话允许删除');
check(canOrganizeSession('delete', 'ghost', [], snap), false, '不存在的会话拒绝删除');
check(canOrganizeSession('archive', 'live', [], snap), true, '未归档会话允许归档');
check(canOrganizeSession('archive', 'live', ['live'], snap), false, '已归档会话不再重复归档');
check(canOrganizeSession('restore', 'live', ['live'], snap), true, '已归档会话允许恢复');
check(canOrganizeSession('restore', 'live', [], snap), false, '未归档会话拒绝恢复');

// —— 宿主真实会话清单（SessionStore.list() 是方法，不是客户端的 list.getSnapshot()） ——
const hostCtx = {
  get(name) {
    if (name === 'sessionQuery') return {
      async listSessions() {
        return [
          { header: { id: 'session-a', cwd: 'D:\\a' }, live: true },
          { header: { id: 'session-b', cwd: 'D:\\b' }, live: false },
        ];
      },
    };
    if (name === 'sessions') return { list: () => [{ id: 'session-a' }] }; // 宿主 SessionStore 形态
    return undefined;
  },
};
const hostSnap = await hostSessionSnapshot(hostCtx);
check(hostSnap.ids, ['session-a', 'session-b'], '宿主会话清单取自 sessionQuery.listSessions');
check(canOrganizeSession('delete', 'session-b', [], hostSnap), true, '宿主快照可放行未归档会话删除');

// —— 模型目录服务选择（rc.5 modelController.catalog 优先，旧 sessionController.modelCatalog 兜底） ——
const newCtx = { get: (k) => k === 'modelController' ? { catalog: async () => ({}) } : undefined };
const oldCtx = { get: (k) => k === 'sessionController' ? { modelCatalog: async () => ({}) } : undefined };
const emptyCtx = { get: () => undefined };
check(typeof pickModelCatalogService(newCtx)?.catalog, 'function', '优先 modelController.catalog');
check(typeof pickModelCatalogService(oldCtx)?.modelCatalog, 'function', '回退旧 sessionController.modelCatalog');
check(pickModelCatalogService(emptyCtx), undefined, '两服务皆无返回 undefined');

// —— 工作区路径迁移校验与会话目录键 ——
const fs = await import('node:fs/promises');
const { tmpdir } = await import('node:os');
const tempRoot = (await fs.mkdtemp(`${tmpdir()}/wsc-relocate-`)).replace(/\//g, '\\');
const oldDir = `${tempRoot}\\ViNote`;
const newDir = `${tempRoot}\\ReelEcho`;
await fs.mkdir(oldDir);
await fs.mkdir(newDir);
const registry = { list: () => [{ id: 'w1', path: oldDir }, { id: 'w2', path: newDir }] };
check(await validateWorkspacePath(newDir, registry, 'w1').then(() => 'ok', (e) => e.code), 'path/conflict', '目标路径已被其它工作区占用拒绝');
check(await validateWorkspacePath(`${tempRoot}/missing`, registry, 'w1').then(() => 'ok', (e) => e.code), 'path/not-found', '目标目录不存在拒绝');
check(await validateWorkspacePath('relative/dir', registry, 'w1').then(() => 'ok', (e) => e.code), 'bad-request', '相对路径拒绝');
check(await validateWorkspacePath(`${tempRoot}/ReelEcho`, { list: () => [{ id: 'w1', path: oldDir }] }, 'w1'), newDir, '合法目标目录通过');
check(projectKey('D:\\Programs\\agent-skill\\ViNote'), '--D-Programs-agent-skill-ViNote--', '会话目录键与宿主一致');
const zstdFrame = zstdCompressSync('{"type":"session"}\n', { params: { [zlibConstants.ZSTD_c_checksumFlag]: 1 } });
check(scanZstdFrames(Buffer.concat([zstdFrame, zstdFrame])), { start: 0, end: zstdFrame.length }, '正确定位拼接 zstd 首帧');
check(findWorkspaceByPath(registry, newDir, 'w1')?.id, 'w2', '按路径定位冲突目标工作区');
check(findWorkspaceByPath(registry, newDir, 'w2'), undefined, '排除自身后不误判冲突');
check(await validateWorkspacePath(newDir, registry, 'w1', true), newDir, '合并模式允许目标路径已存在目录');
await fs.rm(tempRoot, { recursive: true, force: true });

if (failed > 0) process.exit(1);
console.log('宿主半离线检查全部通过');
