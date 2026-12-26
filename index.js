/**
 * DSH 工作区插件 · 宿主
 * 每工作区会话默认设置（preset / 权限 / 模型+力度）/ 归档批次 / 孤儿清理 / 缓存重建 / 移动会话 / 打开工作区目录 / 虚拟文件夹（会话收纳）
 * API 前缀 /api/workspace-change；存储 $DSH_HOME/storages/workspace-change/settings.json
 */
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { constants as fsConstants, copyFile, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { constants as zlibConstants, zstdCompressSync, zstdDecompressSync } from 'node:zlib';

export const inject = ['webServer', 'workspaceRegistry', 'sessionPersistence', 'sessionQuery'];

const API_PREFIX = '/api/workspace-change';
const STORE_VERSION = 1;
const BODY_LIMIT = 256 * 1024;
const SESSION_CACHE_LIMIT = 800;
const SESSION_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const FOLDER_DEFAULT_NAME = '新建文件夹'; // 右键新建文件夹时的缺省名

const warn = (...args) => console.warn('[dsh-workspace-change]', ...args);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** 路径 canonical 比较键：去尾分隔符；Windows 大小写不敏感 */
export function normalizePathKey(input) {
  if (typeof input !== 'string' || input.trim() === '') return undefined;
  let normalized;
  try { normalized = resolve(input.trim()); } catch { return undefined; }
  normalized = normalized.replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/** 工作区新路径校验：必须绝对、已存在且为目录，且未被其它工作区占用 */
export async function validateWorkspacePath(input, registry, currentWorkspaceId, allowConflict = false) {
  const raw = typeof input === 'string' ? input.trim() : '';
  const key = normalizePathKey(raw);
  if (key === undefined) throw new ApiError('bad-request', 'workspace path is not usable');
  if (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(raw)) {
    throw new ApiError('bad-request', 'workspace path must be fully qualified');
  }
  if (process.platform !== 'win32' && !raw.startsWith('/')) {
    throw new ApiError('bad-request', 'workspace path must be fully qualified');
  }
  if (/[\x00-\x1f<>|"?*]/.test(raw)) {
    throw new ApiError('bad-request', 'workspace path contains invalid characters');
  }
  const info = await stat(raw).catch(() => undefined);
  if (!allowConflict && (info === undefined || !info.isDirectory())) {
    // 归档/隐藏只改注册表不动磁盘目录；路径不存在时提示同名已注册目录，避免填错父目录
    const wanted = basename(raw.replace(/[\\/]+$/, '')).toLowerCase();
    const hint = wanted === '' ? undefined : (registry?.list?.() ?? []).map((row) => row.path)
      .find((p) => typeof p === 'string' && basename(p.replace(/[\\/]+$/, '')).toLowerCase() === wanted);
    throw new ApiError('path/not-found', `目录 "${raw}" 不存在（归档不会删除磁盘目录）${hint === undefined ? '' : `；是否想填 "${hint}"？`}`);
  }
  const canonical = await realpath(raw).catch(() => undefined);
  const canonicalKey = normalizePathKey(canonical) ?? key;
  if (!allowConflict) {
    for (const row of registry?.list?.() ?? []) {
      if (String(row.id) === String(currentWorkspaceId)) continue;
      if (normalizePathKey(row.path) === canonicalKey || normalizePathKey(row.path) === key) {
        throw new ApiError('path/conflict', `directory "${raw}" is already registered as another workspace`);
      }
    }
  }
  return canonical ?? raw;
}

/** 查找与目标路径冲突的其它工作区（供合并模式定位目标工作区） */
export function findWorkspaceByPath(registry, path, excludeId) {
  const key = normalizePathKey(path);
  if (key === undefined) return undefined;
  return (registry?.list?.() ?? []).find((row) => String(row.id) !== String(excludeId)
    && normalizePathKey(row.path) === key);
}

/** Zstd 拼接帧首帧边界（与宿主 dsh-session-persistence-jsonl/src/zstd.ts 同规则） */
export function scanZstdFrames(buffer) {
  const magic = 0xFD2FB528;
  let offset = 0;
  while (offset < buffer.length) {
    const start = offset;
    if (buffer.length - offset < 4 || buffer.readUInt32LE(offset) !== magic) break;
    offset += 4;
    if (offset === buffer.length) break;
    const descriptor = buffer.readUInt8(offset++);
    if ((descriptor & 0x18) !== 0) break;
    const contentSizeFlag = descriptor >>> 6;
    const singleSegment = (descriptor & 0x20) !== 0;
    const checksum = (descriptor & 0x04) !== 0;
    const dictionaryBytes = (descriptor & 0x03) === 3 ? 4 : (descriptor & 0x03);
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
    offset += (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
    let last = false;
    while (offset + 3 <= buffer.length) {
      const blockHeader = buffer.readUIntLE(offset, 3);
      offset += 3;
      const type = (blockHeader >>> 1) & 0x03;
      if (type === 0x03) break;
      offset += type === 0x01 ? 1 : (blockHeader >>> 3);
      if ((blockHeader & 1) !== 0) { last = true; break; }
    }
    if (!last) break;
    if (checksum) offset += 4;
    return { start, end: offset };
  }
  throw new Error('cannot locate a complete zstd frame in session log');
}

/** 按旧/新 cwd 生成会话目录键（与宿主 projectKey 同规则） */
export function projectKey(cwd) {
  let readable = '';
  let separatorRun = false;
  for (let i = 0; i < cwd.length; i += 1) {
    const ch = cwd[i];
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-';
      separatorRun = true;
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch;
      separatorRun = false;
    } else {
      readable += `~${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
      separatorRun = false;
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`;
}

/** 计算会话存储根：$DSH_HOME/sessions，回退 ~/.dsh/sessions */
function sessionsRoot() {
  const home = process.env.DSH_HOME?.trim();
  return join(home ? resolve(home) : join(homedir(), '.dsh'), 'sessions');
}

/** 以 O_EXCL 原子占用备份标记，避免并发迁移互相覆盖 */
async function writeMarkerOnce(file, body) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(body, null, 2), { flag: 'wx' });
}

/** 改写会话日志首帧 header.cwd（仅首行，按原 zstd 帧边界重压） */
async function rewriteSessionHeaderCwd(filePath, oldCwd, newCwd) {
  const compressed = await readFile(filePath);
  const frame = scanZstdFrames(compressed);
  const plaintext = zstdDecompressSync(compressed.subarray(frame.start, frame.end)).toString('utf8');
  const lines = plaintext.split('\n');
  const header = JSON.parse(lines[0]);
  if (header?.type !== 'session' || header.cwd === undefined) return false;
  if (normalizePathKey(header.cwd) !== normalizePathKey(oldCwd)) return false;
  header.cwd = newCwd;
  lines[0] = JSON.stringify(header);
  const next = Buffer.from(lines.join('\n'), 'utf8');
  const rebuilt = Buffer.concat([
    zstdCompressSync(next, { params: { [zlibConstants.ZSTD_c_checksumFlag]: 1 } }),
    compressed.subarray(frame.end),
  ]);
  const temp = `${filePath}.wsc-tmp-${process.pid}`;
  await writeFile(temp, rebuilt, { flag: 'wx' });
  await rename(temp, filePath);
  return true;
}

/**
 * 工作区改名/迁移路径：同步改宿主 workspace.json、会话日志首帧 cwd 和会话存储目录。
 * 会写 marker 与 workspace.json 备份；失败保留备份路径供回滚，成功后宿主需重启加载新路径。
 */
export async function relocateWorkspacePath(ctx, request) {
  const registry = ctx.get('workspaceRegistry');
  const workspaceId = typeof request?.workspaceId === 'string' ? request.workspaceId.trim() : '';
  const workspace = (registry?.list?.() ?? []).find((row) => String(row.id) === workspaceId);
  if (workspace === undefined) throw new ApiError('workspace/not-found', `workspace "${workspaceId}" was not found`);
  const oldPath = workspace.path;
  const merge = request?.merge === true;
  const conflict = findWorkspaceByPath(registry, request?.path, workspaceId);
  if (conflict !== undefined && !merge) {
    throw new ApiError('path/conflict', `directory "${request.path}" is already registered as workspace "${conflict.title ?? conflict.path}"`);
  }
  const newPath = await validateWorkspacePath(request?.path, registry, workspaceId, merge);
  const oldKey = normalizePathKey(oldPath);
  const newKey = normalizePathKey(newPath);
  if (oldKey === newKey) return { workspaceId, oldPath, newPath, changed: 0, sessions: 0 };
  const home = process.env.DSH_HOME?.trim() ? resolve(process.env.DSH_HOME.trim()) : join(homedir(), '.dsh');
  const workspaceFile = join(home, 'storages', 'workspace.json');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const marker = join(home, 'storages', 'workspace-change', `relocate-${workspaceId}-${stamp}.json`);
  await writeMarkerOnce(marker, { workspaceId, oldPath, newPath, merge, targetWorkspaceId: conflict?.id, createdAt: new Date().toISOString(), completed: false });
  const backup = `${workspaceFile}.wsc-backup-${stamp}`;
  await copyFile(workspaceFile, backup);
  const sessionIds = [...(workspace.sessionIds ?? [])];
  let changed = 0;
  let sessions = 0;
  const root = sessionsRoot();
  const oldDir = join(root, projectKey(oldPath));
  const newDir = join(root, projectKey(conflict?.path ?? newPath));
  for (const id of sessionIds) {
    const log = join(oldDir, id, 'session.v4.jsonl.zstd');
    const info = await stat(log).catch(() => undefined);
    if (info === undefined || !info.isFile()) continue;
    sessions += 1;
    const cwd = conflict?.path ?? newPath;
    if (await rewriteSessionHeaderCwd(log, oldPath, cwd)) changed += 1;
  }
  if (sessions > 0) {
    await mkdir(newDir, { recursive: true });
    for (const id of sessionIds) {
      const from = join(oldDir, id);
      const to = join(newDir, id);
      if (await stat(from).then((s) => s.isDirectory(), () => false)) {
        await rm(to, { recursive: true, force: true });
        await rename(from, to);
      }
    }
    await rm(oldDir, { recursive: true, force: true }).catch(() => {});
  }
  const targetId = conflict !== undefined ? String(conflict.id) : undefined;
  await rewriteWorkspaceStore(workspaceFile, (data) => {
    const record = data?.tables?.workspaces?.[workspaceId];
    const target = targetId === undefined ? undefined : data?.tables?.workspaces?.[targetId];
    if (record?.path === undefined && target === undefined) return undefined;
    if (target !== undefined) {
      // 合并：会话并入目标工作区，删除源工作区记录与排序项（写前按原始 global 顺序重建）
      const merged = [...new Set([...(target.sessionIds ?? []), ...(record?.sessionIds ?? [])])];
      target.sessionIds = merged;
      target.updatedAt = new Date().toISOString();
      delete data.tables.workspaces[workspaceId];
      if (Array.isArray(data?.global?.workspaceIds)) {
        data.global.workspaceIds = data.global.workspaceIds.filter((id) => String(id) !== workspaceId);
      }
      if (data?.global?.defaultWorkspaceId === workspaceId) {
        data.global.defaultWorkspaceId = targetId;
      }
    } else {
      record.path = newPath;
      record.updatedAt = new Date().toISOString();
    }
    return data;
  });
  const data = await store();
  const oldStoreKey = normalizePathKey(oldPath);
  const newStoreKey = normalizePathKey(newPath);
  if (oldStoreKey !== undefined && data.workspaces[oldStoreKey] !== undefined) {
    if (targetId !== undefined) {
      delete data.workspaces[oldStoreKey];
      await persist();
    } else {
      data.workspaces[newStoreKey] = { ...data.workspaces[oldStoreKey], path: newPath, updatedAt: new Date().toISOString() };
      delete data.workspaces[oldStoreKey];
      await persist();
    }
  }
  await writeFile(marker, JSON.stringify({ workspaceId, oldPath, newPath, merge, targetWorkspaceId: targetId, createdAt: stamp, completed: true, sessions, changed, backup }, null, 2));
  return { workspaceId, oldPath, newPath, merge, targetWorkspaceId: targetId, mergedSessionIds: targetId === undefined ? [] : sessionIds, changed, sessions, backup };
}

/** 原子覆盖 workspace.json（写前做结构校验，失败保留原文件） */
async function rewriteWorkspaceStore(file, mutate) {
  const current = JSON.parse(await readFile(file, 'utf8'));
  const next = mutate(current);
  if (next === undefined) return false;
  const nextText = JSON.stringify(next, null, 2);
  JSON.parse(nextText);
  const temp = `${file}.wsc-tmp-${process.pid}`;
  await writeFile(temp, nextText, { flag: 'wx' });
  await rename(temp, file);
  return true;
}

/** 存储文件位置：$DSH_HOME 或 ~/.dsh 之下 */
export function storeFile() {
  const home = process.env.DSH_HOME?.trim();
  return join(home ? resolve(home) : join(homedir(), '.dsh'), 'storages', 'workspace-change', 'settings.json');
}

const emptyStore = () => ({ version: STORE_VERSION, workspaces: {}, sessions: {}, favorites: {}, hiddenWorkspaces: {}, folders: {}, sessionFolders: {} });

/** 模型选择形状校验（null = 继承默认；undefined = 形状非法） */
export function normalizeModel(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object') return undefined;
  const provider = typeof value.provider === 'string' ? value.provider.trim() : '';
  const model = typeof value.model === 'string' ? value.model.trim() : '';
  if (provider === '' || model === '') return undefined;
  const effort = typeof value.reasoningEffort === 'string' ? value.reasoningEffort.trim() : '';
  return effort === '' ? { provider, model } : { provider, model, reasoningEffort: effort };
}

/** 请求设置校验（对照实时目录） */
export function normalizeRequestedSettings(raw, catalog) {
  const out = { preset: null, permission: null, model: null };
  if (raw === null || raw === undefined) return out;
  if (!isObject(raw)) throw new Error('settings must be an object or null');
  if (raw.preset !== undefined && raw.preset !== null) {
    if (typeof raw.preset !== 'string') throw new Error('settings.preset must be a string or null');
    if (!catalog.presets.some((entry) => entry.id === raw.preset)) throw new Error(`unknown agent preset "${raw.preset}"`);
    out.preset = raw.preset;
  }
  if (raw.permission !== undefined && raw.permission !== null) {
    if (typeof raw.permission !== 'string') throw new Error('settings.permission must be a string or null');
    if (!catalog.permissions.some((entry) => entry.value === raw.permission)) throw new Error(`unknown permission preset "${raw.permission}"`);
    out.permission = raw.permission;
  }
  if (raw.model !== undefined && raw.model !== null) {
    const model = normalizeModel(raw.model);
    if (model === undefined) throw new Error('settings.model must carry provider and model');
    const found = catalog.models.find((entry) => entry.provider === model.provider && entry.model === model.model);
    if (found === undefined) throw new Error(`unknown model "${model.provider}/${model.model}"`);
    if (model.reasoningEffort !== undefined && !(found.efforts ?? []).some((entry) => entry.id === model.reasoningEffort)) {
      throw new Error(`model "${model.model}" has no reasoning effort "${model.reasoningEffort}"`);
    }
    out.model = model;
  }
  return out;
}

/** 优先 DSH 0.3.0-rc.5 的 modelController.catalog()，回退旧 sessionController.modelCatalog() */
export function pickModelCatalogService(ctx) {
  const controller = ctx.get('modelController');
  if (typeof controller?.catalog === 'function') return { catalog: () => controller.catalog() };
  const legacy = ctx.get('sessionController');
  if (typeof legacy?.modelCatalog === 'function') return { modelCatalog: () => legacy.modelCatalog() };
  return undefined;
}

/** 存储归一化：坏记录丢弃，绝不因坏文件崩溃 */
export function normalizeStore(raw) {
  const store = emptyStore();
  if (!isObject(raw)) return store;
  if (isObject(raw.workspaces)) {
    for (const [key, value] of Object.entries(raw.workspaces)) {
      if (!isObject(value)) continue;
      const model = normalizeModel(value.model); // null = 继承默认；undefined = 形状非法，丢弃该记录
      if (model === undefined) continue;
      const resolved = normalizePathKey(value.path) ?? normalizePathKey(key);
      if (resolved === undefined) continue;
      store.workspaces[resolved] = {
        path: typeof value.path === 'string' ? value.path : key,
        preset: typeof value.preset === 'string' ? value.preset : null,
        permission: typeof value.permission === 'string' ? value.permission : null,
        model,
        updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date(0).toISOString(),
      };
    }
  }
  if (isObject(raw.favorites)) {
    for (const [id, value] of Object.entries(raw.favorites)) {
      if (typeof value === 'boolean' && SESSION_ID_PATTERN.test(id)) store.favorites[id] = value;
    }
  }
  if (isObject(raw.hiddenWorkspaces)) {
    for (const [id, value] of Object.entries(raw.hiddenWorkspaces)) {
      if (typeof value === 'boolean' && id !== '') store.hiddenWorkspaces[id] = value;
    }
  }
  // 虚拟文件夹（会话收纳）：只存分组元数据，会话 cwd 与磁盘路径全程不变
  if (isObject(raw.folders)) {
    for (const [id, value] of Object.entries(raw.folders)) {
      if (!isObject(value)) continue;
      const workspaceId = typeof value.workspaceId === 'string' ? value.workspaceId : '';
      const name = normalizeFolderName(value.name);
      if (workspaceId === '' || name === undefined) continue;
      store.folders[id] = {
        id, workspaceId, name,
        createdAt: typeof value.createdAt === 'number' ? value.createdAt : 0,
      };
    }
  }
  if (isObject(raw.sessionFolders)) {
    for (const [sessionId, folderId] of Object.entries(raw.sessionFolders)) {
      if (typeof folderId !== 'string' || folderId === '') continue;
      if (!SESSION_ID_PATTERN.test(sessionId)) continue;
      store.sessionFolders[sessionId] = folderId; // 悬空引用由客户端渲染前过滤
    }
  }
  if (isObject(raw.sessions)) {
    const now = Date.now();
    for (const [id, value] of Object.entries(raw.sessions)) {
      if (!isObject(value)) continue;
      const at = typeof value.at === 'number' ? value.at : 0;
      if (now - at > SESSION_CACHE_TTL_MS) continue;
      store.sessions[id] = { ...value, at };
    }
  }
  return store;
}

/** 虚拟文件夹名字清洗：去首尾空白、压缩内部空白；空串或超 60 字返回 undefined（非法名） */
export function normalizeFolderName(raw) {
  const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  if (name === '' || name.length > 60) return undefined;
  return name;
}

/** 新建文件夹请求校验：工作区必须已注册、名字合法（缺省用默认名）；返回清洗后的名字或抛错 */
export function validateFolderCreate(request, workspaceExists) {
  const workspaceId = typeof request?.workspaceId === 'string' ? request.workspaceId.trim() : '';
  if (workspaceId === '' || !workspaceExists(workspaceId)) throw new Error('workspaceId is invalid');
  const name = normalizeFolderName(request?.name) ?? FOLDER_DEFAULT_NAME;
  return { workspaceId, name };
}

/** 当前值可被工作区值覆盖（不 stomping 用户显式选择） */
export function mayApplyValue(current, globalDefault, lastApplied) {
  if (current === undefined) return true;
  if (globalDefault === undefined) return true;
  if (current === globalDefault) return true;
  return lastApplied !== undefined && current === lastApplied;
}

/**
 * delivery-accepted 事件里的旧会话 id 重定向到新会话 id
 * 性能优化：无命中事件时直接复用原数组，避免复制整个事件日志与逐事件对象分配
 */
export function rewriteSessionReferences(events, sourceSessionId, targetSessionId) {
  let first = -1; // 首个命中事件下标，未命中时保持 -1 以便零分配返回
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    if (event?.type === 'session-log-deepseek/delivery-accepted' && event.data?.sessionId === sourceSessionId) {
      first = i; // 命中即记录位置，后续只从此处开始复制
      break;
    }
  }
  if (first === -1) return events; // 无需改写：复用原数组，省去全量 map/GC
  const out = events.slice(); // 仅在存在命中时浅拷贝数组，未命中项保持原引用
  for (let i = first; i < out.length; i += 1) {
    const event = out[i];
    if (event?.type !== 'session-log-deepseek/delivery-accepted' || event.data?.sessionId !== sourceSessionId) continue;
    out[i] = { ...event, data: { ...event.data, sessionId: targetSessionId } }; // 仅替换命中事件对象
  }
  return out;
}

/**
 * 从事件日志折叠列表摘要投影：title（最后一个 session/title）与 sessionListMetadata（blank/lastPromptAt）
 * 宿主 rc.5 无 coldSnapshot 时，复制出的冷会话没有投影缓存行；广播摘要带上它们，客户端列表行才能立刻显示会话名
 * @param {readonly unknown[]} events 新会话的事件日志
 * @returns {{kind: 'cached', asOfSeq: number, values: {title?: string, sessionListMetadata: {blank: boolean, lastPromptAt: number|null}}}} 列表摘要投影块
 */
export function summaryProjectionsOf(events) {
  let title = null; // 最新标题文本（最后一条 session/title 生效，与宿主 title 投影同规则）
  let lastPromptAt = 0; // 最近人类提示时间
  let blank = true; // 是否尚未开始过一轮
  let maxSeq = 0; // 最大事件序号（asOfSeq 水位）
  for (const event of events ?? []) { // 逐事件折叠
    if (event === null || typeof event !== 'object') continue; // 坏事件跳过
    if (typeof event.seq === 'number' && event.seq > maxSeq) maxSeq = event.seq; // 记录最大序号
    switch (event.type) { // 按类型单次分派，减少每事件对无关类型的重复字符串比较
      case 'turn/start':
        blank = false; // 有回合即非空白
        break;
      case 'user/message':
        if (event.data?.source?.kind === 'user' && typeof event.time === 'number') {
          lastPromptAt = Math.max(lastPromptAt, event.time); // 最近人类消息时间
        }
        break;
      case 'session/title':
        if (typeof event.data?.title === 'string') title = event.data.title; // 最新标题
        break;
      default:
        break;
    }
  }
  const values = { sessionListMetadata: { blank, lastPromptAt: lastPromptAt > 0 ? lastPromptAt : null } }; // 列表元数据投影
  if (title !== null) values.title = title; // 有标题才带 title 键
  return { kind: 'cached', asOfSeq: maxSeq, values }; // cached 块：客户端 applyCached 直接落值
}

/** 向客户端广播新会话（绕过持久化创建的会话不会触发 controller 的 session/created） */
function announceMovedSession(ctx, copy) {
  try {
    const last = copy.events.at(-1);
    // 宿主无 coldSnapshot（0.3.0-rc.5 已移除）时从事件本地折叠 title/sessionListMetadata，供客户端列表立即显示会话名
    const projections = copy.projections !== undefined
      ? { kind: 'cached', asOfSeq: copy.projections.asOfSeq, values: copy.projections.values }
      : summaryProjectionsOf(copy.events);
    const lastPromptAt = projections.values?.sessionListMetadata?.lastPromptAt ?? 0;
    ctx.emit('api-session/added', {
      sessionId: copy.sessionId,
      updatedAt: Math.max(copy.header.createdAt, Number(lastPromptAt) || 0, last?.time ?? 0),
      agentAvailable: false, formatStatus: 'current', running: false, blank: false, cwd: copy.header.cwd,
      ...(copy.header.parentSession === undefined ? {} : { parentSessionId: copy.header.parentSession }),
      ...(copy.header.origin === undefined ? {} : { origin: copy.header.origin }),
      projections,
    });
  } catch { /* 广播失败不影响移动结果 */ }
}

/** 移动会话到目标工作区：完整事件日志复制到新会话（新 cwd），归档原会话；同 cwd 直接挂载 */
export async function moveSessionToWorkspace(ctx, request) {
  const sessionId = typeof request?.sessionId === 'string' ? request.sessionId.trim() : '';
  const workspaceId = typeof request?.workspaceId === 'string' ? request.workspaceId.trim() : '';
  if (!SESSION_ID_PATTERN.test(sessionId)) throw new Error('sessionId is invalid');
  if (workspaceId === '') throw new Error('workspaceId is required');
  const registry = ctx.get('workspaceRegistry');
  const target = registry?.get?.(workspaceId);
  if (target === undefined) throw new Error(`workspace "${workspaceId}" does not exist`);
  if (registry?.archivedSessionIds?.includes?.(sessionId) === true) throw new Error('this session is archived; restore it before moving');
  let snapshot;
  try { snapshot = await ctx.sessionQuery.readSession(sessionId); }
  catch { throw new Error(`session "${sessionId}" does not exist`); }
  const source = snapshot?.session;
  if (source?.origin === 'subagent') throw new Error('a subagent session cannot be moved');
  if ((snapshot?.events?.length ?? 0) === 0) throw new Error('this session has no history yet; start a new conversation in the target workspace instead');
  if (typeof source?.cwd !== 'string' || source.cwd === '') throw new Error('this session records no starting directory, so it cannot be placed in a workspace');
  const targetInfo = await stat(target.path).catch(() => undefined);
  if (targetInfo === undefined || !targetInfo.isDirectory()) throw new Error(`the target workspace directory "${target.path}" is not available`);
  const accounted = (registry.list?.() ?? []).find((row) => (row.sessionIds ?? []).includes(sessionId));
  if (accounted !== undefined && accounted.id === target.id) throw new Error('this session is already in that workspace');
  const sourcePath = await realpath(source.cwd).catch(() => undefined);
  if (sourcePath === target.path) {
    try { await target.attachSession(sessionId); }
    catch (error) { throw new Error(`the session could not be attached to that workspace: ${error instanceof Error ? error.message : String(error)}`); }
    return { sessionId, workspaceId: target.id, copied: false };
  }
  const pinned = registry.pinnedSessionIds?.includes?.(sessionId) === true;
  const activity = await ctx.waterfall?.('workspace/session-activity', { sessionId }, () => Promise.resolve([])).catch(() => []);
  if (Array.isArray(activity) && activity.length > 0) throw new Error('this session still has running work; retry after it finishes');
  const copySessionId = `session-${randomUUID()}`;
  const header = {
    version: source.version, id: copySessionId, createdAt: Date.now(), cwd: target.path,
    ...(source.parentSession === undefined ? {} : { parentSession: source.parentSession }),
    isSeeded: source.isSeeded,
    ...(source.origin === undefined ? {} : { origin: source.origin }),
    ...(source.delegationDepth === undefined ? {} : { delegationDepth: source.delegationDepth }),
    ...(source.agentPreset === undefined ? {} : { agentPreset: source.agentPreset }),
  };
  const events = rewriteSessionReferences(snapshot.events, String(source.id), copySessionId);
  const inheritedEventCount = snapshot.inheritedEventCount ?? 0;
  let copy;
  try {
    const handle = await ctx.sessionPersistence.create(header, { inheritedEventCount });
    try {
      // 新会话事件日志必须完整写入（无命中改写也不能跳过 append），仅省去 rewrite 的全量数组拷贝
      if (events.length > 0) await handle.append(events);
      await handle.flush();
    } finally {
      await handle.close().catch(() => {});
    }
    let projections;
    const cache = ctx.get('sessionProjectionCache');
    if (cache !== undefined && typeof cache.coldSnapshot === 'function') {
      try { projections = cache.coldSnapshot(header, inheritedEventCount, events); } catch {}
    }
    copy = { sessionId: copySessionId, header, events, projections };
    await target.attachSession(copySessionId);
    const current = await ctx.sessionQuery.readSession(sessionId);
    if (current?.events?.length !== snapshot.events.length || current.events.at(-1)?.seq !== snapshot.events.at(-1)?.seq) {
      throw new Error('the original changed during the copy and was not archived');
    }
    await registry.archiveSession(sessionId);
    if (pinned) { try { await registry.pinSession(copySessionId); } catch {} }
    announceMovedSession(ctx, copy);
    return { sessionId: copySessionId, workspaceId: target.id, copied: true };
  } catch (error) {
    if (copy !== undefined) announceMovedSession(ctx, copy);
    throw new Error(`the session could not be moved: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/* ---------------- 归档管理 / 删除 / 孤儿 / 缓存 ---------------- */

/** 闲置归档候选：保护收藏/当前/打开中/运行中/等待交互的会话 */
export function idleArchiveCandidate(session, options) {
  const days = Number(options?.days);
  if (!Number.isInteger(days) || days < 1 || days > 36500) return false;
  if (options.favorites.has(session?.id) || session?.id === options.currentId) return false;
  if ((session?.retainedBy?.mainView ?? 0) > 0) return false;
  if (session?.running || (session?.runningSubagentCount ?? 0) > 0 || session?.pendingInteraction != null || options.pending?.has(session?.id)) return false;
  const updated = typeof session?.updatedAt === 'number' ? session.updatedAt : Date.parse(session?.updatedAt ?? '');
  return Number.isFinite(updated) && updated <= (options.now ?? Date.now()) - days * 86_400_000;
}

/** 批量执行（单项失败跳过，返回明细） */
async function runSessionBatch(ids, operate, options) {
  const requested = [...new Set((ids ?? []).filter((id) => typeof id === 'string' && SESSION_ID_PATTERN.test(id)))];
  const result = { requested, succeeded: [], skipped: [], failures: [] };
  const report = () => options?.onProgress?.({ total: requested.length, done: result.succeeded.length + result.skipped.length + result.failures.length });
  report();
  for (const id of requested) {
    try { (await operate(id) ? result.succeeded : result.skipped).push(id); }
    catch (error) { result.failures.push({ sessionId: id, message: error instanceof Error ? error.message : String(error) }); }
    report();
  }
  try { await options?.refresh?.(); } catch {}
  return result;
}

/** 批次操作准入：删除不限归档态（未归档会话也可右键永久删除），归档/恢复仍按各自状态守卫 */
export function canOrganizeSession(kind, id, archived, snapshot) {
  if (kind === 'delete') return snapshot.byId?.[id] !== undefined;
  if (kind === 'archive') return !archived.includes(id) && snapshot.byId?.[id] !== undefined;
  if (kind === 'restore') return archived.includes(id);
  return false;
}

/**
 * 宿主侧真实会话清单快照（{byId, ids}）：
 * 宿主 ctx.get('sessions') 是 SessionStore，list() 是方法、没有 getSnapshot()，
 * 因此不能用客户端的 list.getSnapshot()；改为从 sessionQuery.listSessions() 构建。
 */
export async function hostSessionSnapshot(ctx) {
  const byId = {};
  const query = ctx.get('sessionQuery');
  if (typeof query?.listSessions === 'function') {
    try {
      for (const record of await query.listSessions()) {
        const id = record?.header?.id;
        if (typeof id === 'string') byId[id] = { id, header: record.header, live: record.live === true };
      }
    } catch (error) { warn(`sessionQuery.listSessions unavailable: ${String(error)}`); }
  }
  if (Object.keys(byId).length === 0) {
    const persistence = ctx.get('sessionPersistence');
    if (typeof persistence?.list === 'function') {
      try {
        for (const row of await persistence.list()) {
          const id = row?.header?.id;
          if (typeof id === 'string') byId[id] = { id, header: row.header, live: false, location: row.location };
        }
      } catch (error) { warn(`sessionPersistence.list unavailable: ${String(error)}`); }
    }
  }
  return { byId, ids: Object.keys(byId) };
}

/** 归档 / 恢复 / 删除 批次统一入口 */
async function organizeSessions(ctx, request) {
  const kind = request?.kind;
  if (!['archive', 'restore', 'delete'].includes(kind)) throw new Error('unknown batch operation');
  const registry = ctx.get('workspaceRegistry');
  const snapshot = await hostSessionSnapshot(ctx);
  const archived = registry?.archivedSessionIds ?? [];
  return await runSessionBatch(request.sessionIds, async (id) => {
    if (!canOrganizeSession(kind, id, archived, snapshot)) return false;
    if (kind === 'archive') await registry.archiveSession(id);
    else if (kind === 'delete') await deleteSession(ctx, id, snapshot); // 复用已取快照，避免重复遍历会话清单
    else await registry.unarchiveSession(id);
    return true;
  });
}

/** 永久删除会话：flush → 摘除登记 → 投影缓存 → 级联子代理 → 清工件 → 清收藏 → 广播 */
export async function deleteSession(ctx, sessionId, snapshot) {
  if (!SESSION_ID_PATTERN.test(sessionId)) throw new Error('sessionId is invalid');
  const sessions = ctx.get('sessions');
  const cache = ctx.get('sessionProjectionCache');
  // 宿主 SessionStore：flush 后按 liveEntryFor + detachEntered 摘除，触发 session/disposed → api-session/removed
  const live = typeof sessions?.get === 'function' ? sessions.get(sessionId) : undefined;
  if (live !== undefined) {
    try { if (typeof sessions.flush === 'function') await sessions.flush(live); }
    catch (error) { ctx.logger?.warn?.(`delete: flush failed: ${String(error)}`); }
    try {
      const entry = typeof sessions.liveEntryFor === 'function' ? sessions.liveEntryFor(live) : undefined;
      if (entry !== undefined && typeof sessions.detachEntered === 'function') sessions.detachEntered(entry);
    } catch (error) { ctx.logger?.warn?.(`delete: detach failed: ${String(error)}`); }
  }
  try { if (cache?.requireTable?.delete) await cache.requireTable().delete(sessionId); }
  catch (error) { ctx.logger?.warn?.(`delete: projection cache failed: ${String(error)}`); }
  // 级联删除子代理（parentSession 指向本会话）；优先复用调用方快照，独立调用时才重新获取
  const cascadeSnapshot = snapshot ?? await hostSessionSnapshot(ctx);
  for (const id of cascadeSnapshot.ids) {
    const header = cascadeSnapshot.byId[id]?.header;
    if (header?.parentSession !== sessionId || header?.origin !== 'subagent') continue;
    try {
      const childLive = typeof sessions?.get === 'function' ? sessions.get(id) : undefined;
      if (childLive !== undefined && typeof sessions?.liveEntryFor === 'function' && typeof sessions?.detachEntered === 'function') {
        sessions.detachEntered(sessions.liveEntryFor(childLive));
      }
      if (cache?.requireTable?.delete) await cache.requireTable().delete(id);
    } catch (error) { ctx.logger?.warn?.(`delete: cascade child ${id} failed: ${String(error)}`); }
  }
  // 清磁盘工件：sessionPersistence.list() 返回 location.path（绝对路径），仅删除属于本 sessionId 的工件
  try {
    const persistence = ctx.get('sessionPersistence');
    const locations = typeof persistence?.list === 'function' ? await persistence.list() : [];
    for (const row of locations) {
      const target = row?.location?.path;
      if (row?.header?.id !== sessionId || typeof target !== 'string' || target === '') continue;
      await rm(target, { recursive: true, force: true });
    }
  } catch (error) { ctx.logger?.warn?.(`delete: artifacts removal failed: ${String(error)}`); }
  // 从工作区与归档集摘除，避免重启后残留幽灵行
  try {
    const registry = ctx.get('workspaceRegistry');
    for (const ws of registry?.list?.() ?? []) {
      if ((ws.sessionIds ?? []).includes(sessionId) && typeof ws.detachSession === 'function') {
        await ws.detachSession(sessionId);
      }
    }
    if (typeof registry?.setState === 'function') {
      const state = registry.requireState?.();
      if (state?.archivedSessionIds?.includes(sessionId)) {
        await registry.setState({
          ...state,
          archivedSessionIds: state.archivedSessionIds.filter((id) => id !== sessionId),
          pinnedSessionIds: (state.pinnedSessionIds ?? []).filter((id) => id !== sessionId),
        });
      }
    }
  } catch {}
  try { const data = await store(); delete data.favorites[sessionId]; await persist(); } catch {}
  try { ctx.emit('api-session/removed', sessionId); } catch {}
}

/** 孤儿子代理检测：母会话已不存在的 subagent 会话 */
async function discoverOrphanSubagents(ctx) {
  const snapshot = ctx.get('sessions')?.list?.getSnapshot?.() ?? { byId: {}, ids: [] };
  const known = new Set(snapshot.ids ?? []);
  const orphans = [];
  for (const id of snapshot.ids ?? []) {
    const session = snapshot.byId?.[id];
    const header = session?.header;
    if (header?.origin !== 'subagent' || header?.parentSession === undefined) continue;
    if (known.has(header.parentSession)) continue;
    orphans.push({ sessionId: id, parentSessionId: header.parentSession, title: session?.title?.trim() || '(未命名子代理)' });
  }
  return orphans;
}

// —— 存储：内存缓存 + 串行原子落盘 ——
let database = null;
let storePromise = null;
let saveChain = Promise.resolve();

function store() {
  storePromise ??= readStore()
    .then((loaded) => (database = loaded))
    .catch((error) => {
      warn(`failed to read store, starting empty: ${String(error)}`);
      return (database = emptyStore());
    });
  return storePromise;
}

async function readStore() {
  let text;
  try { text = await readFile(storeFile(), 'utf8'); }
  catch (error) {
    if (error?.code === 'ENOENT') return emptyStore();
    throw error;
  }
  try { return normalizeStore(JSON.parse(text)); }
  catch (error) { warn(`store is not valid JSON, starting empty: ${String(error)}`); return emptyStore(); }
}

function persist() {
  saveChain = saveChain.then(async () => {
    const data = await store();
    const file = storeFile();
    await mkdir(resolve(file, '..'), { recursive: true });
    const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temporary, JSON.stringify(data, null, 2), 'utf8');
    await rename(temporary, file);
  }).catch((error) => { warn(`failed to persist store: ${String(error)}`); });
  return saveChain;
}

/** 重建缺失的列表缓存（冷快照） */
async function rebuildSessionCache(ctx, request) {
  const snapshot = ctx.get('sessions')?.list?.getSnapshot?.() ?? { byId: {}, ids: [] };
  const ids = Array.isArray(request?.sessionIds) && request.sessionIds.length > 0 ? request.sessionIds : (snapshot.ids ?? []);
  const rebuilt = [];
  const failures = [];
  const cache = ctx.get('sessionProjectionCache');
  const persistence = ctx.get('sessionPersistence');
  for (const sessionId of ids) {
    if (!SESSION_ID_PATTERN.test(sessionId)) { failures.push({ sessionId, message: 'invalid sessionId' }); continue; }
    try {
      if (persistence?.open === undefined || cache?.coldSnapshot === undefined) { failures.push({ sessionId, message: 'cache backend unavailable' }); continue; }
      const handle = await persistence.open(sessionId, 'read');
      try {
        const events = typeof handle.read === 'function' ? (await handle.read(0)).events ?? [] : [];
        const header = handle.header ?? snapshot.byId?.[sessionId]?.header;
        await cache.coldSnapshot(header, handle.inheritedEventCount ?? 0, events);
        rebuilt.push(sessionId);
      } finally { await handle.close().catch(() => {}); }
    } catch (error) { failures.push({ sessionId, message: error instanceof Error ? error.message : String(error) }); }
  }
  return { rebuilt, failures };
}

/* ---------------- 插件入口 ---------------- */

export function apply(ctx) {
  let presetCache;
  let presetCacheAt = 0;
  const modelIndex = new Map(); // "provider\0model" → 力度集合
  const modelOverrides = new Map(); // agent.id → 清理函数

  const entryForCwd = (cwd) => {
    const key = normalizePathKey(cwd);
    return key === undefined ? undefined : database.workspaces[key];
  };

  function rememberApplied(sessionId, value) {
    database.sessions ??= {};
    database.sessions[sessionId] = { ...value, at: Date.now() };
    if (Object.keys(database.sessions).length > SESSION_CACHE_LIMIT) {
      const entries = Object.entries(database.sessions).sort((a, b) => b[1].at - a[1].at);
      for (const [id] of entries.slice(SESSION_CACHE_LIMIT)) delete database.sessions[id];
    }
    void persist();
  }

  // —— 目录（供校验与编辑器） ——
  async function presetCatalog(force = false) {
    if (presetCache !== undefined && !force && Date.now() - presetCacheAt < 30_000) return presetCache;
    const service = ctx.get('agentPresets');
    if (service === undefined) { presetCache = { presets: [], defaultPreset: undefined }; presetCacheAt = Date.now(); return presetCache; }
    try {
      let roster;
      try { roster = await service.remoteExportList(); } catch { roster = { presets: await service.list() }; }
      const presets = (roster?.presets ?? []).map((row) => ({ id: row.id, name: row.name ?? row.id, ...(row.isDefault === true ? { isDefault: true } : {}) }));
      presetCache = { presets, defaultPreset: presets.find((row) => row.isDefault)?.id };
    } catch (error) {
      warn(`preset catalog unavailable: ${String(error)}`);
      presetCache = { presets: [], defaultPreset: undefined };
    }
    presetCacheAt = Date.now();
    return presetCache;
  }

  function permissionCatalog() {
    const service = ctx.get('permissionPresets');
    if (service === undefined) return { permissions: [], defaultPermission: undefined };
    try {
      const catalog = service.catalog();
      return {
        permissions: (catalog.options ?? []).map((option) => ({ value: option.value, name: option.name ?? option.value })),
        defaultPermission: catalog.defaultPreset,
      };
    } catch (error) {
      warn(`permission catalog unavailable: ${String(error)}`);
      return { permissions: [], defaultPermission: undefined };
    }
  }

  async function modelCatalog() {
    const service = pickModelCatalogService(ctx);
    if (service === undefined) return { models: [], defaultModel: undefined };
    try {
      const catalog = await (service.catalog ? service.catalog() : service.modelCatalog());
      const models = [];
      for (const group of catalog?.groups ?? []) {
        for (const model of group.models ?? []) {
          models.push({
            provider: group.id, providerName: group.name ?? group.id, model: model.id, name: model.name ?? model.id,
            efforts: (model.reasoning?.efforts ?? []).map((effort) => ({ id: effort.id, name: effort.name ?? effort.id })),
            ...(model.reasoning?.defaultEffort === undefined ? {} : { defaultEffort: model.reasoning.defaultEffort }),
          });
        }
      }
      const selected = ctx.get('agentDefaultModel')?.currentSelection?.();
      const defaultModel = selected !== undefined && selected !== null
        ? { provider: selected.provider, model: selected.model, ...(selected.reasoningEffort === undefined ? {} : { reasoningEffort: selected.reasoningEffort }) }
        : undefined;
      return { models, defaultModel };
    } catch (error) {
      warn(`model catalog unavailable: ${String(error)}`);
      return { models: [], defaultModel: undefined };
    }
  }

  async function refreshModelIndex() {
    const { models } = await modelCatalog();
    modelIndex.clear();
    for (const model of models) modelIndex.set(`${model.provider}\u0000${model.model}`, new Set((model.efforts ?? []).map((effort) => effort.id)));
    return models;
  }

  async function buildCatalog() {
    const [presets, permissions, modelInfo] = await Promise.all([presetCatalog(true), Promise.resolve(permissionCatalog()), modelCatalog()]);
    const data = await store();
    const workspaces = [];
    try {
      for (const workspace of ctx.get('workspaceRegistry')?.list?.() ?? []) {
        const key = normalizePathKey(workspace.path);
        const entry = key === undefined ? undefined : data.workspaces[key];
        workspaces.push({
          workspaceId: String(workspace.id),
          title: workspace.title ?? workspace.path,
          path: workspace.path,
          hidden: data.hiddenWorkspaces[String(workspace.id)] === true,
          sessionIds: [...(workspace.sessionIds ?? [])],
          settings: entry === undefined ? { preset: null, permission: null, model: null } : {
            preset: entry.preset !== null && presets.presets.some((row) => row.id === entry.preset) ? entry.preset : null,
            permission: entry.permission !== null && permissions.permissions.some((row) => row.value === entry.permission) ? entry.permission : null,
            model: entry.model,
          },
          configured: entry !== undefined,
        });
      }
    } catch (error) { warn(`workspace catalog unavailable: ${String(error)}`); }
    return {
      workspaces,
      hiddenWorkspaceIds: Object.keys(data.hiddenWorkspaces),
      favoriteSessionIds: Object.keys(data.favorites),
      archivedSessionIds: [...(ctx.get('workspaceRegistry')?.archivedSessionIds ?? [])],
      presets: presets.presets, defaultPreset: presets.defaultPreset,
      permissions: permissions.permissions, defaultPermission: permissions.defaultPermission,
      models: modelInfo.models, defaultModel: modelInfo.defaultModel,
      storePath: storeFile(),
    };
  }

  // —— 会话继承 ——
  const isBlank = (session) => {
    try { return !session.ownEvents().some((event) => event.type === 'turn/start'); } catch { return false; }
  };
  const agentPresetOf = (session) => {
    try { return ctx.get('sessionProjections')?.stateOf?.(session, 'agentPreset'); } catch { return undefined; }
  };
  const pendingModelOf = (session) => {
    try { return ctx.get('sessionProjections')?.stateOf?.(session, 'modelSelection')?.pending; } catch { return undefined; }
  };
  const sameModelSelection = (left, right) => left !== undefined && left !== null && right !== undefined && right !== null
    && left.provider === right.provider && left.model === right.model
    && (left.reasoningEffort ?? undefined) === (right.reasoningEffort ?? undefined);
  const modelSelectionOf = (selection) => ({
    provider: selection.provider, model: selection.model,
    ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
  });

  async function modelIsKnown(selection) {
    const key = `${selection.provider}\u0000${selection.model}`;
    if (modelIndex.size === 0) { await refreshModelIndex(); if (modelIndex.size === 0) return true; } // 目录空则放行
    if (modelIndex.has(key)) return true;
    await refreshModelIndex();
    return modelIndex.size === 0 || modelIndex.has(key);
  }

  /** 把工作区模型记为空白会话的待定选择（标准 model/selection 事件） */
  function syncSessionModelSelection(session, entry, last, modelKnown = true) {
    const pending = pendingModelOf(session);
    if (entry.model === null || entry.model === undefined) return { pending, applied: false };
    if (!modelKnown) return { pending, applied: false };
    const shouldApply = pending === undefined
      || (last?.model !== undefined && sameModelSelection(pending, last.model) && !sameModelSelection(pending, entry.model));
    if (!shouldApply) return { pending, applied: false }; // 用户显式选择保留
    session.append('model/selection', modelSelectionOf(entry.model));
    return { pending: modelSelectionOf(entry.model), applied: true };
  }

  /** 为 Agent 安装一次性模型请求覆盖（首次请求生效后自动失效） */
  function installModelOverride(agent) {
    if (modelOverrides.has(agent.id)) return;
    const session = agent.session;
    const decide = () => {
      try {
        if (session.requestHeader() !== undefined) return undefined; // 已发过请求不再覆盖
        const selected = entryForCwd(session.header.cwd)?.model;
        if (selected === undefined || selected === null) return undefined;
        const pending = pendingModelOf(session);
        if (pending !== undefined && !sameModelSelection(pending, selected)) return undefined;
        if (modelIndex.size > 0) {
          const efforts = modelIndex.get(`${selected.provider}\u0000${selected.model}`);
          if (efforts !== undefined && selected.reasoningEffort !== undefined && !efforts.has(selected.reasoningEffort)) {
            return { provider: selected.provider, model: selected.model }; // 力度不支持则只覆盖模型
          }
        }
        return selected;
      } catch { return undefined; }
    };
    const disposeAssembly = agent.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
      const selected = decide();
      const assembled = await next();
      if (selected === undefined) return assembled;
      return { ...assembled, variables: { ...assembled.variables, provider: selected.provider, model: selected.model } };
    }, { prepend: true });
    const disposeRequest = agent.ctx.on('agent/request', async (_payload, next) => {
      const selected = decide();
      const resolved = await next();
      if (selected === undefined) return resolved;
      const { reasoningEffort: _inherited, ...rest } = resolved;
      return {
        ...rest, provider: selected.provider, model: selected.model,
        ...(selected.reasoningEffort === undefined ? {} : { reasoningEffort: selected.reasoningEffort }),
      };
    }, { prepend: true });
    const dispose = () => {
      try { disposeAssembly(); } catch {}
      try { disposeRequest(); } catch {}
    };
    modelOverrides.set(agent.id, dispose);
    try {
      agent.ctx.effect(() => { dispose(); modelOverrides.delete(agent.id); }, 'workspace-change: first-request model override');
    } catch (error) { warn(`could not scope the model override: ${String(error)}`); }
  }

  /** 把工作区设置应用到某个空白普通会话（幂等） */
  async function applyToAgent(agent, reason = 'created') {
    const session = agent.session;
    const header = session.header;
    if (header.origin === 'subagent' || header.parentSession !== undefined || !isBlank(session)) return false;
    const data = await store();
    const entry = entryForCwd(header.cwd);
    if (entry === undefined) return false;
    const last = data.sessions?.[session.id];
    let changed = false;

    const presets = ctx.get('agentPresets');
    if (presets !== undefined) {
      try {
        const catalog = await presetCatalog(); // 使用 30 秒缓存，避免批量创建 agent 时逐个强制刷新远程目录
        const target = entry.preset ?? catalog.defaultPreset;
        const current = agentPresetOf(session);
        if (typeof target === 'string' && target !== '' && current !== target && mayApplyValue(current, catalog.defaultPreset, last?.preset)) {
          await presets.select(agent, target);
          changed = true;
        }
      } catch (error) { warn(`preset apply failed for ${session.id}: ${String(error)}`); }
    }

    const permissions = ctx.get('permissionPresets');
    if (permissions !== undefined) {
      try {
        const fallback = permissions.defaultPreset;
        const target = entry.permission ?? fallback;
        const current = permissions.current(session);
        if (typeof target === 'string' && target !== '' && target !== 'custom' && current !== target && mayApplyValue(current, fallback, last?.permission)) {
          permissions.set(session, target);
          changed = true;
        }
      } catch (error) { warn(`permission apply failed for ${session.id}: ${String(error)}`); }
    }

    let appliedModel;
    let modelKnown = true;
    if (entry.model !== null && entry.model !== undefined) {
      modelKnown = await modelIsKnown(entry.model);
      if (!modelKnown) warn(`model ${entry.model.provider}/${entry.model.model} not in catalog; keeping session model`);
      else installModelOverride(agent);
    }
    try {
      const synced = syncSessionModelSelection(session, entry, last, modelKnown);
      if (synced.applied) { appliedModel = synced.pending; changed = true; }
    } catch (error) { warn(`model selection record failed for ${session.id}: ${String(error)}`); }

    const next = {};
    const presetNow = agentPresetOf(session);
    if (presetNow !== undefined) next.preset = presetNow;
    try {
      const permissionNow = ctx.get('permissionPresets')?.current?.(session);
      if (permissionNow !== undefined && permissionNow !== 'custom') next.permission = permissionNow;
    } catch {}
    if (appliedModel !== undefined) next.model = appliedModel;
    rememberApplied(session.id, last === undefined ? next : { ...last, ...next }); // 增量记应用缓存
    return changed;
  }

  // —— 事件与启动 ——
  ctx.on('agent/created', ({ agent }) => { void applyToAgent(agent, 'created').catch((error) => warn(`agent/created hook failed: ${String(error)}`)); });
  ctx.on('agent/disposed', ({ agent }) => {
    modelOverrides.get(agent.id)?.();
    modelOverrides.delete(agent.id);
  });
  ctx.on('llm/adapters-updated', () => { void refreshModelIndex(); });
  void (async () => {
    await store();
    await refreshModelIndex();
    for (const agent of ctx.get('agents')?.list?.() ?? []) void applyToAgent(agent, 'startup').catch(() => {});
  })();

  // —— 保存后的会话应用 ——
  async function applyToWorkspaceBlankSessions(workspacePath) {
    const key = normalizePathKey(workspacePath);
    if (key === undefined) return 0;
    let applied = 0;
    for (const agent of ctx.get('agents')?.list?.() ?? []) {
      try {
        if (normalizePathKey(agent.session.header.cwd) !== key) continue;
        if (await applyToAgent(agent, 'workspace-change-saved')) applied += 1;
      } catch (error) { warn(`applying to session ${agent.id} failed: ${String(error)}`); }
    }
    return applied;
  }

  /** 对某工作区所有已打开会话强制切模型（保存工作区模型 = 显式意图；preset/权限不动） */
  async function applyModelToLiveSessions(workspacePath, model) {
    if (model === null || model === undefined) return 0;
    const key = normalizePathKey(workspacePath);
    if (key === undefined) return 0;
    let switched = 0;
    for (const agent of ctx.get('agents')?.list?.() ?? []) {
      try {
        const session = agent.session;
        if (normalizePathKey(session.header.cwd) !== key) continue;
        const pending = pendingModelOf(session);
        if (pending !== undefined && pending.provider === model.provider && pending.model === model.model
          && (pending.reasoningEffort ?? undefined) === (model.reasoningEffort ?? undefined)) continue; // 幂等
        session.append('model/selection', modelSelectionOf(model));
        rememberApplied(session.id, { model, at: Date.now() });
        switched += 1;
      } catch (error) { warn(`switching model for session ${agent.id} failed: ${String(error)}`); }
    }
    return switched;
  }

  // —— API 分发 ——
  async function dispatch(method, payload) {
    const request = payload !== null && typeof payload === 'object' ? payload : {};
    if (method === 'catalog') return await buildCatalog();
    if (method === 'save') {
      const workspaceId = typeof request.workspaceId === 'string' ? request.workspaceId.trim() : '';
      if (workspaceId === '') throw new ApiError('bad-request', 'workspaceId is required');
      const workspace = (ctx.get('workspaceRegistry')?.list?.() ?? []).find((row) => String(row.id) === workspaceId);
      if (workspace === undefined) throw new ApiError('workspace/not-found', `workspace "${workspaceId}" was not found`);
      // 单次构建目录供校验与返回，保存后仅增量更新该工作区条目，避免二次全量目录构建
      const catalog = await buildCatalog();
      let normalized;
      try { normalized = normalizeRequestedSettings(request.settings, catalog); }
      catch (error) { throw new ApiError('bad-request', error instanceof Error ? error.message : String(error)); }
      const key = normalizePathKey(workspace.path);
      if (key === undefined) throw new ApiError('bad-request', 'workspace path is not usable');
      const data = await store();
      if (normalized.preset === null && normalized.permission === null && normalized.model === null) delete data.workspaces[key];
      else data.workspaces[key] = { workspaceId, path: workspace.path, ...normalized, updatedAt: new Date().toISOString() };
      await persist();
      await refreshModelIndex();
      // 保存可能改变 preset 选择，作废旧 preset 缓存，保证后续新建 agent 立刻看到新目录
      presetCacheAt = 0;
      const applied = await applyToWorkspaceBlankSessions(workspace.path);
      const switched = await applyModelToLiveSessions(workspace.path, normalized.model);
      // 仅更新本次保存的工作区行，其余目录字段（预设/权限/模型/收藏等）原样复用
      const updated = catalog.workspaces.map((row) => row.workspaceId === workspaceId
        ? {
          ...row,
          settings: normalized,
          configured: normalized.preset !== null || normalized.permission !== null || normalized.model !== null,
        }
        : row);
      return { catalog: { ...catalog, workspaces: updated }, applied, switched };
    }
    if (method === 'change-workspace-path') return await relocateWorkspacePath(ctx, request);
    if (method === 'load-models') {
      const provider = typeof request.provider === 'string' ? request.provider.trim() : '';
      if (provider === '') throw new ApiError('bad-request', 'provider is required');
      const llm = ctx.get('llm');
      if (llm === undefined || typeof llm.listModels !== 'function') throw new ApiError('service-unavailable', 'llm service unavailable');
      let models;
      try { models = await llm.listModels(provider); }
      catch (error) { throw new ApiError('provider-load-failed', error instanceof Error ? error.message : String(error)); }
      const listed = [];
      for (const model of models ?? []) {
        const entry = { id: model.id, name: model.name ?? model.id };
        try {
          const info = typeof llm.resolveModelInfo === 'function' ? await llm.resolveModelInfo(provider, model.id) : undefined;
          if (info?.reasoning !== undefined) entry.reasoning = info.reasoning;
        } catch {}
        listed.push(entry);
      }
      return { provider, models: listed };
    }
    if (method === 'move-session') return await moveSessionToWorkspace(ctx, request);
    if (method === 'organize') return await organizeSessions(ctx, request);
    if (method === 'favorites') {
      if (request.set === undefined) return { favoriteSessionIds: Object.keys((await store()).favorites) };
      const id = typeof request.sessionId === 'string' ? request.sessionId.trim() : '';
      if (!SESSION_ID_PATTERN.test(id)) throw new Error('sessionId is invalid');
      const data = await store();
      if (request.set === true) data.favorites[id] = true; else delete data.favorites[id];
      await persist();
      return { favoriteSessionIds: Object.keys(data.favorites) };
    }
    if (method === 'hidden-workspaces') {
      if (request.hide === undefined) return { hiddenWorkspaceIds: Object.keys((await store()).hiddenWorkspaces) };
      const id = typeof request.workspaceId === 'string' ? request.workspaceId.trim() : '';
      if (id === '') throw new Error('workspaceId is required');
      const data = await store();
      if (request.hide === true) data.hiddenWorkspaces[id] = true; else delete data.hiddenWorkspaces[id];
      await persist();
      return { hiddenWorkspaceIds: Object.keys(data.hiddenWorkspaces) };
    }
    if (method === 'orphans') return { orphans: await discoverOrphanSubagents(ctx) };
    if (method === 'folders') {
      const data = await store();
      const action = typeof request.action === 'string' ? request.action : 'list';
      if (action === 'list') return { folders: Object.values(data.folders), sessionFolders: data.sessionFolders };
      if (action === 'create') {
        const { workspaceId, name } = validateFolderCreate(request, (id) => (ctx.get('workspaceRegistry')?.list?.() ?? []).some((row) => String(row.id) === id));
        const folder = { id: randomUUID(), workspaceId, name, createdAt: Date.now() };
        data.folders[folder.id] = folder;
        await persist();
        return { folders: Object.values(data.folders), sessionFolders: data.sessionFolders };
      }
      if (action === 'rename') {
        const folderId = typeof request.folderId === 'string' ? request.folderId.trim() : '';
        const name = normalizeFolderName(request.name);
        if (folderId === '' || data.folders[folderId] === undefined || name === undefined) throw new Error('folderId/name is invalid');
        data.folders[folderId].name = name;
        await persist();
        return { folders: Object.values(data.folders), sessionFolders: data.sessionFolders };
      }
      if (action === 'delete') {
        const folderId = typeof request.folderId === 'string' ? request.folderId.trim() : '';
        if (folderId === '' || data.folders[folderId] === undefined) throw new Error('folderId is invalid');
        delete data.folders[folderId];
        for (const [sessionId, assigned] of Object.entries(data.sessionFolders)) {
          if (assigned === folderId) delete data.sessionFolders[sessionId]; // 只解散归属，不碰会话
        }
        await persist();
        return { folders: Object.values(data.folders), sessionFolders: data.sessionFolders };
      }
      if (action === 'assign') {
        const sessionId = typeof request.sessionId === 'string' ? request.sessionId.trim() : '';
        const folderId = typeof request.folderId === 'string' ? request.folderId.trim() : '';
        if (!SESSION_ID_PATTERN.test(sessionId)) throw new Error('sessionId is invalid');
        if (folderId !== '' && data.folders[folderId] === undefined) throw new Error('folderId is invalid');
        if (folderId === '') delete data.sessionFolders[sessionId]; // folderId 为空串 = 移出文件夹
        else data.sessionFolders[sessionId] = folderId;
        await persist();
        return { folders: Object.values(data.folders), sessionFolders: data.sessionFolders };
      }
      throw new ApiError('bad-request', `unknown folders action "${action}"`);
    }
    if (method === 'cache-rebuild') return await rebuildSessionCache(ctx, request);
    if (method === 'open-path') { // 客户端徽章点击：在系统文件管理器中打开工作区目录
      const raw = typeof request.path === 'string' ? request.path.trim() : '';
      if (raw === '') throw new ApiError('bad-request', 'path is required');
      const key = normalizePathKey(raw);
      if (key === undefined) throw new ApiError('bad-request', 'path is not usable');
      const workspace = (ctx.get('workspaceRegistry')?.list?.() ?? []).find((row) => normalizePathKey(row.path) === key);
      if (workspace === undefined) throw new ApiError('path/not-allowed', 'path is not a registered workspace');
      const st = await stat(workspace.path).catch(() => undefined);
      if (st === undefined || !st.isDirectory()) throw new ApiError('path/not-found', 'workspace directory does not exist');
      const cmd = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
      const child = spawn(cmd, [workspace.path], { detached: true, stdio: 'ignore' });
      child.unref();
      return { opened: workspace.path };
    }
    throw new ApiError('not-found', `unknown workspace-change API method "${method}"`, 404);
  }

  const routes = [
    'catalog', 'save', 'change-workspace-path', 'load-models', 'move-session', 'organize', 'favorites',
    'hidden-workspaces', 'orphans', 'folders', 'cache-rebuild', 'open-path',
  ].map((method) => ({ method, path: `${API_PREFIX}/${method}` }));

  const connection = ctx.get('connection');
  if (connection?.fetch?.register !== undefined) {
    ctx.effect(() => {
      const disposers = routes.map((route) => connection.fetch.register({
        path: route.path, methods: ['POST'], requestBody: 'buffered',
        fetch: async (request) => {
          try { return jsonResponse(await dispatch(route.method, await readWebJson(request))); }
          catch (error) { return errorResponse(error); }
        },
      }));
      return async () => { await Promise.allSettled(disposers.map((dispose) => dispose())); };
    }, 'workspace-change: API routes');
  } else {
    ctx.effect(() => ctx.webServer.register({
      kind: 'prefix', path: API_PREFIX,
      handler: async (request, response) => {
        if (!trustedNodeRequest(request)) {
          writeNodeJson(response, 403, { ok: false, error: { code: 'forbidden', message: 'forbidden' } });
          return;
        }
        const url = new URL(request.url ?? '/', 'http://dsh.internal');
        const method = url.pathname.startsWith(`${API_PREFIX}/`) ? url.pathname.slice(API_PREFIX.length + 1) : undefined;
        if (method === undefined || method.includes('/') || !routes.some((route) => route.method === method)) {
          writeNodeJson(response, 404, { ok: false, error: { code: 'not-found', message: 'unknown route' } });
          return;
        }
        try { writeNodeJson(response, 200, { ok: true, value: await dispatch(method, await readNodeJson(request)) }); }
        catch (error) { writeNodeError(response, error); }
      },
    }), 'workspace-change: API fallback route');
  }
}

/* ---------------- HTTP 辅助 ---------------- */

class ApiError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

function sanitizeError(error) {
  if (error instanceof ApiError) return { status: error.status, body: { ok: false, error: { code: error.code, message: error.message } } };
  return { status: 500, body: { ok: false, error: { code: 'internal', message: error instanceof Error ? error.message : String(error) } } };
}

const jsonResponse = (value) => Response.json({ ok: true, value });
const errorResponse = (error) => { const result = sanitizeError(error); return Response.json(result.body, { status: result.status }); };

/** 空请求体按 {} 处理；非法 JSON 统一抛 bad-request（Web/Node 两种适配器共用） */
function parseBodyText(text) {
  if (text.trim() === '') return {};
  try { return JSON.parse(text); } catch { throw new ApiError('bad-request', 'request body is not valid JSON'); }
}

async function readWebJson(request) {
  const length = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(length) && length > BODY_LIMIT) throw new ApiError('bad-request', 'request body is too large', 413);
  return parseBodyText(await request.text());
}

function writeNodeJson(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}

const writeNodeError = (response, error) => { const result = sanitizeError(error); writeNodeJson(response, result.status, result.body); };

async function readNodeJson(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk);
    total += buffer.length;
    if (total > BODY_LIMIT) throw new ApiError('bad-request', 'request body is too large', 413);
    chunks.push(buffer);
  }
  return parseBodyText(Buffer.concat(chunks).toString('utf8'));
}

/** Node 请求来源校验（同源才放行） */
function trustedNodeRequest(request) {
  const host = request.headers.host;
  if (typeof host !== 'string' || host === '') return false;
  let hostUrl;
  try { hostUrl = new URL(`http://${host}`); } catch { return false; }
  if (request.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = request.headers.origin;
  if (origin !== undefined) {
    try { if (new URL(origin).host !== hostUrl.host) return false; } catch { return false; }
  }
  return true;
}
