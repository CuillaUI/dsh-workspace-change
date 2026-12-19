/**
 * DSH 工作区统一设置插件 · 宿主入口（P4 设置中心）
 * 职责：每工作区会话默认设置（agent preset / 权限预设 / 模型+推理力度）
 *   1) JSON 存储：$DSH_HOME/storages/workspace-change/settings.json（按工作区 canonical path 为键）
 *   2) 两个鉴权 POST 路由：/api/workspace-change/catalog 与 /save
 *   3) agent/created 继承：空白普通会话创建时把存储默认值写入会话（会话日志仍是权威，只走公共 setter）
 * 设计借鉴 dsh-workspace-settings（MIT），全部服务经 ctx.get 防御式取用，缺失即跳过
 */
import { randomUUID } from 'node:crypto' // 生成文件夹 id
import { mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises' // 文件读写（临时文件+rename 原子落盘；realpath/stat 供移动会话校验目录）
import { homedir } from 'node:os' // 用户主目录
import { join, resolve } from 'node:path' // 路径拼接与规范化

/** cordis 声明的宿主服务依赖：Web 服务器（路由注册）、工作区注册表与会话持久化/查询（移动会话 relocate） */
export const inject = ['webServer', 'workspaceRegistry', 'sessionPersistence', 'sessionQuery']

const API_PREFIX = '/api/workspace-change' // 路由前缀
const STORE_VERSION = 1 // 存储结构版本
const BODY_LIMIT = 256 * 1024 // 请求体上限（256KB）
const SESSION_CACHE_LIMIT = 800 // 每会话"最近应用"缓存上限
const SESSION_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 缓存有效期：7 天

/**
 * 路径的 canonical 比较键：去尾分隔符；Windows 大小写不敏感
 * @param {string} input 原始路径
 * @returns {string|undefined} 规范化键；输入不可用时 undefined
 */
export function normalizePathKey(input) {
  if (typeof input !== 'string') return undefined // 非字符串直接拒绝
  const trimmed = input.trim() // 去首尾空白
  if (trimmed === '') return undefined // 空串拒绝
  let normalized // 规范化结果
  try {
    normalized = resolve(trimmed) // resolve 处理相对路径与分隔符
  } catch {
    return undefined // resolve 失败（如盘符异常）返回 undefined
  }
  normalized = normalized.replace(/[\\/]+$/, '') // 去尾部分隔符，统一比较口径
  if (process.platform === 'win32') normalized = normalized.toLowerCase() // Windows 大小写不敏感
  return normalized // 返回比较键
}

/** 存储文件的磁盘位置：$DSH_HOME 或 ~/.dsh 之下 */
export function storeFile() {
  const home = process.env.DSH_HOME?.trim() // 读取环境变量 DSH_HOME
  const base = home !== undefined && home !== '' ? resolve(home) : join(homedir(), '.dsh') // 环境变量优先，否则用户目录
  return join(base, 'storages', 'workspace-change', 'settings.json') // 插件专属存储路径
}

/** 空存储结构 */
function emptyStore() {
  return {
    version: STORE_VERSION, // 结构版本
    workspaces: {}, // 每工作区会话默认设置
    sessions: {}, // 最近应用缓存
    favorites: {}, // 收藏会话（sessionId → true，移植自 archive-manager）
    hiddenWorkspaces: {}, // 已归档（隐藏）的工作区（workspaceId → true）
  }
}

/**
 * 校验模型选择形状；不可用时 undefined
 * @param {unknown} value 原始值
 * @returns {{provider: string, model: string, reasoningEffort?: string}|null|undefined} 归一化模型或 null（继承默认）
 */
export function normalizeModel(value) {
  if (value === null || value === undefined) return null // null = 继承全局默认
  if (typeof value !== 'object') return undefined // 非对象拒绝
  const provider = typeof value.provider === 'string' ? value.provider.trim() : '' // 提取 provider
  const model = typeof value.model === 'string' ? value.model.trim() : '' // 提取 model
  if (provider === '' || model === '') return undefined // 缺一不可
  const effort = typeof value.reasoningEffort === 'string' ? value.reasoningEffort.trim() : '' // 提取推理力度
  return effort === '' ? { provider, model } : { provider, model, reasoningEffort: effort } // 力度可选
}

/**
 * 校验请求的设置文档（catalog 用于对照实时目录）
 * @param {unknown} raw 请求体
 * @param {{presets: readonly {id: string}[], permissions: readonly {value: string}[], models: readonly {provider: string, model: string, efforts?: readonly {id: string}[]}}>} catalog 实时目录
 * @returns {{preset: string|null, permission: string|null, model: {provider: string, model: string, reasoningEffort?: string}|null}} 归一化设置
 */
export function normalizeRequestedSettings(raw, catalog) {
  const out = { preset: null, permission: null, model: null } // 默认全部继承全局
  if (raw === null || raw === undefined) return out // 空请求 = 清空该工作区设置
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('settings must be an object or null') // 形状校验
  if (raw.preset !== undefined && raw.preset !== null) { // 指定了 preset
    if (typeof raw.preset !== 'string') throw new Error('settings.preset must be a string or null') // 类型校验
    if (!catalog.presets.some((entry) => entry.id === raw.preset)) throw new Error(`unknown agent preset "${raw.preset}"`) // 目录对照
    out.preset = raw.preset // 通过校验写入
  }
  if (raw.permission !== undefined && raw.permission !== null) { // 指定了 permission
    if (typeof raw.permission !== 'string') throw new Error('settings.permission must be a string or null') // 类型校验
    if (!catalog.permissions.some((entry) => entry.value === raw.permission)) throw new Error(`unknown permission preset "${raw.permission}"`) // 目录对照
    out.permission = raw.permission // 通过校验写入
  }
  if (raw.model !== undefined && raw.model !== null) { // 指定了 model
    const normalized = normalizeModel(raw.model) // 形状校验
    if (normalized === undefined) throw new Error('settings.model must carry provider and model') // 缺字段
    const found = catalog.models.find((entry) => entry.provider === normalized.provider && entry.model === normalized.model) // 目录对照
    if (found === undefined) throw new Error(`unknown model "${normalized.provider}/${normalized.model}"`) // 模型不存在
    if (normalized.reasoningEffort !== undefined) { // 指定了推理力度
      const efforts = new Set((found.efforts ?? []).map((entry) => entry.id)) // 该模型支持的力度集合
      if (!efforts.has(normalized.reasoningEffort)) throw new Error(`model "${normalized.model}" has no reasoning effort "${normalized.reasoningEffort}"`) // 力度不支持
    }
    out.model = normalized // 通过校验写入
  }
  return out // 返回归一化结果
}

/**
 * 加载并归一化存储；损坏时回退空存储（绝不因坏文件崩溃）
 * @param {unknown} raw 文件内容
 * @returns {typeof emptyStore()} 归一化存储
 */
export function normalizeStore(raw) {
  const store = emptyStore() // 空壳
  if (raw === null || typeof raw !== 'object') return store // 顶层形状校验
  const workspaces = raw.workspaces
  if (workspaces !== null && typeof workspaces === 'object' && !Array.isArray(workspaces)) {
    for (const [key, value] of Object.entries(workspaces)) { // 逐条清洗
      if (value === null || typeof value !== 'object') continue // 坏记录丢弃
      const model = normalizeModel(value.model) // 模型清洗；失败整条丢弃
      if (model === undefined) continue
      const keyResolved = normalizePathKey(value.path) ?? normalizePathKey(key) // canonical 键；优先记录内 path
      if (keyResolved === undefined) continue // 键不可用丢弃
      store.workspaces[keyResolved] = {
        path: typeof value.path === 'string' ? value.path : key, // 展示用原始路径
        preset: typeof value.preset === 'string' ? value.preset : null, // preset 清洗
        permission: typeof value.permission === 'string' ? value.permission : null, // permission 清洗
        model, // 模型（已校验）
        updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date(0).toISOString(), // 时间戳兜底
      }
    }
  }
  const favorites = raw.favorites // 收藏集合清洗
  if (favorites !== null && typeof favorites === 'object' && !Array.isArray(favorites)) {
    for (const [id, value] of Object.entries(favorites)) { // 逐条只留布尔收藏
      if (typeof value === 'boolean' && SESSION_ID_PATTERN.test(id)) store.favorites[id] = value
    }
  }
  const hidden = raw.hiddenWorkspaces // 隐藏工作区清洗
  if (hidden !== null && typeof hidden === 'object' && !Array.isArray(hidden)) {
    for (const [id, value] of Object.entries(hidden)) { // 逐条只留布尔标记
      if (typeof value === 'boolean' && id !== '') store.hiddenWorkspaces[id] = value
    }
  }
  const sessions = raw.sessions // 派生缓存表
  if (sessions !== null && typeof sessions === 'object' && !Array.isArray(sessions)) {
    const now = Date.now() // 当前时间
    for (const [sessionId, value] of Object.entries(sessions)) { // 逐条清洗
      if (value === null || typeof value !== 'object') continue // 坏记录丢弃
      const at = typeof value.at === 'number' ? value.at : 0 // 时间戳
      if (now - at > SESSION_CACHE_TTL_MS) continue // 超 7 天丢弃
      store.sessions[sessionId] = { ...value, at } // 保留有效记录
    }
  }
  return store // 返回归一化存储
}

/**
 * 判断当前值是否可以被工作区值覆盖（不 stomping 用户显式选择）
 * @param {unknown} current 会话当前值
 * @param {unknown} globalDefault 全局默认值
 * @param {unknown} lastApplied 本插件上次应用的值
 * @returns {boolean} 可覆盖才 true
 */
export function mayApplyValue(current, globalDefault, lastApplied) {
  if (current === undefined) return true // 无当前值直接应用
  if (globalDefault === undefined) return true // 目录读不到时宁可应用也不留旧值
  if (current === globalDefault) return true // 当前就是全局默认 → 应用工作区值
  if (lastApplied !== undefined && current === lastApplied) return true // 当前是我们的上次值 → 重应用
  return false // 否则视为用户显式选择，尊重
}

/**
 * 插件挂载入口：注册存储、路由与会话继承
 * @param {object} ctx 宿主 cordis 上下文
 * @returns {void}
 */
/** 会话 id 形状校验（DSH 会话 id 为单路径段；兼作文件名安全） */
const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/

/**
 * 把 delivery-accepted 事件里的旧会话 id 重定向到新会话 id
 * 会话格式校验器拒绝"标记命名另一会话"的当前代标记；其余字段保持历史原样
 * @param {readonly unknown[]} events 源事件日志
 * @param {string} sourceSessionId 源会话 id
 * @param {string} targetSessionId 目标会话 id
 * @returns {unknown[]} 重写后的日志
 */
export function rewriteSessionReferences(events, sourceSessionId, targetSessionId) {
  return events.map((event) => { // 逐事件处理
    if (event?.type !== 'session-log-deepseek/delivery-accepted') return event // 只重定向交付标记
    if (event.data?.sessionId !== sourceSessionId) return event // 非本会话的标记不动
    return { ...event, data: { ...event.data, sessionId: targetSessionId } } // 重定向到新会话
  })
}

/**
 * 移动会话到目标工作区（relocate 语义：会话目录在创建时固定，无法直接改归属；
 * 实现 = 把完整事件日志复制到绑定目标目录的新会话，归档原会话）
 * 借鉴 dsh-move-to-workspace（MIT）的 relocate 流程
 * @param {object} ctx cordis 插件上下文
 * @param {{sessionId?: string, workspaceId?: string}} request 移动请求
 * @returns {Promise<{sessionId: string, workspaceId: string, copied: boolean}>} 移动结果（copied=false 表示仅挂载）
 */
export async function moveSessionToWorkspace(ctx, request) {
  const sessionId = typeof request?.sessionId === 'string' ? request.sessionId.trim() : '' // 会话标识
  const workspaceId = typeof request?.workspaceId === 'string' ? request.workspaceId.trim() : '' // 目标工作区
  if (!SESSION_ID_PATTERN.test(sessionId)) throw new Error('sessionId is invalid') // 形状校验
  if (workspaceId === '') throw new Error('workspaceId is required') // 必填校验
  const registry = ctx.get('workspaceRegistry') // 工作区注册表
  const target = registry?.get?.(workspaceId) // 目标工作区实体
  if (target === undefined) throw new Error(`workspace "${workspaceId}" does not exist`) // 目标不存在
  if (registry?.archivedSessionIds?.includes?.(sessionId) === true) throw new Error('this session is archived; restore it before moving') // 归档会话禁移
  let snapshot // 源会话快照
  try {
    snapshot = await ctx.sessionQuery.readSession(sessionId) // 读完整事件日志
  } catch (error) {
    throw new Error(`session "${sessionId}" does not exist`) // 读取失败按不存在处理
  }
  const source = snapshot?.session // 源会话头
  if (source?.origin === 'subagent') throw new Error('a subagent session cannot be moved') // 子代理会话禁移
  if ((snapshot?.events?.length ?? 0) === 0) throw new Error('this session has no history yet; start a new conversation in the target workspace instead') // 空白会话禁移
  if (typeof source?.cwd !== 'string' || source.cwd === '') throw new Error('this session records no starting directory, so it cannot be placed in a workspace') // 无起始目录禁移
  const targetInfo = await stat(target.path).catch(() => undefined) // 目标目录存在性
  if (targetInfo === undefined || !targetInfo.isDirectory()) throw new Error(`the target workspace directory "${target.path}" is not available`) // 目标目录缺失
  const accounted = (registry.list?.() ?? []).find((row) => (row.sessionIds ?? []).includes(sessionId)) // 当前所在工作区
  if (accounted !== undefined && accounted.id === target.id) throw new Error('this session is already in that workspace') // 同工作区拒绝
  const sourcePath = await realpath(source.cwd).catch(() => undefined) // 源目录规范化
  if (sourcePath === target.path) { // 会话目录就是目标目录：直接挂载即可
    try {
      await target.attachSession(sessionId) // 挂载（幂等）
    } catch (error) {
      throw new Error(`the session could not be attached to that workspace: ${error instanceof Error ? error.message : String(error)}`) // 挂载失败透传
    }
    return { sessionId, workspaceId: target.id, copied: false } // 无需复制
  }
  const pinned = registry.pinnedSessionIds?.includes?.(sessionId) === true // 原会话是否置顶
  const activity = await ctx.waterfall?.('workspace/session-activity', { sessionId }, () => Promise.resolve([])).catch(() => []) // 运行中的工作（防御式）
  if (Array.isArray(activity) && activity.length > 0) throw new Error('this session still has running work; retry after it finishes') // 有运行中工作拒绝
  const copySessionId = `session-${randomUUID()}` // 新会话 id
  const header = { // 新会话头：绑定目标目录，其余身份字段继承源会话
    version: source.version, // 格式版本
    id: copySessionId, // 新标识
    createdAt: Date.now(), // 创建时间
    cwd: target.path, // 关键：指向目标工作区目录
    ...(source.parentSession === undefined ? {} : { parentSession: source.parentSession }), // 父会话继承
    isSeeded: source.isSeeded, // 种子标记继承
    ...(source.origin === undefined ? {} : { origin: source.origin }), // 来源继承
    ...(source.delegationDepth === undefined ? {} : { delegationDepth: source.delegationDepth }), // 委派深度继承
    ...(source.agentPreset === undefined ? {} : { agentPreset: source.agentPreset }), // preset 继承
  }
  const events = rewriteSessionReferences(snapshot.events, String(source.id), copySessionId) // 重定向交付标记
  const inheritedEventCount = snapshot.inheritedEventCount ?? 0 // 继承事件数
  let copy // 复制结果（失败时用于诊断）
  try {
    const handle = await ctx.sessionPersistence.create(header, { inheritedEventCount }) // 建新会话日志
    try {
      if (events.length > 0) await handle.append(events) // 写入复制的事件
      await handle.flush() // 落盘
    } finally {
      await handle.close().catch(() => { /* 关闭失败不影响已落盘数据 */ }) // 释放句柄
    }
    const cache = ctx.get('sessionProjectionCache') // 投影缓存（可选）
    let projections
    if (cache !== undefined && typeof cache.coldSnapshot === 'function') { // 重建标题等投影
      try {
        projections = cache.coldSnapshot(header, inheritedEventCount, events) // 冷快照（含会话列表元数据）
      } catch { /* 投影失败不阻断移动 */ }
    }
    copy = { sessionId: copySessionId, header, events, projections } // 复制结果
    await target.attachSession(copySessionId) // 挂到目标工作区
    const current = await ctx.sessionQuery.readSession(sessionId) // 复核源会话未变
    if (current?.events?.length !== snapshot.events.length || current.events.at(-1)?.seq !== snapshot.events.at(-1)?.seq) {
      throw new Error('the original changed during the copy and was not archived') // 源在复制期间变动：放弃并保留原会话
    }
    await registry.archiveSession(sessionId) // 归档原会话（移出工作区）
    if (pinned) { // 置顶状态迁移
      try {
        await registry.pinSession(copySessionId) // 新会话继承置顶
      } catch { /* 置顶迁移失败仅告警级 */ }
    }
    announceMovedSession(ctx, copy) // 向客户端广播新会话（侧栏立即可见）
    return { sessionId: copySessionId, workspaceId: target.id, copied: true } // 移动完成
  } catch (error) {
    if (copy !== undefined) announceMovedSession(ctx, copy) // 复制已落盘：至少让新会话可见
    throw new Error(`the session could not be moved: ${error instanceof Error ? error.message : String(error)}`) // 失败透传
  }
}

/**
 * 向连接的客户端广播新会话（绕过持久化创建的会话不会触发 controller 的 session/created）
 * @param {object} ctx cordis 插件上下文
 * @param {{sessionId: string, header: object, events: unknown[], projections?: {values: Record<string, unknown>}}} copy 复制结果
 * @returns {void}
 */
function announceMovedSession(ctx, copy) {
  try {
    const last = copy.events.at(-1) // 最后事件
    const lastPromptAt = copy.projections?.values?.sessionListMetadata?.lastPromptAt ?? 0 // 最后发言时间
    ctx.emit('api-session/added', { // 广播新会话（形状对齐宿主契约）
      sessionId: copy.sessionId,
      updatedAt: Math.max(copy.header.createdAt, Number(lastPromptAt) || 0, last?.time ?? 0),
      agentAvailable: false, // 未启动 agent（打开时才拉起）
      formatStatus: 'current',
      running: false,
      blank: false,
      cwd: copy.header.cwd,
      ...(copy.header.parentSession === undefined ? {} : { parentSessionId: copy.header.parentSession }),
      ...(copy.header.origin === undefined ? {} : { origin: copy.header.origin }),
      ...(copy.projections === undefined ? {} : { projections: { kind: 'cached', asOfSeq: copy.projections.asOfSeq, values: copy.projections.values } }),
    })
  } catch { /* 广播失败不影响移动结果 */ }
}

/* ---------------- 归档管理（移植自 dsh-archive-manager，Apache-2.0） ---------------- */

/**
 * 从事件日志抽取对话消息（user/assistant 的文本内容）
 * @param {readonly unknown[]} events 会话事件日志
 * @returns {{seq: number, role: 'user'|'assistant', text: string}[]} 对话消息序列
 */
export function extractConversation(events) {
  const messages = [] // 结果
  for (const raw of events ?? []) { // 逐事件
    const event = raw
    if (event?.type !== 'user/message' && event?.type !== 'assistant/message') continue // 只要对话消息
    const data = event.data ?? {} // 事件数据
    const message = data.message ?? data // 消息体
    const role = event.type === 'user/message' ? 'user' : 'assistant' // 角色
    const source = message?.source ?? {} // 来源标记（user 角色过滤系统注入）
    if (role === 'user' && source?.kind !== undefined && source.kind !== 'user') continue // 非用户输入跳过
    const content = message?.content // 内容块
    const text = typeof content === 'string' ? content // 字符串直取
      : Array.isArray(content) ? content.filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('\n') // 块数组拼接
      : '' // 其它形状为空
    if (text.trim()) messages.push({ seq: Number(event.seq) || messages.length, role, text }) // 有文本才收
  }
  return messages // 返回
}

/**
 * 大小写不敏感的整字子串定位（返回原文区间）
 * @param {string} text 原文
 * @param {string} needleLower 已小写的关键词
 * @returns {{start: number, end: number}|null} 命中区间
 */
function findLoweredTextRange(text, needleLower) {
  if (!needleLower) return null // 空词不命中
  const position = text.toLowerCase().indexOf(needleLower) // 折叠后定位
  if (position < 0) return null // 未命中
  let original = 0 // 原文游标
  let folded = 0 // 折叠游标
  let start // 命中起点
  for (const { index } of text.matchAll(/[\s\S]/g)) { // 逐字符对齐折叠位置
    if (folded === position) { start = index; break } // 对齐到命中点
    folded += 1 // 折叠前进（ASCII 场景近似，中文等长字符足够）
    original = index + 1
  }
  return start !== undefined ? { start, end: start + needleLower.length } : null // 区间
}

/**
 * 在消息里找关键词片段（命中前后各取上下文）
 * @param {{seq: number, role: string, text: string}} message 消息
 * @param {string} needleLower 小写关键词
 * @returns {{seq: number, snippet: string}|null} 命中片段
 */
function findContentMatch(message, needleLower) {
  const match = findLoweredTextRange(message.text, needleLower) // 定位
  if (match === null) return null // 未命中
  const start = Math.max(0, match.start - 70) // 前留 70 字符上下文
  const snippet = (start > 0 ? '…' : '') + message.text.slice(start, start + 300) // 300 字片段
  return { seq: message.seq, snippet: snippet + (message.text.length > start + 300 ? '…' : '') } // 带省略号
}

/**
 * 预览会话（命中处前后 8 条消息，关键词高亮窗口）
 * @param {{seq: number, role: string, text: string}[]} messages 对话消息
 * @param {string} query 关键词（空 = 末尾 8 条）
 * @returns {{hasEarlier: boolean, hasLater: boolean, messages: {seq: number, role: string, text: string, truncated: boolean}[]}} 预览
 */
function previewConversation(messages, query) {
  const needle = query.trim() // 关键词
  const hit = needle ? messages.findIndex((row) => findLoweredTextRange(row.text, needle.toLowerCase()) !== null) : -1 // 命中位
  const start = hit >= 0 ? Math.max(0, hit - 2) : Math.max(0, messages.length - 8) // 起点：命中前 2 条或末尾 8 条
  return { // 预览结果
    hasEarlier: start > 0, // 更早存在
    hasLater: start + 8 < messages.length, // 更晚存在
    messages: messages.slice(start, start + 8).map((row) => { // 8 条窗口
      const match = findLoweredTextRange(row.text, needle.toLowerCase()) // 高亮定位（截断时前移窗口）
      const offset = match !== null && match.start >= 2000 ? Math.max(0, match.start - 300) : 0 // 命中太靠后则前移
      return { seq: row.seq, role: row.role, text: row.text.slice(offset, offset + 2000), truncated: row.text.length > offset + 2000 } // 截断到 2000 字
    }),
  }
}

/**
 * 闲置归档候选判定（保护收藏/当前/打开中/运行中/等待交互的会话）
 * @param {{id: string, updatedAt?: number|string, running?: boolean, pendingInteraction?: unknown, retainedBy?: {mainView?: number}}} session 会话摘要
 * @param {{days: number, favorites: Set<string>, currentId?: string, pending?: Set<string>, now?: number}} options 判定参数
 * @returns {boolean} 是否候选
 */
export function idleArchiveCandidate(session, options) {
  const days = Number(options?.days) // 天数
  if (!Number.isInteger(days) || days < 1 || days > 36500) return false // 天数非法
  if (options.favorites.has(session?.id) || session?.id === options.currentId) return false // 收藏/当前会话保护
  if ((session?.retainedBy?.mainView ?? 0) > 0) return false // 打开中的会话保护
  if (session?.running || (session?.runningSubagentCount ?? 0) > 0 || session?.pendingInteraction != null || options.pending?.has(session?.id)) return false // 运行中/等待交互保护
  const updated = typeof session?.updatedAt === 'number' ? session.updatedAt : Date.parse(session?.updatedAt ?? '') // 活动时间
  return Number.isFinite(updated) && updated <= (options.now ?? Date.now()) - days * 86_400_000 // 超过闲置天数
}

/**
 * 批量执行（单项失败跳过继续，返回明细）
 * @param {readonly string[]} ids 目标 id
 * @param {(id: string) => Promise<boolean>} operate 单条操作（返回是否生效）
 * @param {{onProgress?: (p: {total: number, done: number}) => void, refresh?: () => Promise<void>}} options 进度与收尾
 * @returns {Promise<{requested: string[], succeeded: string[], skipped: string[], failures: {sessionId: string, message: string}[]}>} 批次结果
 */
async function runSessionBatch(ids, operate, options) {
  const requested = [...new Set((ids ?? []).filter((id) => typeof id === 'string' && SESSION_ID_PATTERN.test(id)))] // 去重+校验
  const result = { requested, succeeded: [], skipped: [], failures: [] } // 结果
  const report = () => options?.onProgress?.({ total: requested.length, done: result.succeeded.length + result.skipped.length + result.failures.length }) // 进度
  report() // 初始进度
  for (const id of requested) { // 逐条执行
    try {
      (await operate(id) ? result.succeeded : result.skipped).push(id) // 生效或跳过
    } catch (error) {
      result.failures.push({ sessionId: id, message: error instanceof Error ? error.message : String(error) }) // 失败明细
    }
    report() // 进度
  }
  try {
    await options?.refresh?.() // 收尾刷新
  } catch { /* 刷新失败不影响结果 */ }
  return result // 返回
}

/**
 * 归档管理统一入口（移植 archive-organizer 的批次语义）
 * @param {object} ctx cordis 插件上下文
 * @param {{kind: 'archive'|'restore'|'delete', sessionIds: string[], idleDays?: number}} request 批次请求
 * @returns {Promise<{requested: string[], succeeded: string[], skipped: string[], failures: {sessionId: string, message: string}[]}>} 批次结果
 */
async function organizeSessions(ctx, request) {
  const kind = request?.kind // 操作类型
  if (!['archive', 'restore', 'delete'].includes(kind)) throw new Error('unknown batch operation') // 类型校验
  const registry = ctx.get('workspaceRegistry') // 注册表
  const sessions = ctx.get('sessions') // 会话服务
  const snapshot = sessions?.list?.getSnapshot?.() ?? { byId: {}, ids: [] } // 会话快照
  const archived = registry?.archivedSessionIds ?? [] // 归档集合
  return await runSessionBatch(request.sessionIds, async (id) => { // 逐条执行
    if (kind === 'archive') { // 归档
      if (archived.includes(id)) return false // 已归档跳过
      if (snapshot.byId[id] === undefined) return false // 会话不存在跳过
      await registry.archiveSession(id) // 归档（运行中会话宿主会拒绝）
      return true // 生效
    }
    if (!archived.includes(id)) return false // 恢复/删除只对归档会话
    if (kind === 'delete') { // 永久删除
      await deleteSession(ctx, id) // 删除实现
      return true
    }
    await registry.unarchiveSession(id) // 恢复
    return true
  }, { refresh: () => (registry ? Promise.resolve() : Promise.resolve()) }) // 收尾（快照由客户端刷新）
}

/**
 * 永久删除会话（移植 archive-manager 的 deleteSessionCore 语义，防御式降级）
 * 步骤：flush 活动会话 → 摘除列表登记 → 删投影缓存 → 级联删子代理 → 清工件目录 → 通知客户端
 * @param {object} ctx cordis 插件上下文
 * @param {string} sessionId 会话 id
 * @returns {Promise<void>} 删除完成
 */
export async function deleteSession(ctx, sessionId) {
  if (!SESSION_ID_PATTERN.test(sessionId)) throw new Error('sessionId is invalid') // 形状校验
  const sessions = ctx.get('sessions') // 会话服务
  const live = sessions?.get?.(sessionId) // 活动会话
  if (live !== undefined) { // 有活动 agent：先落盘再摘除
    try {
      if (live.header !== undefined && typeof sessions?.flush === 'function') await sessions.flush(live) // 落盘最新状态
    } catch (error) { ctx.logger?.warn?.(`delete: flush failed: ${String(error)}`) } // 落盘失败仅告警
    try {
      const entry = typeof sessions?.liveEntryFor === 'function' ? sessions.liveEntryFor(live) : undefined // 列表登记
      if (entry !== undefined && typeof sessions?.detachEntered === 'function') sessions.detachEntered(entry) // 摘除登记
    } catch (error) { ctx.logger?.warn?.(`delete: detach failed: ${String(error)}`) } // 摘除失败仅告警
  }
  const cache = ctx.get('sessionProjectionCache') // 投影缓存
  try {
    if (cache?.requireTable?.delete) await cache.requireTable().delete(sessionId) // 删投影行
  } catch (error) { ctx.logger?.warn?.(`delete: projection cache failed: ${String(error)}`) } // 缓存删除失败仅告警
  // 级联删除子代理（parentSession 指向本会话的子代理）
  try {
    const children = (sessions?.list?.getSnapshot?.().ids ?? []) // 全部会话 id
      .filter((id) => { // 找子代理
        const header = sessions.list.getSnapshot().byId?.[id]?.header ?? null
        return header?.parentSession === sessionId && header?.origin === 'subagent'
      })
    for (const childId of children) { // 逐个级联
      try {
        const childLive = sessions?.get?.(childId) // 子代理活动会话
        if (childLive !== undefined) { // 有活动：先落盘摘除
          try { if (typeof sessions?.flush === 'function') await sessions.flush(childLive) } catch { /* 忽略 */ }
          try {
            const entry = typeof sessions?.liveEntryFor === 'function' ? sessions.liveEntryFor(childLive) : undefined
            if (entry !== undefined && typeof sessions?.detachEntered === 'function') sessions.detachEntered(entry)
          } catch { /* 忽略 */ }
        }
        if (cache?.requireTable?.delete) await cache.requireTable().delete(childId) // 删子代理投影行
      } catch (error) { ctx.logger?.warn?.(`delete: cascade child ${childId} failed: ${String(error)}`) } // 级联失败继续
    }
  } catch (error) { ctx.logger?.warn?.(`delete: cascade scan failed: ${String(error)}`) } // 扫描失败不阻断
  // 清工件目录（官方 JSONL 布局：会话目录整体删除）
  try {
    const persistence = ctx.get('sessionPersistence') // 持久化服务
    if (persistence?.locate?.(sessionId) !== undefined) { // 能定位即有工件
      const location = typeof persistence.locate === 'function' ? persistence.locate(sessionId) : undefined
      if (location?.path !== undefined && typeof location?.remove === 'function') await location.remove() // 官方 remove 契约
    }
  } catch (error) { ctx.logger?.warn?.(`delete: artifacts removal failed: ${String(error)}`) } // 工件清理失败仅告警
  // 清存储侧登记（收藏标记）
  try {
    const data = await store() // 存储
    delete data.favorites[sessionId] // 清收藏
    await persist() // 落盘
  } catch { /* 存储清理失败不影响已完成的删除 */ }
  // 通知客户端移除
  try {
    ctx.emit('api-session/removed', sessionId) // 广播移除
  } catch { /* 广播失败不影响结果 */ }
}

/**
 * 孤儿子代理检测：母会话已不存在的 subagent 会话
 * @param {object} ctx cordis 插件上下文
 * @returns {Promise<{sessionId: string, parentSessionId: string, title: string}[]}>} 孤儿列表
 */
async function discoverOrphanSubagents(ctx) {
  const sessions = ctx.get('sessions') // 会话服务
  const snapshot = sessions?.list?.getSnapshot?.() ?? { byId: {}, ids: [] } // 快照
  const known = new Set(snapshot.ids ?? []) // 存活会话集合
  const orphans = [] // 孤儿列表
  for (const id of snapshot.ids ?? []) { // 逐会话
    const session = snapshot.byId?.[id] // 摘要
    const header = session?.header // 头
    if (header?.origin !== 'subagent') continue // 只要子代理
    if (header?.parentSession === undefined) continue // 无母标记跳过
    if (known.has(header.parentSession)) continue // 母会话还在：正常
    orphans.push({ sessionId: id, parentSessionId: header.parentSession, title: session?.title?.trim() || '(未命名子代理)' }) // 记录孤儿
  }
  return orphans // 返回
}

/** 模块级日志（存储函数在 apply 之外被调用，需要独立日志器） */
const logger = { // 轻量日志器：warn 走 stderr
  warn: (...args) => console.warn('[dsh-workspace-change]', ...args), // 告警
}

let database = null // 内存中的存储（null = 未加载）
let storePromise = null // 存储读取 Promise（惰性单读）
let saveChain = Promise.resolve() // 落盘串行链

/** 惰性读取存储；失败回退空存储并告警 */
function store() {
  storePromise ??= readStore().then((loaded) => {
    database = loaded // 缓存到内存
    return loaded
  }).catch((error) => {
    logger.warn(`failed to read store, starting empty: ${String(error)}`) // 告警
    database = emptyStore() // 空存储继续运行
    return database
  })
  return storePromise
}

/** 从磁盘读取并归一化存储 */
async function readStore() {
  let text // 文件文本
  try {
    text = await readFile(storeFile(), 'utf8') // 读取
  } catch (error) {
    if (error?.code === 'ENOENT') return emptyStore() // 文件不存在 = 首次使用
    throw error // 其他 IO 错误上抛
  }
  try {
    return normalizeStore(JSON.parse(text)) // 解析并归一化
  } catch (error) {
    logger.warn(`store is not valid JSON, starting empty: ${String(error)}`) // 坏 JSON 告警
    return emptyStore() // 回退空存储
  }
}

/** 串行化原子落盘（临时文件 + rename） */
function persist() {
  saveChain = saveChain.then(async () => {
    const data = await store() // 取当前存储
    const file = storeFile() // 目标路径
    await mkdir(resolve(file, '..'), { recursive: true }) // 确保目录存在
    const temporary = `${file}.${process.pid}.${Date.now()}.tmp` // 临时文件名（pid+时间防冲突）
    await writeFile(temporary, JSON.stringify(data, null, 2), 'utf8') // 写入临时文件
    await rename(temporary, file) // 原子替换
  }).catch((error) => {
    logger.warn(`failed to persist store: ${String(error)}`) // 落盘失败仅告警
  })
  return saveChain // 返回链尾供调用方等待
}

/**
 * 全文检索会话（标题 + 消息正文，大小写不敏感整字子串）
 * 检索范围：用户与助手消息文本（不含工具输出/附件/推理/系统消息）
 * @param {object} ctx cordis 插件上下文
 * @param {{query: string, sessionIds?: string[], onlyArchived?: boolean}} request 检索请求
 * @returns {Promise<{items: {sessionId: string, seq: number, snippet: string}[], failures: {sessionId: string, message: string}[]}>} 命中列表
 */
async function searchSessions(ctx, request) {
  const query = typeof request?.query === 'string' ? request.query.trim().toLowerCase() : '' // 小写关键词
  if (query === '') throw new Error('query is required') // 必填校验
  const ids = Array.isArray(request?.sessionIds) ? request.sessionIds : [] // 目标会话（空 = 全部未归档）
  const registry = ctx.get('workspaceRegistry') // 注册表
  const archived = new Set(registry?.archivedSessionIds ?? []) // 归档集合
  const snapshot = ctx.get('sessions')?.list?.getSnapshot?.() ?? { byId: {}, ids: [] } // 会话快照
  const queryIds = ids.length > 0 ? ids : (snapshot.ids ?? []) // 目标范围
  const items = [] // 命中
  const failures = [] // 失败明细
  for (const sessionId of queryIds.slice(0, 20)) { // 单次最多 20 个会话
    const session = snapshot.byId?.[sessionId] // 摘要
    if (session === undefined) { failures.push({ sessionId, message: 'session not found' }); continue } // 不存在
    if (request?.onlyArchived === true ? !archived.has(sessionId) : archived.has(sessionId)) continue // 归档维度过滤
    if ((session.title ?? '').toLowerCase().includes(query)) { // 标题命中
      items.push({ sessionId, seq: 0, snippet: (session.title ?? '').trim() }) // 标题即片段
      continue // 标题命中不再扫正文
    }
    try { // 正文扫描
      const read = await ctx.sessionQuery.readSession(sessionId) // 读事件日志
      const messages = extractConversation(read?.events) // 抽对话
      let hit = null // 首个命中
      for (const message of messages) { // 逐条找命中
        const match = findContentMatch(message, query) // 定位片段
        if (match !== null) { hit = match; break } // 命中即停
      }
      if (hit !== null) items.push({ sessionId, seq: hit.seq, snippet: hit.snippet }) // 记录命中
    } catch (error) {
      failures.push({ sessionId, message: error instanceof Error ? error.message : String(error) }) // 读取失败明细
    }
  }
  return { items: items.slice(0, 20), failures } // 结果封顶 20 条
}

/**
 * 快速预览会话（命中处前后 8 条，无需恢复）
 * @param {object} ctx cordis 插件上下文
 * @param {{sessionId: string, query?: string}} request 预览请求
 * @returns {Promise<{sessionId: string, hasEarlier: boolean, hasLater: boolean, messages: {seq: number, role: string, text: string, truncated: boolean}[]}>} 预览
 */
async function previewSession(ctx, request) {
  const sessionId = typeof request?.sessionId === 'string' ? request.sessionId.trim() : '' // 会话 id
  if (!SESSION_ID_PATTERN.test(sessionId)) throw new Error('sessionId is invalid') // 形状校验
  const query = typeof request?.query === 'string' ? request.query : '' // 关键词
  const read = await ctx.sessionQuery.readSession(sessionId) // 读事件日志
  const messages = extractConversation(read?.events) // 抽对话
  return { sessionId, ...previewConversation(messages, query) } // 预览结果
}

/**
 * 重建缺失的列表缓存（冷快照重建会话标题等列表信息）
 * @param {object} ctx cordis 插件上下文
 * @param {{sessionIds?: string[]}} request 重建请求（空 = 全部未归档）
 * @returns {Promise<{rebuilt: string[], failures: {sessionId: string, message: string}[]}>} 重建结果
 */
async function rebuildSessionCache(ctx, request) {
  const registry = ctx.get('workspaceRegistry') // 注册表
  const snapshot = ctx.get('sessions')?.list?.getSnapshot?.() ?? { byId: {}, ids: [] } // 会话快照
  const ids = Array.isArray(request?.sessionIds) && request.sessionIds.length > 0 ? request.sessionIds : (snapshot.ids ?? []) // 目标范围
  const rebuilt = [] // 成功列表
  const failures = [] // 失败明细
  const cache = ctx.get('sessionProjectionCache') // 投影缓存
  for (const sessionId of ids) { // 逐个重建
    if (!SESSION_ID_PATTERN.test(sessionId)) { failures.push({ sessionId, message: 'invalid sessionId' }); continue } // 形状校验
    try {
      const persistence = ctx.get('sessionPersistence') // 持久化
      if (persistence?.open === undefined || cache?.coldSnapshot === undefined) { failures.push({ sessionId, message: 'cache backend unavailable' }); continue } // 后端缺失
      const handle = await persistence.open(sessionId, 'read') // 只读打开
      try {
        const events = typeof handle.read === 'function' ? (await handle.read(0)).events ?? [] : [] // 读事件
        const header = handle.header ?? snapshot.byId?.[sessionId]?.header // 头
        const inherited = handle.inheritedEventCount ?? 0 // 继承数
        await cache.coldSnapshot(header, inherited, events) // 冷快照重建
        rebuilt.push(sessionId) // 记录成功
      } finally {
        await handle.close().catch(() => { /* 关闭失败忽略 */ }) // 释放句柄
      }
    } catch (error) {
      failures.push({ sessionId, message: error instanceof Error ? error.message : String(error) }) // 失败明细
    }
  }
  return { rebuilt, failures } // 返回
}

export function apply(ctx) {
  let presetCache // preset 目录缓存
  let presetCacheAt = 0 // 目录缓存时间戳
  const modelIndex = new Map() // "provider\0model" → 支持的推理力度集合
  /** sessionId → 模型覆盖清理函数 */
  const modelOverrides = new Map()

  /** 按会话 cwd 查找存储条目 */
  function entryForCwd(cwd) {
    const key = normalizePathKey(cwd) // canonical 键
    if (key === undefined) return undefined // 路径不可用
    return database.workspaces[key] // 查表
  }

  /** 记录某会话最近应用的值（派生缓存，可安全丢失） */
  function rememberApplied(sessionId, value) {
    database.sessions ??= {} // 会话表惰性建
    database.sessions[sessionId] = { ...value, at: Date.now() } // 覆盖写入
    if (Object.keys(database.sessions).length > SESSION_CACHE_LIMIT) { // 超限裁剪
      const entries = Object.entries(database.sessions).sort((a, b) => b[1].at - a[1].at) // 按时间倒序
      for (const [id] of entries.slice(SESSION_CACHE_LIMIT)) delete database.sessions[id] // 删最旧
    }
    void persist() // 异步落盘（不阻塞主流程）
  }

  /* ---------------- 目录（供校验与编辑器） ---------------- */

  /** preset 目录（30 秒缓存） */
  async function presetCatalog(force = false) {
    if (presetCache !== undefined && !force && Date.now() - presetCacheAt < 30_000) return presetCache // 缓存命中
    const service = ctx.get('agentPresets') // 防御式取服务
    if (service === undefined) {
      presetCache = { presets: [], defaultPreset: undefined } // 服务缺失时空目录
      presetCacheAt = Date.now()
      return presetCache
    }
    try {
      let roster // 目录数据
      try {
        roster = await service.remoteExportList() // 优先远程导出
      } catch {
        roster = { presets: await service.list() } // 回退本地 list
      }
      const presets = (roster?.presets ?? []).map((row) => ({ // 投影为编辑器形状
        id: row.id,
        name: row.name ?? row.id,
        ...row.isDefault === true ? { isDefault: true } : {},
      }))
      presetCache = { presets, defaultPreset: presets.find((row) => row.isDefault)?.id } // 记默认 preset
      presetCacheAt = Date.now()
      return presetCache
    } catch (error) {
      logger.warn(`workspace-change: preset catalog unavailable: ${String(error)}`) // 告警
      presetCache = { presets: [], defaultPreset: undefined }
      presetCacheAt = Date.now()
      return presetCache
    }
  }

  /** 权限目录 */
  function permissionCatalog() {
    const service = ctx.get('permissionPresets') // 防御式取服务
    if (service === undefined) return { permissions: [], defaultPermission: undefined } // 缺失空目录
    try {
      const catalog = service.catalog() // 读目录
      return {
        permissions: (catalog.options ?? []).map((option) => ({ // 投影
          value: option.value,
          name: option.name ?? option.value,
        })),
        defaultPermission: catalog.defaultPreset, // 全局默认权限
      }
    } catch (error) {
      logger.warn(`workspace-change: permission catalog unavailable: ${String(error)}`) // 告警
      return { permissions: [], defaultPermission: undefined }
    }
  }

  /** 模型目录（含推理力度） */
  async function modelCatalog() {
    const service = ctx.get('sessionController') // 防御式取服务
    if (service === undefined || typeof service.modelCatalog !== 'function') {
      return { models: [], defaultModel: undefined } // 缺失空目录
    }
    try {
      const catalog = await service.modelCatalog() // 读目录
      const models = [] // 展平为编辑器形状
      for (const group of catalog?.groups ?? []) {
        for (const model of group.models ?? []) {
          models.push({
            provider: group.id, // provider = 组 id
            providerName: group.name ?? group.id, // 组显示名
            model: model.id, // 模型 id
            name: model.name ?? model.id, // 模型显示名
            efforts: (model.reasoning?.efforts ?? []).map((effort) => ({ // 支持的推理力度
              id: effort.id,
              name: effort.name ?? effort.id,
            })),
            ...model.reasoning?.defaultEffort === undefined ? {} : { defaultEffort: model.reasoning.defaultEffort }, // 默认力度
          })
        }
      }
      const selected = ctx.get('agentDefaultModel')?.currentSelection?.() // 全局当前选择
      const defaultModel = selected !== undefined && selected !== null
        ? { provider: selected.provider, model: selected.model, ...selected.reasoningEffort === undefined ? {} : { reasoningEffort: selected.reasoningEffort } }
        : undefined // 无选择时 undefined
      return { models, defaultModel }
    } catch (error) {
      logger.warn(`workspace-change: model catalog unavailable: ${String(error)}`) // 告警
      return { models: [], defaultModel: undefined }
    }
  }

  /** 刷新模型索引（用于力度校验） */
  async function refreshModelIndex() {
    const { models } = await modelCatalog() // 取目录
    const index = new Map() // 重建索引
    for (const model of models) {
      index.set(`${model.provider}\u0000${model.model}`, new Set((model.efforts ?? []).map((effort) => effort.id))) // provider+model → 力度集合
    }
    modelIndex.clear() // 清旧索引
    for (const [key, value] of index) modelIndex.set(key, value) // 填新索引
    return models
  }

  /** 组装完整目录响应（工作区列表 + 三类目录 + 存储路径） */
  async function buildCatalog() {
    const [presets, permissions, modelInfo] = await Promise.all([ // 并行取三类目录
      presetCatalog(true),
      Promise.resolve(permissionCatalog()),
      modelCatalog(),
    ])
    const data = await store() // 当前存储
    const workspaces = [] // 工作区列表
    try {
      const registry = ctx.get('workspaceRegistry') // 防御式取注册表
      for (const workspace of registry?.list?.() ?? []) { // 遍历工作区
        const key = normalizePathKey(workspace.path) // canonical 键
        const entry = key === undefined ? undefined : data.workspaces[key] // 查存储
        workspaces.push({
          workspaceId: String(workspace.id), // 前端标识
          title: workspace.title ?? workspace.path, // 显示名
          path: workspace.path, // 原始路径
          hidden: data.hiddenWorkspaces[String(workspace.id)] === true, // 是否已归档（隐藏）
          sessionIds: [...(workspace.sessionIds ?? [])], // 挂载会话 id（"移动到工作区"对话框标出当前所在工作区用）
          settings: entry === undefined ? { preset: null, permission: null, model: null } : { // 设置摘要（mask 掉目录中已不存在的值）
            preset: entry.preset !== null && presets.presets.some((row) => row.id === entry.preset) ? entry.preset : null,
            permission: entry.permission !== null && permissions.permissions.some((row) => row.value === entry.permission) ? entry.permission : null,
            model: entry.model, // 模型原样（客户端再对照）
          },
          configured: entry !== undefined, // 是否已配置
        })
      }
    } catch (error) {
      logger.warn(`workspace-change: workspace catalog unavailable: ${String(error)}`) // 告警
    }
    return { // 目录响应
      workspaces,
      hiddenWorkspaceIds: Object.keys(data.hiddenWorkspaces), // 已隐藏（归档）的工作区
      favoriteSessionIds: Object.keys(data.favorites), // 收藏会话集合
      archivedSessionIds: [...(ctx.get('workspaceRegistry')?.archivedSessionIds ?? [])], // 归档会话集合（页签过滤用）
      presets: presets.presets,
      defaultPreset: presets.defaultPreset,
      permissions: permissions.permissions,
      defaultPermission: permissions.defaultPermission,
      models: modelInfo.models,
      defaultModel: modelInfo.defaultModel,
      storePath: storeFile(), // 存储路径（展示用）
    }
  }

  /* ---------------- 会话继承 ---------------- */

  /** 判断会话是否空白（从未开始过一轮对话） */
  function isBlank(session) {
    try {
      return !session.ownEvents().some((event) => event.type === 'turn/start') // 有 turn/start 即非空白
    } catch {
      return false // 读取失败按非空白处理（不冒险覆盖）
    }
  }

  /** 读取会话当前 preset（投影优先，失败回 undefined） */
  function agentPresetOf(session) {
    try {
      return ctx.get('sessionProjections')?.stateOf?.(session, 'agentPreset') // 投影读取
    } catch {
      return undefined // 失败回 undefined
    }
  }

  /** 读取会话待定的模型选择 */
  function pendingModelOf(session) {
    try {
      const projection = ctx.get('sessionProjections')?.stateOf?.(session, 'modelSelection') // 投影读取
      return projection?.pending ?? undefined // 待定选择
    } catch {
      return undefined // 失败回 undefined
    }
  }

  /** 比较两个模型选择是否相同 */
  function sameModelSelection(left, right) {
    if (left === undefined || left === null || right === undefined || right === null) return false // 任一缺失即不同
    return left.provider === right.provider && left.model === right.model // provider+model 相同
      && (left.reasoningEffort ?? undefined) === (right.reasoningEffort ?? undefined) // 力度相同
  }

  /** 把选择对象投影为存储形状 */
  function modelSelectionOf(selection) {
    return {
      provider: selection.provider,
      model: selection.model,
      ...selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }, // 力度可选
    }
  }

  /** 校验模型在实时目录中是否存在（索引空时先刷新） */
  async function modelIsKnown(selection) {
    const key = `${selection.provider}\u0000${selection.model}` // 索引键
    if (modelIndex.size === 0) {
      await refreshModelIndex() // 索引空先刷新
      if (modelIndex.size === 0) return true // 目录也空则放行（不因目录缺失误伤）
    }
    if (modelIndex.has(key)) return true // 索引命中
    await refreshModelIndex() // 未命中再刷新一次（目录可能刚更新）
    return modelIndex.size === 0 || modelIndex.has(key) // 二次判定
  }

  /**
   * 把工作区模型记为空白会话的已选模型（标准 model/selection 事件）
   * 让 composer 立即显示工作区模型；用户之后显式选择仍然优先
   */
  function syncSessionModelSelection(session, entry, last, modelKnown = true) {
    const pending = pendingModelOf(session) // 当前待定选择
    const desired = entry.model ?? null // 工作区模型
    if (desired !== null) { // 有工作区模型
      if (!modelKnown) return { pending, applied: false } // 目录未知不动
      const shouldApply = pending === undefined // 无待定选择直接写
        || (last?.model !== undefined && sameModelSelection(pending, last.model) && !sameModelSelection(pending, desired)) // 待定值等于我们的上次值且不等于目标 → 覆盖
      if (!shouldApply) return { pending, applied: false } // 用户的显式选择保留
      session.append('model/selection', modelSelectionOf(desired)) // 写入标准事件
      return { pending: modelSelectionOf(desired), applied: true } // 返回新选择
    }
    return { pending, applied: false } // 无工作区模型不动作
  }

  /** 为 Agent 安装一次性模型请求覆盖（首次请求生效后自动失效） */
  function installModelOverride(agent) {
    if (modelOverrides.has(agent.id)) return // 已安装
    const session = agent.session // 会话
    const decide = () => { // 每次决策重读存储（动态）
      try {
        if (session.requestHeader() !== undefined) return undefined // 已发过请求则不再覆盖
        const entry = entryForCwd(session.header.cwd) // 按 cwd 查存储
        const selected = entry?.model // 工作区模型
        if (selected === undefined || selected === null) return undefined // 无设置不覆盖
        const pending = pendingModelOf(session) // 待定选择
        if (pending !== undefined && !sameModelSelection(pending, selected)) return undefined // 用户已显式选别的则尊重
        if (modelIndex.size > 0) { // 索引非空时校验力度
          const efforts = modelIndex.get(`${selected.provider}\u0000${selected.model}`)
          if (efforts !== undefined && selected.reasoningEffort !== undefined && !efforts.has(selected.reasoningEffort)) {
            return { provider: selected.provider, model: selected.model } // 力度不支持则只覆盖模型
          }
        }
        return selected // 完整覆盖（含力度）
      } catch {
        return undefined // 异常不覆盖
      }
    }
    const disposeAssembly = agent.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => { // 系统提示组装钩子
      const selected = decide() // 决策
      const assembled = await next() // 继续原流程
      if (selected === undefined) return assembled // 无需覆盖
      return { // 注入工作区模型变量
        ...assembled,
        variables: { ...assembled.variables, provider: selected.provider, model: selected.model },
      }
    }, { prepend: true }) // 前置保证先执行
    const disposeRequest = agent.ctx.on('agent/request', async (_payload, next) => { // 请求钩子
      const selected = decide() // 决策
      const resolved = await next() // 解析原请求
      if (selected === undefined) return resolved // 无需覆盖
      const { reasoningEffort: _inherited, ...rest } = resolved // 剥离原力度
      return { // 覆盖模型与力度
        ...rest,
        provider: selected.provider,
        model: selected.model,
        ...selected.reasoningEffort === undefined ? {} : { reasoningEffort: selected.reasoningEffort },
      }
    }, { prepend: true })
    const dispose = () => { // 清理两个钩子
      try { disposeAssembly() } catch { /* 已清理 */ }
      try { disposeRequest() } catch { /* 已清理 */ }
    }
    modelOverrides.set(agent.id, dispose) // 登记
    try {
      agent.ctx.effect(() => { // 作用域清理
        dispose()
        modelOverrides.delete(agent.id)
      }, 'workspace-change: first-request model override')
    } catch (error) {
      logger.warn(`workspace-change: could not scope the model override: ${String(error)}`) // 告警
    }
  }

  /**
   * 把工作区设置应用到某个空白普通会话（幂等）
   * @param {object} agent 宿主 Agent
   * @param {string} reason 应用原因（日志用）
   * @returns {Promise<boolean>} 是否有变化
   */
  async function applyToAgent(agent, reason = 'created') {
    const session = agent.session // 会话
    const header = session.header // 会话头
    if (header.origin === 'subagent') return false // 子代理跳过
    if (header.parentSession !== undefined) return false // fork/派生跳过
    if (!isBlank(session)) return false // 非空白会话不碰
    const data = await store() // 存储
    const entry = entryForCwd(header.cwd) // 工作区条目
    if (entry === undefined) return false // 无设置直接返回
    const last = data.sessions?.[session.id] // 上次应用缓存
    let changed = false // 变化标记

    /* agent preset（模式） */
    const presets = ctx.get('agentPresets') // 防御式取服务
    if (presets !== undefined) {
      try {
        const catalog = await presetCatalog(true) // 强制刷新目录
        const target = entry.preset ?? catalog.defaultPreset // 目标 preset（未配置用全局默认）
        const current = agentPresetOf(session) // 当前值
        if (typeof target === 'string' && target !== '' && current !== target && mayApplyValue(current, catalog.defaultPreset, last?.preset)) {
          await presets.select(agent, target) // 公共 setter 写入
          changed = true // 记变化
          logger.info?.(`workspace-change: applied preset "${target}" to ${session.id} (${reason})`) // 日志
        }
      } catch (error) {
        logger.warn(`workspace-change: preset apply failed for ${session.id}: ${String(error)}`) // 告警
      }
    }

    /* 权限预设 */
    const permissions = ctx.get('permissionPresets') // 防御式取服务
    if (permissions !== undefined) {
      try {
        const fallback = permissions.defaultPreset // 全局默认
        const target = entry.permission ?? fallback // 目标权限
        const current = permissions.current(session) // 当前权限
        if (typeof target === 'string' && target !== '' && target !== 'custom' && current !== target && mayApplyValue(current, fallback, last?.permission)) {
          permissions.set(session, target) // 公共 setter 写入
          changed = true // 记变化
        }
      } catch (error) {
        logger.warn(`workspace-change: permission apply failed for ${session.id}: ${String(error)}`) // 告警
      }
    }

    /* 模型 + 推理力度 */
    let appliedModel // 实际应用的模型
    let modelKnown = true // 模型是否在目录中
    if (entry.model !== null && entry.model !== undefined) {
      modelKnown = await modelIsKnown(entry.model) // 目录校验
      if (!modelKnown) {
        logger.warn(`workspace-change: model ${entry.model.provider}/${entry.model.model} not in catalog; keeping session model`) // 告警
      } else {
        installModelOverride(agent) // 安装请求覆盖
      }
    }
    try {
      const synced = syncSessionModelSelection(session, entry, last, modelKnown) // 记入选中模型
      if (synced.applied) {
        appliedModel = synced.pending // 记录应用值
        changed = true // 记变化
      }
    } catch (error) {
      logger.warn(`workspace-change: model selection record failed for ${session.id}: ${String(error)}`) // 告警
    }

    /* 记录本次应用（派生缓存） */
    const next = {} // 增量记录
    const presetNow = agentPresetOf(session) // 应用后的 preset
    if (presetNow !== undefined) next.preset = presetNow // 记 preset
    try {
      const permissionNow = ctx.get('permissionPresets')?.current?.(session) // 应用后的权限
      if (permissionNow !== undefined && permissionNow !== 'custom') next.permission = permissionNow // 记权限
    } catch { /* 投影不可用跳过 */ }
    if (appliedModel !== undefined) next.model = appliedModel // 记模型
    if (last === undefined) rememberApplied(session.id, next) // 首次记录
    else rememberApplied(session.id, { ...last, ...next }) // 增量合并
    return changed // 返回是否有变化
  }

  /* ---------------- 事件与启动 ---------------- */

  /** 新 Agent 创建时应用工作区默认（核心继承链路） */
  ctx.on('agent/created', async ({ agent }) => {
    try {
      await applyToAgent(agent, 'created') // 应用
    } catch (error) {
      logger.warn(`workspace-change: agent/created hook failed: ${String(error)}`) // 告警
    }
  })

  /** Agent 销毁时清理模型覆盖 */
  ctx.on('agent/disposed', ({ agent }) => {
    modelOverrides.get(agent.id)?.() // 执行清理
    modelOverrides.delete(agent.id) // 移除登记
  })

  /** 适配器更新时刷新模型索引 */
  ctx.on('llm/adapters-updated', () => {
    void refreshModelIndex() // 异步刷新
  })

  /** 启动时：读存储、刷索引、对现有空白会话补应用一次 */
  void (async () => {
    await store() // 触发存储读取
    await refreshModelIndex() // 刷模型索引
    for (const agent of ctx.get('agents')?.list?.() ?? []) { // 遍历现有 Agent
      try {
        await applyToAgent(agent, 'startup') // 补应用（幂等）
      } catch { /* 启动期尽力而为 */ }
    }
  })()

  /* ---------------- 保存后的会话应用 ---------------- */

  /** 对某工作区下所有空白会话补应用完整设置（保存后调用） */
  async function applyToWorkspaceBlankSessions(workspacePath) {
    const key = normalizePathKey(workspacePath) // canonical 键
    if (key === undefined) return 0 // 路径不可用
    let applied = 0 // 应用计数
    for (const agent of ctx.get('agents')?.list?.() ?? []) { // 遍历 live Agent
      try {
        if (normalizePathKey(agent.session.header.cwd) !== key) continue // 只处理目标工作区
        if (await applyToAgent(agent, 'workspace-change-saved')) applied += 1 // 应用（空白会话）
      } catch (error) {
        logger.warn(`workspace-change: applying to session ${agent.id} failed: ${String(error)}`) // 告警
      }
    }
    return applied // 返回计数
  }

  /**
   * 对某工作区下所有已打开（live）会话强制切换模型（保存后调用）
   * 用户显式保存工作区模型设置 = 显式意图：已有会话的模型选择一并切换
   * （只切模型；preset/权限是启动期选择，不对已打开会话改动）
   * @param {string} workspacePath 工作区路径
   * @param {{provider: string, model: string, reasoningEffort?: string}|null} model 保存的模型（null = 不动）
   * @returns {number} 切换计数
   */
  async function applyModelToLiveSessions(workspacePath, model) {
    if (model === null || model === undefined) return 0 // 未配置模型不动
    const key = normalizePathKey(workspacePath) // canonical 键
    if (key === undefined) return 0 // 路径不可用
    let switched = 0 // 切换计数
    for (const agent of ctx.get('agents')?.list?.() ?? []) { // 遍历 live Agent
      try {
        const session = agent.session // 会话
        if (normalizePathKey(session.header.cwd) !== key) continue // 只处理目标工作区
        const pending = pendingModelOf(session) // 当前待定选择
        // 已在新模型上则跳过（幂等）
        if (pending !== undefined && pending.provider === model.provider && pending.model === model.model
          && (pending.reasoningEffort ?? undefined) === (model.reasoningEffort ?? undefined)) continue
        session.append('model/selection', modelSelectionOf(model)) // 写入标准事件：composer 立即显示、下次请求生效
        rememberApplied(session.id, { model, at: Date.now() }) // 更新应用缓存
        switched += 1 // 计数
      } catch (error) {
        logger.warn(`workspace-change: switching model for session ${agent.id} failed: ${String(error)}`) // 告警
      }
    }
    return switched // 返回计数
  }

  /* ---------------- API 路由 ---------------- */

  /** 统一分发：catalog / save */
  async function dispatch(method, payload) {
    if (method === 'catalog') return await buildCatalog() // 目录查询
    if (method === 'save') { // 保存设置
      const request = payload !== null && typeof payload === 'object' ? payload : {} // 容错
      const workspaceId = typeof request.workspaceId === 'string' ? request.workspaceId.trim() : '' // 工作区标识
      if (workspaceId === '') throw new ApiError('bad-request', 'workspaceId is required') // 必填校验
      const registry = ctx.get('workspaceRegistry') // 注册表
      const workspace = (registry?.list?.() ?? []).find((row) => String(row.id) === workspaceId) // 线性查找
      if (workspace === undefined) throw new ApiError('workspace/not-found', `workspace "${workspaceId}" was not found`) // 未找到
      const catalog = await buildCatalog() // 目录（校验用）
      let normalized // 归一化结果
      try {
        normalized = normalizeRequestedSettings(request.settings, catalog) // 校验+归一化
      } catch (error) {
        throw new ApiError('bad-request', error instanceof Error ? error.message : String(error)) // 校验错误透传
      }
      const key = normalizePathKey(workspace.path) // canonical 键
      if (key === undefined) throw new ApiError('bad-request', 'workspace path is not usable') // 路径不可用
      const isEmpty = normalized.preset === null && normalized.permission === null && normalized.model === null // 全部继承默认 = 清空记录
      const data = await store() // 存储
      if (isEmpty) delete data.workspaces[key] // 清空：删记录
      else {
        data.workspaces[key] = { // 写入记录
          workspaceId,
          path: workspace.path,
          ...normalized,
          updatedAt: new Date().toISOString(), // 时间戳
        }
      }
      await persist() // 落盘
      await refreshModelIndex() // 刷新索引
      const applied = await applyToWorkspaceBlankSessions(workspace.path) // 空白会话补应用
      const switched = await applyModelToLiveSessions(workspace.path, normalized.model) // 已打开会话强制切模型
      return { catalog: await buildCatalog(), applied, switched } // 返回新目录与应用计数
    }
    if (method === 'load-models') { // 载入某 provider 的可用模型（绕过 Host 生成级目录的惰性）
      const request = payload !== null && typeof payload === 'object' ? payload : {} // 容错
      const provider = typeof request.provider === 'string' ? request.provider.trim() : '' // provider 名
      if (provider === '') throw new ApiError('bad-request', 'provider is required') // 必填校验
      const llm = ctx.get('llm') // 防御式取 llm 服务
      if (llm === undefined || typeof llm.listModels !== 'function') {
        throw new ApiError('service-unavailable', 'llm service unavailable') // 服务缺失
      }
      let models // 原始模型列表
      try {
        models = await llm.listModels(provider) // 单 provider 实时模型发现
      } catch (error) {
        throw new ApiError('provider-load-failed', error instanceof Error ? error.message : String(error)) // 载入失败透传
      }
      const listed = [] // 归一化后的模型列表
      for (const model of models ?? []) { // 逐个补推理力度元数据
        const entry = { id: model.id, name: model.name ?? model.id } // 基础字段
        try {
          const info = typeof llm.resolveModelInfo === 'function' ? await llm.resolveModelInfo(provider, model.id) : undefined // 解析元数据（含力度）
          if (info?.reasoning !== undefined) entry.reasoning = info.reasoning // 力度信息
        } catch { /* 元数据解析失败仅缺力度，不影响模型可用 */ }
        listed.push(entry) // 收集
      }
      return { provider, models: listed } // 返回该 provider 的可用模型
    }
    if (method === 'move-session') { // 移动会话到目标工作区（relocate）
      const request = payload !== null && typeof payload === 'object' ? payload : {} // 容错
      return await moveSessionToWorkspace(ctx, request) // 委托 relocate 实现
    }
    if (method === 'organize') { // 批量归档/恢复/删除
      const request = payload !== null && typeof payload === 'object' ? payload : {} // 容错
      return await organizeSessions(ctx, request) // 批次执行
    }
    if (method === 'search-sessions') { // 全文检索（标题 + 消息正文）
      const request = payload !== null && typeof payload === 'object' ? payload : {} // 容错
      return await searchSessions(ctx, request) // 检索实现
    }
    if (method === 'preview-session') { // 快速预览（无需恢复）
      const request = payload !== null && typeof payload === 'object' ? payload : {} // 容错
      return await previewSession(ctx, request) // 预览实现
    }
    if (method === 'favorites') { // 收藏读取/写入
      const request = payload !== null && typeof payload === 'object' ? payload : {} // 容错
      if (request.set === undefined) return { favoriteSessionIds: Object.keys((await store()).favorites) } // 读收藏集合
      const id = typeof request.sessionId === 'string' ? request.sessionId.trim() : '' // 会话 id
      const favorite = request.set === true // 是否收藏
      if (!SESSION_ID_PATTERN.test(id)) throw new Error('sessionId is invalid') // 形状校验
      const data = await store() // 存储
      if (favorite) data.favorites[id] = true // 收藏
      else delete data.favorites[id] // 取消收藏
      await persist() // 落盘
      return { favoriteSessionIds: Object.keys(data.favorites) } // 返回新集合
    }
    if (method === 'hidden-workspaces') { // 隐藏（归档）工作区读取/写入
      const request = payload !== null && typeof payload === 'object' ? payload : {} // 容错
      if (request.hide === undefined) return { hiddenWorkspaceIds: Object.keys((await store()).hiddenWorkspaces) } // 读隐藏集合
      const id = typeof request.workspaceId === 'string' ? request.workspaceId.trim() : '' // 工作区 id
      if (id === '') throw new Error('workspaceId is required') // 必填校验
      const data = await store() // 存储
      if (request.hide === true) data.hiddenWorkspaces[id] = true // 隐藏
      else delete data.hiddenWorkspaces[id] // 恢复显示
      await persist() // 落盘
      return { hiddenWorkspaceIds: Object.keys(data.hiddenWorkspaces) } // 返回新集合
    }
    if (method === 'orphans') { // 孤儿子代理检测
      return { orphans: await discoverOrphanSubagents(ctx) } // 检测结果
    }
    if (method === 'cache-rebuild') { // 重建缺失的列表缓存（会话标题等）
      const request = payload !== null && typeof payload === 'object' ? payload : {} // 容错
      return await rebuildSessionCache(ctx, request) // 重建实现
    }
    throw new ApiError('not-found', `unknown workspace-change API method "${method}"`, 404) // 未知方法
  }

  const routes = [ // 路由表
    { method: 'catalog', path: `${API_PREFIX}/catalog` },
    { method: 'save', path: `${API_PREFIX}/save` },
    { method: 'load-models', path: `${API_PREFIX}/load-models` },
    { method: 'move-session', path: `${API_PREFIX}/move-session` },
    { method: 'organize', path: `${API_PREFIX}/organize` },
    { method: 'search-sessions', path: `${API_PREFIX}/search-sessions` },
    { method: 'preview-session', path: `${API_PREFIX}/preview-session` },
    { method: 'favorites', path: `${API_PREFIX}/favorites` },
    { method: 'hidden-workspaces', path: `${API_PREFIX}/hidden-workspaces` },
    { method: 'orphans', path: `${API_PREFIX}/orphans` },
    { method: 'cache-rebuild', path: `${API_PREFIX}/cache-rebuild` },
  ]
  const connection = ctx.get('connection') // 连接服务
  if (connection?.fetch?.register !== undefined) { // 优先连接级 fetch 注册
    ctx.effect(() => { // 生命周期托管
      const disposers = routes.map((route) => connection.fetch.register({ // 逐条注册
        path: route.path,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async (request) => { // 统一入口
          try {
            const payload = await readWebJson(request) // 读请求体
            return jsonResponse(await dispatch(route.method, payload)) // 成功响应
          } catch (error) {
            return errorResponse(error) // 错误响应
          }
        },
      }))
      return async () => { // 卸载时清理
        await Promise.allSettled(disposers.map((dispose) => dispose()))
      }
    }, 'workspace-change: API routes')
  } else { // 回退：webServer 前缀路由
    ctx.effect(() => ctx.webServer.register({
      kind: 'prefix', // 前缀匹配
      path: API_PREFIX,
      handler: async (request, response) => { // 统一处理器
        if (!trustedNodeRequest(request)) { // 来源校验
          writeNodeJson(response, 403, { ok: false, error: { code: 'forbidden', message: 'forbidden' } }) // 拒绝
          return
        }
        const url = new URL(request.url ?? '/', 'http://dsh.internal') // 解析路径
        const method = url.pathname.startsWith(`${API_PREFIX}/`) // 提取方法名
          ? url.pathname.slice(API_PREFIX.length + 1)
          : undefined
        if (method === undefined || method.includes('/') || !routes.some((route) => route.method === method)) {
          writeNodeJson(response, 404, { ok: false, error: { code: 'not-found', message: 'unknown route' } }) // 未知路由
          return
        }
        try {
          const payload = await readNodeJson(request) // 读请求体
          writeNodeJson(response, 200, { ok: true, value: await dispatch(method, payload) }) // 成功
        } catch (error) {
          writeNodeError(response, error) // 错误
        }
      },
    }), 'workspace-change: API fallback route')
  }
}

/* ---------------- HTTP 辅助 ---------------- */

/** API 错误（带 code 与状态码） */
class ApiError extends Error {
  /**
   * @param {string} code 错误码
   * @param {string} message 用户可见信息
   * @param {number} status HTTP 状态
   */
  constructor(code, message, status = 400) {
    super(message)
    this.name = 'ApiError' // 错误名
    this.code = code // 错误码
    this.status = status // 状态码
  }
}

/** 错误归一化（ ApiError 透传，其余 500） */
function sanitizeError(error) {
  if (error instanceof ApiError) {
    return { status: error.status, body: { ok: false, error: { code: error.code, message: error.message } } } // 透传
  }
  return { status: 500, body: { ok: false, error: { code: 'internal', message: error instanceof Error ? error.message : String(error) } } } // 兜底
}

/** Web fetch 风格的成功响应 */
function jsonResponse(value) {
  return Response.json({ ok: true, value }) // 标准外壳
}

/** Web fetch 风格的错误响应 */
function errorResponse(error) {
  const result = sanitizeError(error) // 归一化
  return Response.json(result.body, { status: result.status }) // 带状态码
}

/** 读取 Web 请求体 JSON */
async function readWebJson(request) {
  const length = Number(request.headers.get('content-length') ?? '0') // 长度头
  if (Number.isFinite(length) && length > BODY_LIMIT) throw new ApiError('bad-request', 'request body is too large', 413) // 超限
  const text = await request.text() // 读文本
  if (text.trim() === '') return {} // 空体 = 空对象
  try {
    return JSON.parse(text) // 解析
  } catch {
    throw new ApiError('bad-request', 'request body is not valid JSON') // 坏 JSON
  }
}

/** Node 风格的 JSON 写出 */
function writeNodeJson(response, status, body) {
  response.writeHead(status, { // 头
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(body)) // 体
}

/** Node 风格的错误写出 */
function writeNodeError(response, error) {
  const result = sanitizeError(error) // 归一化
  writeNodeJson(response, result.status, result.body) // 写出
}

/** 读取 Node 请求体 JSON（流式累计） */
async function readNodeJson(request) {
  const chunks = [] // 分块
  let total = 0 // 累计字节
  for await (const chunk of request) { // 流式读取
    const buffer = Buffer.from(chunk) // 转 Buffer
    total += buffer.length // 累计
    if (total > BODY_LIMIT) throw new ApiError('bad-request', 'request body is too large', 413) // 超限
    chunks.push(buffer) // 收集
  }
  const text = Buffer.concat(chunks).toString('utf8') // 拼接
  if (text.trim() === '') return {} // 空体
  try {
    return JSON.parse(text) // 解析
  } catch {
    throw new ApiError('bad-request', 'request body is not valid JSON') // 坏 JSON
  }
}

/** Node 请求的来源校验（同源才放行） */
function trustedNodeRequest(request) {
  const host = request.headers.host // Host 头
  if (typeof host !== 'string' || host === '') return false // 缺失拒绝
  let hostUrl
  try {
    hostUrl = new URL(`http://${host}`) // 解析
  } catch {
    return false // 解析失败拒绝
  }
  if (request.headers['sec-fetch-site'] === 'cross-site') return false // 跨站拒绝
  const origin = request.headers.origin // Origin 头
  if (origin !== undefined) {
    try {
      if (new URL(origin).host !== hostUrl.host) return false // 来源不同拒绝
    } catch {
      return false // 解析失败拒绝
    }
  }
  return true // 通过
}
