/**
 * DSH 工作区统一设置插件 · 客户端入口
 * 职责一（G1）：工作区按"活跃度"自动倒序——排序键 = max(自身创建时间, 区内最新会话活动时间)，
 *   "工作区旧但会话新"同样升到最上面；触发时机：载入/打开会话期间静默，
 *   用户开始打字（keydown）解锁，30 秒无输入重新锁定
 * 职责二（G2）：工作区内会话按 updatedAt 倒序（手动模式下同样强制时间序，insertSessionBefore 持久化）
 * 职责三（P4/P5）：设置中心——settings.section 设置页 + 右键菜单直入（contextMenus 贡献 +
 *   contextMenu.icon 图标 + shell.overlay 自绘对话框），每工作区会话默认设置（preset/权限/模型+力度）
 * 加载形态：DSH 客户端模块（window.__ModuleLoader__），模块契约 = { apply, inject }
 */
window.__ModuleLoader__.load({
  id: 'dsh-workspace-change', // 模块标识与插件包名保持一致
  factory(require) {
    'use strict'; // 严格模式，禁用隐式全局，捕获拼写错误

    // —— 菜单图标：齿轮 SVG data URI（8 齿绕中心旋转生成，对齐原生菜单项 14px）——
    const gearTeeth = Array.from({ length: 8 }, (_, i) => // 生成 8 个齿
      `<rect x="10.85" y="1.6" width="2.3" height="4.6" rx="0.6" transform="rotate(${i * 45} 12 12)"/>` // 顶部齿绕中心 (12,12) 旋转
    ).join('') // 拼接为齿组字符串
    const WORKSPACE_CHANGE_ICON_SRC = 'data:image/svg+xml,' + encodeURIComponent( // URL 编码避免特殊字符
      '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" ' // SVG 外壳
      + 'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' // 描边风格
      + '<circle cx="12" cy="12" r="6.5"/>' // 齿轮主体环
      + gearTeeth // 八齿
      + '<circle cx="12" cy="12" r="2.6"/></svg>') // 中心孔（齿轮特征）

    /** 文件夹图标（自绘描边文件夹，专供"新建文件夹"菜单项，避免和工作区设置图标混淆） */
    const FOLDER_ICON_SRC = 'data:image/svg+xml,' + encodeURIComponent( // URL 编码避免特殊字符
      '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" ' // SVG 外壳
      + 'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' // 描边风格，跟随主题色
      + '<path d="M3 6.9A1.9 1.9 0 0 1 4.9 5h4.3l2.1 2.3h7.8A1.9 1.9 0 0 1 21 9.2v8.9A1.9 1.9 0 0 1 19.1 20H4.9A1.9 1.9 0 0 1 3 18.1z"/>' // 文件夹主体（含左上角标签页）
      + '</svg>') // 结束

    // —— 常量配置 ——
    const CONFIG_KEY = 'dsh-workspace-change:config:v1'; // 插件配置的 localStorage 持久化键
    const DEBOUNCE_MS = 300; // 快照变化后的防抖延迟（毫秒），合并连续抖动
    const ARM_WINDOW_MS = 30_000; // 输入解锁后的宽限期（毫秒）：期间活动驱动重排，无输入则重新锁定
    const MAX_ATTEMPTS = 5; // 连续未收敛的最大重试轮次，防止病态数据无限循环

    /**
     * 读取插件配置；缺失或损坏时回退默认值（排序默认开启）
     * @returns {{sortWorkspaces: boolean, sortSessions: boolean}} 归一化后的插件配置
     */
    function readConfig() {
      try {
        const raw = localStorage.getItem(CONFIG_KEY); // 读取原始配置串
        return { sortWorkspaces: true, sortSessions: true, ...(raw ? JSON.parse(raw) : {}) } // 与默认值合并，解析失败走 catch
      } catch {
        return { sortWorkspaces: true, sortSessions: true }; // 配置损坏时按默认配置运行，绝不因配置问题中断插件
      }
    }

    /**
     * 计算目标顺序：按"活跃度"倒序（最新创建 或 最新会话活动 者在前）
     * 活跃度 = max(工作区 createdAt, 区内所有会话 updatedAt 的最大值)
     * 同活跃度保持当前相对顺序（稳定排序）
     * @param {readonly Array<{workspaceId: string, createdAt: string, sessionIds?: readonly string[]}>} items 当前工作区快照行
     * @param {{byId?: Record<string, {updatedAt: number}>}|undefined} sessions 会话列表快照（byId 含每会话最后活动时间）
     * @returns {string[]} 目标 workspaceId 序列
     */
    function targetOrder(items, sessions) {
      return items
        .map((item, index) => {
          let rank = Date.parse(item.createdAt); // 基准活跃度 = 自身创建时间（无会话时的兜底）
          for (const id of item.sessionIds ?? []) { // 遍历该工作区挂载的会话
            const summary = sessions?.byId?.[id]; // 取会话摘要
            if (summary !== undefined && Number.isFinite(summary.updatedAt)) {
              rank = Math.max(rank, summary.updatedAt); // 区内有更新的会话则抬升该区活跃度
            }
          }
          return { id: item.workspaceId, rank, index }; // 抽出排序键与原始位次
        })
        .sort((a, b) => (b.rank - a.rank) || (a.index - b.index)) // 活跃度降序；同分按原位次保持稳定
        .map((entry) => entry.id); // 只输出 id 序列
    }

    /**
     * 把当前顺序纠正为目标顺序（逆序归位法）
     * 原理：从目标尾部往前，逐个把 T[i] 移到 T[i+1] 之前；全部归位后 T[0] 自然落在最前
     * @param {{insertBefore: (id: string, before?: string) => Promise<void>}} workspaces 工作区服务
     * @param {readonly string[]} order 目标 id 序列
     * @returns {Promise<void>} 全部移动完成后 resolve
     */
    async function applyOrder(workspaces, order) {
      for (let i = order.length - 1; i >= 1; i -= 1) { // 从倒数第一位有效位逆序遍历到第二位
        await workspaces.insertBefore(order[i], order[i + 1]); // 移到后继之前；末位无后继则追加到列表尾部
      }
    }

    /**
     * 计算工作区内会话的目标顺序：按 updatedAt 倒序（最新活动在前）
     * 无摘要的会话按 -Infinity 兜底沉底，保持当前相对顺序（稳定排序）
     * @param {readonly string[]} sessionIds 工作区挂载的会话 id 序列
     * @param {{byId?: Record<string, {updatedAt: number}>}|undefined} sessions 会话列表快照
     * @returns {string[]} 目标会话 id 序列
     */
    function sessionTargetOrder(sessionIds, sessions) {
      return sessionIds
        .map((id, index) => ({ id, rank: sessions?.byId?.[id]?.updatedAt ?? -Infinity, index })) // 抽出排序键与原始位次
        .sort((a, b) => (b.rank - a.rank) || (a.index - b.index)) // 活动时间降序；同分按原位次保持稳定
        .map((entry) => entry.id); // 只输出 id 序列
    }

    /**
     * 把工作区内会话顺序纠正为目标顺序（逆序归位法，同工作区排序）
     * @param {{insertSessionBefore: (workspaceId: string, sessionId: string, before?: string) => Promise<unknown>}} workspaces 工作区服务
     * @param {string} workspaceId 目标工作区
     * @param {readonly string[]} order 目标会话 id 序列
     * @returns {Promise<void>} 全部移动完成后 resolve
     */
    async function applySessionOrder(workspaces, workspaceId, order) {
      for (let i = order.length - 1; i >= 1; i -= 1) { // 从倒数第一位有效位逆序遍历到第二位
        await workspaces.insertSessionBefore(workspaceId, order[i], order[i + 1]); // 移到后继之前；末位无后继则追加到组内尾部
      }
    }

    // —— 运行期状态 ——
    let timer = 0; // 防抖定时器句柄
    let running = false; // 纠正进行中标志，防止快照回调重入
    let attempts = 0; // 连续未收敛轮次计数，收敛或快照刷新后归零
    let inputArmed = false; // 解锁标志：用户已开始输入，允许活动驱动重排
    let armTimer = 0; // 解锁宽限定时器句柄（无输入到期后重新锁定）
    let keydownListener = null; // document 级键盘监听器句柄（卸载时移除）

    /**
     * 校验并纠正一次工作区顺序（防抖后的唯一执行入口）
     * @param {object} ctx 插件上下文（含 workspaces / sessions 服务）
     * @returns {Promise<void>} 本轮处理完成
     */
    async function tick(ctx) {
      if (running) return; // 已有纠正在执行，跳过本轮（执行完会再校验）
      const config = readConfig(); // 一次读取两个开关
      const snapshot = ctx.workspaces.list.getSnapshot(); // 读取当前工作区快照
      const items = (snapshot && snapshot.items) || []; // 快照缺容错为空数组
      if (items.length < 2 && !config.sortSessions) return; // 无需干预时零开销退出
      const sessions = ctx.sessions.list.getSnapshot(); // 会话列表快照（含各会话 updatedAt）
      let changed = false; // 本轮是否有过写操作（决定是否再调度）

      /* —— G1：工作区按活跃度倒序 —— */
      if (config.sortWorkspaces && items.length >= 2) {
        const target = targetOrder(items, sessions); // 计算按活跃度倒序的目标序列
        const current = items.map((item) => item.workspaceId); // 提取当前实际顺序
        const inOrder = target.every((id, i) => id === current[i]); // 逐位比对判断是否已收敛
        if (!inOrder && attempts < MAX_ATTEMPTS) {
          running = true; // 置重入守卫
          try {
            await applyOrder(ctx.workspaces, target); // 执行逆序归位移动
            changed = true // 记本轮有写操作
          } catch (error) {
            console.warn('[dsh-workspace-change] 工作区排序纠正失败：', error); // 只告警不抛出，绝不打断宿主
          } finally {
            running = false; // 释放重入守卫
          }
        }
      }

      /* —— G2：组内会话按活动时间倒序（手动模式下也强制时间序）—— */
      if (config.sortSessions) {
        for (const item of items) { // 逐工作区处理
          const ids = item.sessionIds ?? []; // 该工作区挂载的会话
          if (ids.length < 2) continue; // 不足两个会话零开销
          const target = sessionTargetOrder(ids, sessions); // 目标序：updatedAt 降序
          const current = [...ids]; // 当前实际顺序（拷贝防改源）
          const inOrder = target.every((id, i) => id === current[i]); // 逐位比对
          if (inOrder) continue // 已收敛跳过
          running = true; // 置重入守卫
          try {
            await applySessionOrder(ctx.workspaces, item.workspaceId, target); // 组内逆序归位
            changed = true // 记本轮有写操作
          } catch (error) {
            console.warn('[dsh-workspace-change] 会话排序纠正失败（工作区 ', item.workspaceId, '）：', error); // 只告警
          } finally {
            running = false; // 释放重入守卫
          }
        }
      }

      if (inOrderResolved(items, sessions, config)) { // 全部收敛判定
        attempts = 0; // 已收敛，重置重试计数
        return; // 零写操作退出
      }
      attempts += 1; // 有写操作或未收敛：累计轮次
      if (attempts >= MAX_ATTEMPTS && !changed) return; // 连续多轮未收敛且本轮无写操作，停表
      if (changed || attempts < MAX_ATTEMPTS) schedule(ctx); // 再调度一轮校验，直到收敛或触及上限
    }

    /**
     * 全部收敛判定（工作区序 + 各组会话序均符合目标）
     * @param {readonly unknown[]} items 工作区快照行
     * @param {unknown} sessions 会话快照
     * @param {{sortWorkspaces: boolean, sortSessions: boolean}} config 插件配置
     * @returns {boolean} 全部收敛为 true
     */
    function inOrderResolved(items, sessions, config) {
      if (config.sortWorkspaces && items.length >= 2) { // 工作区维度
        const target = targetOrder(items, sessions) // 目标序
        const current = items.map((item) => item.workspaceId) // 当前序
        if (!target.every((id, i) => id === current[i])) return false // 工作区未收敛
      }
      if (config.sortSessions) { // 会话维度
        for (const item of items) { // 逐工作区
          const ids = item.sessionIds ?? [] // 挂载会话
          if (ids.length < 2) continue // 不足跳过
          const target = sessionTargetOrder(ids, sessions) // 目标序
          if (!target.every((id, i) => id === [...ids][i])) return false // 该组未收敛
        }
      }
      return true // 全部收敛
    }

    /**
     * 防抖调度：合并快速连续的触发，只在安静 300ms 后执行一次校验
     * @param {object} ctx 插件上下文
     * @returns {void}
     */
    function schedule(ctx) {
      clearTimeout(timer); // 清掉上一次尚未触发的定时器
      timer = setTimeout(() => { void tick(ctx); }, DEBOUNCE_MS); // 延迟统一执行校验
    }

    /**
     * 用户开始输入的处理：解锁活动驱动重排并立即触发一次校验
     * 载入/打开会话期间列表保持静默，保证用户能稳定选定会话；
     * 用户开始打字（keydown）说明载入已完成、进入输入状态，此时才允许上升
     * @param {object} ctx 插件上下文
     * @returns {void}
     */
    function onUserInput(ctx) {
      inputArmed = true; // 解锁：活动驱动的重排从此刻起生效
      clearTimeout(armTimer); // 取消上一轮的宽限到期
      armTimer = setTimeout(() => { inputArmed = false; }, ARM_WINDOW_MS); // 宽限期到期且无输入则重新锁定
      attempts = 0; // 重置重试计数
      schedule(ctx); // 立即触发一次校验，把载入期间积累的活动一次性结算
    }

    /**
     * 右键菜单触发的设置对话框（shell.overlay 自绘，复用编辑表单）
     * 读 dialogState 决定显隐；打开时 fetch 目录定位目标工作区
     * @param {object} props 组件属性（overlay 标准 props，防御式忽略）
     * @returns {object} React 元素
     */
    function WorkspaceSettingsDialog(props) {
      const React = require('react') // 模块加载器提供 React
      const [tick, setTick] = React.useState(0) // 响应式订阅计数（驱动重渲染）
      const [catalog, setCatalog] = React.useState(null) // 目录数据
      const [error, setError] = React.useState('') // 错误信息
      React.useEffect(() => dialogState.subscribe(() => { setTick((t) => t + 1) }), []) // 订阅状态变化（返回值=退订，由 React 清理）
      const pending = dialogState.getSnapshot() // 当前挂起的工作区（null = 关闭）
      React.useEffect(() => { // 目标工作区变化时拉目录
        let cancelled = false // 卸载标记
        if (pending === null) return () => {} // 无关闭不动作
        fetch('/api/workspace-change/catalog', { method: 'POST' }) // 目录路由
          .then((response) => response.json()) // 解析外壳
          .then((body) => { if (!cancelled) setCatalog(body.value) }) // 写入目录
          .catch((reason) => { if (!cancelled) setError(String(reason)) }) // 错误记录
        return () => { cancelled = true } // 卸载取消
      }, [pending?.workspaceId, tick]) // 目标或订阅触发变化时重拉
      if (pending === null) return null // 无挂起：不渲染
      const workspace = catalog?.workspaces.find((row) => row.workspaceId === pending.workspaceId) // 目标工作区
      const mask = { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 } // 遮罩
      const card = { width: 'min(480px, 90vw)', maxHeight: '80vh', overflow: 'auto', padding: '20px', borderRadius: 12, background: 'var(--dsw-alias-bg-layer-1, #fff)', color: 'inherit', fontSize: 13, boxShadow: '0 8px 32px rgba(0,0,0,0.2)' } // 卡片
      if (catalog === null) return React.createElement('div', { style: mask }, React.createElement('div', { style: card }, error !== '' ? error : '加载中…')) // 首屏
      if (workspace === undefined) return React.createElement('div', { style: mask }, React.createElement('div', { style: card }, `工作区不存在：${pending.title}`)) // 目标消失
      return React.createElement('div', { style: mask }, React.createElement('div', { style: card }, // 对话框卡片
        React.createElement(WorkspaceEditForm, { // 编辑表单（复用设置页组件）
          workspace,
          catalogs: { presets: catalog.presets, permissions: catalog.permissions, models: catalog.models }, // 三类目录
          defaults: { preset: catalog.defaultPreset, permission: catalog.defaultPermission, model: catalog.defaultModel }, // 全局默认
          onSave: (workspaceId, settings) => { // 保存：提交后关闭对话框
          void fetch('/api/workspace-change/save', { // 保存路由
            method: 'POST',
            headers: { 'content-type': 'application/json' }, // JSON 头
            body: JSON.stringify({ workspaceId, settings }), // 请求体
          }).then((response) => response.json()) // 解析外壳
            .then((body) => { if (body.ok !== false) dialogState.set(null) }) // 成功关闭
            .catch(() => { /* 失败留在对话框内，表单错误条展示 */ }) // 失败不关
        },
          onCancel: () => { dialogState.set(null) }, // 取消关闭
          styles, // 共享行内样式
        }),
        React.createElement('button', { type: 'button', style: { marginTop: 12 }, onClick: () => { dialogState.set(null) } }, '关闭'), // 底部关闭按钮
      ))
    }

    /**
     * 菜单图标组件（contextMenu.icon keyed 槽：按 key 注册，组件渲染 src）
     * 形状对齐原生菜单项（重命名/复制目录均带图标），保证整体性
     * @param {object} props 标准渲染 props（icon = { key, src? }）
     * @returns {object} React 元素
     */
    function WorkspaceChangeIcon(props) {
      const React = require('react') // 模块加载器提供 React
      const icon = props?.icon // 图标元数据
      if (icon?.src !== undefined) { // 有 src：渲染图片（14px，与原生菜单图标同规格）
        return React.createElement('img', { src: icon.src, width: 14, height: 14, alt: '', draggable: false }) // 禁用拖拽避免误触
      }
      return React.createElement('span', null, '⚙') // 兜底字形
    }

    /**
     * 计算"最近对话"列表：全局会话按活动时间取前 N（默认 5）
     * 过滤：排除 subagent 子会话、归档会话、空白占位会话（同原生可见性规则）
     * 纯只读：不触碰工作区顺序与会话顺序，原有目录归属零影响
     * @param {{ids?: readonly string[], byId?: Record<string, {updatedAt: number, title?: string, blank?: boolean, origin?: string}>}|undefined} sessionSnapshot 会话列表快照
     * @param {readonly string[]} archivedIds registry 全局归档集合
     * @param {number} limit 返回条数上限（默认 5）
     * @returns {readonly {id: string, title: string, updatedAt: number}[]} 最近会话列表（活动时间倒序）
     */
    function recentSessions(sessionSnapshot, archivedIds, limit = 5) {
      const archived = new Set(archivedIds ?? []) // 归档集合（O(1) 查询）
      return (sessionSnapshot?.ids ?? []) // 遍历全量会话 id
        .map((id) => { // 逐个取摘要
          const summary = sessionSnapshot?.byId?.[id] // 会话摘要
          if (summary === undefined) return null // 摘要未到的跳过
          if (summary.origin === 'subagent') return null // 子代理会话排除
          if (archived.has(id)) return null // 归档会话排除
          if (summary.blank === true) return null // 空白占位会话排除
          return { id, title: summary.title?.trim() || '(未命名)', updatedAt: summary.updatedAt } // 归一出行形状
        })
        .filter((entry) => entry !== null) // 移除被排除项
        .sort((a, b) => b.updatedAt - a.updatedAt) // 活动时间倒序
        .slice(0, limit) // 截断到上限
    }

    /**
     * 相对时间文案（刚刚 / x 分钟前 / x 小时前 / x 天前）
     * @param {number} updatedAt 活动时间戳（epoch 毫秒）
     * @returns {string} 本地化相对时间
     */
    function relativeTime(updatedAt) {
      const diff = Date.now() - updatedAt // 距今毫秒数
      if (diff < 60_000) return '刚刚' // 一分钟内
      if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前` // 一小时内
      if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前` // 一天内
      return `${Math.floor(diff / 86_400_000)} 天前` // 更久
    }

    /** 每层缩进像素（与原生工作区树一致：原生按 depth * 12px 缩进） */
    const HIERARCHY_INDENT_PX = 12

    /**
     * 清洗层级映射：只保留「字符串 → 字符串」且非自引用的条目
     * @param {unknown} raw 原始映射
     * @returns {Record<string, string>} 干净映射
     */
    function normalizeHierarchy(raw) {
      const clean = {} // 结果
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return clean // 非对象直接空
      for (const [childId, parentId] of Object.entries(raw)) { // 逐条清洗
        if (typeof parentId !== 'string' || childId === '' || parentId === '' || childId === parentId) continue // 丢弃脏数据
        clean[childId] = parentId // 保留有效条目
      }
      return clean // 返回
    }

    /**
     * 计算每个在场的虚拟深度（根 = 1；父不在场时按根算）
     * @param {Record<string, string>} hierarchy 子 id → 父 id 映射
     * @param {readonly string[]} ids 当前渲染的工作区 id
     * @returns {Map<string, number>} id → 深度
     */
    function hierarchyDepths(hierarchy, ids) {
      const present = new Set(ids) // 在场的 id
      const depths = new Map() // 结果表
      for (const id of ids) { // 逐个节点
        let depth = 1 // 根算第 1 层
        let cursor = hierarchy[id] // 向上游标
        const seen = new Set([id]) // 防御脏数据成环
        while (cursor !== undefined && present.has(cursor) && !seen.has(cursor)) { // 父在场才继续上走
          seen.add(cursor) // 记录已访问
          depth += 1 // 层数递增
          cursor = hierarchy[cursor] // 上移到父
        }
        depths.set(id, depth) // 写入深度
      }
      return depths // 返回
    }

    /**
     * 计算被折叠节点隐藏的所有后代 id
     * @param {Record<string, string>} hierarchy 子 id → 父 id 映射
     * @param {Set<string>} collapsed 已折叠的节点集合
     * @returns {Set<string>} 应隐藏的工作区 id 集合
     */
    function hiddenByCollapse(hierarchy, collapsed) {
      const hidden = new Set() // 结果集合
      for (const childId of Object.keys(hierarchy)) { // 每个有父的节点
        let cursor = hierarchy[childId] // 从其父开始向上
        const seen = new Set([childId]) // 防环
        while (cursor !== undefined && !seen.has(cursor)) { // 沿父链上走
          if (collapsed.has(cursor)) { hidden.add(childId); break } // 祖先被折叠 → 隐藏
          seen.add(cursor) // 记录
          cursor = hierarchy[cursor] // 上移
        }
      }
      return hidden // 返回
    }

    /**
     * 按虚拟父子关系排出显示顺序：父在前，子紧随其后（同级保持原生顺序）
     * @param {readonly string[]} ids 原生顺序的工作区 id
     * @param {Record<string, string>} hierarchy 子 id → 父 id 映射
     * @returns {string[]} 显示顺序
     */
    function hierarchyOrder(ids, hierarchy) {
      const present = new Set(ids) // 在场的 id
      const children = new Map() // 父 → 子列表（保持传入顺序）
      const roots = [] // 树根
      for (const id of ids) { // 逐个节点分类
        const parent = hierarchy[id] // 虚拟父
        if (parent !== undefined && present.has(parent) && parent !== id) { // 父在场 → 归入其子列表
          const bucket = children.get(parent) // 取子列表
          if (bucket === undefined) children.set(parent, [id]) // 首次建桶
          else bucket.push(id) // 追加
        } else roots.push(id) // 无父 → 树根
      }
      const ordered = [] // 显示顺序
      const seen = new Set() // 已输出集合
      const emit = (id) => { // 深度优先输出
        if (seen.has(id)) return // 防重复/成环
        seen.add(id) // 记录
        ordered.push(id) // 输出自身
        for (const child of children.get(id) ?? []) emit(child) // 递归输出子树
      }
      for (const id of roots) emit(id) // 按根顺序展开
      for (const id of ids) emit(id) // 成环兜底：漏掉的按原顺序补齐
      return ordered // 返回
    }

    /**
     * 清洗文件夹表：只保留 id、所属工作区、名字都合法的条目，并清洗 parentId
     * parentId 非法（自引用/成环/跨工作区）时退回顶层 null
     * @param {unknown} raw 原始表
     * @returns {Record<string, {id: string, workspaceId: string, name: string, createdAt: string, parentId: string|null}>} 干净表
     */
    function normalizeFolders(raw) {
      const clean = {} // 第一遍：清洗字段
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return clean // 非对象直接空
      for (const [folderId, value] of Object.entries(raw)) { // 逐条清洗
        if (folderId === '' || value === null || typeof value !== 'object') continue // 坏记录丢弃
        const workspaceId = typeof value.workspaceId === 'string' ? value.workspaceId.trim() : '' // 所属工作区
        const name = typeof value.name === 'string' ? value.name.trim() : '' // 显示名
        if (workspaceId === '' || name === '') continue // 缺字段丢弃
        clean[folderId] = {
          id: folderId, // 标识
          workspaceId, // 所属工作区
          name, // 显示名
          createdAt: typeof value.createdAt === 'string' ? value.createdAt : '', // 排序时间
          parentId: null, // 第二遍再清洗
        }
      }
      for (const [folderId, folder] of Object.entries(clean)) { // 第二遍：清洗父子关系
        const rawParent = raw[folderId]?.parentId // 原始父 id
        if (typeof rawParent !== 'string' || rawParent === '' || rawParent === folderId) continue // 非法/自引用 → 顶层
        const parent = clean[rawParent] // 查父（已被第一遍清洗过字段）
        if (parent === undefined || parent.workspaceId !== folder.workspaceId) continue // 父不存在/跨工作区 → 顶层
        let cursor = rawParent // 从父向上走查环
        const seen = new Set([folderId]) // 防环
        while (cursor !== null && cursor !== undefined && !seen.has(cursor)) {
          if (cursor === folderId) break // 成环 → 放弃
          seen.add(cursor) // 记录
          cursor = clean[cursor]?.parentId ?? null // 上溯（注意：clean 中父的 parentId 可能还没清洗，用 raw 更准）
          if (cursor !== null && cursor !== undefined && clean[cursor] === undefined) break // 链断了
        }
        if (cursor !== null && cursor !== undefined && seen.has(cursor) && cursor === folderId) continue // 成环 → 顶层
        folder.parentId = rawParent // 合法父子
      }
      return clean // 返回
    }

    /**
     * 清洗会话归属表：文件夹不存在的悬空条目丢弃
     * @param {unknown} raw 原始表
     * @param {Record<string, unknown>} folders 已清洗的文件夹表
     * @returns {Record<string, string>} 干净表
     */
    function normalizeSessionFolders(raw, folders) {
      const clean = {} // 结果
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return clean // 非对象直接空
      for (const [sessionId, folderId] of Object.entries(raw)) { // 逐条清洗
        if (sessionId === '' || typeof folderId !== 'string' || folderId === '') continue // 坏记录丢弃
        if (folders[folderId] === undefined) continue // 文件夹已删，归属作废
        clean[sessionId] = folderId // 保留
      }
      return clean // 返回
    }

    /**
     * 计算一个工作区区块里文件夹与会话的显示顺序（支持文件夹嵌套）
     * 布局：最新未归组会话置顶 → 同级文件夹按活跃度（max(创建时间, 内会话最新活动)）倒序，每个文件夹后紧跟其子文件夹（递归）与该文件夹的会话，未归组会话排最后
     * @param {{id: string, parentId?: string|null, createdAt?: string}[]} folders 该工作区的文件夹（已按创建时间排序）
     * @param {readonly string[]} sessionIds 会话 id（原生顺序）
     * @param {Record<string, string>} assign 会话 id → 文件夹 id
     * @param {Set<string>} collapsed 已折叠的文件夹
     * @param {Map<string, number>|undefined} activity 会话 id → updatedAt（缺省不启用提顶与活跃度排序）
     * @returns {{order: string[], hidden: Set<string>}} order 里以 `folder:`/`session:` 前缀区分
     */
    function folderLayout(folders, sessionIds, assign, collapsed, activity) {
      const known = new Set(folders.map((folder) => folder.id)) // 本工作区的文件夹集合
      const byFolder = new Map() // 文件夹 id → 会话 id 列表
      const rest = [] // 未归组会话
      for (const sessionId of sessionIds) { // 按原生顺序分类
        const folderId = assign[sessionId] // 归属
        if (folderId !== undefined && known.has(folderId)) { // 属于本工作区的文件夹
          const bucket = byFolder.get(folderId) // 取桶
          if (bucket === undefined) byFolder.set(folderId, [sessionId]) // 首次建桶
          else bucket.push(sessionId) // 追加
        } else rest.push(sessionId) // 未归组
      }
      // 找出未归组里活动时间最新的会话（严格大于保持稳定；无活动数据时不提顶，退回旧布局）
      let top = -1 // 最新会话在 rest 中的下标（-1 = 不提顶）
      let topRank = -Infinity // 当前最大活动时间
      if (activity !== undefined && rest.length > 0) { // 有活动数据才参与判定
        for (let i = 0; i < rest.length; i += 1) { // 遍历未归组会话
          const rank = activity.get(rest[i]) ?? -Infinity // 该会话活动时间（缺失按沉底）
          if (rank > topRank) { topRank = rank; top = i } // 更新最新（同分保持先出现者）
        }
      }
      const restTail = top >= 0 ? [...rest.slice(0, top), ...rest.slice(top + 1)] : rest // 除提顶者外的其余未归组（保持原顺序）
      const childrenOf = new Map() // 父文件夹 id → 子文件夹列表
      const roots = [] // 顶层文件夹
      for (const folder of folders) { // 分类父子
        const parent = folder.parentId // 父 id
        if (parent !== null && parent !== undefined && known.has(parent) && parent !== folder.id) {
          const bucket = childrenOf.get(parent) // 取子列表
          if (bucket === undefined) childrenOf.set(parent, [folder]) // 首次建桶
          else bucket.push(folder) // 追加
        } else roots.push(folder) // 顶层
      }
      // 文件夹活跃度 = max(创建时间, 文件夹内所有会话的最新活动时间)；同级按活跃度倒序（稳定排序）
      const folderRank = new Map() // 文件夹 id → 活跃度毫秒数
      for (const folder of folders) { // 逐个计算直接归属的会话活跃度
        let rank = Number.isFinite(Date.parse(folder.createdAt)) ? Date.parse(folder.createdAt) : 0 // 创建时间兜底 0
        for (const sessionId of byFolder.get(folder.id) ?? []) { // 该文件夹下直接挂的会话
          const at = activity?.get(sessionId) // 会话活动时间
          if (at !== undefined && at > rank) rank = at // 有更新活动则抬升
        }
        folderRank.set(folder.id, rank) // 登记直接活跃度
      }
      const folderById = new Map(folders.map((folder) => [folder.id, folder])) // id → 文件夹（上溯用）
      for (const folder of folders) { // 把子树的活跃度向祖先传播：更深层有新活动，整条父链都该抬升
        const own = folderRank.get(folder.id) // 自身当前活跃度
        let cursor = folder.parentId // 从父开始上走
        const seen = new Set([folder.id]) // 防御脏数据成环
        while (cursor !== null && cursor !== undefined && folderById.has(cursor) && !seen.has(cursor)) {
          seen.add(cursor) // 记录已访问
          if (own > (folderRank.get(cursor) ?? 0)) folderRank.set(cursor, own) // 祖先更旧则抬到同值
          cursor = folderById.get(cursor).parentId // 继续上移
        }
      }
      const byRankDesc = (left, right) => folderRank.get(right.id) - folderRank.get(left.id) // 活跃度降序（sort 现代引擎稳定，同分保持创建顺序）
      roots.sort(byRankDesc) // 顶层文件夹按活跃度重排
      for (const bucket of childrenOf.values()) bucket.sort(byRankDesc) // 每个父下的子文件夹按活跃度重排
      const order = [] // 显示序列
      const hidden = new Set() // 折叠隐藏的会话
      const hiddenFolders = new Set() // 折叠隐藏的文件夹头（祖先被折叠）
      if (top >= 0) order.push(`session:${rest[top]}`) // 最新未归组会话置顶（排到所有文件夹之前）
      const emit = (folder, ancestorHidden) => { // 递归展开一个文件夹及其子树
        order.push(`folder:${folder.id}`) // 文件夹头
        const selfHidden = ancestorHidden || collapsed.has(folder.id) // 自身或祖先折叠 → 隐藏子树
        if (ancestorHidden) hiddenFolders.add(folder.id) // 祖先折叠 → 隐藏该文件夹头
        for (const sessionId of byFolder.get(folder.id) ?? []) { // 该文件夹下的会话
          order.push(`session:${sessionId}`) // 会话
          if (selfHidden) hidden.add(sessionId) // 折叠则隐藏
        }
        for (const child of childrenOf.get(folder.id) ?? []) emit(child, selfHidden) // 递归子文件夹
      }
      for (const folder of roots) emit(folder, false) // 从顶层展开
      for (const folder of folders) { // 成环兜底：漏掉的文件夹也输出
        if (!order.includes(`folder:${folder.id}`)) emit(folder, false) // 补上
      }
      for (const sessionId of restTail) order.push(`session:${sessionId}`) // 其余未归组排最后
      return { order, hidden, hiddenFolders, folderRanks: folderRank } // 返回（folderRanks 供混排用）
    }

    /**
     * 创建帧级合并调度器：一帧最多执行一次，执行中再请求则顺延到下一帧
     * 观察器回调只调用 request，绝不在回调里直接改 DOM（这是卡死的根因）
     * @param {(callback: () => void) => void} scheduleFrame 帧调度（浏览器为 requestAnimationFrame）
     * @param {() => void} run 实际工作
     * @returns {{ request: () => void, flush: () => void }} 调度器
     */
    function createFrameScheduler(scheduleFrame, run) {
      let pending = false // 是否已排队
      const fire = () => { // 到帧执行
        if (!pending) return // 已被 flush 或兜底定时器抢先执行：这次回调作废
        pending = false // 先复位，执行中的再调度会重新排队
        run() // 执行工作
      }
      return {
        request: () => { // 请求一次执行
          if (pending) return // 已排队则合并
          pending = true // 标记排队
          scheduleFrame(fire) // 排到下一帧
          setTimeout(fire, 250) // 兜底：窗口被最小化/后台时 rAF 可能暂停，用定时器保证最终一定重绘
        },
        flush: () => { // 立即执行（用户交互后要立刻看到结果）
          if (!pending) { run(); return } // 没有排队也要立即执行
          pending = false // 撤销排队
          run() // 执行
        },
      }
    }

    // —— "最近对话"模块状态（手写 DOM，注入侧栏滚动容器顶部 = 工作区区块最上面）——
    let recentContainer = null; // 注入的 DOM 容器（null = 未注入）
    let recentCollapsed = false; // 折叠态（收起列表）
    let recentRenderCtx = null; // 渲染用上下文（apply 时捕获）
    let recentStyleInjected = false; // marquee 样式是否已注入

    /**
     * HTML 转义（标题是用户数据，防注入破坏结构）
     * @param {string} text 原始文本
     * @returns {string} 转义后文本
     */
    function escapeHtml(text) {
      return String(text) // 强制字符串
        .replaceAll('&', '&amp;') // 与号最先替换（避免二次转义）
        .replaceAll('<', '&lt;') // 尖括号
        .replaceAll('>', '&gt;') // 尖括号
        .replaceAll('"', '&quot;') // 引号
        .replaceAll("'", '&#39;') // 单引号
    }

    /**
     * 当前主会话 id（retainedBy.mainView > 0，同宿主 tree.ts 的 mainSessionId 逻辑）
     * @param {unknown} list 会话列表快照
     * @returns {string|undefined} 当前会话 id
     */
    function mainSessionIdOf(list) {
      const found = Object.values(list?.byId ?? {}).find((session) => (session.retainedBy?.mainView ?? 0) > 0) // 找主视图保留的会话
      return found?.id // 返回其 id（防御式）
    }

    /** 原生同款标题跑马灯速度：0.03 像素/毫秒（TITLE_MARQUEE_PX_PER_MS） */
    const MARQUEE_PX_PER_MS = 0.03 // 匀速（原生常量，来源 Rows.tsx）

    /**
     * 为所有"最近对话"行绑定 hover 跑马灯（rAF 驱动 scrollLeft，离开复位）
     * 仅当标题 scrollWidth > clientWidth（超宽）才真正滚动，短标题无动作
     * @returns {void}
     */
    function bindRecentMarquees(ctx) {
      if (recentContainer === null) return; // 未注入不绑定
      if (ctx === null || ctx.contextMenus === undefined) return; // 上下文未就绪或 contextMenus 未注入
      const rows = recentContainer.querySelectorAll('[data-action="open"]') // 所有会话行
      for (const row of rows) { // 逐行绑定
        const title = row.querySelector('[data-recent-title]') // 标题元素
        if (title === null) continue // 无标题跳过
        let raf = 0 // 当前动画帧
        let last = 0 // 上帧时间戳
        let offset = 0 // 当前滚动偏移
        /** 渲染当前偏移并发布渐隐标记（同原生 placeTitle） */
        const place = () => { // 写入滚动位置
          const range = title.scrollWidth - title.clientWidth // 可滚动范围
          if (range <= 0) { title.scrollLeft = 0; delete title.dataset.scrolled; delete title.dataset.clipped; return } // 无溢出复位
          const clamped = Math.min(offset, range) // 钳制到范围
          title.scrollLeft = clamped // 写入 scrollLeft
          if (clamped > 0) title.dataset.scrolled = ''; else delete title.dataset.scrolled // 左渐隐标记
          if (clamped < range) title.dataset.clipped = ''; else delete title.dataset.clipped // 右渐隐标记
        }
        /** 一帧步进：按 0.03px/ms 匀速推进 */
        const step = (now) => { // rAF 回调
          const delta = last === 0 ? 0 : now - last // 帧间隔（首帧 0）
          last = now // 更新时戳
          offset += MARQUEE_PX_PER_MS * delta // 匀速推进
          const range = title.scrollWidth - title.clientWidth // 当前范围
          if (range <= 0 || offset >= range) { place(); raf = 0; return } // 到底停（原生到底停，不循环）
          place() // 写位置
          raf = requestAnimationFrame(step) // 下一帧
        }
        row.addEventListener('pointerenter', () => { // hover 进入
          if (raf !== 0) return // 已在跑
          offset = title.scrollLeft // 从当前位置续跑
          last = 0 // 重置时戳
          raf = requestAnimationFrame(step) // 起跑
        })
        row.addEventListener('pointerleave', () => { // hover 离开
          if (raf !== 0) { cancelAnimationFrame(raf); raf = 0 } // 停帧
          offset = 0 // 复位偏移
          place() // 标题回到起点
        })
        row.addEventListener('contextmenu', (event) => { // 最近对话行右键：用宿主原生会话菜单（选项与正常会话完全一致，跟随当前右键会话）
          event.preventDefault() // 不弹浏览器默认菜单
          const sessionId = row.getAttribute('data-id') // 最近对话行上的会话 id
          const summary = (ctx.sessions.list.getSnapshot()?.byId ?? {})[sessionId] // 取会话摘要（含 displayTitle）
          const displayTitle = summary !== undefined ? (summary.title?.trim() || sessionId) : sessionId
          const target = { kind: 'session', value: { sessionId, displayTitle } } // 宿主 session 目标形状
          const rect = row.getBoundingClientRect() // 行在视口中的位置
          const point = { x: event.clientX, y: event.clientY } // 鼠标右键位置作为菜单锚点
          ctx.contextMenus.open(target, point) // 编程式打开宿主原生会话右键菜单
        })
      }
    }

    /**
     * 渲染"最近对话"模块内容（手写 DOM：标题行 + 5 行会话；标题截断 10 字；折叠按钮）
     * 模块已注入侧栏滚动容器顶部（工作区区块最上面），随侧栏滚动自然跟随
     * @returns {void}
     */
    function renderRecentModule() {
      const ctx = recentRenderCtx // 渲染上下文
      if (recentContainer === null || ctx === null) return; // 未注入不渲染
      const list = ctx.sessions.list.getSnapshot() // 会话快照
      const archived = ctx.workspaces.list.getSnapshot()?.archivedSessionIds ?? [] // 归档集合
      const items = recentSessions(list, archived) // 最近 5 条
      const current = mainSessionIdOf(list) // 当前会话（高亮）
      if (items.length === 0) { recentContainer.hidden = true; return } // 无最近会话隐藏容器
      recentContainer.hidden = false // 有内容显示
      if (recentStyleInjected === false) { // 渐隐遮罩样式只注入一次（对齐原生两端 fade）
        const style = document.createElement('style') // 样式标签
        style.setAttribute('data-dsh-wsc-recent-style', '') // 自标记
        style.textContent = // 样式内容：滚动时两端渐隐（原生同款 data-scrolled/data-clipped）
          '[data-dsh-wsc-recent] [data-recent-title]{overflow:hidden;white-space:nowrap;flex:1;min-width:0;}' // 标题可滚动容器
          + '[data-dsh-wsc-recent] [data-recent-title][data-scrolled]{mask-image:linear-gradient(to right,transparent,#000 12px);}' // 左端渐隐
          + '[data-dsh-wsc-recent] [data-recent-title][data-clipped]{mask-image:linear-gradient(to left,transparent,#000 12px);}' // 右端渐隐
          + '[data-dsh-wsc-recent] [data-recent-title][data-scrolled][data-clipped]{mask-image:linear-gradient(to right,transparent,#000 12px,#000 calc(100% - 12px),transparent);}' // 两端同时渐隐
        document.head.appendChild(style) // 注入到 head
        recentStyleInjected = true // 标记已注入
      }
      const headerStyle = 'display:flex;align-items:center;justify-content:space-between;font-size:11px;font-weight:600;opacity:0.55;letter-spacing:0.5px;margin:0 0 4px;padding:0 10px;' // 标题行样式
      const rowBase = 'display:flex;align-items:center;gap:6px;padding:4px 6px;margin:0 10px 2px;border:none;border-radius:6px;cursor:pointer;background:transparent;font:inherit;color:inherit;text-align:left;width:calc(100% - 20px);overflow:hidden;' // 行基础样式（border:none 取消默认黑框；overflow:hidden 配合 marquee）
      // 组装 HTML（标题 + 折叠按钮 + 列表行）
      let html = `<div style="${headerStyle}"><span>最近对话</span>` // 标题行
        + `<button type="button" data-action="toggle" title="${recentCollapsed ? '展开最近对话' : '收起最近对话'}" style="border:none;background:none;color:inherit;opacity:0.55;cursor:pointer;font-size:11px;padding:0 2px;">${recentCollapsed ? '展开 ▸' : '收起 ▾'}</button></div>` // 折叠按钮
      if (!recentCollapsed) { // 折叠时不出列表
        html += items.map((item) => { // 逐行构建
          const active = item.id === current ? 'background:var(--dsw-alias-interactive-bg-active,rgba(0,0,0,0.06));' : '' // 当前会话高亮
          const shortTitle = item.title // 标题完整显示（与其它会话一致，靠 CSS ellipsis 截断宽度）
          return `<button type="button" data-action="open" data-id="${escapeHtml(item.id)}" title="${escapeHtml(item.title)}" style="${rowBase}${active}">` // 行按钮
            + `<span data-recent-title style="overflow:hidden;white-space:nowrap;">${escapeHtml(shortTitle)}</span>` // 标题（原生同款 scrollLeft marquee）
            + `<span style="font-size:11px;opacity:0.5;flex:none;">${relativeTime(item.updatedAt)}</span>` // 相对时间
            + `</button>`
        }).join('') // 拼接行
      }
      recentContainer.innerHTML = html // 一次性写入
      bindRecentMarquees(ctx) // 重新绑定 hover 跑马灯（innerHTML 重写后旧监听失效）
    }

    /**
     * 注入"最近对话"模块到侧栏滚动容器顶部（工作区区块最上面）
     * 锚点：[data-sidebar-scrollport]（宿主 SidebarRoot 声明的滚动容器）；未就绪时静默跳过
     * @param {object} ctx 插件上下文
     * @returns {boolean} 是否注入成功
     */
    function injectRecentModule(ctx) {
      if (recentContainer !== null) return true; // 已注入幂等返回
      // 锚点定位：优先工作区 slot 内部的会话树之前（真正"工作区里最上面"）
      // 顺序：① 会话树 [role=tree] 的父容器 ② [data-slot=sidebar.workspaces] ③ 退回滚动容器
      const scroller = document.querySelector('[data-sidebar-scrollport]') // 宿主滚动容器（兜底锚点）
      const tree = document.querySelector('[data-slot="sidebar.workspaces"] [role="tree"]') // 工作区会话树
      const workspaceArea = document.querySelector('[data-slot="sidebar.workspaces"]') // 工作区 slot 根
      const host = tree?.parentElement ?? workspaceArea ?? scroller // 宿主容器（优先会话树父级）
      if (host === null || host === undefined) return false; // 均未就绪
      const container = document.createElement('div') // 模块容器
      container.setAttribute('data-dsh-wsc-recent', '') // 自标记（卸载清理定位用）
      container.style.cssText = 'padding:6px 0 8px;margin:0 10px;border-bottom:1px solid var(--dsw-alias-border-l3,#eee);' // 容器样式（与工作区行对齐）
      // 插入位置：会话树之前（工作区区块内最顶）；无树时插 slot 最前；兜底滚动容器最前
      if (tree !== null && tree !== undefined && tree.parentElement === host) host.insertBefore(container, tree) // 树前
      else host.insertBefore(container, host.firstChild) // slot/滚动容器最前
      container.addEventListener('click', (event) => { // 事件委托（容器级一次绑定）
        const target = event.target.closest('[data-action]') // 找动作元素
        if (target === null) return // 非本模块元素
        if (target.dataset.action === 'toggle') { // 折叠按钮
          recentCollapsed = !recentCollapsed // 切换折叠态
          renderRecentModule() // 重渲染
        } else if (target.dataset.action === 'open') { // 会话行
          const uiWorkspace = ctx.get('uiWorkspace') // 导航服务（防御式）
          if (uiWorkspace !== undefined) uiWorkspace.openSession(target.dataset.id) // 打开会话
        }
      })
      recentContainer = container // 登记容器
      renderRecentModule() // 首次渲染
      console.info('[dsh-workspace-change] 最近对话模块已注入工作区顶部') // 诊断日志（控制台可见）
      return true // 注入成功
    }

    // —— 虚拟父子层级：状态 ——
    let hierarchyMap = {} // 当前映射（子 id → 父 id），由 API 同步
    const hierarchyCollapsed = new Set() // 折叠节点集合（仅本次会话，不落盘）
    let hierarchyObserver = null // 工作区树观察器
    let hierarchyObserved = null // 观察器当前盯着的树（树被重建时需换绑）
    let hierarchyBound = null // 已绑定拖放的树（避免重复监听）
    let hierarchyStyleReady = false // 缩进样式是否已注入
    let hierarchyDragChild = null // 拖动中的子工作区 id（null = 没有进行中的拖动）
    let hierarchyDragTarget = null // 当前高亮的放置目标行
    const hierarchyToggled = new Set() // 用户点过的行：之后折叠态跟随原生展开/收起
    const HIERARCHY_MIME = 'application/x-wsc-workspace' // 拖放自定义 MIME（与原生 text/plain 隔离）
    const HIERARCHY_OBSERVE = { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-expanded'] } // 结构变动 + 原生展开态

    // —— 虚拟文件夹：状态 ——
    let folderMap = {} // 文件夹 id → { id, workspaceId, name, createdAt }
    let sessionFolderMap = {} // 会话 id → 文件夹 id（只影响侧栏显示，不动会话 cwd）
    const folderCollapsed = new Set() // 折叠的文件夹（仅本次会话）
    let folderDragTarget = null // 会话拖动时高亮的目标元素
    const FOLDER_SESSION_MIME = 'application/x-wsc-session' // 拖会话用的自定义 MIME
    const sessionActivity = new Map() // 会话 id → updatedAt（快照刷新，供"最新会话提顶"判定）
    const workspaceActivity = new Map() // 工作区 id → 区内会话 max updatedAt（快照刷新，供真实子目录活跃度排序）

    /** 帧调度器：观察器只 request，真正的 DOM 写入都在这里合并执行 */
    const hierarchyScheduler = createFrameScheduler(
      typeof requestAnimationFrame === 'function' ? (callback) => { requestAnimationFrame(callback) } : (callback) => { setTimeout(callback, 16) },
      () => { applyHierarchyNow() }, // 实际工作
    )

    /**
     * 注入缩进样式：在原生 padding 表达式后追加插件自己的变量
     * 原生类名是 CSS Modules 哈希，只能用稳定的 data-row-key 属性选择器
     * @returns {void}
     */
    function ensureHierarchyStyle() {
      if (hierarchyStyleReady) return // 已注入
      hierarchyStyleReady = true // 标记（注入失败也不反复尝试）
      const style = document.createElement('style') // 新建样式节点
      style.setAttribute('data-wsc-style', 'hierarchy') // 便于卸载时清理
      style.textContent = [
        '[data-row-key^="workspace:"],[data-row-key^="session:"]{padding-inline-start:calc(var(--dsh-sidebar-row-padding, 8px) - var(--dsh-sidebar-paint-inset, 0px) + var(--dsh-workspace-indent, 0px) + var(--dsh-wsc-indent, 0px)) !important;}', // 原生缩进 + 虚拟缩进
        // —— 文件夹头：完全复用原生 projectRow 的 token 与尺寸 ——
        '.wsc-folder-row{display:flex;align-items:center;gap:var(--dsh-sidebar-label-gap, 8px);height:32px;box-sizing:border-box;border-radius:var(--dsw-radius-md, 6px);border-inline:var(--dsh-sidebar-paint-inset, 0px) solid transparent;background-clip:padding-box;padding:0 8px;padding-inline-start:calc(var(--dsh-sidebar-row-padding, 8px) - var(--dsh-sidebar-paint-inset, 0px) + var(--dsh-workspace-indent, 0px) + var(--dsh-wsc-indent, 0px) + var(--dsh-wsc-folder-indent, 0px));cursor:pointer;user-select:none;color:var(--dsw-alias-label-primary, inherit);flex:none;font-size:14px;}', // 与原生行同规格（folder-indent 独立叠加，不覆盖 section 的 indent）
        '@media (hover: hover){.wsc-folder-row:hover{background-color:var(--dsw-alias-interactive-bg-hover);}}', // 悬停底色（原生同款）
        '.wsc-folder-slot{flex:none;width:16px;height:20px;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary);}', // 与原生 slot 同规格
        '.wsc-folder-icon-slot{display:inline-flex;}', // 文件夹图标槽默认显示
        '.wsc-folder-chevron-slot{display:none;}', // 三角槽默认隐藏（原生 hover 才出现）
        '@media (hover: hover){.wsc-folder-row:hover .wsc-folder-icon-slot{display:none;}}', // hover 隐藏文件夹图标
        '@media (hover: hover){.wsc-folder-row:hover .wsc-folder-chevron-slot{display:inline-flex;}}', // hover 显示三角
        '.wsc-folder-glyph{display:block;width:16px;height:16px;background:currentColor;opacity:0.85;clip-path:polygon(0 18%,42% 18%,55% 34%,100% 34%,100% 88%,0 88%);}', // 文件夹形状（clip-path 描出原生轮廓）
        '.wsc-folder-arrow{display:block;width:0;height:0;border-left:5px solid currentColor;border-top:4px solid transparent;border-bottom:4px solid transparent;transition:transform 150ms var(--ds-ease-in-out);}', // 实心右三角（原生同款）
        '.wsc-folder-arrow.wsc-folder-open{transform:rotate(90deg);}', // 展开时朝下（原生 arrowOpen 同款旋转）
        '.wsc-folder-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;line-height:20px;}', // 与原生 title 同规格
        '.wsc-folder-count{flex:none;font-size:11px;opacity:0.5;line-height:20px;}', // 会话数弱化
        '.wsc-folder-actions{display:none;align-items:center;gap:2px;flex:none;}', // 操作区默认隐藏
        '@media (hover: hover){.wsc-folder-row:hover .wsc-folder-actions{display:inline-flex;}}', // hover 显示操作区（原生 rowActions 同款）
        '.wsc-folder-action{padding:0 4px;font-size:11px;opacity:0.7;cursor:pointer;line-height:20px;}', // 操作按钮
        '.wsc-folder-action:hover{opacity:1;}', // 操作按钮悬停加深
      ].join('') // 合并成一条样式
      document.head.append(style) // 注入
    }

    /**
     * 找到原生工作区树容器（排除搜索结果等其它 role="tree"）
     * @returns {HTMLElement|null} 树容器
     */
    function findHierarchyTree() {
      const slot = document.querySelector('[data-slot="sidebar.workspaces"]') // 工作区块
      if (slot === null) return null // 未渲染
      for (const tree of slot.querySelectorAll('[role="tree"]')) { // 可能有多个树（搜索结果）
        if (tree.querySelector('[data-row-key^="workspace:"]') !== null) return tree // 含工作区行的那棵
      }
      return null // 没有
    }

    /**
     * 取工作区行所属的区块元素（区块 = 头部行 + 会话行 + 原生子级）
     * @param {HTMLElement} row 工作区头行
     * @param {HTMLElement} tree 树容器
     * @returns {HTMLElement|null} 区块元素
     */
    function sectionOfRow(row, tree) {
      let node = row // 从行开始向上
      while (node !== null) { // 逐级上溯
        const parent = node.parentElement // 父元素
        if (parent === null) return null // 到了根
        if (parent === tree || parent.getAttribute('role') === 'group') return node // 父是树或原生子级容器 → 当前即区块
        node = parent // 继续上溯
      }
      return null // 不在树内
    }

    /**
     * 收集树里的工作区块（跳过"未分组"桶）
     * @param {HTMLElement} tree 树容器
     * @returns {{ id: string, section: HTMLElement, row: HTMLElement }[]} 区块列表
     */
    function collectHierarchySections(tree) {
      const entries = [] // 结果
      for (const row of tree.querySelectorAll('[data-row-key^="workspace:"]')) { // 所有工作区头行
        const id = (row.getAttribute('data-row-key') ?? '').slice('workspace:'.length) // 去掉前缀即工作区 id
        if (id === '') continue // 未分组桶不是真实工作区
        const section = sectionOfRow(row, tree) // 所属区块
        if (section === null) continue // 定位失败跳过
        entries.push({ id, section, row }) // 记录
      }
      return entries // 返回
    }

    /**
     * 写缩进变量（幂等：值没变就不写，避免无谓的样式变更）
     * 必须始终显式写入（含 0px）：自定义属性会继承，移除后原生子级会继承父区块的额外缩进
     * @param {HTMLElement} section 区块元素
     * @param {number} depth 虚拟深度（根 = 1）
     * @returns {void}
     */
    function writeHierarchyIndent(section, depth) {
      const extra = `${(depth - 1) * HIERARCHY_INDENT_PX}px` // 额外缩进（0px 也要写，压住继承）
      if (section.style.getPropertyValue('--dsh-wsc-indent') === extra) return // 没变
      section.style.setProperty('--dsh-wsc-indent', extra) // 写入
    }

    /**
     * 把折叠态对齐到用户操作过的原生行
     * 没被点过的行保持展开：原生默认是收起的，若一开始就跟随会把刚拖进来的子级藏起来
     * @param {{ id: string, row: HTMLElement }[]} entries 区块
     * @returns {void}
     */
    function syncCollapseWithNative(entries) {
      for (const { id, row } of entries) { // 逐行对齐
        if (!hierarchyToggled.has(id)) continue // 用户没点过这一行：保持插件自己的展开态
        if (row.getAttribute('aria-expanded') === 'false') hierarchyCollapsed.add(id) // 原生收起 → 子树一并收起
        else hierarchyCollapsed.delete(id) // 原生展开 → 子树展开
      }
    }

    /**
     * 应用层级：缩进、折叠隐藏、显示顺序
     * 全程只在调度器里执行，观察器已断开，自身写入不会再触发观察器
     * @returns {void}
     */
    function applyHierarchyNow() {
      const tree = findHierarchyTree() // 树容器
      if (tree === null) return // 未渲染
      const entries = collectHierarchySections(tree) // 区块
      if (entries.length === 0) return // 没有工作区
      ensureHierarchyStyle() // 保证缩进样式在位
      const observed = hierarchyObserved // 当前盯着的树（可能为 null）
      hierarchyObserver?.disconnect() // 写入期间断开：自身写入绝不触发下一轮
      try { // 保证异常也能恢复观察
        renderHierarchy(tree, entries) // 实际渲染
      } finally {
        if (hierarchyObserver !== null) hierarchyObserver.observe(observed ?? tree, HIERARCHY_OBSERVE) // 恢复观察（未挂载时先盯当前树）
      }
    }

    /**
     * 执行一轮渲染（由 applyHierarchyNow 在断开观察器的情况下调用）
     * @param {HTMLElement} tree 树容器
     * @param {{ id: string, section: HTMLElement, row: HTMLElement }[]} entries 区块
     * @returns {void}
     */
    function renderHierarchy(tree, entries) {
      const ids = entries.map((entry) => entry.id) // 在场的工作区 id
      const present = new Set(ids) // 快速判定
      const live = {} // 只保留两端都在场的关系
      for (const [childId, parentId] of Object.entries(hierarchyMap)) { // 逐条过滤
        if (present.has(childId) && present.has(parentId)) live[childId] = parentId // 双方都在场
      }
      const depths = hierarchyDepths(live, ids) // 深度表
      syncCollapseWithNative(entries) // 先把折叠态对齐原生展开/收起
      const hidden = hiddenByCollapse(live, hierarchyCollapsed) // 折叠隐藏集合
      const flexSections = renderFolders(entries) // 文件夹渲染（返回需要 flex 的区块）
      for (const entry of entries) { // 逐区块渲染
        const { id, section } = entry // 拆解
        writeHierarchyIndent(section, depths.get(id) ?? 1) // 缩进
        const wantDisplay = hidden.has(id) ? 'none' : (flexSections.has(section) ? 'flex' : '') // 折叠隐藏 > 文件夹 flex > 原生
        if (section.style.display !== wantDisplay) section.style.display = wantDisplay // 只在变化时写
      }
      applyHierarchyOrder(tree, entries, live) // 显示顺序
    }

    /**
     * 把虚拟子级排到父级后面：仅用 CSS order 调整视觉顺序，绝不移动 DOM 节点
     * 移动 DOM 会让 React 的兄弟节点失配（insertBefore 抛错），所以这里只改 order
     * @param {HTMLElement} tree 树容器
     * @param {{ id: string, section: HTMLElement }[]} entries 区块
     * @param {Record<string, string>} live 在场的层级映射
     * @returns {void}
     */
    function applyHierarchyOrder(tree, entries, live) {
      const direct = Array.from(tree.children) // 树的直接子元素
      const sectionId = new Map() // 区块元素 → 工作区 id
      for (const entry of entries) sectionId.set(entry.section, entry.id) // 建立索引
      const levels = direct.map((element) => ({ element, id: sectionId.get(element) ?? null })) // 逐个子元素取 id
      const levelIds = levels.filter((item) => item.id !== null).map((item) => item.id) // 本级工作区 id
      const hasRelation = levelIds.some((id) => live[id] !== undefined) // 本级是否有虚拟关系
      if (!hasRelation) { // 没有虚拟关系：彻底还原原生布局
        if (tree.style.display !== '') tree.style.display = '' // 清掉 flex
        if (tree.style.flexDirection !== '') tree.style.flexDirection = '' // 清掉方向
        for (const child of direct) { // 清掉每行的 order
          if (child.style.order !== '') child.style.removeProperty('order') // 只在有值时移除
        }
        return // 结束
      }
      if (tree.style.display !== 'flex') tree.style.display = 'flex' // 需要 order 生效
      if (tree.style.flexDirection !== 'column') tree.style.flexDirection = 'column' // 纵向排列
      const byId = new Map() // id → 直接子元素
      for (const item of levels) if (item.id !== null) byId.set(item.id, item.element) // 建索引
      const ordered = hierarchyOrder(levelIds, live) // 目标顺序
      const sequence = ordered.map((id) => byId.get(id)).filter((element) => element !== undefined) // 目标元素序列
      for (let index = 0; index < levels.length; index += 1) { // 非工作区块按原生位置插回
        if (levels[index].id !== null) continue // 工作区块已排好
        sequence.splice(Math.min(index, sequence.length), 0, levels[index].element) // 插回原位置
      }
      for (let index = 0; index < sequence.length; index += 1) { // 逐个写入 order
        const value = String(index) // 目标序号
        if (sequence[index].style.order !== value) sequence[index].style.order = value // 只在变化时写
      }
    }

    /**
     * 创建一个文件夹头行，结构与样式完全对齐 DSH 原生工作区行
     * 原生：projectRow(flex/32px/gap/radius/padding/14px) → folder 槽 + chevron 槽 + text + actions
     * @param {{id: string, name: string}} folder 文件夹
     * @returns {HTMLElement} 头行元素
     */
    function createFolderHeader(folder) {
      const header = document.createElement('div') // 头行（对齐原生 projectRow）
      header.setAttribute('data-wsc-folder-header', folder.id) // 标识
      header.className = 'wsc-folder-row' // 样式类（规则见注入样式表，全部复用原生 token）
      // —— 前导槽 1：文件夹图标（hover 时由 CSS 隐藏，露出三角）——
      const folderSlot = document.createElement('span') // 文件夹图标槽（16x20 对齐原生 slot）
      folderSlot.className = 'wsc-folder-slot wsc-folder-icon-slot' // 样式类
      const folderIcon = document.createElement('span') // 文件夹图标（描边路径，形状=原生文件夹）
      folderIcon.className = 'wsc-folder-glyph' // 样式类
      folderSlot.append(folderIcon) // 放入槽
      // —— 前导槽 2：展开三角（默认隐藏，hover 显示，对齐原生 chevron）——
      const chevronSlot = document.createElement('span') // 三角槽
      chevronSlot.className = 'wsc-folder-slot wsc-folder-chevron-slot' // 样式类
      const chevron = document.createElement('span') // 填充三角（原生是 IconTriangleRightFillRegular）
      chevron.setAttribute('data-wsc-folder-chevron', '') // 标记
      chevron.className = 'wsc-folder-arrow wsc-folder-open' // 样式类（默认展开，三角朝下）
      chevronSlot.append(chevron) // 放入槽
      // —— 文本区（对齐原生 projectText/title：14px/20px、单行省略）——
      const name = document.createElement('span') // 名字
      name.setAttribute('data-wsc-folder-name', '') // 标记
      name.className = 'wsc-folder-title' // 样式类
      name.textContent = folder.name // 名字文本
      const count = document.createElement('span') // 会话数（原生没有，弱化放右侧）
      count.setAttribute('data-wsc-folder-count', '') // 标记
      count.className = 'wsc-folder-count' // 样式类
      // —— 操作区（对齐原生 rowActions，hover 显示）——
      const actions = document.createElement('span') // 操作区
      actions.className = 'wsc-folder-actions' // 样式类
      const add = document.createElement('span') // 新建子文件夹按钮
      add.setAttribute('data-wsc-folder-add', '') // 标记
      add.textContent = '＋' // 加号
      add.setAttribute('title', '在此文件夹下新建子文件夹') // 提示
      add.className = 'wsc-folder-action' // 样式类
      const remove = document.createElement('span') // 删除按钮
      remove.setAttribute('data-wsc-folder-delete', '') // 标记
      remove.textContent = '✕' // 叉号
      remove.setAttribute('title', '删除文件夹（会话回到未分组）') // 提示
      remove.className = 'wsc-folder-action' // 样式类
      actions.append(add, remove) // 放入操作区
      header.append(folderSlot, chevronSlot, name, count, actions) // 组装（与原生列顺序一致）
      return header // 返回
    }

    /**
     * 更新文件夹头行的名字、会话数、折叠字形（改名中不动内容）
     * @param {HTMLElement} header 头行
     * @param {{id: string, name: string}} folder 文件夹
     * @param {number} count 当前显示的会话数
     * @param {Set<string>} collapsed 折叠集合
     * @returns {void}
     */
    function updateFolderHeader(header, folder, count, collapsed) {
      const chevron = header.querySelector('[data-wsc-folder-chevron]') // 展开三角
      if (chevron !== null && chevron.classList.contains('wsc-folder-open') === collapsed.has(folder.id)) { // 展开态类名需与折叠态相反
        if (collapsed.has(folder.id)) chevron.classList.remove('wsc-folder-open') // 折叠：去掉展开类（三角朝右）
        else chevron.classList.add('wsc-folder-open') // 展开：加展开类（三角朝下）
      }
      if (header.dataset.wscEditing === '1') return // 正在改名：不动内容
      const nameEl = header.querySelector('[data-wsc-folder-name]') // 名字节点
      if (nameEl !== null && nameEl.textContent !== folder.name) nameEl.textContent = folder.name // 只在变化时写
      const countEl = header.querySelector('[data-wsc-folder-count]') // 计数节点
      const text = count > 0 ? String(count) : '' // 0 不显示
      if (countEl !== null && countEl.textContent !== text) countEl.textContent = text // 只在变化时写
    }

    /**
     * 取元素在容器里的"直接子项"：DSH 会给行套一层 span（HoverCard），order/display 必须写在直接子项上
     * @param {HTMLElement} container 容器（工作区区块）
     * @param {HTMLElement} element 行或任意后代
     * @returns {HTMLElement|null} 直接子项；不在容器内返回 null
     */
    function directItemOf(container, element) {
      let node = element // 从目标向上找
      while (node !== null && node.parentElement !== container) node = node.parentElement // 直到父就是容器
      return node // 找不到时 node 为 null
    }

    /**
     * 渲染一个工作区区块里的文件夹与会话归属
     * 会话行外层还有 span 包裹，所以排序与隐藏都作用在"直接子项"上
     * @param {{ id: string, section: HTMLElement, row: HTMLElement }} entry 工作区区块
     * @param {{id: string, name: string}[]} folders 该工作区的文件夹（按创建顺序）
     * @param {boolean} workspaceCollapsed 该工作区是否被原生收起
     * @returns {boolean} 该区块是否需要 flex（order 才生效）
     */
    function renderWorkspaceFolders(entry, folders, workspaceCollapsed) {
      const section = entry.section // 区块
      const children = Array.from(section.children) // 直接子元素
      const headers = new Map() // 文件夹 id → 头行
      for (const el of children) { // 找出已注入的头行
        const id = el.getAttribute('data-wsc-folder-header') // 标记
        if (id !== null) headers.set(id, el) // 记录
      }
      const sessionIds = [] // 会话 id（原生顺序）
      const itemBySession = new Map() // 会话 id → 直接子项
      for (const row of section.querySelectorAll('[data-row-key^="session:"]')) { // 区块内所有会话行
        const sessionId = (row.getAttribute('data-row-key') ?? '').slice('session:'.length) // 会话 id
        if (sessionId === '') continue // 异常跳过
        const item = directItemOf(section, row) // 取直接子项
        if (item === null || itemBySession.has(sessionId)) continue // 不在本级或重复
        sessionIds.push(sessionId) // 记录顺序
        itemBySession.set(sessionId, item) // 记录元素
      }
      if (folders.length === 0) { // 没有文件夹：还原成原生布局
        for (const el of headers.values()) el.remove() // 移除头行
        if (section.style.flexDirection !== '') section.style.flexDirection = '' // 还原方向
        for (const el of Array.from(section.children)) if (el.style.order !== '') el.style.removeProperty('order') // 清 order
        for (const item of new Set(itemBySession.values())) if (item.style.display !== '') item.style.removeProperty('display') // 清折叠隐藏
        return false // 不需要 flex
      }
      if (section.style.flexDirection !== 'column') section.style.flexDirection = 'column' // 纵向排列（display 由层级渲染统一决定）
      const keep = new Set(folders.map((folder) => folder.id)) // 仍存在的文件夹
      for (const [id, el] of headers) { // 清理已删除的文件夹头
        if (keep.has(id)) continue // 保留
        el.remove() // 移除
        headers.delete(id) // 出表
      }
      const { order, hidden, hiddenFolders, folderRanks } = folderLayout(folders, sessionIds, sessionFolderMap, folderCollapsed, sessionActivity) // 计算顺序与隐藏（最新未归组会话提顶）+ 活跃度表
      const counts = new Map(folders.map((folder) => [folder.id, 0])) // 计数初始化
      for (const sessionId of sessionIds) { // 统计各文件夹的会话数
        const folderId = sessionFolderMap[sessionId] // 归属
        if (folderId !== undefined && counts.has(folderId)) counts.set(folderId, (counts.get(folderId) ?? 0) + 1) // 累加
      }
      const folderById = new Map(folders.map((folder) => [folder.id, folder])) // id → 文件夹
      for (const folder of folders) { // 确保头行存在并更新
        let header = headers.get(folder.id) // 已有头行
        if (header === undefined) { // 需要新建
          header = createFolderHeader(folder) // 创建
          section.append(header) // 挂进区块
          headers.set(folder.id, header) // 记录
        }
        updateFolderHeader(header, folder, counts.get(folder.id) ?? 0, folderCollapsed) // 更新内容
        let depth = 1 // 层级（根 = 1）
        for (let cursor = folder.parentId; cursor !== null && cursor !== undefined && folderById.has(cursor) && depth < 6;) { // 沿父链上溯
          depth += 1 // 层数递增
          cursor = folderById.get(cursor).parentId // 上移
        }
        const indent = `${depth * 12}px` // 每层缩进 12px（根文件夹也缩进一层，对齐工作区下的实际子级）
        if (header.style.getPropertyValue('--dsh-wsc-folder-indent') !== indent) header.style.setProperty('--dsh-wsc-folder-indent', indent) // 只在变化时写（独立变量，不覆盖 section 的 indent）
        const want = workspaceCollapsed || hiddenFolders.has(folder.id) ? 'none' : '' // 工作区收起 或 祖先文件夹折叠 → 隐藏文件夹头
        if (header.style.display !== want) header.style.display = want // 只在变化时写
      }
      const workspaceItem = directItemOf(section, entry.row) ?? entry.row // 工作区头行的直接子项
      const sequence = [workspaceItem] // 工作区头行第一
      const group = children.find((el) => el.getAttribute('role') === 'group') // 原生子工作区容器

      // 计算顶层虚拟文件夹集合（parentId 非法或父文件夹不在场即为顶层）
      const known = new Set(folders.map((folder) => folder.id))
      const topLevelFolderIds = new Set()
      for (const folder of folders) {
        const parent = folder.parentId
        if (parent === null || parent === undefined || !known.has(parent) || parent === folder.id) {
          topLevelFolderIds.add(folder.id) // 顶层文件夹：不随子文件夹拆开
        }
      }

      // 按 folderLayout 返回的 order 组织成"块"：每个顶层文件夹及其所有后代（嵌套子文件夹+会话）为一个不可拆分的块
      // 这样可保证二级虚拟目录紧跟其一级父目录，不会被活跃度重排拆散
      const blocks = [] // 待排序的顶层块：虚拟目录块 + 散项会话块 + group 块
      let currentBlock = null // 当前正在填充的顶层文件夹块
      let isFirstItem = true // order 数组的第一个元素标志（用于最新未归组会话置顶）
      for (const key of order) { // order 已按层级展开：folder:X → 其直接会话 → 子文件夹 → 其会话 …
        if (key.startsWith('folder:')) {
          const folderId = key.slice('folder:'.length) // 文件夹 id
          if (topLevelFolderIds.has(folderId)) { // 遇到新的顶层文件夹：开启新块
            currentBlock = { type: 'folder', id: folderId, items: [], rank: folderRanks.get(folderId) ?? 0 }
            blocks.push(currentBlock)
          }
          if (currentBlock !== null) { // 将文件夹头加入当前块（子文件夹也归入其祖先的块，保持层级）
            const element = headers.get(folderId)
            if (element !== undefined) currentBlock.items.push({ type: 'folder', element })
          }
          isFirstItem = false
        } else if (key.startsWith('session:')) {
          const sessionId = key.slice('session:'.length) // 会话 id
          const element = itemBySession.get(sessionId) // 会话直接子项
          if (element !== undefined) {
            if (currentBlock !== null) {
              currentBlock.items.push({ type: 'session', element }) // 会话紧跟其所属文件夹
            } else {
              // 不属于任何文件夹的会话（最新未归组置顶，或其余未归组）：单独成块
              const sessionRank = isFirstItem ? Infinity : (sessionActivity.get(sessionId) ?? -Infinity)
              blocks.push({ type: 'loose', items: [{ type: 'session', element }], rank: sessionRank })
            }
          }
          isFirstItem = false
        }
      }

      // group 块（真实子工作区）作为一个整体块，与顶层虚拟目录按活跃度混排；group 内部子行不拆开
      if (group !== undefined) {
        let groupRank = 0 // 实际块活跃度（无数据时 0，排最后）
        for (const row of group.querySelectorAll('[data-row-key^="workspace:"]')) { // 遍历 group 内实际子工作区行
          const id = (row.getAttribute('data-row-key') ?? '').slice('workspace:'.length) // 子工作区 id
          if (id === '') continue // 跳过非工作区行
          const at = workspaceActivity.get(id) // 该子工作区的活跃度（区内会话 max updatedAt）
          if (Number.isFinite(at) && at > groupRank) groupRank = at // 有更新活动则抬升
        }
        blocks.push({ type: 'group', element: group, rank: groupRank, items: [{ type: 'group', element: group }] })
      }

      // 所有块按活跃度降序排列；块内部保持 folderLayout 已计算好的层级顺序
      blocks.sort((a, b) => b.rank - a.rank) // 活跃度降序（同分保持原序）
      for (const block of blocks) { // 按块顺序展开到 sequence
        for (const item of block.items) {
          if (item.element !== undefined) sequence.push(item.element) // 插入 DOM 元素
        }
      }
      const overflowRow = section.querySelector('[data-row-key^="overflow:"]') // "显示更多会话"按钮
      const overflowItem = overflowRow === null ? null : directItemOf(section, overflowRow) // 其直接子项
      if (overflowItem !== null) sequence.push(overflowItem) // 放最后
      for (const el of Array.from(section.children)) if (!sequence.includes(el)) sequence.push(el) // 兜底：没排到的追加
      sequence.forEach((el, index) => { // 逐个写 order
        const value = String(index) // 目标序号
        if (el.style.order !== value) el.style.order = value // 只在变化时写
      })
      for (const [sessionId, item] of itemBySession) { // 折叠隐藏
        const want = hidden.has(sessionId) ? 'none' : '' // 目标 display
        if (item.style.display !== want) item.style.display = want // 只在变化时写
      }
      return true // 需要 flex（order 才生效）
    }

    /**
     * 逐个工作区渲染文件夹
     * @param {{ id: string, section: HTMLElement, row: HTMLElement }[]} entries 区块
     * @returns {Set<HTMLElement>} 需要 flex 布局的区块（display 由层级渲染统一写入）
     */
    function renderFolders(entries) {
      const byWorkspace = new Map() // 工作区 → 文件夹列表
      for (const folder of Object.values(folderMap)) { // 按工作区分组
        const bucket = byWorkspace.get(folder.workspaceId) // 取桶
        if (bucket === undefined) byWorkspace.set(folder.workspaceId, [folder]) // 首次建桶
        else bucket.push(folder) // 追加
      }
      for (const bucket of byWorkspace.values()) { // 按创建时间排序
        bucket.sort((left, right) => (left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0)) // 稳定的先后
      }
      const flexSections = new Set() // 需要 flex 的区块
      for (const entry of entries) { // 逐区块
        const collapsed = entry.row.getAttribute('aria-expanded') === 'false' // 工作区是否被原生收起（原生行写 aria-expanded）
        if (renderWorkspaceFolders(entry, byWorkspace.get(entry.id) ?? [], collapsed)) flexSections.add(entry.section) // 记录
      }
      return flexSections // 返回
    }

    /**
     * 从宿主拉取最新文件夹与会话归属
     * @returns {Promise<void>} 拉取完成
     */
    async function refreshFolders() {
      try {
        const response = await fetch('/api/workspace-change/folders', { // 查询路由
          method: 'POST',
          headers: { 'content-type': 'application/json' }, // JSON 头
          body: JSON.stringify({ action: 'list' }), // 只读动作
        })
        if (!response.ok) return // HTTP 失败保留旧状态
        const body = await response.json() // 解析外壳
        if (body.ok === false || body.value?.folders === undefined) return // 业务失败保留旧状态
        folderMap = normalizeFolders(body.value.folders) // 更新文件夹表
        sessionFolderMap = normalizeSessionFolders(body.value.sessionFolders, folderMap) // 更新归属表
        hierarchyScheduler.request() // 排一次重绘
      } catch { /* 网络失败保留旧状态 */ }
    }

    /**
     * 调用文件夹 API 并把返回快照写回状态
     * @param {string} action 动作名
     * @param {Record<string, unknown>} payload 参数
     * @returns {Promise<boolean>} 是否成功
     */
    async function folderApi(action, payload) {
      try {
        const response = await fetch('/api/workspace-change/folders', { // 文件夹路由
          method: 'POST',
          headers: { 'content-type': 'application/json' }, // JSON 头
          body: JSON.stringify({ action, ...payload }), // 动作 + 参数
        })
        const body = await response.json() // 解析外壳
        if (body.ok === false) { // 被拒绝（工作区/文件夹不存在、名字非法）
          console.warn('[dsh-workspace-change] 文件夹操作被拒绝：', action, body.error?.code, body.error?.message) // 诊断
          return false // 未生效
        }
        folderMap = normalizeFolders(body.value?.folders ?? {}) // 更新文件夹表
        sessionFolderMap = normalizeSessionFolders(body.value?.sessionFolders ?? {}, folderMap) // 更新归属表
        hierarchyScheduler.request() // 重绘
        return true // 成功
      } catch (error) {
        console.warn('[dsh-workspace-change] 文件夹操作失败：', action, error) // 诊断
        return false // 失败
      }
    }

    /**
     * 在某个工作区或某个文件夹下新建文件夹，并立刻进入改名
     * @param {string} workspaceId 工作区 id
     * @param {string|null} parentId 父文件夹 id（null = 建在工作区顶层）
     * @returns {Promise<void>} 完成
     */
    async function createFolder(workspaceId, parentId = null) {
      const before = new Set(Object.keys(folderMap)) // 记录已有 id
      if (!await folderApi('create', { workspaceId, parentId })) return // 失败即止
      const created = Object.keys(folderMap).find((id) => !before.has(id)) // 找出新建的那个
      hierarchyScheduler.flush() // 先渲染出文件夹头
      if (created !== undefined) beginFolderRename(created) // 直接进入改名
    }

    /**
     * 删除文件夹（会话回到未分组，不删任何会话）
     * @param {string} folderId 文件夹 id
     * @returns {Promise<void>} 完成
     */
    async function deleteFolder(folderId) {
      folderCollapsed.delete(folderId) // 清折叠登记
      await folderApi('delete', { folderId }) // 调接口
    }

    /**
     * 改文件夹名
     * @param {string} folderId 文件夹 id
     * @param {string} name 新名字
     * @returns {Promise<void>} 完成
     */
    async function renameFolder(folderId, name) {
      await folderApi('rename', { folderId, name }) // 调接口
    }

    /**
     * 把会话放进文件夹（folderId 为 null 表示移出）
     * @param {string} sessionId 会话 id
     * @param {string|null} folderId 目标文件夹
     * @returns {Promise<void>} 完成
     */
    async function assignSession(sessionId, folderId) {
      await folderApi('assign', { sessionId, folderId }) // 调接口
    }

    /**
     * 进入文件夹改名：把名字换成输入框，Enter/失焦保存，Esc 取消
     * @param {string} folderId 文件夹 id
     * @returns {void}
     */
    function beginFolderRename(folderId) {
      const folder = folderMap[folderId] // 取文件夹
      if (folder === undefined) return // 已不存在
      const header = document.querySelector(`[data-wsc-folder-header="${folderId}"]`) // 找到头行
      if (header === null || header.dataset.wscEditing === '1') return // 没渲染或已在改名
      const nameEl = header.querySelector('[data-wsc-folder-name]') // 名字节点
      if (nameEl === null) return // 结构异常
      header.dataset.wscEditing = '1' // 标记正在改名（渲染时跳过这个头）
      const input = document.createElement('input') // 输入框
      input.value = folder.name // 初始值
      input.style.cssText = 'flex:1;min-width:0;font:inherit;font-size:12px;padding:1px 4px;border:1px solid var(--dsw-alias-border-l3,#d0d7de);border-radius:4px;background:var(--dsw-alias-bg-layer-1,transparent);color:inherit;' // 与行内风格一致
      const finish = (save) => { // 收尾
        if (header.dataset.wscEditing !== '1') return // 已经结束（避免 blur 与回车重复触发）
        header.dataset.wscEditing = '' // 先解除标记
        const value = input.value // 读新值
        if (input.parentElement !== null) { // 输入框还在 DOM 里才换回文本（渲染可能已重建头行）
          nameEl.textContent = folder.name // 先还原，成功后由渲染更新
          input.replaceWith(nameEl) // 换回文本
        }
        if (save) void renameFolder(folderId, value) // 保存
        else hierarchyScheduler.request() // 取消则重绘还原
      }
      input.addEventListener('keydown', (event) => { // 键盘
        if (event.key === 'Enter') { event.preventDefault(); finish(true) } // 回车保存
        else if (event.key === 'Escape') { event.preventDefault(); finish(false) } // Esc 取消
      })
      input.addEventListener('blur', () => { finish(true) }) // 失焦保存
      nameEl.replaceWith(input) // 换上输入框
      input.focus() // 聚焦
      input.select() // 全选便于覆盖
    }

    /**
     * 从宿主拉取最新层级映射
     * @returns {Promise<void>} 拉取完成
     */
    async function refreshHierarchy() {
      try {
        const response = await fetch('/api/workspace-change/hierarchy', { // 查询路由
          method: 'POST',
          headers: { 'content-type': 'application/json' }, // JSON 头
          body: JSON.stringify({ action: 'list' }), // 只读动作
        })
        if (!response.ok) return // HTTP 失败保留旧映射
        const body = await response.json() // 解析外壳
        if (body.ok === false || body.value?.hierarchy === undefined) return // 业务失败保留旧映射
        hierarchyMap = normalizeHierarchy(body.value.hierarchy) // 更新映射
        hierarchyScheduler.request() // 排一次重绘
      } catch { /* 网络失败保留旧映射 */ }
    }

    /**
     * 挂载层级渲染：注入样式、观察树结构、绑定拖放
     * @returns {boolean} 是否已挂在树上
     */
    function mountHierarchy() {
      const tree = findHierarchyTree() // 树容器
      if (tree === null) return false // 还没渲染
      ensureHierarchyStyle() // 样式在位
      hierarchyObserver ??= new MutationObserver(() => { hierarchyScheduler.request() }) // 结构变了只排队，不直接改 DOM
      if (hierarchyObserved === tree) return true // 已盯住同一棵树：观察器会继续送变化
      hierarchyObserver.disconnect() // 停掉旧的观察
      hierarchyObserver.observe(tree, HIERARCHY_OBSERVE) // 盯住新树
      hierarchyObserved = tree // 记录
      bindHierarchyDrag(tree) // 绑定拖放
      hierarchyScheduler.request() // 排一次重绘
      return true // 已挂载
    }

    /**
     * 调用 API 设置父子关系并刷新显示
     * @param {string} childId 子工作区 id
     * @param {string|null} parentId 父工作区 id（null = 解除）
     * @returns {Promise<boolean>} 是否成功
     */
    async function setHierarchy(childId, parentId) {
      try {
        const response = await fetch('/api/workspace-change/hierarchy', { // 设置路由
          method: 'POST',
          headers: { 'content-type': 'application/json' }, // JSON 头
          body: JSON.stringify({ action: 'set', childId, parentId }), // JSON 体
        })
        const body = await response.json() // 解析外壳
        if (body.ok === false) { // 被拒绝（成环/超 5 层/未知 id）
          console.warn('[dsh-workspace-change] 层级设置被拒绝：', body.error?.code, body.error?.message) // 诊断
          return false // 未生效
        }
        hierarchyMap = normalizeHierarchy(body.value?.hierarchy ?? {}) // 更新映射
        hierarchyScheduler.request() // 重绘
        return true // 成功
      } catch (error) {
        console.warn('[dsh-workspace-change] 层级设置失败：', error) // 诊断
        return false // 失败
      }
    }

    /**
     * 清除拖放高亮
     * @returns {void}
     */
    function clearHierarchyHighlight() {
      if (hierarchyDragTarget === null) return // 没有高亮
      hierarchyDragTarget.style.removeProperty('outline') // 取消描边
      hierarchyDragTarget.style.removeProperty('outline-offset') // 取消偏移
      hierarchyDragTarget = null // 复位
    }

    /**
     * 清除会话拖放的高亮
     * @returns {void}
     */
    function clearFolderHighlight() {
      if (folderDragTarget === null) return // 没有高亮
      folderDragTarget.style.removeProperty('outline') // 取消描边
      folderDragTarget.style.removeProperty('outline-offset') // 取消偏移
      folderDragTarget = null // 复位
    }

    /**
     * 给工作区树绑定拖放：拖工作区行到另一个工作区行即建立父子关系
     * @param {HTMLElement} tree 树容器
     * @returns {void}
     */
    function bindHierarchyDrag(tree) {
      if (hierarchyBound === tree) return // 同一棵树只绑定一次
      hierarchyBound = tree // 记录
      const rowOf = (target) => (target instanceof Element ? target.closest('[data-row-key^="workspace:"]') : null) // 就近取工作区行
      const idOf = (row) => (row === null ? '' : (row.getAttribute('data-row-key') ?? '').slice('workspace:'.length)) // 行 → 工作区 id
      const sessionRowOf = (target) => (target instanceof Element ? target.closest('[data-row-key^="session:"]') : null) // 就近取会话行
      const sessionIdOf = (row) => (row === null ? '' : (row.getAttribute('data-row-key') ?? '').slice('session:'.length)) // 行 → 会话 id
      const folderHeaderOf = (target) => (target instanceof Element ? target.closest('[data-wsc-folder-header]') : null) // 就近取文件夹头行
      const folderIdOf = (header) => (header === null ? '' : (header.getAttribute('data-wsc-folder-header') ?? '')) // 头行 → 文件夹 id
      tree.addEventListener('dragstart', (event) => { // 捕获阶段先于原生处理器
        const row = rowOf(event.target) // 起点行
        const id = idOf(row) // 起点工作区
        if (id === '') return // 未分组桶或非工作区行，不接管
        hierarchyDragChild = id // 记录拖动来源
        event.dataTransfer?.setData(HIERARCHY_MIME, id) // 写入自定义 MIME（原生读不到）
        event.stopPropagation() // 阻断原生"工作区拖动排序"，避免两套语义打架
      }, true)
      tree.addEventListener('dragover', (event) => { // 悬停判定
        if (hierarchyDragChild === null) return // 不是本插件的拖动
        if (!Array.from(event.dataTransfer?.types ?? []).includes(HIERARCHY_MIME)) return // 载荷不匹配
        const row = rowOf(event.target) // 目标行
        const id = idOf(row) // 目标工作区
        if (row === null || id === '' || id === hierarchyDragChild) return // 不能拖到自己/未分组桶
        event.preventDefault() // 允许放下
        event.stopPropagation() // 不让原生画插入标记
        if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'move' // 光标语义
        if (hierarchyDragTarget !== row) { // 换了目标
          clearHierarchyHighlight() // 先清旧高亮
          hierarchyDragTarget = row // 记录新目标
          row.style.outline = '2px dashed var(--dsw-alias-state-business-primary,#3975ea)' // 虚线提示
          row.style.outlineOffset = '-2px' // 描边贴住行边缘
        }
      }, true)
      tree.addEventListener('dragleave', (event) => { // 离开目标行
        if (hierarchyDragTarget === null || !(event.target instanceof Element)) return // 没有高亮或来源异常
        if (event.target.closest('[data-row-key^="workspace:"]') !== hierarchyDragTarget) return // 不是高亮的行
        if (event.relatedTarget instanceof Node && hierarchyDragTarget.contains(event.relatedTarget)) return // 只是行内子元素间移动
        clearHierarchyHighlight() // 真正离开才清除
      }, true)
      tree.addEventListener('drop', (event) => { // 放下即建立层级
        const childId = hierarchyDragChild // 拖动来源
        const row = rowOf(event.target) // 目标行
        const parentId = idOf(row) // 父工作区
        hierarchyDragChild = null // 复位拖动状态
        clearHierarchyHighlight() // 清高亮
        if (childId === null || row === null || parentId === '' || parentId === childId) return // 无效放置
        event.preventDefault() // 阻止原生处理
        event.stopPropagation() // 阻止冒泡
        void setHierarchy(childId, parentId) // 异步写入
      }, true)
      tree.addEventListener('dragend', () => { // 拖动结束（含取消）
        hierarchyDragChild = null // 复位
        clearHierarchyHighlight() // 清高亮
      }, true)
      tree.addEventListener('click', (event) => { // 原生展开/收起发生在行上，这里只做登记
        const id = idOf(rowOf(event.target)) // 被点的行
        if (id === '') return // 不是真实工作区
        hierarchyToggled.add(id) // 之后这一行的折叠态跟随原生
        hierarchyScheduler.request() // 等原生把 aria-expanded 改好后对齐一次
      }, true)
      // —— 会话拖进文件夹：只挂自己的 MIME，不干扰原生会话排序 ——
      tree.addEventListener('dragstart', (event) => { // 捕获阶段
        const sessionRow = sessionRowOf(event.target) // 起点会话行
        if (sessionRow === null) return // 不是会话
        const sessionId = sessionIdOf(sessionRow) // 会话 id
        if (sessionId === '') return // 无 id 不处理
        event.dataTransfer?.setData(FOLDER_SESSION_MIME, sessionId) // 写入自定义 MIME
      }, true)
      tree.addEventListener('dragover', (event) => { // 悬停到文件夹头/工作区头
        if (!Array.from(event.dataTransfer?.types ?? []).includes(FOLDER_SESSION_MIME)) return // 不是会话拖动
        const header = folderHeaderOf(event.target) // 文件夹头
        const row = rowOf(event.target) // 工作区头（拖到这里 = 移出文件夹）
        if (header === null && row === null) return // 其余位置交给原生排序
        event.preventDefault() // 允许放下
        event.stopPropagation() // 不让原生排序接手
        if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'move' // 光标语义
        const target = header ?? row // 高亮目标
        if (folderDragTarget !== target) { // 换目标
          clearFolderHighlight() // 清旧高亮
          folderDragTarget = target // 记录
          target.style.outline = '2px dashed var(--dsw-alias-state-business-primary,#3975ea)' // 虚线提示
          target.style.outlineOffset = '-2px' // 贴边
        }
      }, true)
      tree.addEventListener('dragleave', (event) => { // 离开高亮目标
        if (folderDragTarget === null || !(event.target instanceof Element)) return // 没高亮
        if (event.target.closest('[data-wsc-folder-header],[data-row-key^="workspace:"]') !== folderDragTarget) return // 不是高亮元素
        if (event.relatedTarget instanceof Node && folderDragTarget.contains(event.relatedTarget)) return // 行内移动
        clearFolderHighlight() // 真正离开
      }, true)
      tree.addEventListener('drop', (event) => { // 放下会话
        if (!Array.from(event.dataTransfer?.types ?? []).includes(FOLDER_SESSION_MIME)) return // 不是会话拖动
        const sessionId = event.dataTransfer?.getData(FOLDER_SESSION_MIME) ?? '' // 会话 id
        const header = folderHeaderOf(event.target) // 文件夹头
        const row = rowOf(event.target) // 工作区头
        clearFolderHighlight() // 清高亮
        if (sessionId === '' || (header === null && row === null)) return // 无效放置
        event.preventDefault() // 阻止原生处理
        event.stopPropagation() // 阻止冒泡
        const folderId = header === null ? null : folderIdOf(header) // 拖到工作区头 = 移出文件夹
        if (header !== null && folderId === '') return // 头行标识异常
        void assignSession(sessionId, folderId) // 写入归属
      }, true)
      // —— 文件夹头：点击折叠、✕ 删除、双击改名 ——
      tree.addEventListener('click', (event) => { // 文件夹头交互
        const header = folderHeaderOf(event.target) // 是否点在文件夹头
        if (header === null) return // 不是
        event.preventDefault() // 不触发导航
        event.stopPropagation() // 不冒泡到原生
        const folderId = folderIdOf(header) // 文件夹 id
        if (folderId === '') return // 标识异常
        const folder = folderMap[folderId] // 查文件夹（拿到所属工作区）
        const deleting = event.target instanceof Element && event.target.closest('[data-wsc-folder-delete]') !== null // 点了删除
        if (deleting) { void deleteFolder(folderId); return } // 删除文件夹（会话回到未分组）
        const adding = event.target instanceof Element && event.target.closest('[data-wsc-folder-add]') !== null // 点了新建子文件夹
        if (adding) { if (folder !== undefined) void createFolder(folder.workspaceId, folderId); return } // 在该文件夹下建子文件夹
        if (folderCollapsed.has(folderId)) folderCollapsed.delete(folderId) // 展开
        else folderCollapsed.add(folderId) // 折叠
        hierarchyScheduler.flush() // 立即重绘
      }, true)
      tree.addEventListener('dblclick', (event) => { // 双击名字改名
        if (!(event.target instanceof Element)) return // 来源异常
        const nameEl = event.target.closest('[data-wsc-folder-name]') // 名字节点
        if (nameEl === null) return // 不是名字
        const header = folderHeaderOf(nameEl) // 所属头行
        if (header === null) return // 结构异常
        event.preventDefault() // 不选中文字
        event.stopPropagation() // 不冒泡
        beginFolderRename(folderIdOf(header)) // 进入改名
      }, true)
      tree.addEventListener('contextmenu', (event) => { // 右键文件夹头 → 在该文件夹下建子文件夹
        const header = folderHeaderOf(event.target) // 是否点在文件夹头
        if (header === null) return // 不是文件夹头，交给原生右键菜单
        event.preventDefault() // 不弹原生菜单
        event.stopPropagation() // 不冒泡
        const folderId = folderIdOf(header) // 文件夹 id
        const folder = folderMap[folderId] // 查文件夹
        if (folder !== undefined) void createFolder(folder.workspaceId, folderId) // 在该文件夹下建子文件夹
      }, true)
    }

    /** cordis 依赖的服务名：工作区/会话（排序与最近列表）、槽位（设置页与对话框）、右键菜单（菜单贡献） */
    const inject = ['workspaces', 'sessions', 'slots', 'contextMenus'];

    // —— 右键菜单对话框的挂起状态（零依赖响应式：getSnapshot + subscribe 同 ObservableSnapshot 形状）——
    const dialogListeners = new Set() // 订阅者集合
    let dialogValue = null // 当前值：{ workspaceId, title } | null
    const dialogState = { // 响应式状态（形状对齐宿主 ObservableSnapshot）
      getSnapshot: () => dialogValue, // 读当前挂起工作区
      set: (value) => { // 写入并通知订阅者
        dialogValue = value // 更新值
        for (const listener of [...dialogListeners]) listener() // 逐个通知（拷贝防重入）
      },
      subscribe: (listener) => { // 订阅变化
        dialogListeners.add(listener) // 加入集合
        return () => { dialogListeners.delete(listener) } // 退订函数
      },
    }

    // 行内样式表（模块级共享：设置页与对话框共用）
    const styles = {
      root: { padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13, color: 'var(--dsw-alias-label-primary, inherit)' },
      row: { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 6 },
      rowTitle: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      summary: { opacity: 0.66, fontSize: 12 },
      button: { border: 'none', background: 'none', color: 'var(--dsw-alias-state-business-primary, #3975ea)', cursor: 'pointer', padding: '2px 6px' },
      form: { display: 'flex', flexDirection: 'column', gap: 10, padding: '10px 12px', border: '1px solid var(--dsw-alias-border-l3, #e5e5e5)', borderRadius: 8 },
      field: { display: 'flex', flexDirection: 'column', gap: 4 },
      select: { fontSize: 13, padding: '4px 8px', borderRadius: 6, border: '1px solid var(--dsw-alias-border-l3, #e5e5e5)', background: 'var(--dsw-alias-bg-layer-1, inherit)', color: 'inherit' },
      actions: { display: 'flex', gap: 8, justifyContent: 'flex-end' },
    }

    /**
     * 设置页组件：工作区列表 + 每工作区会话默认设置编辑（fetch 驱动，自包含状态）
     * props：close（设置面板关闭）+ 标准渲染 props（防御式解构）
     * @param {object} props 组件属性
     * @returns {object} React 元素
     */
    function WorkspaceSettingsSection(props) {
      const React = require('react') // 模块加载器提供 React
      const { close } = props // 设置面板的关闭回调（owner 契约）
      const [catalog, setCatalog] = React.useState(null) // 目录数据（null = 加载中）
      const [editing, setEditing] = React.useState(null) // 正在编辑的工作区（null = 列表态）
      const [error, setError] = React.useState('') // 错误信息
      // 拉取目录（挂载时一次；保存后由保存函数回调刷新）
      React.useEffect(() => {
        let cancelled = false // 卸载标记
        fetch('/api/workspace-change/catalog', { method: 'POST' }) // 目录路由
          .then((response) => response.json()) // 解析外壳
          .then((body) => { if (!cancelled) setCatalog(body.value) }) // 写入目录
          .catch((reason) => { if (!cancelled) setError(String(reason)) }) // 错误记录
        return () => { cancelled = true } // 卸载取消
      }, [])
      // 行内样式表已提为模块级共享（见上方 styles）
      // 保存当前编辑内容（POST /save 后刷新目录）
      const save = async (workspaceId, settings) => {
        try {
          const response = await fetch('/api/workspace-change/save', { // 保存路由
            method: 'POST',
            headers: { 'content-type': 'application/json' }, // JSON 头
            body: JSON.stringify({ workspaceId, settings }), // 请求体
          })
          const body = await response.json() // 解析外壳
          if (!response.ok || body.ok === false) throw new Error(body?.error?.message ?? `HTTP ${response.status}`) // 业务错误
          setEditing(null) // 回到列表态
          setCatalog(body.value.catalog) // 刷新目录
        } catch (reason) {
          setError(String(reason)) // 错误展示
        }
      }
      if (catalog === null) return React.createElement('div', { style: styles.root }, error || '加载中…') // 首屏
      // 编辑表单（选工作区后渲染）
      if (editing !== null) {
        const workspace = catalog.workspaces.find((row) => row.workspaceId === editing) // 当前编辑对象
        if (workspace === undefined) return null // 目标消失
        return React.createElement(WorkspaceEditForm, { // 编辑表单组件
          workspace, catalogs: { presets: catalog.presets, permissions: catalog.permissions, models: catalog.models }, defaults: { preset: catalog.defaultPreset, permission: catalog.defaultPermission, model: catalog.defaultModel }, onSave: save, onCancel: () => setEditing(null), styles,
        })
      }
      // 列表态：每个工作区一行
      return React.createElement('div', { style: styles.root },
        error !== '' ? React.createElement('div', { style: { color: '#d33' } }, error) : null, // 错误条
        catalog.workspaces.map((workspace) => React.createElement('div', { key: workspace.workspaceId, style: styles.row }, // 行容器
          React.createElement('span', { style: styles.rowTitle, title: workspace.path }, workspace.title), // 标题（悬停显路径）
          React.createElement('span', { style: styles.summary }, summaryText(workspace.settings)), // 设置摘要
          React.createElement('button', { type: 'button', style: styles.button, onClick: () => setEditing(workspace.workspaceId) }, workspace.configured ? '编辑' : '配置'), // 编辑入口
        )),
        close !== undefined ? React.createElement('button', { type: 'button', style: styles.button, onClick: close }, '关闭') : null, // 关闭面板
      )
    }

    /**
     * 工作区设置摘要文案（null = 继承全局默认）
     * @param {{preset: string|null, permission: string|null, model: {provider: string, model: string, reasoningEffort?: string}|null}} settings 设置对象
     * @returns {string} 单行摘要
     */
    function summaryText(settings) {
      const parts = [] // 摘要片段
      if (settings.preset !== null) parts.push(`模式: ${settings.preset}`) // preset
      if (settings.permission !== null) parts.push(`权限: ${settings.permission}`) // 权限
      if (settings.model !== null) parts.push(`模型: ${settings.model.provider}/${settings.model.model}`) // 模型
      return parts.length === 0 ? '继承全局默认' : parts.join(' · ') // 汇总
    }

    /**
     * 编辑表单组件：preset / 权限 / 模型+力度三个选择器，改动即保存
     * @param {object} props workspace（目标工作区）、catalogs（三类目录）、defaults（全局默认）、onSave、onCancel、styles
     * @returns {object} React 元素
     */
    function WorkspaceEditForm(props) {
      const React = require('react') // 模块加载器提供 React
      const { workspace, catalogs, defaults, onSave, onCancel, styles } = props // 解构
      const [preset, setPreset] = React.useState(workspace.settings.preset ?? null) // 当前 preset（null=继承）
      const [permission, setPermission] = React.useState(workspace.settings.permission ?? null) // 当前权限
      const [modelProvider, setModelProvider] = React.useState(workspace.settings.model?.provider ?? '') // 模型 provider
      const [modelId, setModelId] = React.useState(workspace.settings.model?.model ?? '') // 模型 id
      const [effort, setEffort] = React.useState(workspace.settings.model?.reasoningEffort ?? '') // 推理力度
      const [loadedModels, setLoadedModels] = React.useState(null) // 已载入的模型（null = 用目录数据；数组 = 用载入结果）
      const [loadingModels, setLoadingModels] = React.useState(false) // 载入中标记
      // 当前 provider 组下的模型列表（载入结果优先于目录；力度随模型联动）
      const group = catalogs.models.find((row) => row.provider === modelProvider) // 按 provider 找组
      const sourceModels = loadedModels !== null ? loadedModels : (group?.models ?? []) // 载入优先
      const modelOptions = sourceModels.map((row) => ({ model: row.id ?? row.model, name: row.name ?? (row.id ?? row.model), efforts: row.efforts ?? row.reasoning?.efforts ?? [] })) // 归一为下拉形状
      // 载入：实时拉取所选 provider 下可用的模型（绕过 Host 生成级目录的惰性）
      const loadModels = async () => {
        if (modelProvider === '') return // 未选 provider 不动作
        setLoadingModels(true) // 标记载入中
        try {
          const response = await fetch('/api/workspace-change/load-models', { // 载入路由
            method: 'POST',
            headers: { 'content-type': 'application/json' }, // JSON 头
            body: JSON.stringify({ provider: modelProvider }), // 请求体
          })
          const body = await response.json() // 解析外壳
          if (!response.ok || body.ok === false) throw new Error(body?.error?.message ?? `HTTP ${response.status}`) // 业务错误
          setLoadedModels(body.value.models ?? []) // 写入载入结果
        } catch (reason) {
          setError(String(reason)) // 错误展示
        } finally {
          setLoadingModels(false) // 清除载入中标记
        }
      }
      // 保存：组装设置文档（空串视为继承默认）
      const submit = () => {
        const settings = { preset, permission, model: null } // 基础形状
        if (modelProvider !== '' && modelId !== '') { // 选了模型
          settings.model = { provider: modelProvider, model: modelId } // 模型
          if (effort !== '') settings.model.reasoningEffort = effort // 力度可选
        }
        onSave(workspace.workspaceId, settings) // 交给保存函数
      }
      return React.createElement('div', { style: styles.form }, // 表单容器
        React.createElement('div', { style: { fontWeight: 600 } }, `编辑工作区：${workspace.title}`), // 标题
        React.createElement('div', { style: { fontSize: 12, opacity: 0.7, wordBreak: 'break-all' } }, workspace.path), // 路径
        selectField('模式（agent preset）', catalogs.presets, (row) => row.id, (row) => row.name ?? row.id, preset, (value) => setPreset(value), defaults.preset, '跟随全局默认'), // preset 选择器
        selectField('权限预设', catalogs.permissions, (row) => row.value, (row) => row.name ?? row.value, permission, (value) => setPermission(value), defaults.permission, '跟随全局默认'), // 权限选择器
        React.createElement('div', { style: styles.field }, // 模型选择器（两级 + 载入）
          React.createElement('label', null, '模型'),
          React.createElement('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
            React.createElement('select', { style: styles.select, value: modelProvider, onChange: (event) => { setModelProvider(event.target.value); setModelId(''); setEffort(''); setLoadedModels(null) } }, // provider 切换时清空模型/力度与载入结果
              React.createElement('option', { value: '' }, '跟随全局默认'),
              [...new Set(catalogs.models.map((row) => row.provider))].map((provider) => React.createElement('option', { key: provider, value: provider }, provider))), // provider 选项
            modelProvider !== ''
              ? React.createElement('button', { type: 'button', style: styles.button, onClick: () => { void loadModels() }, disabled: loadingModels }, loadingModels ? '载入中…' : '载入') // 载入按钮：实时拉取该 provider 可用模型
              : null,
            modelProvider !== ''
              ? React.createElement('select', { style: styles.select, value: modelId, onChange: (event) => { setModelId(event.target.value); setEffort('') } }, // 模型切换时清空力度
                  React.createElement('option', { value: '' }, '选择模型'),
                  modelOptions.map((row) => React.createElement('option', { key: row.model, value: row.model }, row.name ?? row.model))) // 模型选项
              : null,
            modelOptions.find((row) => row.model === modelId)?.efforts?.length
              ? React.createElement('select', { style: styles.select, value: effort, onChange: (event) => setEffort(event.target.value) }, // 力度选择器
                  React.createElement('option', { value: '' }, '默认力度'),
                  modelOptions.find((row) => row.model === modelId).efforts.map((row) => React.createElement('option', { key: row.id, value: row.id }, row.name ?? row.id))) // 力度选项
              : null,
          ),
        ),
        React.createElement('div', { style: styles.actions }, // 操作区
          React.createElement('button', { type: 'button', style: styles.button, onClick: submit }, '保存'), // 保存
          React.createElement('button', { type: 'button', style: styles.button, onClick: onCancel }, '取消'), // 取消
        ),
      )
    }

    /**
     * 通用选择器字段（带"跟随全局默认"哨兵项的 select + label）
     * @param {string} label 字段标签
     * @param {readonly unknown[]} options 选项数组
     * @param {(row: unknown) => string} valueOf 选项值提取
     * @param {(row: unknown) => string} labelOf 选项显示名提取
     * @param {string|null} current 当前值（null = 哨兵项）
     * @param {(value: string) => void} onChange 变化回调
     * @param {string|undefined} globalDefault 全局默认值（哨兵项文案）
     * @param {string} sentinelLabel 哨兵项文案
     * @returns {object} React 元素
     */
    function selectField(label, options, valueOf, labelOf, current, onChange, globalDefault, sentinelLabel) {
      const React = require('react') // 模块加载器提供 React
      const hasCurrent = current !== null && options.some((row) => valueOf(row) === current) // 当前值是否仍在目录中
      const value = hasCurrent ? current : '' // 无效值回退哨兵
      return React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } }, // 字段容器
        React.createElement('label', { style: { fontSize: 12, opacity: 0.8 } }, label), // 标签
        React.createElement('select', { style: { fontSize: 13, padding: '4px 8px', borderRadius: 6, border: '1px solid var(--dsw-alias-border-l3, #e5e5e5)', background: 'var(--dsw-alias-bg-layer-1, inherit)', color: 'inherit' }, value, onChange: (event) => onChange(event.target.value === '' ? null : event.target.value) }, // 选择器（空串=继承）
          React.createElement('option', { value: '' }, sentinelLabel), // 哨兵项
          options.map((row) => React.createElement('option', { key: valueOf(row), value: valueOf(row) }, labelOf(row))), // 选项
          globalDefault !== undefined && globalDefault !== '' && !options.some((row) => valueOf(row) === globalDefault)
            ? React.createElement('option', { value: globalDefault, disabled: true }, `全局默认: ${globalDefault}`) // 目录中缺失的全局默认提示
            : null,
        ),
      )
    }

    /**
     * 插件挂载入口：订阅快照变化、监听用户输入，启动首轮校验
     * 快照变化仅在已解锁时重排；键盘输入解锁并触发结算
     * @param {object} ctx cordis 插件上下文
     * @returns {void}
     */
    function apply(ctx) {
      // —— "最近对话"模块（DOM 注入工作区区块最上面）——最先执行，任何前序异常不影响它 ——
      try { // 独立容错：模块失败绝不中断插件其它功能
        recentRenderCtx = ctx; // 捕获渲染上下文
        const onRecentSnapshot = () => { renderRecentModule() } // 快照变化刷新渲染
        const offRecentSessions = ctx.sessions.list.subscribe(onRecentSnapshot) // 订阅会话快照（活动刷新）
        const offRecentWorkspaces = ctx.workspaces.list.subscribe(onRecentSnapshot) // 订阅工作区快照（归档集合变化）
        injectRecentModule(ctx) // 立即尝试注入（容器未就绪返回 false）
        // 自愈观察器：滚动容器晚出现（宽态延迟渲染）或被宿主重渲染移除时自动处理
        const recentObserver = new MutationObserver(() => { // DOM 变动观察
          if (recentContainer === null) { // 未注入：工作区区域出现即注入
            if (document.querySelector('[data-slot="sidebar.workspaces"]') !== null) injectRecentModule(ctx) // 工作区 slot 就绪
          } else if (!document.contains(recentContainer)) { // 已注入但被宿主清出 DOM：重注入
            recentContainer = null // 先清登记（重注入前复位状态）
            injectRecentModule(ctx) // 重新注入
          }
        })
        recentObserver.observe(document.documentElement, { childList: true, subtree: true }) // 观察整个文档
        // 兜底定时器：观察器之外的极端情况（3 秒内每 500ms 重试一次）
        let injectTries = 0 // 已尝试次数
        const injectTimer = setInterval(() => { // 重试定时器
          if (recentContainer !== null || injectTries >= 6) { clearInterval(injectTimer); return } // 已注入或超限即停
          injectTries += 1 // 计数
          injectRecentModule(ctx) // 尝试注入
        }, 500) // 500ms 间隔
        ctx.effect(() => () => { // 插件卸载时的清理函数
          offRecentSessions() // 退订会话快照
          offRecentWorkspaces() // 退订工作区快照
          recentObserver.disconnect() // 停观察器
          clearInterval(injectTimer) // 清注入重试定时器
          if (recentContainer !== null) recentContainer.remove() // 移除注入的模块 DOM
          recentContainer = null // 清容器登记
        }, 'dsh-workspace-change.recent-sessions')
      } catch (error) { // 模块异常仅告警
        console.warn('[dsh-workspace-change] 最近对话模块初始化失败：', error) // 诊断日志
      }
      // —— 虚拟父子层级：拉映射 + 懒挂载（工作区树可能晚就绪或重建，用心跳兜底）——
      try {
        void refreshHierarchy() // 异步拉映射，失败不影响其它功能
        void refreshFolders() // 异步拉文件夹与会话归属
        mountHierarchy() // 立即试一次
        const hierarchyTimer = setInterval(() => { mountHierarchy() }, 1000) // 1s 心跳：树重建或晚到时自动补挂（幂等，命中时只做一次身份比较）
        ctx.effect(() => () => { // 卸载清理
          clearInterval(hierarchyTimer) // 停心跳
          hierarchyObserver?.disconnect() // 停观察
          hierarchyObserver = null // 复位
          hierarchyObserved = null // 复位
          hierarchyBound = null // 复位
          hierarchyDragChild = null // 复位
          clearHierarchyHighlight() // 清掉可能残留的高亮
          clearFolderHighlight() // 清掉会话拖放高亮
          for (const el of document.querySelectorAll('[data-wsc-folder-header]')) el.remove() // 移除注入的文件夹头
          for (const el of document.querySelectorAll('[data-wsc-style]')) el.remove() // 移除注入样式
          hierarchyStyleReady = false // 复位样式标记
        }, 'dsh-workspace-change.hierarchy')
      } catch (error) { // 模块异常仅告警
        console.warn('[dsh-workspace-change] 层级模块初始化失败：', error) // 诊断日志
      }
      const onSnapshot = () => {
        const list = ctx.sessions.list.getSnapshot() // 刷新会话活动时间表（提顶判定用，与解锁状态无关，始终保鲜）
        sessionActivity.clear() // 清旧表
        for (const [id, summary] of Object.entries(list?.byId ?? {})) { // 逐会话登记
          if (summary !== undefined && Number.isFinite(summary.updatedAt)) sessionActivity.set(id, summary.updatedAt) // 只收有限时间戳，坏数据按缺失沉底
        }
        // 构建工作区活跃度表：workspaceId → 区内会话 max updatedAt（供真实子目录排序）
        workspaceActivity.clear() // 清旧表
        const wsSnapshot = ctx.workspaces.list.getSnapshot() // 工作区快照（含各工作区挂载的 sessionIds）
        for (const item of (wsSnapshot?.items ?? [])) { // 逐工作区
          let max = 0 // 区内最大活动时间
          for (const sid of (item.sessionIds ?? [])) { // 遍历该工作区挂载的会话
            const at = sessionActivity.get(sid) // 会话活动时间
            if (Number.isFinite(at) && at > max) max = at // 取最大值
          }
          workspaceActivity.set(item.workspaceId, max) // 登记
        }
        if (!inputArmed) return; // 未解锁（载入/浏览期）：静默跳过，列表不跳动，保证会话可选定
        attempts = 0; // 解锁期快照有新变化，重置重试计数
        schedule(ctx); // 调度一次顺序校验
      };
      const offWorkspaces = ctx.workspaces.list.subscribe(onSnapshot); // 订阅工作区快照（顺序、创建时间变更）
      const offSessions = ctx.sessions.list.subscribe(onSnapshot); // 订阅会话快照（活动时间刷新驱动排名）
      keydownListener = (event) => { onUserInput(ctx); }; // document 级键盘监听：任何输入即解锁（event 参数未用，签名由 addEventListener 决定）
      document.addEventListener('keydown', keydownListener); // 挂载输入监听
      schedule(ctx); // 启动时先校验一次，把历史遗留的非活跃序排列补齐（此后仅解锁后才重排）
      // —— P4 设置中心：注册设置页（settings.section 列表槽位）——
      ctx.slots.inject('settings.section', () => { // 惰性注入：槽位被消费时才注册
        let unregister // 注册句柄
        const update = () => {
          unregister ??= ctx.slots.register({ // 注册设置页条目（幂等：仅首次）
            name: 'settings.section', id: 'workspace-change', order: 30, // 页标识与导航位次
            label: () => '工作区设置', // 导航文案（简体中文）
            locale: 'workspace-change', // 本插件词典键
            inject: () => ({}), // 注入面为空（组件自取数据）
          }, WorkspaceSettingsSection) // 渲染组件
        }
        update() // 立即注册
        return () => { unregister?.() } // 卸载时注销
      }, 'dsh-workspace-change.settings-section') // 生命周期标签
      // —— P5 右键菜单直入：工作区行"工作区设置"项 + overlay 对话框 ——
      ctx.slots.inject('contextMenu.icon', function* () { // 图标注册（keyed 槽，对齐原生菜单项图标）
        yield ctx.slots.register({ name: 'contextMenu.icon', key: 'workspace-change-settings' }, WorkspaceChangeIcon) // key → 齿轮（工作区设置）
        yield ctx.slots.register({ name: 'contextMenu.icon', key: 'workspace-change-folder' }, WorkspaceChangeIcon) // key → 文件夹（新建文件夹）
      }, 'dsh-workspace-change.menu-icon')
      ctx.effect(() => ctx.contextMenus.register({ // 菜单贡献（target = workspace，形状见 ui-workspace 契约）
        id: 'workspace-change', // 贡献命名空间 id
        target: 'workspace', // 工作区行右键菜单
        order: 100, // 在原生项之后
        resolve: (target) => { // 动作列表：设置入口 + （有虚拟父时）解除父子关系
          const actions = [{ // 动作：工作区设置（带图标，与重命名/复制目录同规格）
            id: 'open-settings', // 动作 id
            label: '工作区设置', // 菜单文案
            icon: { key: 'workspace-change-settings', src: WORKSPACE_CHANGE_ICON_SRC }, // 图标引用（keyed 槽 + SVG data URI）
            run: () => { dialogState.set({ // 打开对话框：记录目标工作区
              workspaceId: target.workspaceId, // 工作区标识
              title: target.displayTitle ?? target.path, // 显示名兜底路径
            }) },
          }]
          if (hierarchyMap[target.workspaceId] !== undefined) { // 该工作区当前是某个工作区的虚拟子级
            actions.push({ // 动作：解除父子关系
              id: 'detach-hierarchy', // 动作 id
              label: '移出父工作区', // 菜单文案
              icon: { key: 'workspace-change-settings', src: WORKSPACE_CHANGE_ICON_SRC }, // 复用同一图标，避免新增图标槽
              run: () => { void setHierarchy(target.workspaceId, null) }, // 解除映射（子树整体回到原位）
            })
          }
          actions.push({ // 动作：在该工作区下新建虚拟文件夹
            id: 'create-folder', // 动作 id
            label: '新建文件夹', // 菜单文案
            icon: { key: 'workspace-change-folder', src: FOLDER_ICON_SRC }, // 文件夹图标（与工作区设置的齿轮区分开）
            run: () => { void createFolder(target.workspaceId) }, // 建完直接进入改名
          })
          return actions // 返回动作列表
        },
      }), 'dsh-workspace-change.context-menu')
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({ // overlay 对话框（常驻注册，内部按状态显隐）
        name: 'shell.overlay',
        id: 'workspace-change-dialog', // overlay 条目 id
        locale: 'workspace-change', // 词典键
        inject: () => ({}), // 注入面为空（组件自取数据）
      }, WorkspaceSettingsDialog), 'dsh-workspace-change.dialog')
      ctx.effect(() => () => { // 插件卸载时的清理函数（排序订阅等）
        offWorkspaces(); // 退订工作区快照
        offSessions(); // 退订会话快照
        document.removeEventListener('keydown', keydownListener); // 移除输入监听
        clearTimeout(armTimer); // 清宽限定时器
        clearTimeout(timer); // 清防抖定时器
      }, 'dsh-workspace-change.unsubscribe')
      // 菜单贡献与 overlay 条目的注销由各自的 ctx.effect / slots.inject 生命周期托管
    }

    return { apply, inject, __algo: { targetOrder, applyOrder, sessionTargetOrder, applySessionOrder, recentSessions, normalizeHierarchy, hierarchyDepths, hiddenByCollapse, hierarchyOrder, createFrameScheduler, normalizeFolders, normalizeSessionFolders, folderLayout } }; // 交还模块契约；__algo 仅供离线算法检查
  },
});
