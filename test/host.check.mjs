/**
 * 宿主半离线检查（最小可运行验证，零依赖）
 * 覆盖：路径规范化、模型校验、设置校验、存储归一化、覆盖判定
 * 运行：node test/host.check.mjs
 */
import { readFileSync } from 'node:fs'; // 读取被测源码

// index.js 是 ESM（export），直接动态导入
const mod = await import('../index.js'); // 加载宿主半模块
const { normalizePathKey, normalizeModel, normalizeRequestedSettings, normalizeStore, mayApplyValue, extractConversation, idleArchiveCandidate, rewriteSessionReferences } = mod; // 取出导出函数（含归档移植纯函数）

let failed = 0; // 失败计数
/**
 * 断言相等，失败时记录并累加计数
 * @param {unknown} actual 实际值
 * @param {unknown} expected 期望值
 * @param {string} label 用例名
 * @returns {void}
 */
function check(actual, expected, label) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected); // 序列化比对
  if (!ok) {
    failed += 1; // 记录失败
    console.error(`✗ ${label}`, { actual, expected }); // 输出差异
  } else {
    console.log(`✓ ${label}`); // 输出通过
  }
}

// —— 用例 1：路径规范化（Windows 大小写不敏感、去尾分隔符）——
check(normalizePathKey('D:\\Programs\\Stock\\'), 'd:\\programs\\stock', '去尾分隔符 + 小写');
check(normalizePathKey(' D:/Programs/Stock'), 'd:\\programs\\stock', '正斜杠与首尾空白归一');
check(normalizePathKey(''), undefined, '空串拒绝');
check(normalizePathKey(undefined), undefined, '非字符串拒绝');

// —— 用例 2：模型形状校验 ——
check(normalizeModel(null), null, 'null = 继承默认');
check(normalizeModel({ provider: 'p', model: 'm' }), { provider: 'p', model: 'm' }, '无力度');
check(normalizeModel({ provider: 'p', model: 'm', reasoningEffort: 'high' }), { provider: 'p', model: 'm', reasoningEffort: 'high' }, '带力度');
check(normalizeModel({ provider: '', model: 'm' }), undefined, 'provider 空拒绝');
check(normalizeModel({ provider: 'p' }), undefined, '缺 model 拒绝');
check(normalizeModel('str'), undefined, '非对象拒绝');

// —— 用例 3：设置文档校验（对照目录）——
const catalog = { // 模拟目录
  presets: [{ id: 'standard' }, { id: 'creator', isDefault: true }],
  permissions: [{ value: 'workspace-write' }, { value: 'full-access' }],
  models: [{ provider: 'deepseek', model: 'chat', efforts: [{ id: 'high' }, { id: 'low' }] }],
};
check(normalizeRequestedSettings(null, catalog), { preset: null, permission: null, model: null }, '空请求 = 全继承');
check(normalizeRequestedSettings({ preset: 'standard' }, catalog), { preset: 'standard', permission: null, model: null }, '只配 preset');
check(normalizeRequestedSettings({ model: { provider: 'deepseek', model: 'chat', reasoningEffort: 'high' } }, catalog), { preset: null, permission: null, model: { provider: 'deepseek', model: 'chat', reasoningEffort: 'high' } }, '模型+力度通过');
let threw = false; // 抛错标记
try { normalizeRequestedSettings({ preset: 'nope' }, catalog) } catch { threw = true } // 未知 preset
check(threw, true, '未知 preset 拒绝');
threw = false; // 重置
try { normalizeRequestedSettings({ model: { provider: 'x', model: 'y' } }, catalog) } catch { threw = true } // 未知模型
check(threw, true, '未知模型拒绝');
threw = false; // 重置
try { normalizeRequestedSettings({ model: { provider: 'deepseek', model: 'chat', reasoningEffort: 'ultra' } }, catalog) } catch { threw = true } // 不支持的力度
check(threw, true, '不支持的推理力度拒绝');

// —— 用例 4：存储归一化（坏记录丢弃、有效保留）——
const loaded = normalizeStore({ // 模拟磁盘内容
  version: 1,
  workspaces: {
    'D:\\Programs\\Stock': { path: 'D:\\Programs\\Stock', preset: 'standard', permission: 'workspace-write', model: { provider: 'deepseek', model: 'chat' }, updatedAt: '2026-12-07T00:00:00Z' },
    bad1: { preset: 123 }, // 坏记录：preset 非字符串
    bad2: { model: { provider: '' } }, // 坏记录：模型不可用
  },
  sessions: { s1: { preset: 'standard', at: Date.now() }, s2: { at: Date.now() - 8 * 24 * 60 * 60 * 1000 } }, // s2 超 7 天
});
check(Object.keys(loaded.workspaces).length, 2, '模型不可用记录丢弃、其余保留（canonical 键）');
check(loaded.workspaces['d:\\programs\\stock'].preset, 'standard', '字段保留');
check(loaded.workspaces['d:\\programs\\agent-skill\\dsh-workspace-change\\bad1'].preset, null, '坏 preset 清洗为继承默认（参考实现策略：清洗而非丢弃）');
check(Object.keys(loaded.sessions), ['s1'], '超期会话缓存丢弃');

// —— 用例 5：覆盖判定（不 stomping 用户显式选择）——
check(mayApplyValue(undefined, 'standard', undefined), true, '无当前值 → 应用');
check(mayApplyValue('standard', 'standard', undefined), true, '当前=全局默认 → 应用');
check(mayApplyValue('creator', 'standard', 'creator'), true, '当前=上次应用值 → 重应用');
check(mayApplyValue('creator', 'standard', undefined), false, '用户显式选择 → 尊重');

// —— 用例 22（归档移植）：对话消息抽取（user/assistant 文本）——
const events = [ // 混合事件流
  { type: 'user/message', seq: 1, data: { message: { content: '你好世界', source: { kind: 'user' } } } }, // 用户消息
  { type: 'assistant/message', seq: 2, data: { message: { content: [{ type: 'text', text: '回复甲' }, { type: 'tool_use' }] } } }, // 助手块状内容
  { type: 'tool/result', seq: 3, data: {} }, // 工具结果（应被排除）
  { type: 'user/message', seq: 4, data: { message: { content: '系统注入', source: { kind: 'system' } } } }, // 系统注入（应被排除）
];
check(extractConversation(events).length, 2, '只抽 user/assistant 对话消息');
check(extractConversation(events)[0], { seq: 1, role: 'user', text: '你好世界' }, '用户消息文本直取');
check(extractConversation(events)[1], { seq: 2, role: 'assistant', text: '回复甲' }, '助手块状文本拼接');
check(extractConversation([]), [], '空日志返回空');
check(extractConversation(undefined), [], '缺省容错返回空');

// —— 用例 23（归档移植）：闲置归档候选判定 ——
const now = Date.parse('2026-12-19T00:00:00Z'); // 固定时间
const fav = new Set(['fav-1']) // 收藏集合
const mkSession = (id, updatedAt, extra = {}) => ({ id, updatedAt, ...extra }) // 会话构造
check(idleArchiveCandidate(mkSession('idle-1', now - 30 * 86_400_000), { days: 7, favorites: fav, now }), true, '闲置 30 天且非收藏 → 候选');
check(idleArchiveCandidate(mkSession('fav-1', now - 100 * 86_400_000), { days: 7, favorites: fav, now }), false, '已收藏 → 保护');
check(idleArchiveCandidate(mkSession('current', now - 100 * 86_400_000), { days: 7, favorites: fav, currentId: 'current', now }), false, '当前会话 → 保护');
check(idleArchiveCandidate(mkSession('open', now - 100 * 86_400_000, { retainedBy: { mainView: 1 } }), { days: 7, favorites: fav, now }), false, '打开中 → 保护');
check(idleArchiveCandidate(mkSession('busy', now - 100 * 86_400_000, { running: true }), { days: 7, favorites: fav, now }), false, '运行中 → 保护');
check(idleArchiveCandidate(mkSession('fresh', now - 3 * 86_400_000), { days: 7, favorites: fav, now }), false, '仅闲置 3 天 → 非候选');
check(idleArchiveCandidate(mkSession('x', now - 100 * 86_400_000), { days: 0, favorites: fav, now }), false, '天数非法 → 非候选');

// —— 用例 24（归档移植）：delivery-accepted 引用重定向 ——
const log = [ // 事件日志
  { type: 'session-log-deepseek/delivery-accepted', data: { sessionId: 'old-1' } }, // 源标记
  { type: 'session-log-deepseek/delivery-accepted', data: { sessionId: 'other' } }, // 他会话标记（不动）
  { type: 'user/message', data: { message: { content: '内容' } } }, // 普通事件（不动）
];
check(rewriteSessionReferences(log, 'old-1', 'new-1')[0], { type: 'session-log-deepseek/delivery-accepted', data: { sessionId: 'new-1' } }, '源标记重定向到新会话');
check(rewriteSessionReferences(log, 'old-1', 'new-1')[1].data.sessionId, 'other', '他会话标记不动');
check(rewriteSessionReferences(log, 'old-1', 'new-1')[2].type, 'user/message', '普通事件不动');

if (failed > 0) process.exit(1); // 有失败非零退出
console.log('宿主半离线检查全部通过'); // 总结
