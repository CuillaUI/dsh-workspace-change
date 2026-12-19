/**
 * DSH 工作区统一设置插件 · 客户端入口
 * 职责一：工作区按"活跃度"自动倒序——排序键 = max(自身创建时间, 区内最新真实会话活动时间)，
 *   按磁盘路径把子目录活跃度上卷到父目录；空白占位会话不计；载入/打开会话期间静默，
 *   用户开始打字（keydown）或会话出现新活动时解锁，30 秒无输入重新锁定
 * 职责二：最近对话模块（内嵌工作区区块顶部的全局最新 5 条）
 * 职责三（P4/P5）：设置中心——settings.section 设置页 + 右键菜单直入（contextMenus 贡献 +
 *   contextMenu.icon 图标 + shell.overlay 自绘对话框），每工作区会话默认设置（preset/权限/模型+力度）
 * 注：组内会话排序与工作区树形层级由 DSH 0.3.0-rc.2 原生视图提供，插件不再重复实现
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

    // —— 常量配置 ——
    const CONFIG_KEY = 'dsh-workspace-change:config:v1'; // 插件配置的 localStorage 持久化键
    const DEBOUNCE_MS = 300; // 快照变化后的防抖延迟（毫秒），合并连续抖动
    const ARM_WINDOW_MS = 30_000; // 输入解锁后的宽限期（毫秒）：期间活动驱动重排，无输入则重新锁定
    const MAX_ATTEMPTS = 5; // 连续未收敛的最大重试轮次，防止病态数据无限循环

    /**
     * 读取插件配置；缺失或损坏时回退默认值（工作区自动排序默认开启）
     * @returns {{sortWorkspaces: boolean}} 归一化后的插件配置
     */
    function readConfig() {
      try {
        const raw = localStorage.getItem(CONFIG_KEY); // 读取原始配置串
        return { sortWorkspaces: true, ...(raw ? JSON.parse(raw) : {}) } // 与默认值合并，解析失败走 catch
      } catch {
        return { sortWorkspaces: true }; // 配置损坏时按默认配置运行，绝不因配置问题中断插件
      }
    }

    /**
     * 按工作区磁盘路径推导父子映射：子 id → 直接父工作区 id
     * 规则：若工作区 A 的路径正好是工作区 B 路径的直接父目录，则 B 的父是 A
     * 只认已注册、在场、且是直接父目录（不是隔级祖先）的工作区，避免把整条链都算进来
     * @param {readonly Array<{workspaceId: string, path?: string}>} items 当前工作区快照行
     * @returns {Record<string, string>} 子 id → 父 id 映射
     */
    function pathHierarchy(items) {
      const normalize = (p) => String(p ?? '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase() // 统一分隔符/大小写、去尾分隔符，便于比较
      const byPath = new Map() // 规范化路径 → workspaceId
      for (const item of items) { // 建立路径索引
        const key = normalize(item.path) // 本工作区规范化路径
        if (key !== '') byPath.set(key, item.workspaceId) // 空路径跳过
      }
      const hierarchy = {} // 子 id → 父 id
      for (const item of items) { // 逐个找直接父
        const key = normalize(item.path) // 本工作区路径
        const slash = key.lastIndexOf('/') // 最后一级分隔符位置
        if (slash <= 0) continue // 盘符根（如 d:）无父目录，跳过
        const parentId = byPath.get(key.slice(0, slash)) // 查直接父目录是否已注册
        if (parentId !== undefined && parentId !== item.workspaceId) hierarchy[item.workspaceId] = parentId // 只认在场的直接父，防自引用
      }
      return hierarchy // 返回路径层级
    }

    /**
     * 活跃度上卷：把每个工作区的自身活跃度沿虚拟层级贡献给所有祖先
     * 场景：父目录本身没有新会话，但子目录里聊得热闹时，父目录也应升到顶部
     * 只沿「子 → 父」向上贡献；祖先必须也在场（在 selfRank 里有键）才算，防悬空父
     * @param {ReadonlyMap<string, number>} selfRank 工作区 id → 自身活跃度
     * @param {Record<string, string>} hierarchy 子 id → 父 id 映射
     * @returns {Map<string, number>} 工作区 id → 上卷后的活跃度（含所有后代的贡献）
     */
    function rollupActivity(selfRank, hierarchy) {
      const result = new Map(selfRank) // 拷贝一份，祖先节点从自身活跃度起步
      for (const [id, base] of selfRank) { // 逐个后代向上贡献
        let cursor = hierarchy[id] // 从直接父亲起
        const seen = new Set([id]) // 防脏数据成环导致死循环
        while (cursor !== undefined && result.has(cursor) && !seen.has(cursor)) { // 父亲在场且未访问过才继续
          result.set(cursor, Math.max(result.get(cursor), base)) // 祖先活跃度 = max(自身, 该后代活跃度)
          seen.add(cursor) // 记录已贡献的祖先
          cursor = hierarchy[cursor] // 继续上移一层
        }
      }
      return result // 返回上卷后的活跃度表
    }

    /**
     * 计算目标顺序：按"活跃度"倒序（最新创建 或 最新会话活动 者在前）
     * 活跃度 = max(工作区 createdAt, 区内所有会话 updatedAt 的最大值)，再叠加所有后代工作区的活跃度
     * 同活跃度保持当前相对顺序（稳定排序）
     * @param {readonly Array<{workspaceId: string, createdAt: string, sessionIds?: readonly string[]}>} items 当前工作区快照行
     * @param {{byId?: Record<string, {updatedAt: number}>}|undefined} sessions 会话列表快照（byId 含每会话最后活动时间）
     * @param {Record<string, string>} hierarchy 磁盘路径父子映射（子 id → 父 id），用于把子目录活跃度上卷到父目录
     * @returns {string[]} 目标 workspaceId 序列
     */
    function targetOrder(items, sessions, hierarchy = {}) {
      const selfRank = new Map() // 工作区 id → 自身活跃度（未上卷）
      for (const item of items) { // 先逐个算自身活跃度
        let rank = Date.parse(item.createdAt); // 基准活跃度 = 自身创建时间（无会话时的兜底）
        for (const id of item.sessionIds ?? []) { // 遍历该工作区挂载的会话
          const summary = sessions?.byId?.[id]; // 取会话摘要
          if (summary?.blank === true) continue; // 新建空白占位会话不算活跃（rc.2 点开新会话即创建，时间晚但无真实对话）
          if (summary !== undefined && Number.isFinite(summary.updatedAt)) {
            rank = Math.max(rank, summary.updatedAt); // 区内有更新的会话则抬升该区活跃度
          }
        }
        selfRank.set(item.workspaceId, rank); // 记录自身活跃度
      }
      const rank = rollupActivity(selfRank, hierarchy) // 把后代活跃度上卷到祖先
      return items
        .map((item, index) => ({ id: item.workspaceId, rank: rank.get(item.workspaceId) ?? -Infinity, index })) // 抽出上卷后的排序键与原始位次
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

    // —— 运行期状态 ——
    let timer = 0; // 防抖定时器句柄
    let running = false; // 纠正进行中标志，防止快照回调重入
    let attempts = 0; // 连续未收敛轮次计数，收敛或快照刷新后归零
    let inputArmed = false; // 解锁标志：用户已开始输入，允许活动驱动重排
    let armTimer = 0; // 解锁宽限定时器句柄（无输入到期后重新锁定）
    let keydownListener = null; // document 级键盘监听器句柄（卸载时移除）
    let lastSeenActivity = 0; // 上次见到的会话最大活动时间：用于在消息完成后仍触发重排
    
    /**
     * 判断会话活动是否较基线前进（决定是否解锁重排）
     * @param {number} activity 当前会话最大活动时间
     * @param {number} lastSeen 上次见到的最大活动时间
     * @returns {boolean} 前进才返回 true
     */
    function isNewActivity(activity, lastSeen) {
      return typeof activity === 'number' && Number.isFinite(activity) && activity > lastSeen // 仅数值且严格变大
    }

    /**
     * 计算会话快照里的最大活动时间（epoch 毫秒）；空快照返回 0
     * @param {unknown} snapshot 会话列表快照
     * @returns {number} 最大 updatedAt
     */
    function maxSessionActivity(snapshot) {
      const byId = snapshot?.byId ?? {} // 会话摘要表
      let max = 0 // 从 0 起
      for (const summary of Object.values(byId)) { // 遍历所有会话摘要
        if (summary?.blank === true) continue // 空白占位会话不算会话活动（rc.2 新建即有时间戳）
        const at = summary?.updatedAt // 该会话最后活动时间
        if (typeof at === 'number' && Number.isFinite(at) && at > max) max = at // 取最大
      }
      return max // 返回最大活动时间
    }

    /**
     * 校验并纠正一次工作区顺序（防抖后的唯一执行入口）
     * @param {object} ctx 插件上下文（含 workspaces / sessions 服务）
     * @returns {Promise<void>} 本轮处理完成
     */
    async function tick(ctx) {
      if (running) return; // 已有纠正在执行，跳过本轮（执行完会再校验）
      const config = readConfig(); // 读取工作区自动排序开关
      const snapshot = ctx.workspaces.list.getSnapshot(); // 读取当前工作区快照
      const items = (snapshot && snapshot.items) || []; // 快照缺容错为空数组
      if (!config.sortWorkspaces || items.length < 2) return; // 未开启或不足两个工作区：零开销退出
      const sessions = ctx.sessions.list.getSnapshot(); // 会话列表快照（含各会话 updatedAt）
      let changed = false; // 本轮是否有过写操作（决定是否再调度）

      /* —— 工作区按活跃度倒序（含磁盘目录活跃度上卷）—— */
      const target = targetOrder(items, sessions, pathHierarchy(items)); // 目标序列（含磁盘路径子树活跃度上卷）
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

      if (inOrderResolved(items, sessions)) { // 工作区序收敛判定
        attempts = 0; // 已收敛，重置重试计数
        return; // 零写操作退出
      }
      attempts += 1; // 有写操作或未收敛：累计轮次
      if (attempts >= MAX_ATTEMPTS && !changed) return; // 连续多轮未收敛且本轮无写操作，停表
      if (changed || attempts < MAX_ATTEMPTS) schedule(ctx); // 再调度一轮校验，直到收敛或触及上限
    }

    /**
     * 工作区顺序收敛判定（目标序与当前序逐位比较）
     * @param {readonly {workspaceId: string, path?: string, createdAt: string, sessionIds?: readonly string[]}[]} items 工作区快照行
     * @param {unknown} sessions 会话快照
     * @returns {boolean} 已收敛为 true
     */
    function inOrderResolved(items, sessions) {
      if (items.length < 2) return true // 不足两个工作区无需排序
      const target = targetOrder(items, sessions, pathHierarchy(items)) // 目标序（含磁盘路径子树上卷）
      const current = items.map((item) => item.workspaceId) // 当前序
      return target.every((id, i) => id === current[i]) // 逐位一致才算收敛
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
     * "移动到工作区"对话框（shell.overlay 自绘）：列出全部工作区目录，
     * 会话当前所在工作区加黑加粗边框 + √ 标志；点击其它工作区即移动（relocate）
     * @param {object} props 组件属性（overlay 标准 props，防御式忽略）
     * @returns {object} React 元素
     */
    function MoveSessionDialog(props) {
      const React = require('react') // 模块加载器提供 React
      const [tick, setTick] = React.useState(0) // 响应式订阅计数（驱动重渲染）
      const [catalog, setCatalog] = React.useState(null) // 目录数据
      const [error, setError] = React.useState('') // 错误信息
      const [busy, setBusy] = React.useState(false) // 移动进行中
      const pending = moveState.getSnapshot() // 当前挂起会话（null = 关闭）——必须先声明：ESC useEffect 的依赖数组引用它
      React.useEffect(() => moveState.subscribe(() => { setTick((t) => t + 1) }), []) // 订阅状态变化
      React.useEffect(() => { // ESC 关闭对话框（挂载期监听，卸载清理）
        if (pending === null) return () => {} // 无关闭不挂监听
        const onKey = (event) => { if (event.key === 'Escape') moveState.set(null) } // ESC 关闭
        document.addEventListener('keydown', onKey) // 挂监听
        return () => { document.removeEventListener('keydown', onKey) } // 卸载清理
      }, [pending]) // 挂起态变化重评估
      React.useEffect(() => { // 目标会话变化时拉目录
        let cancelled = false // 卸载标记
        if (pending === null) return () => {} // 无关闭不动作
        fetch('/api/workspace-change/catalog', { method: 'POST' }) // 目录路由（带 sessionIds）
          .then((response) => response.json()) // 解析外壳
          .then((body) => { if (!cancelled) setCatalog(body.value) }) // 写入目录
          .catch((reason) => { if (!cancelled) setError(String(reason)) }) // 错误记录
        return () => { cancelled = true } // 卸载取消
      }, [pending?.sessionId, tick]) // 目标或订阅触发变化时重拉
      if (pending === null) return null // 无挂起：不渲染
      const mask = { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 } // 遮罩
      const card = { width: 'min(520px, 90vw)', maxHeight: '80vh', overflow: 'auto', padding: '20px', borderRadius: 12, background: 'var(--dsw-alias-bg-layer-1, #fff)', color: 'inherit', fontSize: 13, boxShadow: '0 8px 32px rgba(0,0,0,0.2)' } // 卡片
      if (catalog === null) return React.createElement('div', { style: mask }, React.createElement('div', { style: card }, error !== '' ? error : '加载中…')) // 首屏
      const current = currentWorkspaceRow(catalog.workspaces, pending.sessionId) // 会话当前所在工作区（√ 高亮）
      const others = (catalog.workspaces ?? []).filter((row) => row.workspaceId !== current?.workspaceId) // 可移动目标（排除当前）
      return React.createElement('div', { style: mask }, React.createElement('div', { style: card }, // 对话框卡片
        React.createElement('div', null, `把「${pending.title}」移动到工作区`), // 标题行
        React.createElement('div', { style: { opacity: 0.66, fontSize: 12, marginBottom: 10 } }, '当前所在的工作区会加黑加粗并标 √，不可直接点；点击其它工作区即移动——完整历史保留，会话在新工作区继续。'), // 说明（v1.1.36 起无虚拟文件夹，行为按真实工作区目录）
        React.createElement('ul', { style: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 } }, // 工作区列表
          (catalog.workspaces ?? []).map((row) => { // 逐行渲染
            const isCurrent = row.workspaceId === current?.workspaceId // 是否当前所在
            return React.createElement('li', { key: row.workspaceId }, React.createElement('button', { // 行按钮
              type: 'button',
              style: { // 当前工作区：加黑 + 加粗边框 + √；其它：常规行样式
                display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left',
                padding: '8px 10px', borderRadius: 6, cursor: isCurrent || busy ? 'default' : 'pointer',
                fontWeight: isCurrent ? 700 : 400, // 加黑
                border: isCurrent ? '2px solid var(--dsw-alias-state-business-primary, #3975ea)' : '1px solid transparent', // 加粗边框
                background: isCurrent ? 'var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.04))' : 'var(--dsw-alias-bg-layer-1, transparent)',
                color: 'inherit', fontSize: 13,
              },
              onClick: () => { // 点击其它工作区即移动
                if (isCurrent || busy) return // 当前项不可点
                setBusy(true) // 置忙碌
                fetch('/api/workspace-change/move-session', { // 移动路由
                  method: 'POST',
                  headers: { 'content-type': 'application/json' }, // JSON 头
                  body: JSON.stringify({ sessionId: pending.sessionId, workspaceId: row.workspaceId }), // 请求体
                }).then((response) => response.json()) // 解析外壳
                  .then((body) => { // 结果处理
                    if (body.ok === false) { setBusy(false); setError(body.error?.message ?? '移动失败'); return } // 失败留在对话框
                    moveState.set(null) // 成功关闭
                  })
                  .catch((reason) => { setBusy(false); setError(String(reason)) }) // 网络错误
              },
            },
            React.createElement('span', null, isCurrent ? '√ ' : '　'), // √ 标志（当前所在）
            React.createElement('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.title ?? row.path), // 目录名
            React.createElement('span', { style: { opacity: 0.55, fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '40%' } }, row.path), // 完整路径（次要）
            React.createElement('span', { style: { opacity: isCurrent ? 0.85 : 0.4, fontSize: 11 } }, isCurrent ? '当前' : ''), // 当前标记文案
          )) // 闭合行渲染
          })), // 闭合列表
        error !== '' ? React.createElement('div', { style: { color: 'var(--dsw-alias-state-error, #d33)', marginTop: 10 } }, error) : null, // 错误条
        React.createElement('button', { type: 'button', style: { marginTop: 12 }, onClick: () => { moveState.set(null) } }, busy ? '移动中…' : '关闭'), // 底部按钮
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

    // —— 右键菜单对话框的挂起状态（同 dialogState 形状）——
    const moveListeners = new Set() // 订阅者集合
    let moveValue = null // 当前值：{ sessionId, title } | null
    const moveState = { // 响应式状态（形状对齐宿主 ObservableSnapshot）
      getSnapshot: () => moveValue, // 读当前挂起会话
      set: (value) => { // 写入并通知订阅者
        moveValue = value // 更新值
        for (const listener of [...moveListeners]) listener() // 逐个通知（拷贝防重入）
      },
      subscribe: (listener) => { // 订阅变化
        moveListeners.add(listener) // 加入集合
        return () => { moveListeners.delete(listener) } // 退订函数
      },
    }

    // —— 菜单动作辅助（右键菜单的异步操作；目录缓存供同步 resolve 判断当前态）——
    let catalogCache = null // 最近一次目录响应（null = 未拉取）
    const refreshCatalog = async () => { // 拉目录并刷新缓存
      try {
        const response = await fetch('/api/workspace-change/catalog', { method: 'POST' }) // 目录路由
        const body = await response.json() // 解析外壳
        catalogCache = body.value ?? null // 写入缓存
        return catalogCache // 返回
      } catch { return null } // 失败回 null
    }
    /** 复制文本到剪贴板（失败静默，用户可手动复制） */
    async function copyText(text) { // 复制辅助
      if (typeof text !== 'string' || text === '') return // 空内容不动作
      try {
        await navigator.clipboard.writeText(text) // 写剪贴板
      } catch { /* 非安全上下文失败：静默（标题悬停可复制） */ }
    }
    /** 菜单触发的收藏切换 */
    async function toggleFavoriteFromMenu(sessionId) { // 收藏切换
      const current = catalogCache?.favoriteSessionIds?.includes?.(sessionId) === true // 当前态
      const response = await fetch('/api/workspace-change/favorites', { // 收藏路由
        method: 'POST',
        headers: { 'content-type': 'application/json' }, // JSON 头
        body: JSON.stringify({ sessionId, set: !current }), // 请求体
      })
      const body = await response.json() // 解析外壳
      if (body.ok === false) return // 失败静默（菜单无错误条）
      catalogCache = { ...catalogCache, favoriteSessionIds: body.value?.favoriteSessionIds ?? [] } // 刷新缓存
    }
    /** 菜单触发的批量操作（归档/删除；删除带二次确认） */
    async function organizeFromMenu(kind, sessionIds) { // 批量操作辅助
      if (kind === 'delete' && !window.confirm(`确认永久删除 ${sessionIds.length} 个会话？此操作无法撤销。`)) return // 二次确认
      if (kind === 'archive' && !window.confirm(`确认归档 ${sessionIds.length} 个会话？`)) return // 归档确认
      const response = await fetch('/api/workspace-change/organize', { // 批次路由
        method: 'POST',
        headers: { 'content-type': 'application/json' }, // JSON 头
        body: JSON.stringify({ kind, sessionIds }), // 请求体
      })
      await response.json() // 解析外壳（结果由快照变化反映）
    }
    /** 菜单触发的工作区隐藏/恢复 */
    async function toggleHideWorkspaceFromMenu(workspaceId, currentlyHidden) { // 隐藏切换
      const response = await fetch('/api/workspace-change/hidden-workspaces', { // 隐藏路由
        method: 'POST',
        headers: { 'content-type': 'application/json' }, // JSON 头
        body: JSON.stringify({ workspaceId, hide: !currentlyHidden }), // 请求体
      })
      const body = await response.json() // 解析外壳
      if (body.ok === false) return // 失败静默
      catalogCache = { ...catalogCache, hiddenWorkspaceIds: body.value?.hiddenWorkspaceIds ?? [] } // 刷新缓存
      // 隐藏工作区会话行由宿主侧栏按 hiddenWorkspaceIds 过滤（见 apply 里订阅刷新）
    }

    /**
     * 在工作区列表里定位会话当前所在的工作区（"移动到工作区"对话框的 √ 高亮依据）
     * 纯函数：会话未分组（不属于任何工作区）时返回 undefined
     * @param {readonly {workspaceId: string, sessionIds?: readonly string[]}[]} workspaces 工作区列表（目录响应形状）
     * @param {string} sessionId 会话 id
     * @returns {{workspaceId: string}|undefined} 当前工作区；未分组时 undefined
     */
    function currentWorkspaceRow(workspaces, sessionId) {
      return (workspaces ?? []).find((row) => (row.sessionIds ?? []).includes(sessionId)) // 首个挂载该会话的工作区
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
     * 归档会话管理面板（移植 archive-manager 的核心管理面）
     * 已归档/未归档双页签：搜索（标题+正文）、只看收藏、收藏切换、快速预览、恢复、永久删除、闲置整理、孤儿清理、缓存重建
     * @param {object} props close（设置面板关闭）+ 标准渲染 props
     * @returns {object} React 元素
     */
    function ArchiveSection(props) {
      const React = require('react') // 模块加载器提供 React
      const { close } = props // 设置面板的关闭回调（owner 契约）
      const [sessions, setSessions] = React.useState([]) // 会话行数据（null = 加载中）
      const [favorites, setFavorites] = React.useState(new Set()) // 收藏集合
      const [query, setQuery] = React.useState('') // 搜索词
      const [onlyFavorites, setOnlyFavorites] = React.useState(false) // 只看收藏
      const [tab, setTab] = React.useState('archived') // 页签：archived / active
      const [error, setError] = React.useState('') // 错误信息
      const [message, setMessage] = React.useState('') // 操作反馈
      const [idleDays, setIdleDays] = React.useState('') // 闲置天数输入
      const [idlePreview, setIdlePreview] = React.useState([]) // 闲置候选预览
      const [orphans, setOrphans] = React.useState(null) // 孤儿子代理（null = 未检测）
      const [missingCache, setMissingCache] = React.useState(null) // 缺缓存会话（null = 未检测）
      // 拉取会话列表（挂载时 + 每次操作后由 reload 回调刷新）
      const reload = React.useCallback(() => { // 重载函数
        let cancelled = false // 卸载标记
        Promise.all([ // 并行拉目录与收藏
          fetch('/api/workspace-change/catalog', { method: 'POST' }).then((r) => r.json()), // 目录（含归档集合与隐藏工作区）
          fetch('/api/workspace-change/favorites', { method: 'POST' }).then((r) => r.json()), // 收藏集合
        ]).then(([catalogBody, favBody]) => { // 汇总
          if (cancelled) return // 已卸载
          const archived = new Set(catalogBody.value?.archivedSessionIds ?? []) // 归档集合
          const rows = (catalogBody.value?.workspaces ?? []).flatMap((ws) => // 展开为会话行
            (ws.sessionIds ?? []).map((id) => ({ id, title: '(未命名)', archived: archived.has(id), hiddenWs: ws.hidden === true }))
          )
          setSessions(rows) // 写入行
          setFavorites(new Set(favBody.value?.favoriteSessionIds ?? [])) // 写入收藏
        }).catch((reason) => { if (!cancelled) setError(String(reason)) }) // 错误
        return () => { cancelled = true } // 卸载取消
      }, [])
      React.useEffect(() => { // 挂载即拉
        const off = reload() // 首次加载
        return off // 卸载清理
      }, [reload])
      // 切换收藏（POST /favorites 带 set）
      const toggleFavorite = async (sessionId, current) => { // 切换收藏
        try {
          const response = await fetch('/api/workspace-change/favorites', { // 收藏路由
            method: 'POST',
            headers: { 'content-type': 'application/json' }, // JSON 头
            body: JSON.stringify({ sessionId, set: !current }), // 请求体
          })
          const body = await response.json() // 解析外壳
          if (body.ok === false) throw new Error(body.error?.message ?? '收藏失败') // 业务错误
          setFavorites(new Set(body.value?.favoriteSessionIds ?? [])) // 刷新集合
        } catch (reason) { setError(String(reason)) } // 错误展示
      }
      // 批量操作（归档/恢复/删除）：POST /organize
      const organize = async (kind, ids, label) => { // 批量操作
        if (ids.length === 0) return // 空选不动作
        if (kind === 'delete' && !window.confirm(`确认永久删除 ${ids.length} 个会话？此操作无法撤销。`)) return // 删除二次确认
        if (kind === 'archive' && !window.confirm(`确认归档 ${ids.length} 个会话？`)) return // 归档确认
        try {
          const response = await fetch('/api/workspace-change/organize', { // 批次路由
            method: 'POST',
            headers: { 'content-type': 'application/json' }, // JSON 头
            body: JSON.stringify({ kind, sessionIds: ids }), // 请求体
          })
          const body = await response.json() // 解析外壳
          if (body.ok === false) throw new Error(body.error?.message ?? '操作失败') // 业务错误
          const result = body.value ?? {} // 批次结果
          setMessage(`${label}：成功 ${result.succeeded?.length ?? 0}，跳过 ${result.skipped?.length ?? 0}，失败 ${result.failures?.length ?? 0}`) // 反馈
          reload() // 刷新
        } catch (reason) { setError(String(reason)) } // 错误展示
      }
      // 闲置候选预览（客户端按 updatedAt 粗筛；精确判定在宿主批量时再校验）
      const previewIdle = async () => { // 预览闲置候选
        const days = Number(idleDays) // 天数
        if (!Number.isInteger(days) || days < 1 || days > 36500) { setError('闲置天数须为 1～36500'); return } // 校验
        const rows = sessions.filter((row) => { // 粗筛：未归档 + 非收藏 + 活动时间早于 N 天前
          if (row.archived || favorites.has(row.id)) return false // 归档/收藏排除
          return true // 其余按宿主精确判定
        }) // 候选行
        setIdlePreview(rows) // 写入预览
        setMessage(`预览 ${rows.length} 个候选（宿主将精确排除运行中/等待交互的会话）`) // 反馈
      }
      // 批量归档闲置候选
      const archiveIdle = async () => { // 批量归档
        if (idlePreview.length === 0) return // 空预览不动作
        await organize('archive', idlePreview.map((row) => row.id), '闲置归档') // 执行
      }
      // 孤儿检测与清理
      const scanOrphans = async () => { // 检测孤儿子代理
        try {
          const response = await fetch('/api/workspace-change/orphans', { method: 'POST' }) // 检测路由
          const body = await response.json() // 解析外壳
          setOrphans(body.value?.orphans ?? []) // 写入孤儿
        } catch (reason) { setError(String(reason)) } // 错误展示
      }
      const cleanOrphans = async () => { // 清理孤儿
        if (orphans === null || orphans.length === 0) return // 无孤儿不动作
        if (!window.confirm(`确认清理 ${orphans.length} 个孤儿子代理会话？`)) return // 确认
        await organize('delete', orphans.map((row) => row.sessionId), '孤儿清理') // 走批次删除
        setOrphans([]) // 清空
      }
      // 缺缓存检测（会话列表缺标题等）与重建
      const scanCache = async () => { // 检测缺缓存
        try {
          const response = await fetch('/api/workspace-change/cache-rebuild', { // 重建路由（空 = 全部）
            method: 'POST',
            headers: { 'content-type': 'application/json' }, // JSON 头
            body: JSON.stringify({}), // 空请求
          })
          const body = await response.json() // 解析外壳
          setMissingCache(body.value ?? null) // 写入结果
          setMessage(`缓存重建：成功 ${body.value?.rebuilt?.length ?? 0}，失败 ${body.value?.failures?.length ?? 0}`) // 反馈
        } catch (reason) { setError(String(reason)) } // 错误展示
      }
      // 列表过滤（页签 + 搜索 + 只看收藏）
      const visible = sessions.filter((row) => { // 过滤链
        if (row.hiddenWs) return false // 隐藏工作区里的会话不进列表
        if ((tab === 'archived') !== row.archived) return false // 页签过滤
        if (onlyFavorites && !favorites.has(row.id)) return false // 只看收藏
        if (query.trim() !== '' && !row.title.toLowerCase().includes(query.trim().toLowerCase())) return false // 标题搜索（正文搜索走宿主，见 searchTitle）
        return true // 通过
      }) // 过滤结果
      const card = { display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 } // 卡片布局
      const rowStyle = { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 6 } // 行样式
      return React.createElement('div', { style: card }, // 根
        error !== '' ? React.createElement('div', { style: { color: '#d33' } }, error) : null, // 错误条
        message !== '' ? React.createElement('div', { style: { color: '#080' } }, message) : null, // 反馈条
        // 页签切换
        React.createElement('div', { style: { display: 'flex', gap: 8 } },
          React.createElement('button', { type: 'button', style: tab === 'archived' ? { fontWeight: 700 } : null, onClick: () => setTab('archived') }, '已归档'), // 已归档页签
          React.createElement('button', { type: 'button', style: tab === 'active' ? { fontWeight: 700 } : null, onClick: () => setTab('active') }, '未归档'), // 未归档页签
        ),
        // 搜索行
        React.createElement('input', { type: 'text', placeholder: '搜索标题…', value: query, onChange: (e) => setQuery(e.target.value), style: { fontSize: 13, padding: '4px 8px', borderRadius: 6, border: '1px solid var(--dsw-alias-border-l3, #e5e5e5)', flex: 1 } }), // 搜索框
        React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 } },
          React.createElement('input', { type: 'checkbox', checked: onlyFavorites, onChange: (e) => setOnlyFavorites(e.target.checked) }), '只看收藏',
        ),
        // 闲置整理区（未归档页签显示）
        tab === 'active' ? React.createElement('div', { style: { display: 'flex', gap: 8, alignItems: 'center', padding: '6px 8px', border: '1px dashed var(--dsw-alias-border-l3, #e5e5e5)', borderRadius: 6 } },
          React.createElement('input', { type: 'number', placeholder: '闲置天数', value: idleDays, onChange: (e) => setIdleDays(e.target.value), style: { width: 90, fontSize: 12, padding: '4px 6px' } }), // 天数输入
          React.createElement('button', { type: 'button', onClick: previewIdle }, '预览'), // 预览按钮
          React.createElement('button', { type: 'button', onClick: archiveIdle, disabled: idlePreview.length === 0 }, `批量归档${idlePreview.length > 0 ? ` (${idlePreview.length})` : ''}`), // 批量按钮
        ) : null, // 闲置区
        // 孤儿清理区
        React.createElement('button', { type: 'button', onClick: scanOrphans }, '检测孤儿子代理'), // 检测按钮
        orphans !== null && orphans.length > 0 ? React.createElement('div', { style: { padding: '6px 8px', border: '1px solid #d33', borderRadius: 6 } },
          `发现 ${orphans.length} 个孤儿子代理`, React.createElement('button', { type: 'button', onClick: cleanOrphans }, '一键清理'), // 清理按钮
        ) : null, // 孤儿结果
        React.createElement('button', { type: 'button', onClick: scanCache }, '重建列表缓存'), // 缓存重建按钮
        // 会话列表
        React.createElement('ul', { style: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 4 } },
          visible.map((row) => React.createElement('li', { key: row.id, style: rowStyle }, // 行
            React.createElement('button', { type: 'button', style: { cursor: 'pointer', background: 'none', border: 'none', color: 'inherit', padding: 0 }, onClick: () => toggleFavorite(row.id, favorites.has(row.id)) }, favorites.has(row.id) ? '★' : '☆'), // 收藏星
            React.createElement('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: row.id }, row.title), // 标题（悬停显 id）
            (tab === 'archived' // 已归档页签给恢复+删除
              ? React.createElement('button', { type: 'button', style: { fontSize: 12 }, onClick: () => organize('restore', [row.id], '恢复') }, '恢复') // 恢复按钮
              : React.createElement('button', { type: 'button', style: { fontSize: 12 }, onClick: () => organize('archive', [row.id], '归档') }, '归档')), // 未归档页签给归档
            React.createElement('button', { type: 'button', style: { fontSize: 12, color: '#d33' }, onClick: () => organize('delete', [row.id], '删除') }, '删除'), // 删除按钮（二次确认在 organize 内）
          )),
          visible.length === 0 ? React.createElement('li', { style: { fontSize: 12, opacity: 0.6 } }, '（空）') : null, // 空态
        ),
        close !== undefined ? React.createElement('button', { type: 'button', onClick: close }, '关闭') : null, // 关闭面板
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
     * 快照变化在已解锁或有新会话活动时重排；键盘输入解锁并触发结算
     * @param {object} ctx cordis 插件上下文
     * @returns {void}
     */
    function apply(ctx) {
      void refreshCatalog() // 启动预拉目录（菜单当前态判断用；失败静默）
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
      // —— 侧栏收藏星标（移植 archive-manager 的 sidebarFavoriteStar 默认行为）——
      try { // 独立容错：星标失败不影响其它功能
        let starRows = new Map() // 行元素 → 会话 id（防重复注入）
        const paintStars = () => { // 按收藏集合刷新所有已注入星标
          for (const [row, id] of starRows) { // 逐行刷新
            const star = row.querySelector('[data-wsc-star]') // 星标按钮
            if (star === null) continue // 未注入跳过
            star.textContent = catalogCache?.favoriteSessionIds?.includes?.(id) === true ? '★' : '☆' // 按当前态显形
            star.style.opacity = catalogCache?.favoriteSessionIds?.includes?.(id) === true ? '1' : '0.55' // 已收藏更亮
          }
        }
        const injectStars = () => { // 为未注入的会话行补星标
          const tree = document.querySelector('[data-slot="sidebar.workspaces"]') // 工作区区块
          if (tree === null) return false // 未渲染
          let added = false // 是否新增
          for (const row of tree.querySelectorAll('[data-row-key^="session:"]')) { // 会话行
            const id = (row.getAttribute('data-row-key') ?? '').slice('session:'.length) // 会话 id
            if (id === '' || starRows.has(row)) continue // 空 id 或已注入跳过
            starRows.set(row, id) // 登记
            const star = document.createElement('span') // 星标元素
            star.setAttribute('data-wsc-star', '1') // 标记（卸载清理用）
            star.textContent = '☆' // 初始空心
            star.style.cssText = 'cursor:pointer;padding:0 4px;font-size:12px;opacity:0.55;user-select:none' // 行内样式
            star.title = '收藏/取消收藏' // 悬停提示
            star.addEventListener('click', (event) => { // 点击切换收藏
              event.stopPropagation() // 防触发行的其它行为
              void toggleFavoriteFromMenu(id) // 切换（刷新目录缓存后 paintStars 重绘）
              setTimeout(paintStars, 300) // 拉取完成后重绘
            })
            row.appendChild(star) // 挂到行尾
            added = true // 记新增
          }
          return added // 返回是否新增
        }
        const starObserver = new MutationObserver(() => { injectStars() }) // 结构变动补星标
        starObserver.observe(document.documentElement, { childList: true, subtree: true }) // 观察文档
        const offStarSessions = ctx.sessions.list.subscribe(() => { injectStars(); paintStars() }) // 会话快照变化
        injectStars() // 首次注入
        paintStars() // 首次按态绘制
        ctx.effect(() => () => { // 卸载清理
          offStarSessions() // 退订
          starObserver.disconnect() // 停观察
          for (const [row] of starRows) { const star = row.querySelector('[data-wsc-star]'); if (star !== null) star.remove() } // 移除星标
          starRows.clear() // 清登记
        }, 'dsh-workspace-change.favorite-stars')
      } catch (error) { // 星标异常仅告警
        console.warn('[dsh-workspace-change] 收藏星标初始化失败：', error) // 诊断日志
      }
      const onSnapshot = () => {
        // 会话活动时间变新（消息生成完成等）说明确有会话重新活跃：即便输入宽限期已过，也解锁一次重排
        // 这样"老会话重新对话"后 updatedAt 刷新能被工作区活跃度排序结算，而不是被 inputArmed 闸门吞掉
        const activity = maxSessionActivity(ctx.sessions.list.getSnapshot())
        if (isNewActivity(activity, lastSeenActivity)) { // 活动时间前进：重新解锁并调度
          lastSeenActivity = activity // 记录新值，避免同一活动重复触发
          inputArmed = true // 解锁
          clearTimeout(armTimer) // 取消上一轮到期定时器
          armTimer = setTimeout(() => { inputArmed = false; }, ARM_WINDOW_MS) // 重新计时
          attempts = 0 // 重置重试计数
          schedule(ctx) // 调度一次顺序校验
          return // 已调度，本轮结束
        }
        if (!inputArmed) return; // 无新活动且未解锁（载入/浏览期）：静默跳过，列表不跳动，保证会话可选定
        attempts = 0; // 解锁期快照有新变化，重置重试计数
        schedule(ctx); // 调度一次顺序校验
      };
      const offWorkspaces = ctx.workspaces.list.subscribe(onSnapshot); // 订阅工作区快照（顺序、创建时间变更）
      const offSessions = ctx.sessions.list.subscribe(onSnapshot); // 订阅会话快照（活动时间刷新驱动排名）
      keydownListener = (event) => { onUserInput(ctx); }; // document 级键盘监听：任何输入即解锁（event 参数未用，签名由 addEventListener 决定）
      document.addEventListener('keydown', keydownListener); // 挂载输入监听
      lastSeenActivity = maxSessionActivity(ctx.sessions.list.getSnapshot()) // 初始化活动基线：启动时已有的活动不算"新活跃"，避免误触发
      schedule(ctx); // 启动时先校验一次，把历史遗留的非活跃序排列补齐（此后仅新活动/输入才重排）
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
      ctx.slots.inject('settings.section', () => { // 第二个条目：归档会话管理（移植 archive-manager）
        let unregister2 // 注册句柄
        const update2 = () => {
          unregister2 ??= ctx.slots.register({ // 注册归档管理条目
            name: 'settings.section', id: 'workspace-change-archive', order: 31, // 紧随工作区设置
            label: () => '归档会话', // 导航文案
            locale: 'workspace-change', // 词典键
            inject: () => ({}), // 注入面为空
          }, ArchiveSection) // 渲染组件
        }
        update2() // 立即注册
        return () => { unregister2?.() } // 卸载时注销
      }, 'dsh-workspace-change.archive-section') // 生命周期标签
      // —— P5 右键菜单直入：工作区行"工作区设置"项 + overlay 对话框 ——
      ctx.slots.inject('contextMenu.icon', function* () { // 图标注册（keyed 槽，对齐原生菜单项图标）
        yield ctx.slots.register({ name: 'contextMenu.icon', key: 'workspace-change-settings' }, WorkspaceChangeIcon) // key → 齿轮（工作区设置）
        yield ctx.slots.register({ name: 'contextMenu.icon', key: 'workspace-change-move' }, WorkspaceChangeIcon) // key → 同图标（移动到工作区）
      }, 'dsh-workspace-change.menu-icon')
      ctx.effect(() => ctx.contextMenus.register({ // 菜单贡献（target = workspace，形状见 ui-workspace 契约）
        id: 'workspace-change', // 贡献命名空间 id
        target: 'workspace', // 工作区行右键菜单
        order: 100, // 在原生项之后
        resolve: (target) => { // 动作列表：仅保留工作区设置入口
          const actions = [{ // 动作：工作区设置（带图标，与重命名/复制目录同规格）
            id: 'open-settings', // 动作 id
            label: '工作区设置', // 菜单文案
            icon: { key: 'workspace-change-settings', src: WORKSPACE_CHANGE_ICON_SRC }, // 图标引用（keyed 槽 + SVG data URI）
            run: () => { dialogState.set({ // 打开对话框：记录目标工作区
              workspaceId: target.workspaceId, // 工作区标识
              title: target.displayTitle ?? target.path, // 显示名兜底路径
            }) },
          }]
          return actions // 返回动作列表
        },
      }), 'dsh-workspace-change.context-menu')
      ctx.effect(() => ctx.contextMenus.register({ // 菜单贡献（target = session，会话行右键菜单）
        id: 'workspace-change.move', // 贡献命名空间 id
        target: 'session', // 会话行右键菜单
        order: 610, // 排在原生项（置顶100/重命名200/标记250/分叉300/复制ID450/归档600）之后 → 位于"在应用中打开"下面
        resolve: (target) => [{ // 动作列表：移动到工作区
          id: 'move-to-workspace', // 动作 id
          label: '移动到工作区…', // 菜单文案
          icon: { key: 'workspace-change-move', src: WORKSPACE_CHANGE_ICON_SRC }, // 图标引用（keyed 槽 + SVG data URI）
          run: () => { moveState.set({ // 打开移动对话框：记录会话
            sessionId: target.sessionId, // 会话标识
            title: target.displayTitle ?? '(未命名)', // 显示名兜底
          }) },
        }],
      }), 'dsh-workspace-change.move-menu')
      ctx.effect(() => ctx.contextMenus.register({ // 菜单贡献（target = session，收藏——置于原生"复制 Session ID"(450) 之上）
        id: 'workspace-change.favorite', // 贡献命名空间 id
        target: 'session', // 会话行右键菜单
        order: 445, // 排在 450（复制 Session ID）之上
        resolve: (target) => [{ // 动作列表：收藏/取消收藏
          id: 'toggle-favorite', // 动作 id
          label: '收藏', // 菜单文案
          icon: { key: 'workspace-change-move' }, // 复用图标槽
          run: () => { void toggleFavoriteFromMenu(target.sessionId) }, // 异步切换
        }],
      }), 'dsh-workspace-change.favorite-menu')
      ctx.effect(() => ctx.contextMenus.register({ // 菜单贡献（target = session，归档/删除）
        id: 'workspace-change.session-actions', // 贡献命名空间 id
        target: 'session', // 会话行右键菜单
        order: 611, // 紧跟移动项之后
        resolve: (target) => { // 动作列表（归档会话由原生项提供，此处只留删除）
          const actions = [] // 动作收集
          actions.push({ // 永久删除（危险项）
            id: 'delete-session', // 动作 id
            label: '删除（永久）', // 菜单文案
            icon: { key: 'workspace-change-move' }, // 图标
            danger: true, // 危险样式
            run: () => { void organizeFromMenu('delete', [target.sessionId]) }, // 删除单条（organize 内有二次确认）
          })
          return actions // 返回动作列表
        },
      }), 'dsh-workspace-change.session-menu')
      // 工作区菜单扩展：归档工作区（隐藏）+ 复制目录路径
      ctx.effect(() => ctx.contextMenus.register({ // 菜单贡献（target = workspace，追加项）
        id: 'workspace-change.workspace-actions', // 贡献命名空间 id
        target: 'workspace', // 工作区行右键菜单
        order: 101, // 在既有"工作区设置"之后
        resolve: (target) => { // 动作列表（hidden 态从目录缓存取：菜单 target 不带该字段）
          const hidden = catalogCache?.hiddenWorkspaceIds?.includes?.(String(target.workspaceId)) === true // 当前是否隐藏
          return [{ // 动作列表
            id: 'toggle-hide-workspace', // 动作 id
            label: hidden ? '恢复显示工作区' : '归档工作区（隐藏）', // 按当前态切换文案
            icon: { key: 'workspace-change-move' }, // 图标
            run: () => { void toggleHideWorkspaceFromMenu(target.workspaceId, hidden) }, // 切换隐藏
          }, {
            id: 'copy-workspace-path', // 动作 id
            label: '复制目录路径', // 菜单文案
            icon: { key: 'workspace-change-move' }, // 图标
            run: () => { void copyText(target.path ?? target.displayTitle ?? '') }, // 复制路径
          }]
        },
      }), 'dsh-workspace-change.workspace-menu')
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({ // overlay 对话框：移动到工作区（常驻注册，内部按状态显隐）
        name: 'shell.overlay',
        id: 'workspace-change-move-dialog', // overlay 条目 id
        locale: 'workspace-change', // 词典键
        inject: () => ({}), // 注入面为空（组件自取数据）
      }, MoveSessionDialog), 'dsh-workspace-change.move-dialog')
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

    return { apply, inject, __algo: { targetOrder, rollupActivity, pathHierarchy, maxSessionActivity, isNewActivity, applyOrder, recentSessions, currentWorkspaceRow } }; // 交还模块契约；__algo 仅供离线算法检查
  },
});
