/**
 * DSH 工作区统一设置插件 · 宿主入口（P4 设置中心）
 * 职责：每工作区会话默认设置（agent preset / 权限预设 / 模型+推理力度）
 *   1) JSON 存储：$DSH_HOME/storages/workspace-change/settings.json（按工作区 canonical path 为键）
 *   2) 两个鉴权 POST 路由：/api/workspace-change/catalog 与 /save
 *   3) agent/created 继承：空白普通会话创建时把存储默认值写入会话（会话日志仍是权威，只走公共 setter）
 * 设计借鉴 dsh-workspace-settings（MIT），全部服务经 ctx.get 防御式取用，缺失即跳过
 */
import { randomUUID } from 'node:crypto' // 生成文件夹 id
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises' // 文件读写（临时文件+rename 原子落盘）
import { homedir } from 'node:os' // 用户主目录
import { join, resolve } from 'node:path' // 路径拼接与规范化

/** cordis 声明的宿主服务依赖：Web 服务器（路由注册） */
export const inject = ['webServer']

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
    hierarchy: {}, // 虚拟父子：子 id → 父 id
    folders: {}, // 虚拟文件夹：文件夹 id → { id, workspaceId, name, createdAt }
    sessionFolders: {}, // 会话显示归属：会话 id → 文件夹 id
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
  const hierarchy = raw.hierarchy // 虚拟父子映射
  if (hierarchy !== null && typeof hierarchy === 'object' && !Array.isArray(hierarchy)) {
    for (const [childId, parentId] of Object.entries(hierarchy)) { // 逐条清洗
      if (typeof childId !== 'string' || typeof parentId !== 'string') continue // 非字符串丢弃
      if (childId === '' || parentId === '' || childId === parentId) continue // 空值/自引用丢弃
      store.hierarchy[childId] = parentId // 保留有效映射
    }
  }
  const folders = normalizeFoldersMap(raw.folders) // 文件夹表（含父子关系清洗）
  for (const [folderId, folder] of Object.entries(folders)) store.folders[folderId] = folder // 合入存储
  const sessionFolders = raw.sessionFolders // 会话归属表
  if (sessionFolders !== null && typeof sessionFolders === 'object' && !Array.isArray(sessionFolders)) {
    for (const [sessionId, folderId] of Object.entries(sessionFolders)) { // 逐条清洗
      if (sessionId === '' || typeof folderId !== 'string' || folderId === '') continue // 非字符串丢弃
      if (store.folders[folderId] === undefined) continue // 悬空引用丢弃（文件夹已删）
      store.sessionFolders[sessionId] = folderId // 保留有效归属
    }
  }
  return store // 返回归一化存储
}

/** 文件夹最大嵌套层数（根文件夹 = 1） */
export const FOLDER_DEPTH_MAX = 5

/**
 * 清洗文件夹的 parentId：必须指向同一工作区里存在的文件夹、不能自引用、不能成环
 * @param {unknown} parentId 原始父 id
 * @param {string} folderId 当前文件夹 id
 * @param {string} workspaceId 当前文件夹所属工作区
 * @param {Record<string, {id: string, workspaceId: string}>} map 文件夹表
 * @returns {string|null} 合法父 id；非法按顶层处理
 */
function normalizeFolderParent(parentId, folderId, workspaceId, map) {
  if (typeof parentId !== 'string' || parentId === '') return null // 非字符串/空 = 顶层
  if (parentId === folderId) return null // 自引用
  const parent = map[parentId] // 查父
  if (parent === undefined || parent.workspaceId !== workspaceId) return null // 不存在或跨工作区
  const seen = new Set([folderId]) // 防环
  let cursor = parentId // 从父往上走
  while (cursor !== null && cursor !== undefined && !seen.has(cursor)) {
    if (cursor === folderId) return null // 成环
    seen.add(cursor) // 记录
    cursor = map[cursor]?.parentId ?? null // 继续上溯
  }
  return parentId // 合法
}

/**
 * 归一化文件夹表：先清洗字段，再清洗父子关系（成环的退回顶层）
 * @param {unknown} raw 原始表
 * @returns {Record<string, {id: string, workspaceId: string, name: string, createdAt: string, parentId: string|null}>} 干净表
 */
function normalizeFoldersMap(raw) {
  const store = {} // 第一遍：清洗字段
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [folderId, value] of Object.entries(raw)) { // 逐条清洗
      if (folderId === '' || value === null || typeof value !== 'object') continue // 坏记录丢弃
      const workspaceId = typeof value.workspaceId === 'string' ? value.workspaceId.trim() : '' // 所属工作区
      if (workspaceId === '') continue // 没有归属丢弃
      const name = normalizeFolderName(value.name) // 名字清洗
      if (name === undefined) continue // 名字非法丢弃
      store[folderId] = {
        id: folderId, // 标识
        workspaceId, // 所属工作区
        name, // 显示名
        createdAt: typeof value.createdAt === 'string' ? value.createdAt : new Date(0).toISOString(), // 排序用时间
        parentId: null, // 第二遍再清洗
      }
    }
  }
  for (const [folderId, folder] of Object.entries(store)) { // 第二遍：清洗父子关系
    folder.parentId = normalizeFolderParent(raw[folderId].parentId, folderId, folder.workspaceId, store) // 归一化父
  }
  return store // 返回
}

/** 文件夹名长度上限 */
export const FOLDER_NAME_MAX = 60

/** 新建文件夹的默认名 */
export const FOLDER_DEFAULT_NAME = '新建文件夹'

/**
 * 归一化文件夹名：去首尾空白、折叠内部空白、限长
 * @param {unknown} raw 原始名
 * @returns {string|undefined} 合法名字；非法返回 undefined
 */
export function normalizeFolderName(raw) {
  if (typeof raw !== 'string') return undefined // 非字符串拒绝
  const name = raw.trim().replace(/\s+/g, ' ') // 去空白并折叠
  if (name === '' || name.length > FOLDER_NAME_MAX) return undefined // 空或超长拒绝
  return name // 返回
}

/**
 * 校验新建文件夹请求
 * @param {string} workspaceId 所属工作区 id
 * @param {unknown} rawName 名字（缺省用默认名）
 * @param {readonly string[]} knownWorkspaceIds 已注册工作区 id
 * @returns {{ok: true, name: string}|{ok: false, reason: string}} 校验结果
 */
export function validateFolderCreate(workspaceId, rawName, knownWorkspaceIds) {
  if (!knownWorkspaceIds.includes(workspaceId)) return { ok: false, reason: 'workspace-not-found' } // 工作区不存在
  const name = rawName === undefined || rawName === null ? FOLDER_DEFAULT_NAME : normalizeFolderName(rawName) // 缺省用默认名
  if (name === undefined) return { ok: false, reason: 'bad-name' } // 名字非法
  return { ok: true, name } // 通过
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

/** 虚拟父子层级允许的最大深度（根算第 1 层） */
export const MAX_HIERARCHY_DEPTH = 5

/**
 * 计算节点在层级树中的深度（根 = 1）
 * @param {string} id 工作区 id
 * @param {Record<string, string>} hierarchy 子 id → 父 id 映射
 * @returns {number} 深度；未知节点按 1（视为根）
 */
export function depthOf(id, hierarchy) {
  let depth = 1 // 自身算第 1 层
  let cursor = id // 向上游标
  const seen = new Set() // 防御脏数据成环死循环
  while (hierarchy[cursor] !== undefined && !seen.has(cursor)) {
    seen.add(cursor) // 记录已访问
    cursor = hierarchy[cursor] // 上移到父
    depth += 1 // 层数递增
  }
  return depth // 返回深度
}

/**
 * 计算节点子树的最大深度（自身算 1）
 * @param {string} id 工作区 id
 * @param {Record<string, string>} hierarchy 子 id → 父 id 映射
 * @returns {number} 子树深度；无子节点返回 1
 */
export function subtreeDepth(id, hierarchy) {
  let max = 1 // 自身算 1
  for (const child of Object.keys(hierarchy)) { // 遍历所有有父的节点
    let cursor = child // 从候选子节点向上走
    let layers = 1 // 候选子节点相对自身的层数
    const seen = new Set() // 防环
    while (hierarchy[cursor] !== undefined && !seen.has(cursor)) {
      seen.add(cursor) // 记录
      if (hierarchy[cursor] === id) { // 该链经过目标节点
        max = Math.max(max, layers + 1) // 更新最大深度
        break // 无需继续该链
      }
      cursor = hierarchy[cursor] // 上移
      layers += 1 // 层数递增
    }
  }
  return max // 返回子树最大深度
}

/**
 * 校验一次层级设置是否合法
 * @param {string} childId 子工作区 id
 * @param {string|null} parentId 父工作区 id；null 表示解除
 * @param {Record<string, string>} hierarchy 当前映射
 * @param {readonly string[]} knownIds 已注册工作区 id 列表
 * @returns {{ok: true}|{ok: false, reason: string}} 校验结果
 */
export function validateHierarchySet(childId, parentId, hierarchy, knownIds) {
  if (!knownIds.includes(childId)) return { ok: false, reason: 'child-not-found' } // 子不存在
  if (parentId === null) return { ok: true } // 解除映射无需更多校验
  if (!knownIds.includes(parentId)) return { ok: false, reason: 'parent-not-found' } // 父不存在
  if (childId === parentId) return { ok: false, reason: 'self-reference' } // 自引用
  let cursor = parentId // 从目标父向上走
  const seen = new Set() // 防环
  while (cursor !== undefined && !seen.has(cursor)) {
    if (cursor === childId) return { ok: false, reason: 'cycle' } // 目标父在子的子树里 → 成环
    seen.add(cursor) // 记录
    cursor = hierarchy[cursor] // 上移
  }
  const parentDepth = depthOf(parentId, hierarchy) // 目标父的深度
  const childSpan = subtreeDepth(childId, hierarchy) // 子的子树深度
  if (parentDepth + childSpan > MAX_HIERARCHY_DEPTH) return { ok: false, reason: 'too-deep' } // 合并超限
  return { ok: true } // 合法
}

/**
 * 插件挂载入口：注册存储、路由与会话继承
 * @param {object} ctx 宿主 cordis 上下文
 * @returns {void}
 */
export function apply(ctx) {
  const logger = ctx.logger ?? console // 日志器（宿主提供则用宿主）
  let storePromise // 存储读取的惰性 Promise
  let database = emptyStore() // 内存中的当前存储
  let saveChain = Promise.resolve() // 串行化写入链
  let presetCache // preset 目录缓存
  let presetCacheAt = 0 // 目录缓存时间戳
  const modelIndex = new Map() // "provider\0model" → 支持的推理力度集合
  /** sessionId → 模型覆盖清理函数 */
  const modelOverrides = new Map()

  /** 惰性读取存储；失败回退空存储并告警 */
  function store() {
    storePromise ??= readStore().then((loaded) => {
      database = loaded // 缓存到内存
      return loaded
    }).catch((error) => {
      logger.warn(`workspace-change: failed to read store, starting empty: ${String(error)}`) // 告警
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
      logger.warn(`workspace-change: store is not valid JSON, starting empty: ${String(error)}`) // 坏 JSON 告警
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
      logger.warn(`workspace-change: failed to persist store: ${String(error)}`) // 落盘失败仅告警
    })
    return saveChain // 返回链尾供调用方等待
  }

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
    if (method === 'hierarchy') { // 虚拟父子映射读写
      const request = payload !== null && typeof payload === 'object' ? payload : {} // 容错
      const action = typeof request.action === 'string' ? request.action : 'list' // 动作
      const data = await store() // 当前存储
      if (action === 'list') return { hierarchy: { ...data.hierarchy }, maxDepth: MAX_HIERARCHY_DEPTH } // 只读返回
      if (action !== 'set') throw new ApiError('bad-request', `unknown hierarchy action "${action}"`) // 未知动作
      const childId = typeof request.childId === 'string' ? request.childId.trim() : '' // 子 id
      if (childId === '') throw new ApiError('bad-request', 'childId is required') // 必填
      const rawParent = request.parentId // 原始父 id
      const parentId = rawParent === null || rawParent === undefined || String(rawParent).trim() === ''
        ? null
        : String(rawParent).trim() // 父 id（空 = 解除）
      const registry = ctx.get('workspaceRegistry') // 注册表
      const knownIds = (registry?.list?.() ?? []).map((row) => String(row.id)) // 已注册工作区 id
      const verdict = validateHierarchySet(childId, parentId, data.hierarchy, knownIds) // 校验
      if (verdict.ok === false) throw new ApiError(verdict.reason, `cannot set hierarchy: ${verdict.reason}`) // 拒绝
      if (parentId === null) delete data.hierarchy[childId] // 解除映射
      else data.hierarchy[childId] = parentId // 写入映射
      await persist() // 落盘
      return { hierarchy: { ...data.hierarchy }, maxDepth: MAX_HIERARCHY_DEPTH } // 返回最新映射
    }
    if (method === 'folders') { // 虚拟文件夹读写（不落盘、不动会话 cwd）
      const request = payload !== null && typeof payload === 'object' ? payload : {} // 容错
      const action = typeof request.action === 'string' ? request.action : 'list' // 动作
      const data = await store() // 当前存储
      const snapshot = () => ({ folders: { ...data.folders }, sessionFolders: { ...data.sessionFolders } }) // 统一返回快照
      if (action === 'list') return snapshot() // 只读
      const registry = ctx.get('workspaceRegistry') // 注册表
      if (action === 'create') { // 新建文件夹
        const workspaceId = typeof request.workspaceId === 'string' ? request.workspaceId.trim() : '' // 所属工作区
        if (workspaceId === '') throw new ApiError('bad-request', 'workspaceId is required') // 必填
        const knownIds = (registry?.list?.() ?? []).map((row) => String(row.id)) // 已注册工作区
        const verdict = validateFolderCreate(workspaceId, request.name, knownIds) // 校验
        if (verdict.ok === false) throw new ApiError(verdict.reason, `cannot create folder: ${verdict.reason}`) // 拒绝
        const rawParent = request.parentId // 原始父文件夹 id
        const parentId = rawParent === null || rawParent === undefined || String(rawParent).trim() === ''
          ? null
          : String(rawParent).trim() // 归一化父 id（null = 建在顶层）
        if (parentId !== null) { // 有父：校验父存在、同工作区、深度不超限
          const parent = data.folders[parentId] // 查父
          if (parent === undefined || parent.workspaceId !== workspaceId) throw new ApiError('parent-not-found', 'parent folder was not found') // 父不存在或跨工作区
          let depth = 1 // 父的深度（根 = 1）
          for (let cursor = parentId; cursor !== null;) { // 沿父链上溯
            depth += 1 // 层数递增
            cursor = data.folders[cursor]?.parentId ?? null // 上移
          }
          if (depth > FOLDER_DEPTH_MAX) throw new ApiError('too-deep', `folder depth exceeds ${FOLDER_DEPTH_MAX}`) // 超深拒绝
        }
        const id = randomUUID() // 生成 id
        data.folders[id] = { id, workspaceId, name: verdict.name, parentId, createdAt: new Date().toISOString() } // 写入
        await persist() // 落盘
        return snapshot() // 返回
      }
      const folderId = typeof request.folderId === 'string' ? request.folderId.trim() : '' // 目标文件夹（其余动作必填）
      if (folderId === '') throw new ApiError('bad-request', 'folderId is required') // 必填
      if (action === 'rename') { // 改名
        const folder = data.folders[folderId] // 查文件夹
        if (folder === undefined) throw new ApiError('folder-not-found', `folder "${folderId}" was not found`) // 不存在
        const name = normalizeFolderName(request.name) // 校验名字
        if (name === undefined) throw new ApiError('bad-name', 'folder name is empty or too long') // 非法
        folder.name = name // 写入
        await persist() // 落盘
        return snapshot() // 返回
      }
      if (action === 'delete') { // 删除文件夹（会话回到未分组；子文件夹提升为顶层，不删任何会话）
        const targetFolder = data.folders[folderId] // 查文件夹
        if (targetFolder === undefined) throw new ApiError('folder-not-found', `folder "${folderId}" was not found`) // 不存在
        delete data.folders[folderId] // 删文件夹
        for (const folder of Object.values(data.folders)) { // 子文件夹提升为顶层
          if (folder.parentId === folderId) folder.parentId = null // 断链
        }
        for (const [sessionId, target] of Object.entries(data.sessionFolders)) { // 清理归属
          if (target === folderId) delete data.sessionFolders[sessionId] // 指向它的映射一起删
        }
        await persist() // 落盘
        return snapshot() // 返回
      }
      if (action === 'assign') { // 把会话放进/移出文件夹
        const sessionId = typeof request.sessionId === 'string' ? request.sessionId.trim() : '' // 会话 id
        if (sessionId === '') throw new ApiError('bad-request', 'sessionId is required') // 必填
        const rawTarget = request.folderId // 目标（null = 移出）
        const target = rawTarget === null || rawTarget === undefined || String(rawTarget).trim() === ''
          ? null
          : String(rawTarget).trim() // 归一化
        if (target !== null) { // 放进文件夹
          const folder = data.folders[target] // 查文件夹
          if (folder === undefined) throw new ApiError('folder-not-found', `folder "${target}" was not found`) // 不存在
          data.sessionFolders[sessionId] = target // 写入归属
        } else {
          delete data.sessionFolders[sessionId] // 移出
        }
        await persist() // 落盘
        return snapshot() // 返回
      }
      throw new ApiError('bad-request', `unknown folders action "${action}"`) // 未知动作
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
    throw new ApiError('not-found', `unknown workspace-change API method "${method}"`, 404) // 未知方法
  }

  const routes = [ // 路由表
    { method: 'catalog', path: `${API_PREFIX}/catalog` },
    { method: 'save', path: `${API_PREFIX}/save` },
    { method: 'load-models', path: `${API_PREFIX}/load-models` },
    { method: 'hierarchy', path: `${API_PREFIX}/hierarchy` },
    { method: 'folders', path: `${API_PREFIX}/folders` },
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
