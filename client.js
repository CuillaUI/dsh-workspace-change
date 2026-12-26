/**
 * DSH 工作区插件 · 客户端
 * 活跃度排序（子目录活跃度上卷）/ 最近对话 / 设置中心 / 归档管理 / 右键菜单 / 工作区路径徽章
 * 契约：window.__ModuleLoader__.load({ id, factory }) → { apply, inject }
 */
window.__ModuleLoader__.load({
  id: 'dsh-workspace-change',
  factory(require) {
    const React = require('react'); // 模块加载器只注入 React
    const h = React.createElement; // 短别名，压缩大量 createElement 样板
    const inject = ['workspaces', 'sessions', 'slots', 'contextMenus']; // cordis 依赖服务名

    // —— 常量与图标 ——
    const CONFIG_KEY = 'dsh-workspace-change:config:v1'; // 插件开关的 localStorage 键
    const DEBOUNCE_MS = 300; // 快照变化防抖延迟
    const ARM_WINDOW_MS = 30_000; // 输入解锁宽限期
    const MAX_ATTEMPTS = 5; // 连续未收敛重试上限
    const MARQUEE_PX_PER_MS = 0.03; // 标题跑马灯速度（原生同款）
    const ICON_SRC = 'data:image/svg+xml,' + encodeURIComponent( // 菜单齿轮图标 data URI
      '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
      + '<circle cx="12" cy="12" r="6.5"/>'
      + Array.from({ length: 8 }, (_, i) => `<rect x="10.85" y="1.6" width="2.3" height="4.6" rx="0.6" transform="rotate(${i * 45} 12 12)"/>`).join('')
      + '<circle cx="12" cy="12" r="2.6"/></svg>');

    /** localStorage JSON 读取：缺失/损坏/隐私模式返回缺省值（静默降级） */
    const readStored = (key, fallback) => {
      try { const parsed = JSON.parse(localStorage.getItem(key) || '{}'); return parsed ?? fallback; }
      catch { return fallback; }
    };

    const readConfig = () => ({ sortWorkspaces: true, ...readStored(CONFIG_KEY, {}) });

    // —— 活跃度排序（纯函数，__algo 导出供离线测试）——
    const normPath = (p) => String(p ?? '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase(); // 统一路径比较口径

    /** 按磁盘路径推导 子工作区 → 直接父工作区（隔级不连）；一次遍历同时缓存规范化路径 */
    function pathHierarchy(items) {
      const byPath = new Map(); // 规范化路径 → workspaceId
      const keys = new Map(); // workspaceId → 规范化路径，避免后续重复 normPath
      for (const item of items) {
        const key = normPath(item.path);
        keys.set(item.workspaceId, key); // 缓存归一化结果供排序与树构建复用
        if (key !== '') byPath.set(key, item.workspaceId);
      }
      const hierarchy = {};
      for (const item of items) {
        const key = keys.get(item.workspaceId); // 复用缓存的规范化路径
        const slash = key.lastIndexOf('/');
        if (slash <= 0) continue; // 盘符根无父
        const parentId = byPath.get(key.slice(0, slash));
        if (parentId !== undefined && parentId !== item.workspaceId) hierarchy[item.workspaceId] = parentId;
      }
      return hierarchy;
    }

    /** 子工作区活跃度沿 子→父 贡献给在场祖先（成环保护） */
    function rollupActivity(selfRank, hierarchy) {
      const result = new Map(selfRank);
      for (const [id, base] of selfRank) {
        let cursor = hierarchy[id];
        const seen = new Set([id]);
        while (cursor !== undefined && result.has(cursor) && !seen.has(cursor)) {
          result.set(cursor, Math.max(result.get(cursor), base));
          seen.add(cursor);
          cursor = hierarchy[cursor];
        }
      }
      return result;
    }

    /** 活跃度 = max(创建时间, 区内非空白会话 updatedAt)；上卷后代后倒序（同分保序） */
    function targetOrder(items, sessions, hierarchy = {}) {
      const self = new Map();
      for (const item of items) {
        let rank = Date.parse(item.createdAt);
        for (const id of item.sessionIds ?? []) {
          const s = sessions?.byId?.[id];
          if (s?.blank === true) continue; // 空白占位不算活跃
          if (s !== undefined && Number.isFinite(s.updatedAt)) rank = Math.max(rank, s.updatedAt);
        }
        self.set(item.workspaceId, rank);
      }
      const rank = rollupActivity(self, hierarchy);
      const order = items.map((item, i) => [item.workspaceId, rank.get(item.workspaceId) ?? -Infinity, i]);
      order.sort((a, b) => (b[1] - a[1]) || (a[2] - b[2])); // 原地排序，省去一次中间数组分配
      return order.map((e) => e[0]);
    }

    /** 逆序归位：从尾部往前逐个 insertBefore 到后继之前（保持串行，避免并发写乱宿主顺序） */
    async function applyOrder(workspaces, order) {
      for (let i = order.length - 1; i >= 1; i -= 1) await workspaces.insertBefore(order[i], order[i + 1]);
    }

    const isNewActivity = (activity, lastSeen) =>
      typeof activity === 'number' && Number.isFinite(activity) && activity > lastSeen;

    function maxSessionActivity(snapshot) {
      let max = 0;
      for (const s of Object.values(snapshot?.byId ?? {})) {
        if (s?.blank === true) continue;
        const at = s?.updatedAt;
        if (typeof at === 'number' && Number.isFinite(at) && at > max) max = at;
      }
      return max;
    }

    // —— 排序运行期状态 ——
    let timer = 0; // 防抖定时器
    let armTimer = 0; // 解锁宽限定时器
    let running = false; // 纠正进行中（防重入）
    let attempts = 0; // 连续未收敛轮次
    let inputArmed = false; // 输入解锁标志
    let keydownListener = null; // document 级键盘监听
    let lastSeenActivity = 0; // 上次会话最大活动时间基线

    /** 校验并纠正一次工作区顺序（防抖后唯一执行入口） */
    async function tick(ctx) {
      if (running || !readConfig().sortWorkspaces) return;
      const items = ctx.workspaces.list.getSnapshot()?.items ?? [];
      if (items.length < 2) return;
      const sessions = ctx.sessions.list.getSnapshot();
      const target = targetOrder(items, sessions, pathHierarchy(items));
      if (!target.some((id, i) => id !== items[i].workspaceId)) { attempts = 0; return; } // 已收敛
      let wrote = false;
      if (attempts < MAX_ATTEMPTS) {
        running = true;
        try { await applyOrder(ctx.workspaces, target); wrote = true; }
        catch (error) { console.warn('[dsh-workspace-change] 工作区排序纠正失败：', error); }
        finally { running = false; }
      }
      attempts += 1;
      if (attempts < MAX_ATTEMPTS || wrote) schedule(ctx);
    }

    const schedule = (ctx) => { clearTimeout(timer); timer = setTimeout(() => { void tick(ctx); }, DEBOUNCE_MS); };

    /** 解锁活动驱动重排并重置宽限窗口（用户输入与会话新活动共用） */
    const armInput = (ctx) => {
      inputArmed = true;
      clearTimeout(armTimer);
      armTimer = setTimeout(() => { inputArmed = false; }, ARM_WINDOW_MS);
      attempts = 0;
      schedule(ctx);
    };

    // —— 响应式状态（形状对齐宿主 ObservableSnapshot）与 React 绑定 ——
    function signal(initial) {
      let value = initial;
      const listeners = new Set();
      return {
        getSnapshot: () => value,
        set: (next) => { value = next; for (const fn of [...listeners]) fn(); },
        subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
      };
    }
    const dialogState = signal(null); // 工作区设置对话框 { workspaceId, title }
    const moveState = signal(null); // 移动到工作区对话框 { sessionId, title }

    function useSignal(sig) {
      const [, force] = React.useState(0);
      React.useEffect(() => sig.subscribe(() => force((n) => n + 1)), [sig]);
      return sig.getSnapshot();
    }

    // —— 宿主 API 封装（POST；解包 value / 抛错）——
    /** 带 JSON 体的 POST（文件夹 API / DOM 取证 / 打开目录共用） */
    const postJson = (path, body) => fetch(path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }).then((res) => res.json());

    async function api(method, body) {
      const response = await fetch(`/api/workspace-change/${method}`, body === undefined
        ? { method: 'POST' }
        : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const data = await response.json();
      if (!response.ok || data?.ok === false) throw new Error(data?.error?.message ?? `HTTP ${response.status}`);
      return data?.value;
    }

    let catalogCache = null; // 最近一次目录响应（菜单当前态判断）
    let settingsCtx = null; // 插件挂载时保存的 ctx，供 settings.section 组件读取会话快照（组件 props 不含 ctx）
    const refreshCatalog = async () => { try { catalogCache = await api('catalog'); return catalogCache; } catch { return null; } };

    async function copyText(text) {
      if (typeof text !== 'string' || text === '') return;
      try { await navigator.clipboard.writeText(text); } catch { /* 非安全上下文静默 */ }
    }

    async function toggleFavoriteFromMenu(sessionId) {
      try {
        const value = await api('favorites', { sessionId, set: catalogCache?.favoriteSessionIds?.includes?.(sessionId) !== true });
        catalogCache = { ...catalogCache, favoriteSessionIds: value.favoriteSessionIds };
      } catch { /* 菜单无错误条，静默 */ }
    }

    async function organizeFromMenu(kind, sessionIds) {
      if (kind === 'delete' && !window.confirm(`确认永久删除 ${sessionIds.length} 个会话？此操作无法撤销。`)) return;
      if (kind === 'archive' && !window.confirm(`确认归档 ${sessionIds.length} 个会话？`)) return;
      try { await api('organize', { kind, sessionIds }); } catch { /* 结果由快照变化反映 */ }
    }

    async function toggleHideWorkspaceFromMenu(workspaceId, currentlyHidden) {
      try {
        const value = await api('hidden-workspaces', { workspaceId, hide: !currentlyHidden });
        catalogCache = { ...catalogCache, hiddenWorkspaceIds: value.hiddenWorkspaceIds };
      } catch { /* 静默 */ }
    }

    // —— 最近对话与目录辅助（纯函数）——
    /** 归档面板标题：优先取会话快照真实标题，缺省回退 (未命名) */
    const titleOfSession = (byId, id) => byId?.[id]?.title?.trim() || '(未命名)';

    function recentSessions(sessionSnapshot, archivedIds, limit = 8) { // 默认条数 5 → 8（2026-12-24 用户要求）
      const archived = new Set(archivedIds ?? []);
      const rows = []; // 单趟收集合格行，省去 map+filter 的中间数组分配
      for (const id of sessionSnapshot?.ids ?? []) {
        const s = sessionSnapshot?.byId?.[id];
        if (s === undefined || s.origin === 'subagent' || archived.has(id) || s.blank === true) continue;
        rows.push({ id, title: s.title?.trim() || '(未命名)', updatedAt: s.updatedAt });
      }
      rows.sort((a, b) => b.updatedAt - a.updatedAt); // 原地倒序按最近活动排列
      return rows.slice(0, limit);
    }

    function relativeTime(updatedAt) {
      const diff = Date.now() - updatedAt;
      if (diff < 60_000) return '刚刚';
      if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
      if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
      return `${Math.floor(diff / 86_400_000)} 天前`;
    }

    const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }; // HTML 转义表（一次正则替换替代五次 replaceAll）
    const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

    function mainSessionIdOf(list) {
      return Object.values(list?.byId ?? {}).find((session) => (session.retainedBy?.mainView ?? 0) > 0)?.id;
    }

    function wsDirOf(state, sessionId) {
      const row = state?.byId?.[sessionId];
      const values = state?.projectionsBySession?.[sessionId]?.values ?? row?.projectionValues;
      const dir = values?.workingDirectory ?? row?.cwd;
      return typeof dir === 'string' ? dir : '';
    }

    const currentWorkspaceRow = (workspaces, sessionId) =>
      (workspaces ?? []).find((row) => (row.sessionIds ?? []).includes(sessionId));

    // —— 移动到工作区：按磁盘路径缩进，显示二级/三级目录层级 ——
    /** 逐级向上列出父目录键（盘符根 d:/ 为终点） */
    function ancestorKeys(key) {
      const out = [];
      let cursor = key;
  for (;;) {
        const slash = cursor.lastIndexOf('/');
        if (slash <= 0) break;
        cursor = cursor.slice(0, slash);
        if (/^[a-z]:$/i.test(cursor) || /^[a-z]:\/$/i.test(cursor)) break;
        out.push(cursor);
      }
      return out;
    }

    /** 按「父工作区在前、其子目录紧跟」的顺序排列工作区，同层按创建时间倒序 */
    function orderedWorkspaceTree(workspaces) {
      const rows = [...(workspaces ?? [])].sort((a, b) =>
        (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
      // 预计算每个工作区的规范化路径与祖先键，避免在父查找循环中重复 normPath 与 Map.get
      const keyOf = new Map(); // workspaceId → 规范化路径
      const ancestorsOf = new Map(); // workspaceId → 祖先键数组
      const byKey = new Map(); // 规范化路径 → 行
      for (const row of rows) {
        const key = normPath(row.path); // 每行只规范化一次
        keyOf.set(row.workspaceId, key);
        ancestorsOf.set(row.workspaceId, ancestorKeys(key));
        byKey.set(key, row);
      }
      /** 找某工作区最近的已注册父工作区 id */
      const parentIdOf = (row) => {
        for (const ancestor of ancestorsOf.get(row.workspaceId) ?? []) {
          const parent = byKey.get(ancestor);
          if (parent !== undefined && parent.workspaceId !== row.workspaceId) return parent.workspaceId;
        }
        return undefined;
      };
      const parentOf = new Map(rows.map((row) => [row.workspaceId, parentIdOf(row)]));
      const childrenOf = new Map(rows.map((row) => [row.workspaceId, []]));
      for (const row of rows) {
        const parent = parentOf.get(row.workspaceId);
        if (parent !== undefined) childrenOf.get(parent).push(row.workspaceId);
      }
      const result = [];
      const byId = new Map(rows.map((row) => [row.workspaceId, row]));
      const visit = (id, depth, seen) => {
        if (seen.has(id)) return;
        seen.add(id);
        const children = childrenOf.get(id);
        result.push({ key: keyOf.get(id), node: byId.get(id), depth, hasChildren: children.length > 0 });
        for (const childId of childrenOf.get(id)) visit(childId, depth + 1, seen);
      };
      for (const row of rows) if (parentOf.get(row.workspaceId) === undefined) visit(row.workspaceId, 0, new Set());
      return result;
    }

    /** 按折叠集合过滤平铺目录树：遇到收起的父目录跳过其全部后代 */
    function visibleWorkspaceTree(rows, collapsed) {
      if (collapsed.size === 0) return rows;
      const out = [];
      let hiddenDepth = -1; // 收起节点的深度，其后代深度更大应隐藏
      for (const row of rows) {
        if (hiddenDepth >= 0) {
          if (row.depth > hiddenDepth) continue;
          hiddenDepth = -1;
        }
        out.push(row);
        if (row.hasChildren && collapsed.has(row.node.workspaceId)) hiddenDepth = row.depth;
      }
      return out;
    }

    // —— 最近对话模块（手写 DOM，注入工作区区块最上面）——
    const RECENT_HEADER_STYLE = 'display:flex;align-items:center;justify-content:space-between;font-size:11px;font-weight:600;opacity:0.55;letter-spacing:0.5px;margin:0 0 4px;padding:0 10px;'; // 标题行样式
    const RECENT_ROW_BASE = 'display:flex;align-items:center;gap:6px;padding:4px 6px;margin:0 10px 2px;border:none;border-radius:6px;cursor:pointer;background:transparent;font:inherit;color:inherit;text-align:left;width:calc(100% - 20px);overflow:hidden;'; // 会话行基础样式
    let recentContainer = null;
    let recentCollapsed = false;
    let recentRenderCtx = null;
    let recentStyleInjected = false;

    /** 为最近对话行绑定 hover 跑马灯与原生会话右键菜单 */
    function bindRecentMarquees(ctx) {
      if (recentContainer === null || ctx?.contextMenus === undefined) return;
      for (const row of recentContainer.querySelectorAll('[data-action="open"]')) {
        const title = row.querySelector('[data-recent-title]');
        if (title === null) continue;
        let raf = 0, last = 0, offset = 0;
        const place = () => {
          const range = title.scrollWidth - title.clientWidth;
          if (range <= 0) { title.scrollLeft = 0; delete title.dataset.scrolled; delete title.dataset.clipped; return; }
          const clamped = Math.min(offset, range);
          title.scrollLeft = clamped;
          if (clamped > 0) title.dataset.scrolled = ''; else delete title.dataset.scrolled;
          if (clamped < range) title.dataset.clipped = ''; else delete title.dataset.clipped;
        };
        const step = (now) => {
          const delta = last === 0 ? 0 : now - last;
          last = now;
          offset += MARQUEE_PX_PER_MS * delta;
          const range = title.scrollWidth - title.clientWidth;
          if (range <= 0 || offset >= range) { place(); raf = 0; return; }
          place();
          raf = requestAnimationFrame(step);
        };
        row.addEventListener('pointerenter', () => { if (raf !== 0) return; offset = title.scrollLeft; last = 0; raf = requestAnimationFrame(step); });
        row.addEventListener('pointerleave', () => { if (raf !== 0) { cancelAnimationFrame(raf); raf = 0; } offset = 0; place(); });
        row.addEventListener('contextmenu', (event) => {
          event.preventDefault();
          const sessionId = row.getAttribute('data-id');
          const summary = (ctx.sessions.list.getSnapshot()?.byId ?? {})[sessionId];
          const displayTitle = summary !== undefined ? (summary.title?.trim() || sessionId) : sessionId;
          ctx.contextMenus.open({ kind: 'session', value: { sessionId, displayTitle } }, { x: event.clientX, y: event.clientY });
        });
      }
    }

    /** 渲染最近对话模块（标题行 + 最多 5 行会话 + 折叠按钮） */
    function renderRecentModule() {
      const ctx = recentRenderCtx;
      if (recentContainer === null || ctx === null) return;
      const list = ctx.sessions.list.getSnapshot();
      const archived = ctx.workspaces.list.getSnapshot()?.archivedSessionIds ?? [];
      const items = recentSessions(list, archived);
      const current = mainSessionIdOf(list);
      if (items.length === 0) { recentContainer.hidden = true; return; }
      recentContainer.hidden = false;
      if (!recentStyleInjected) { // 两端渐隐样式只注入一次
        const style = document.createElement('style');
        style.setAttribute('data-dsh-wsc-recent-style', '');
        style.textContent = '[data-dsh-wsc-recent] [data-recent-title]{overflow:hidden;white-space:nowrap;flex:1;min-width:0;}'
          + '[data-dsh-wsc-recent] [data-recent-title][data-scrolled]{mask-image:linear-gradient(to right,transparent,#000 12px);}'
          + '[data-dsh-wsc-recent] [data-recent-title][data-clipped]{mask-image:linear-gradient(to left,transparent,#000 12px);}'
          + '[data-dsh-wsc-recent] [data-recent-title][data-scrolled][data-clipped]{mask-image:linear-gradient(to right,transparent,#000 12px,#000 calc(100% - 12px),transparent);}';
        document.head.appendChild(style);
        recentStyleInjected = true;
      }
      let html = `<div style="${RECENT_HEADER_STYLE}"><span>最近对话</span>`
        + `<button type="button" data-action="toggle" title="${recentCollapsed ? '展开最近对话' : '收起最近对话'}" style="border:none;background:none;color:inherit;opacity:0.55;cursor:pointer;font-size:11px;padding:0 2px;">${recentCollapsed ? '展开 ▸' : '收起 ▾'}</button></div>`;
      if (!recentCollapsed) {
        html += items.map((item) => {
          const active = item.id === current ? 'background:var(--dsw-alias-interactive-bg-active,rgba(0,0,0,0.06));' : '';
          return `<button type="button" data-action="open" data-id="${escapeHtml(item.id)}" title="${escapeHtml(item.title)}" style="${RECENT_ROW_BASE}${active}">`
            + `<span data-recent-title style="overflow:hidden;white-space:nowrap;">${escapeHtml(item.title)}</span>`
            + `<span style="font-size:11px;opacity:0.5;flex:none;">${relativeTime(item.updatedAt)}</span></button>`;
        }).join('');
      }
      recentContainer.innerHTML = html;
      bindRecentMarquees(ctx);
    }

    /** 把最近对话模块注入工作区区块最上面（会话树之前） */
    function injectRecentModule(ctx) {
      if (recentContainer !== null) return true;
      const tree = document.querySelector('[data-slot="sidebar.workspaces"] [role="tree"]');
      const workspaceArea = document.querySelector('[data-slot="sidebar.workspaces"]');
      const host = tree?.parentElement ?? workspaceArea ?? document.querySelector('[data-sidebar-scrollport]');
      if (host === null || host === undefined) return false;
      const container = document.createElement('div');
      container.setAttribute('data-dsh-wsc-recent', '');
      container.style.cssText = 'padding:6px 0 8px;margin:0 10px;border-bottom:1px solid var(--dsw-alias-border-l3,#eee);';
      if (tree !== null && tree !== undefined && tree.parentElement === host) host.insertBefore(container, tree);
      else host.insertBefore(container, host.firstChild);
      container.addEventListener('click', (event) => {
        const target = event.target.closest('[data-action]');
        if (target === null) return;
        if (target.dataset.action === 'toggle') { recentCollapsed = !recentCollapsed; renderRecentModule(); }
        else if (target.dataset.action === 'open') ctx.get('uiWorkspace')?.openSession(target.dataset.id);
      });
      recentContainer = container;
      renderRecentModule();
      return true;
    }

    // —— 侧栏导航折叠（全局面板导航行让位工作区）——
    // 导航行（任务工作台/插件/自动化任务/定时任务/…）是宿主原生 React 渲染，
    // 插件不移动其 DOM 节点（会与 React 兄弟节点失配）：只注入一个开关按钮 +
    // 属性驱动的 CSS 规则，折叠后整块导航隐藏，纵向空间让给工作区列表。
    const NAV_COLLAPSE_KEY = 'dsh-workspace-change:navCollapse:v1'; // 折叠状态 localStorage 键
    const NAV_CSS_ID = 'dsh-wsc-nav-collapse-style'; // 折叠样式 style 元素 id
    // 折叠后 nav 的所有子元素隐藏，只留下开关按钮（*:not 排除开关自身）
    const NAV_CSS = 'nav[data-dsh-wsc-nav-collapsed] > *:not([data-dsh-wsc-nav-toggle]){display:none !important;}';
    let navCollapsed = false; // 折叠状态（localStorage 持久化）
    let navToggleEl = null; // 开关按钮 DOM

    /** 读取持久化的折叠状态（异常/缺失默认展开） */
    function readNavCollapsed() {
      return readStored(NAV_COLLAPSE_KEY, {})?.collapsed === true;
    }

    /** 写入折叠状态（localStorage 异常静默，状态退化为仅内存） */
    function writeNavCollapsed(value) {
      try { localStorage.setItem(NAV_COLLAPSE_KEY, JSON.stringify({ collapsed: value })); }
      catch { /* 隐私模式/配额满：仅内存态 */ }
    }

    /** 找侧栏导航列表（工作区区块之外的全局面板 nav；窄栏模式宿主会移除滚动容器属性，此时不注入） */
    function findNavList() {
      const scoped = document.querySelector('[data-sidebar-scrollport] nav[aria-label]');
      if (scoped !== null) return scoped; // 宽栏：限定侧栏滚动容器内
      return document.querySelector('nav[aria-label]'); // 兜底：宿主未挂滚动容器属性时按文档序取首个导航列表
    }

    /** 注入折叠开关到导航列表最前（幂等：已注入直接复用；nav 未就绪返回 false） */
    function injectNavToggle() {
      const nav = findNavList();
      if (nav === null) return false;
      if (navToggleEl !== null && navToggleEl.parentElement === nav) return true; // 已注入且未脱离
      if (navToggleEl !== null) navToggleEl.remove(); // 旧按钮脱离后清理
      if (document.getElementById(NAV_CSS_ID) === null) { // 折叠样式只注入一次
        const style = document.createElement('style');
        style.id = NAV_CSS_ID;
        style.textContent = NAV_CSS;
        document.head.appendChild(style);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-dsh-wsc-nav-toggle', '');
      btn.style.cssText = 'display:flex;align-items:center;gap:8px;width:calc(100% - 20px);'
        + 'margin:0 10px 2px;padding:0 10px;height:32px;border:none;border-radius:var(--dsw-radius-md,8px);'
        + 'background:transparent;color:var(--dsw-alias-label-secondary,inherit);font:inherit;font-size:13px;'
        + 'cursor:pointer;text-align:left;';
      btn.addEventListener('click', () => { setNavCollapsed(!navCollapsed); });
      nav.insertBefore(btn, nav.firstChild);
      navToggleEl = btn;
      return true;
    }

    /** 应用折叠状态：写/删 nav 属性（CSS 规则接管隐藏），同步开关文案（比对后写，防观察器自激） */
    function syncNavCollapse() {
      const nav = findNavList();
      if (nav !== null) {
        if (navCollapsed) nav.setAttribute('data-dsh-wsc-nav-collapsed', '');
        else nav.removeAttribute('data-dsh-wsc-nav-collapsed');
      }
      if (navToggleEl !== null) {
        const label = navCollapsed ? '▸ 展开导航' : '▾ 收起导航';
        if (navToggleEl.textContent !== label) navToggleEl.textContent = label; // 相同文案零写入
        const tip = navCollapsed ? '展开侧栏导航（全面恢复）' : '收起侧栏导航，给工作区让出空间';
        if (navToggleEl.title !== tip) navToggleEl.title = tip;
      }
    }

    /** 用户点击开关：更新状态、持久化并同步 DOM */
    function setNavCollapsed(collapsed) {
      navCollapsed = collapsed;
      writeNavCollapsed(collapsed);
      syncNavCollapse();
    }

    // —— 虚拟文件夹（会话收纳）：右键工作区新建虚拟文件夹，把早期会话拖进去折叠收纳 ——
    // 纯虚拟：头紧跟工作区行插入，归属会话只做折叠隐藏；会话 cwd 与磁盘路径全程不变
    // 渲染纪律（v1.1.17/22 事故教训）：观察器回调只进帧调度；渲染比对后写；绝不移动原生 DOM 节点
    const FOLDERS_API = '/api/workspace-change/folders'; // 文件夹 API 路由
    const FOLDER_DROP_MIME = 'application/x-wsc-folder-drop'; // 拖会话的自定义 MIME（隔离原生 text/plain 排序）
    const FOLDER_CSS_ID = 'dsh-wsc-folder-style'; // 文件夹样式 style 元素 id（只注入一次）
    const FOLDER_COLLAPSE_KEY = 'dsh-workspace-change:folderCollapse:v2'; // 折叠状态 localStorage 键（v2 清空旧默认折叠态）
    const FOLDER_ICON_SRC = 'data:image/svg+xml,' + encodeURIComponent( // 文件夹图标 data URI（feather 文件夹形状）
      '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
      + '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>');
    const FOLDER_CSS = '[data-dsh-wsc-folder-head]{transition:background 120ms ease;}'
      + '[data-dsh-wsc-folder-head]:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,0.04));}'
      + '[data-dsh-wsc-folder-head].wsc-folder-drop{background:var(--dsw-alias-state-business-primary,rgba(57,117,234,0.12)) !important;'
      + 'outline:1px dashed var(--dsw-alias-state-business-primary,#3975ea);outline-offset:-2px;}'
      + '.wsc-folder-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0;}'
      + '.wsc-folder-arrow{flex:none;font-size:10px;opacity:0.55;transition:transform 120ms ease;}'
      + '[data-dsh-wsc-folder-head][data-collapsed="true"] .wsc-folder-arrow{transform:rotate(-90deg);}'
      + '.wsc-folder-del{flex:none;opacity:0;font-size:12px;cursor:pointer;padding:0 2px;}'
      + '[data-dsh-wsc-folder-head]:hover .wsc-folder-del{opacity:0.7;}'
      + '.wsc-folder-input{flex:1;min-width:0;font:inherit;font-size:13px;border:none;'
      + 'border-bottom:1px solid var(--dsw-alias-state-business-primary,#3975ea);background:transparent;outline:none;padding:0 2px;}'; // 补齐此前缺失的规则闭合花括号
    let folderData = { folders: [], sessionFolders: {} }; // /folders list 缓存（写操作后同步刷新）
    let folderCollapsed = new Set(); // 折叠的文件夹 id 集合（localStorage 持久化）
    let folderRenderCtx = null; // 渲染上下文（apply 时记录，slot 外回调用）
    const folderHeads = new Map(); // folderId → 文件夹头 DOM（幂等注入与清理）
    let draggedSessionId = ''; // 当前拖拽的会话 id（dragover 里 getData 不可靠，用变量传递）
    let folderRenderedOnce = false; // 侧栏是否已成功渲染过（兜底重试判断）

    /** 恢复持久化的折叠状态（异常/缺失按空集） */
    function readFolderCollapsed() {
      const saved = readStored(FOLDER_COLLAPSE_KEY, {});
      return new Set(Array.isArray(saved?.collapsed) ? saved.collapsed.filter((id) => typeof id === 'string') : []);
    }

    /** 写入折叠状态（localStorage 异常静默，状态退化为仅内存） */
    function writeFolderCollapsed() {
      try { localStorage.setItem(FOLDER_COLLAPSE_KEY, JSON.stringify({ collapsed: [...folderCollapsed] })); }
      catch { /* 隐私模式/配额满：仅内存态 */ }
    }

    /** 文件夹样式只注入一次（随插件卸载清理） */
    function ensureFolderStyle() {
      if (document.getElementById(FOLDER_CSS_ID) !== null) return;
      const style = document.createElement('style');
      style.id = FOLDER_CSS_ID;
      style.textContent = FOLDER_CSS;
      document.head.appendChild(style);
    }

    /** POST /folders：action = list | create | rename | delete | assign；成功后刷新缓存并重渲染 */
    function folderApi(action, payload = {}) {
      return postJson(FOLDERS_API, { action, ...payload }).then((body) => {
        if (body?.ok !== true) throw new Error(body?.error?.message ?? 'folders API failed');
        folderData = { folders: body.value?.folders ?? [], sessionFolders: body.value?.sessionFolders ?? {} };
        renderFolders(folderRenderCtx); // 写操作后立即重渲染（容器未就绪时静默，由观察器补）
        return body.value;
      }).catch((error) => {
        console.warn('[dsh-workspace-change] 文件夹操作失败：', error);
      });
    }

    /** 创建文件夹头 DOM（仿原生行外观：32px 高、缩进一层、文件夹图标 + 名字 + 折叠箭头 + 悬停删除） */
    function createFolderHead(ctx, block, folder) {
      const head = document.createElement('div');
      head.setAttribute('data-dsh-wsc-folder-head', '');
      head.dataset.folderId = folder.id;
      head.dataset.ws = folder.workspaceId;
      head.style.cssText = 'display:flex;align-items:center;gap:var(--dsh-sidebar-label-gap,8px);'
        + 'height:32px;margin:2px 10px;padding:0 10px 0 calc(10px + 12px);' // 左 padding 叠加 12px 缩进，与子级会话对齐
        + 'border-radius:var(--dsw-radius-md,8px);cursor:pointer;user-select:none;'
        + 'font-size:13px;color:var(--dsw-alias-label-secondary,inherit);';
      const icon = document.createElement('img');
      icon.src = FOLDER_ICON_SRC; icon.width = 14; icon.height = 14; icon.alt = ''; icon.draggable = false;
      icon.style.cssText = 'flex:none;opacity:0.75;';
      const name = document.createElement('span');
      name.className = 'wsc-folder-name';
      name.textContent = folder.name;
      name.title = folder.name;
      const arrow = document.createElement('span');
      arrow.className = 'wsc-folder-arrow';
      arrow.textContent = '▾';
      const del = document.createElement('span');
      del.className = 'wsc-folder-del';
      del.textContent = '✕';
      del.title = '删除文件夹（会话回到未归组）';
      head.append(icon, name, arrow, del);
      bindFolderHeadEvents(ctx, head, folder);
      return head;
    }

    /** 文件夹头交互：点击折叠/展开、双击或右键改名、✕ 删除、拖入会话归组 */
    function bindFolderHeadEvents(ctx, head, folder) {
      head.addEventListener('click', (event) => { // 点击头部空白处 = 折叠/展开（✕ 与箭头自身处理）
        if (event.target.closest('.wsc-folder-del') !== null) return;
        if (event.target.closest('.wsc-folder-input') !== null) return;
        if (folderCollapsed.has(folder.id)) folderCollapsed.delete(folder.id);
        else folderCollapsed.add(folder.id);
        writeFolderCollapsed();
        renderFolders(folderRenderCtx);
      });
      head.addEventListener('dblclick', (event) => { // 双击名字 → 内联改名
        if (event.target.closest('.wsc-folder-del') !== null) return;
        beginFolderRename(ctx, head, folder);
      });
      head.addEventListener('contextmenu', (event) => { // 右键文件夹头 → 改名/删除菜单（宿主菜单不认虚拟头）
        event.preventDefault();
        event.stopPropagation();
        showFolderMenu(ctx, event, head, folder);
      });
      head.querySelector('.wsc-folder-del').addEventListener('click', (event) => {
        event.stopPropagation();
        void folderApi('delete', { folderId: folder.id }); // 只解散归属，会话回到未归组
      });
      head.addEventListener('dragover', (event) => { // 拖会话悬停高亮（仅我们的 MIME）
        if (draggedSessionId === '') return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        head.classList.add('wsc-folder-drop');
      });
      head.addEventListener('dragleave', () => { head.classList.remove('wsc-folder-drop'); });
      head.addEventListener('drop', (event) => { // 松手 = 归入本文件夹
        event.preventDefault();
        head.classList.remove('wsc-folder-drop');
        const sessionId = draggedSessionId;
        draggedSessionId = '';
        if (sessionId === '') return;
        void folderApi('assign', { sessionId, folderId: folder.id });
      });
    }

    /** 虚拟文件夹右键菜单：重命名 / 删除（点外部或 Esc 关闭） */
    function showFolderMenu(ctx, event, head, folder) {
      document.querySelector('[data-dsh-wsc-folder-menu]')?.remove();
      const menu = document.createElement('div');
      menu.setAttribute('data-dsh-wsc-folder-menu', '');
      menu.style.cssText = 'position:fixed;z-index:1100;min-width:132px;padding:4px;border-radius:8px;'
        + 'border:1px solid var(--dsw-alias-border-l3,#ddd);background:var(--dsw-alias-bg-layer-1,#fff);'
        + 'color:inherit;box-shadow:0 6px 20px rgba(0,0,0,0.18);font-size:13px;';
      const close = () => {
        menu.remove();
        document.removeEventListener('click', onOutside);
        document.removeEventListener('keydown', onKey);
      };
      const onOutside = (e) => { if (!menu.contains(e.target)) close(); };
      const onKey = (e) => { if (e.key === 'Escape') close(); };
      const item = (label, run) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = label;
        btn.style.cssText = 'display:block;width:100%;padding:6px 10px;border:none;border-radius:6px;'
          + 'background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;';
        btn.addEventListener('mouseenter', () => { btn.style.background = 'var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,0.06))'; });
        btn.addEventListener('mouseleave', () => { btn.style.background = 'transparent'; });
        btn.addEventListener('click', () => { close(); run(); });
        return btn;
      };
      menu.append(
        item('重命名', () => beginFolderRename(ctx, head, folder)),
        item('删除文件夹', () => { void folderApi('delete', { folderId: folder.id }); }),
      );
      document.body.appendChild(menu);
      menu.style.left = `${Math.min(event.clientX, window.innerWidth - 150)}px`;
      menu.style.top = `${Math.min(event.clientY, window.innerHeight - 80)}px`;
      document.addEventListener('click', onOutside);
      document.addEventListener('keydown', onKey);
    }

    /** 双击改名：名字换成输入框，Enter/blur 提交，Esc 取消 */
    function beginFolderRename(ctx, head, folder) {
      const nameEl = head.querySelector('.wsc-folder-name');
      if (nameEl === null || head.querySelector('.wsc-folder-input') !== null) return;
      const input = document.createElement('input');
      input.className = 'wsc-folder-input';
      input.value = folder.name;
      input.maxLength = 60;
      input.dataset.folderId = folder.id; // 渲染重绘时按此重建输入框，避免改名态被抹掉
      nameEl.replaceWith(input);
      input.focus();
      input.select();
      let done = false; // 防 blur 与 Enter 双提交
      const restore = (text) => { // 退出编辑态：换回名字 span（比对后写，防观察器自激）
        if (!input.isConnected) return;
        const span = document.createElement('span');
        span.className = 'wsc-folder-name';
        span.textContent = text;
        span.title = text;
        input.replaceWith(span);
      };
      const commit = () => {
        if (done) return;
        done = true;
        const next = input.value.trim().replace(/\s+/g, ' ');
        if (next === '' || next === folder.name) { restore(folder.name); return; } // 空名/未改：保留原名
        restore(next); // 先退出编辑态，再提交重渲染（避免输入态残留）
        void folderApi('rename', { folderId: folder.id, name: next }); // 空名由宿主清洗回退（API 校验 1-60 字）
      };
      input.addEventListener('blur', commit);
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); commit(); }
        else if (event.key === 'Escape') { done = true; restore(folder.name); }
      });
    }

    /** 单个工作区渲染：文件夹头沉到工作区底部按创建时间排列、归属会话提到文件夹头之后（放进去就在下面） */
    function renderOneWorkspaceFolders(block, wsId, folders, wsCollapsed) {
      // 0. 宿主重渲染把已归组会话放回原生 role=group 时，先把它们还原到原位，再按当前归属重新摆放
      for (const [id, head] of [...folderHeads]) {
        if (head.parentElement === block && head.dataset.ws === wsId && head.dataset.home !== undefined) {
          const home = document.querySelector(`[data-wsc-home="${id}"]`);
          if (home !== null) home.appendChild(head);
        }
      }
      // 1. 清理：只清本区块内失效的头（跨区块扫描会误删其它工作区刚画好的头）
      for (const [id, head] of [...folderHeads]) {
        if (head.parentElement !== block) continue;
        if (head.dataset.ws !== wsId || !folders.some((f) => f.id === id)) {
          head.remove();
          folderHeads.delete(id);
        }
      }
      if (folders.length === 0) return; // 无文件夹：不插任何 DOM
      let cursor = null; // 文件夹头沉到工作区区块末尾（本区会话之后），按创建时间先后排列
      for (const folder of folders) {
        let head = folderHeads.get(folder.id);
        if (head === undefined) {
          head = createFolderHead(folderRenderCtx, block, folder);
          folderHeads.set(folder.id, head);
        } else if (head.parentElement !== block) {
          block.appendChild(head);
        }
        if (cursor === null) {
          if (block.lastElementChild !== head) block.appendChild(head); // 第一个头贴区块末尾
        } else if (head.previousElementSibling !== cursor) {
          cursor.after(head); // 后续头按创建时间依次排在前面那个头之后
        }
        cursor = head;
        const inputEl = head.querySelector('.wsc-folder-input'); // 改名中只同步输入框默认值，不销毁输入态
        const nameEl = head.querySelector('.wsc-folder-name'); // 改名后恢复名字显示（比对后写，防观察器自激）
        if (inputEl !== null && inputEl.dataset.folderId === folder.id && inputEl.value !== folder.name) {
          inputEl.value = folder.name;
        } else if (inputEl === null && nameEl !== null && (nameEl.textContent !== folder.name || nameEl.title !== folder.name)) {
          nameEl.textContent = folder.name;
          nameEl.title = folder.name;
        }
        const collapsed = folderCollapsed.has(folder.id);
        if (head.getAttribute('data-collapsed') !== (collapsed ? 'true' : 'false')) {
          head.setAttribute('data-collapsed', collapsed ? 'true' : 'false'); // 折叠状态属性（CSS 箭头旋转）
        }
        if (head.hidden !== wsCollapsed) head.hidden = wsCollapsed; // 工作区收起 → 文件夹头跟随隐藏（v1.1.23 教训）
      }
      const assign = folderData.sessionFolders;
      for (const row of block.querySelectorAll('[data-row-key^="session:"]')) {
        if (row.closest('[class*="groupSection"]') !== block) continue; // 子工作区会话不处理
        const sid = (row.getAttribute('data-row-key') ?? '').slice('session:'.length);
        const folder = folders.find((f) => f.id === assign[sid]);
        const item = row.parentElement !== null && row.parentElement.querySelectorAll('[data-row-key]').length < 2
          ? row.parentElement : row; // HoverCard 包裹层隐藏才不占行高
        const head = folder === undefined ? null : folderHeads.get(folder.id);
        if (head !== undefined && head !== null && head.parentElement === block) {
          // 归属会话移到文件夹头之后：宿主 role=group 与文件头是兄弟节点，只移动行不移动原生工作区/子目录
          if (item.parentElement !== block || item.nextElementSibling !== head) block.insertBefore(item, head);
        } else if (item.dataset.wscHome !== undefined && item.parentElement !== null) {
          // 会话移出文件夹：放回宿主原生 role=group，恢复原顺序渲染权
          const home = document.querySelector(`[data-wsc-home="${item.dataset.wscHome}"]`);
          if (home !== null && item.parentElement !== home) home.appendChild(item);
        }
        const hidden = wsCollapsed || folder !== undefined && folderCollapsed.has(folder.id);
        if (item.style.display !== (hidden ? 'none' : '')) item.style.display = hidden ? 'none' : '';
      }
    }

    /** 全量重渲染（幂等）：容器未就绪静默返回，由观察器/重试兜底 */
    function renderFolders(ctx) {
      if (ctx === undefined || ctx === null) return;
      folderRenderCtx = ctx;
      ensureFolderStyle();
      const wsContainer = document.querySelector('[data-slot="sidebar.workspaces"]');
      if (wsContainer === null) return; // 侧栏未就绪，由观察器/重试兜底
      folderRenderedOnce = true;
      const wsRows = [...wsContainer.querySelectorAll('[data-row-key^="workspace:"]')];
      for (const wsRow of wsRows) {
        const wsId = (wsRow.getAttribute('data-row-key') ?? '').slice('workspace:'.length);
        const block = wsRow.closest('[class*="groupSection"]'); // 所属分组（含子工作区嵌套）
        if (block === null || !wsContainer.contains(block)) continue;
        const wsCollapsed = wsRow.getAttribute('aria-expanded') === 'false'; // 工作区收起 → 文件夹跟随
        renderOneWorkspaceFolders(block, wsId, byWsFoldersOf(folderData, wsId), wsCollapsed);
      }
    }

    /** 取某工作区的文件夹列表（folderData 缓存的小辅助） */
    function byWsFoldersOf(data, wsId) {
      return (data?.folders ?? []).filter((folder) => folder.workspaceId === wsId)
        .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0)); // 同父工作区按创建时间升序
    }

    // —— 拖放委托（document 级，容器重建不丢监听）：dragstart 记会话，drop 判文件夹头/工作区头 ——
    // 绑定在 apply() 内（浏览器环境才执行；Node 离线测试加载 factory 不触发）

    // —— 共用样式与对话框框架 ——
    const MASK = { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 };
    const cardStyle = (width) => ({
      width: `min(${width}px, 90vw)`, maxHeight: '80vh', overflow: 'auto', padding: 20, borderRadius: 12,
      background: 'var(--dsw-alias-bg-layer-1, #fff)', color: 'inherit', fontSize: 13, boxShadow: '0 8px 32px rgba(0,0,0,0.2)',
    });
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
    };

    // 移动对话框目录行的 hover 效果：黑框 + 轻微放大（只注入一次，避免全局观察器自激）
    const MOVE_HOVER_STYLE_ID = 'dsh-wsc-move-hover-style';
    const MOVE_HOVER_CSS = '[data-dsh-wsc-move-dialog] [data-move-row]{'
      + 'transition:transform 120ms ease,box-shadow 120ms ease,border-color 120ms ease,font-size 120ms ease;'
      + 'transform-origin:left center;}'
      + '[data-dsh-wsc-move-dialog] [data-move-row]:not([data-move-current]):hover{'
      + 'transform:scale(1.03);font-size:14px;z-index:1;position:relative;'
      + 'border:2px solid #111 !important;box-shadow:0 3px 12px rgba(0,0,0,0.18);'
      + 'background:var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.06)) !important;}'
      + '[data-dsh-wsc-move-dialog] [data-move-row][data-move-current]{cursor:default !important;}'
      + '[data-dsh-wsc-move-dialog] [data-move-list]{overflow-y:auto;overflow-x:hidden;'
      + 'max-height:min(58vh,560px);padding:4px 8px 8px 4px;margin:0 -4px 0 -4px;scrollbar-width:thin;}'
      + '[data-dsh-wsc-move-dialog] [data-move-list]::-webkit-scrollbar{width:10px;}'
      + '[data-dsh-wsc-move-dialog] [data-move-list]::-webkit-scrollbar-thumb{'
      + 'background:var(--dsw-alias-border-l3, #999);border-radius:5px;border:2px solid transparent;background-clip:content-box;}';
    function ensureMoveHoverStyle() {
      if (document.getElementById(MOVE_HOVER_STYLE_ID) !== null) return;
      const style = document.createElement('style');
      style.id = MOVE_HOVER_STYLE_ID;
      style.textContent = MOVE_HOVER_CSS;
      document.head.appendChild(style);
    }

    const summaryText = (settings) => {
      const parts = [];
      if (settings.preset !== null) parts.push(`模式: ${settings.preset}`);
      if (settings.permission !== null) parts.push(`权限: ${settings.permission}`);
      if (settings.model !== null) parts.push(`模型: ${settings.model.provider}/${settings.model.model}`);
      return parts.length === 0 ? '继承全局默认' : parts.join(' · ');
    };

    /** 带「跟随全局默认」哨兵项的选择器字段 */
    function selectField(label, options, valueOf, labelOf, current, onChange, globalDefault, sentinelLabel) {
      const value = current !== null && options.some((row) => valueOf(row) === current) ? current : '';
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
        h('label', { style: { fontSize: 12, opacity: 0.8 } }, label),
        h('select', {
          style: styles.select, value,
          onChange: (event) => onChange(event.target.value === '' ? null : event.target.value),
        },
          h('option', { value: '' }, sentinelLabel),
          options.map((row) => h('option', { key: valueOf(row), value: valueOf(row) }, labelOf(row))),
          globalDefault !== undefined && globalDefault !== '' && !options.some((row) => valueOf(row) === globalDefault)
            ? h('option', { value: globalDefault, disabled: true }, `全局默认: ${globalDefault}`)
            : null));
    }

    /** 编辑表单：preset / 权限 / 模型+力度 */
    function WorkspaceEditForm(props) {
      const { workspace, catalogs, defaults, onSave, onCancel } = props;
      const [preset, setPreset] = React.useState(workspace.settings.preset ?? null);
      const [permission, setPermission] = React.useState(workspace.settings.permission ?? null);
      const [provider, setProvider] = React.useState(workspace.settings.model?.provider ?? '');
      const [modelId, setModelId] = React.useState(workspace.settings.model?.model ?? '');
      const [effort, setEffort] = React.useState(workspace.settings.model?.reasoningEffort ?? '');
      const [path, setPath] = React.useState(workspace.path);
      const [loaded, setLoaded] = React.useState(null); // 实时载入结果（null = 用目录数据）
      const [loading, setLoading] = React.useState(false);
      const [saving, setSaving] = React.useState(false);
      const [pathMessage, setPathMessage] = React.useState('');
      const [mergeTarget, setMergeTarget] = React.useState(null); // 目标路径已存在工作区时，等待用户确认合并
      const pathChanged = path.trim() !== workspace.path;
      const group = catalogs.models.find((row) => row.provider === provider);
      const options = (loaded !== null ? loaded : (group?.models ?? [])).map((row) => ({
        model: row.id ?? row.model,
        name: row.name ?? (row.id ?? row.model),
        efforts: row.efforts ?? row.reasoning?.efforts ?? [],
      }));
      const effortOptions = options.find((row) => row.model === modelId)?.efforts ?? [];
      const loadModels = async () => {
        if (provider === '') return;
        setLoading(true);
        try { setLoaded((await api('load-models', { provider }))?.models ?? []); }
        catch { /* 载入失败保留现状 */ }
        finally { setLoading(false); }
      };
      const submit = async () => {
        const settings = { preset, permission, model: null };
        if (provider !== '' && modelId !== '') {
          settings.model = { provider, model: modelId };
          if (effort !== '') settings.model.reasoningEffort = effort;
        }
        setSaving(true);
        setPathMessage('');
        try {
          await onSave(workspace.workspaceId, settings);
          if (pathChanged) {
            const result = await api('change-workspace-path', {
              workspaceId: workspace.workspaceId, path: path.trim(), merge: mergeTarget !== null,
            }).catch((reason) => {
              if (String(reason).includes('already registered as workspace')) {
                setMergeTarget({ path: path.trim(), message: String(reason) });
                return undefined;
              }
              throw reason;
            });
            if (result !== undefined) {
              const detail = result?.sessions > 0 ? `，已迁移 ${result.sessions} 个会话` : '';
              const merged = result?.merge ? `，已并入${result.targetWorkspaceId}并删除原工作区` : '';
              setPathMessage(`路径已更新，请重启 DSH 让侧栏与新路径生效${detail}${merged}`);
            }
          }
        } catch (reason) { setPathMessage(String(reason)); }
        finally { setSaving(false); }
      };
      const confirmMerge = async () => {
        if (mergeTarget === null) return;
        setSaving(true);
        setPathMessage('');
        try {
          const result = await api('change-workspace-path', {
            workspaceId: workspace.workspaceId, path: mergeTarget.path, merge: true,
          });
          setMergeTarget(null);
          const detail = result?.sessions > 0 ? `，已迁移 ${result.sessions} 个会话` : '';
          setPathMessage(`会话已并入目标工作区，原工作区已删除，请重启 DSH 生效${detail}`);
        } catch (reason) {
          // 目标目录不存在时给出可点的一键纠正（归档不会删除磁盘目录，通常是填错父目录）
          const hint = String(reason).match(/是否想填 "([^"]+)"/)?.[1];
          setMergeTarget(hint === undefined ? null : { path: hint, message: String(reason) });
          setPathMessage(String(reason));
        }
        finally { setSaving(false); }
      };
      return h('div', { style: styles.form },
        h('div', { style: { fontWeight: 600 } }, `编辑工作区：${workspace.title}`),
        h('div', { style: styles.field },
          h('label', { style: { fontSize: 12, opacity: 0.8 } }, '文件夹路径（改名或迁移后在此修改，保存后重启 DSH）'),
          h('input', {
            style: styles.select, value: path, spellCheck: false,
            onChange: (event) => { setPath(event.target.value); setMergeTarget(null); },
          })),
        mergeTarget !== null ? h('div', { style: { padding: 8, border: '1px solid var(--dsw-alias-border-l3, #e5e5e5)', borderRadius: 6, fontSize: 12 } },
          h('div', null, `目标路径已有工作区：${mergeTarget.message}`),
          h('div', { style: { marginTop: 6 } }, `确认后本工作区的全部会话将并入 ${mergeTarget.path} 对应工作区，并删除本工作区（重启 DSH 生效）。`),
          h('div', { style: { display: 'flex', gap: 8, marginTop: 8 } },
            h('button', { type: 'button', style: styles.button, onClick: () => { void confirmMerge(); }, disabled: saving }, '确认合并并删除原工作区'),
            h('button', { type: 'button', style: styles.button, onClick: () => setMergeTarget(null) }, '取消'))) : null,
        pathMessage !== '' ? h('div', { style: { fontSize: 12, color: pathChanged ? '#b45309' : '#d33' } }, pathMessage) : null,
        selectField('模式（agent preset）', catalogs.presets, (row) => row.id, (row) => row.name ?? row.id, preset, setPreset, defaults.preset, '跟随全局默认'),
        selectField('权限预设', catalogs.permissions, (row) => row.value, (row) => row.name ?? row.value, permission, setPermission, defaults.permission, '跟随全局默认'),
        h('div', { style: styles.field },
          h('label', null, '模型'),
          h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
            h('select', {
              style: styles.select, value: provider,
              onChange: (event) => { setProvider(event.target.value); setModelId(''); setEffort(''); setLoaded(null); },
            },
              h('option', { value: '' }, '跟随全局默认'),
              [...new Set(catalogs.models.map((row) => row.provider))].map((name) => h('option', { key: name, value: name }, name))),
            provider !== '' ? h('button', { type: 'button', style: styles.button, onClick: () => { void loadModels(); }, disabled: loading }, loading ? '载入中…' : '载入') : null,
            provider !== '' ? h('select', {
              style: styles.select, value: modelId,
              onChange: (event) => { setModelId(event.target.value); setEffort(''); },
            },
              h('option', { value: '' }, '选择模型'),
              options.map((row) => h('option', { key: row.model, value: row.model }, row.name))) : null,
            effortOptions.length > 0 ? h('select', {
              style: styles.select, value: effort, onChange: (event) => setEffort(event.target.value),
            },
              h('option', { value: '' }, '默认力度'),
              effortOptions.map((row) => h('option', { key: row.id, value: row.id }, row.name ?? row.id))) : null)),
        h('div', { style: styles.actions },
          h('button', { type: 'button', style: styles.button, onClick: () => { void submit(); }, disabled: saving }, saving ? '保存中…' : '保存'),
          h('button', { type: 'button', style: styles.button, onClick: onCancel }, '取消')));
    }

    /** 工作区设置页（唯一设置入口）：一级页签「工作区设置 / 会话归档」 */
    function WorkspaceSettingsSection(props) {
      const { close } = props;
      const [tab, setTab] = React.useState('workspaces'); // 默认工作区设置，会话归档在同一页切换
      const [catalog, setCatalog] = React.useState(null);
      const [editing, setEditing] = React.useState(null);
      const [error, setError] = React.useState('');
      React.useEffect(() => {
        let alive = true;
        api('catalog').then((value) => { if (alive) setCatalog(value); }).catch((reason) => { if (alive) setError(String(reason)); });
        return () => { alive = false; };
      }, []);
      const save = async (workspaceId, settings) => {
        try {
          const value = await api('save', { workspaceId, settings });
          setEditing(null);
          setCatalog(value.catalog);
        } catch (reason) { setError(String(reason)); }
      };
      if (catalog === null) return h('div', { style: styles.root }, error || '加载中…');
      const tabs = h('div', { style: { display: 'flex', gap: 8, borderBottom: '1px solid var(--dsw-alias-border-l3, #e5e5e5)', paddingBottom: 6 } },
        h('button', { type: 'button', style: { ...styles.button, fontWeight: tab === 'workspaces' ? 700 : 400 }, onClick: () => { setTab('workspaces'); setEditing(null); } }, '工作区设置'),
        h('button', { type: 'button', style: { ...styles.button, fontWeight: tab === 'sessions' ? 700 : 400 }, onClick: () => setTab('sessions') }, '会话归档'));
      if (tab === 'sessions') return h('div', { style: styles.root }, tabs, h(ArchiveSection, { ctx: settingsCtx }));
      if (editing !== null) {
        const workspace = catalog.workspaces.find((row) => row.workspaceId === editing);
        if (workspace === undefined) return null;
        return h('div', { style: styles.root }, tabs, h(WorkspaceEditForm, {
          workspace,
          catalogs: { presets: catalog.presets, permissions: catalog.permissions, models: catalog.models },
          defaults: { preset: catalog.defaultPreset, permission: catalog.defaultPermission, model: catalog.defaultModel },
          onSave: save, onCancel: () => setEditing(null),
        }));
      }
      return h('div', { style: styles.root },
        tabs,
        error !== '' ? h('div', { style: { color: '#d33' } }, error) : null,
        catalog.workspaces.map((workspace) => h('div', { key: workspace.workspaceId, style: styles.row },
          h('span', { style: styles.rowTitle, title: workspace.path }, workspace.title),
          h('span', { style: styles.summary }, summaryText(workspace.settings)),
          h('button', { type: 'button', style: styles.button, onClick: () => setEditing(workspace.workspaceId) }, workspace.configured ? '编辑' : '配置'))),
        close !== undefined ? h('button', { type: 'button', style: styles.button, onClick: close }, '关闭') : null);
    }

    /** 归档会话管理面板：页签 + 搜索 + 收藏 + 闲置整理 + 孤儿清理 + 缓存重建 */
    function ArchiveSection({ ctx }) {
      const [sessions, setSessions] = React.useState([]);
      const [favorites, setFavorites] = React.useState(new Set());
      const [query, setQuery] = React.useState('');
      const [onlyFavorites, setOnlyFavorites] = React.useState(false);
      const [tab, setTab] = React.useState('archived');
      const [error, setError] = React.useState('');
      const [message, setMessage] = React.useState('');
      const [idleDays, setIdleDays] = React.useState('');
      const [idlePreview, setIdlePreview] = React.useState([]);
      const [orphans, setOrphans] = React.useState(null);
      const reload = React.useCallback(() => {
        let alive = true;
        Promise.all([api('catalog'), api('favorites')]).then(([catalog, fav]) => {
          if (!alive) return;
          const archived = new Set(catalog?.archivedSessionIds ?? []);
          const byId = ctx?.sessions?.list?.getSnapshot?.()?.byId ?? {}; // 真实会话标题来源；ctx 缺失时回退 (未命名) 而非崩溃
          setSessions((catalog?.workspaces ?? []).flatMap((ws) => (ws.sessionIds ?? []).map((id) => {
            return { id, title: titleOfSession(byId, id), archived: archived.has(id), hiddenWs: ws.hidden === true };
          })));
          setFavorites(new Set(fav?.favoriteSessionIds ?? []));
        }).catch((reason) => { if (alive) setError(String(reason)); });
        return () => { alive = false; }; // 卸载取消
      }, []);
      React.useEffect(() => reload(), [reload]);
      const toggleFavorite = async (sessionId, current) => {
        try { setFavorites(new Set((await api('favorites', { sessionId, set: !current }))?.favoriteSessionIds ?? [])); }
        catch (reason) { setError(String(reason)); }
      };
      const organize = async (kind, ids, label) => {
        if (ids.length === 0) return;
        if (kind === 'delete' && !window.confirm(`确认永久删除 ${ids.length} 个会话？此操作无法撤销。`)) return;
        if (kind === 'archive' && !window.confirm(`确认归档 ${ids.length} 个会话？`)) return;
        try {
          const result = (await api('organize', { kind, sessionIds: ids })) ?? {};
          setMessage(`${label}：成功 ${result.succeeded?.length ?? 0}，跳过 ${result.skipped?.length ?? 0}，失败 ${result.failures?.length ?? 0}`);
          reload();
        } catch (reason) { setError(String(reason)); }
      };
      const previewIdle = () => {
        const days = Number(idleDays);
        if (!Number.isInteger(days) || days < 1 || days > 36500) { setError('闲置天数须为 1～36500'); return; }
        const rows = sessions.filter((row) => !row.archived && !favorites.has(row.id)); // 宿主判定时再精确排除运行中会话
        setIdlePreview(rows);
        setMessage(`预览 ${rows.length} 个候选（宿主将精确排除运行中/等待交互的会话）`);
      };
      const archiveIdle = async () => {
        if (idlePreview.length > 0) await organize('archive', idlePreview.map((row) => row.id), '闲置归档');
      };
      const scanOrphans = async () => {
        try { setOrphans((await api('orphans'))?.orphans ?? []); } catch (reason) { setError(String(reason)); }
      };
      const cleanOrphans = async () => {
        if (orphans === null || orphans.length === 0) return;
        if (!window.confirm(`确认清理 ${orphans.length} 个孤儿子代理会话？`)) return;
        await organize('delete', orphans.map((row) => row.sessionId), '孤儿清理');
        setOrphans([]);
      };
      const scanCache = async () => {
        try {
          const value = await api('cache-rebuild', {});
          setMessage(`缓存重建：成功 ${value?.rebuilt?.length ?? 0}，失败 ${value?.failures?.length ?? 0}`);
        } catch (reason) { setError(String(reason)); }
      };
      const visible = sessions.filter((row) => {
        if (row.hiddenWs) return false;
        if ((tab === 'archived') !== row.archived) return false;
        if (onlyFavorites && !favorites.has(row.id)) return false;
        if (query.trim() !== '' && !row.title.toLowerCase().includes(query.trim().toLowerCase())) return false;
        return true;
      });
      const rowStyle = { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 6 };
      const subTabs = h('div', { style: { display: 'flex', gap: 8 } },
        h('button', { type: 'button', style: tab === 'archived' ? { fontWeight: 700 } : null, onClick: () => setTab('archived') }, `已归档 (${sessions.filter((row) => row.archived).length})`),
        h('button', { type: 'button', style: tab === 'active' ? { fontWeight: 700 } : null, onClick: () => setTab('active') }, `未归档 (${sessions.filter((row) => !row.archived).length})`));
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 } },
        error !== '' ? h('div', { style: { color: '#d33' } }, error) : null,
        message !== '' ? h('div', { style: { color: '#080' } }, message) : null,
        subTabs,
        h('input', {
          type: 'text', placeholder: '搜索标题…', value: query,
          onChange: (e) => setQuery(e.target.value),
          style: { fontSize: 13, padding: '4px 8px', borderRadius: 6, border: '1px solid var(--dsw-alias-border-l3, #e5e5e5)', flex: 1 },
        }),
        h('label', { style: { display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 } },
          h('input', { type: 'checkbox', checked: onlyFavorites, onChange: (e) => setOnlyFavorites(e.target.checked) }), '只看收藏'),
        tab === 'active' ? h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', padding: '6px 8px', border: '1px dashed var(--dsw-alias-border-l3, #e5e5e5)', borderRadius: 6 } },
          h('input', { type: 'number', placeholder: '闲置天数', value: idleDays, onChange: (e) => setIdleDays(e.target.value), style: { width: 90, fontSize: 12, padding: '4px 6px' } }),
          h('button', { type: 'button', onClick: previewIdle }, '预览'),
          h('button', { type: 'button', onClick: archiveIdle, disabled: idlePreview.length === 0 }, `批量归档${idlePreview.length > 0 ? ` (${idlePreview.length})` : ''}`)) : null,
        h('button', { type: 'button', onClick: scanOrphans }, '检测孤儿子代理'),
        orphans !== null && orphans.length > 0 ? h('div', { style: { padding: '6px 8px', border: '1px solid #d33', borderRadius: 6 } },
          `发现 ${orphans.length} 个孤儿子代理`, h('button', { type: 'button', onClick: cleanOrphans }, '一键清理')) : null,
        h('button', { type: 'button', onClick: scanCache }, '重建列表缓存'),
        h('ul', { style: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 4 } },
          visible.map((row) => h('li', { key: row.id, style: rowStyle },
            h('button', { type: 'button', style: { cursor: 'pointer', background: 'none', border: 'none', color: 'inherit', padding: 0 }, onClick: () => { void toggleFavorite(row.id, favorites.has(row.id)); } }, favorites.has(row.id) ? '★' : '☆'),
            h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: row.id }, row.title),
            tab === 'archived'
              ? h('button', { type: 'button', style: { fontSize: 12 }, onClick: () => { void organize('restore', [row.id], '恢复'); } }, '恢复')
              : h('button', { type: 'button', style: { fontSize: 12 }, onClick: () => { void organize('archive', [row.id], '归档'); } }, '归档'),
            h('button', { type: 'button', style: { fontSize: 12, color: '#d33' }, onClick: () => { void organize('delete', [row.id], '删除'); } }, '删除'))),
          visible.length === 0 ? h('li', { style: { fontSize: 12, opacity: 0.6 } }, '（空）') : null),
        null);
    }

    // —— 右键触发的 overlay 对话框 ——

    /** 工作区设置对话框（dialogState 挂起时显示） */
    function WorkspaceSettingsDialog() {
      const pending = useSignal(dialogState);
      const [catalog, setCatalog] = React.useState(null);
      const [error, setError] = React.useState('');
      React.useEffect(() => {
        if (pending === null) return;
        let alive = true;
        api('catalog').then((value) => { if (alive) setCatalog(value); }).catch((reason) => { if (alive) setError(String(reason)); });
        return () => { alive = false; };
      }, [pending?.workspaceId]);
      if (pending === null) return null;
      const workspace = catalog?.workspaces.find((row) => row.workspaceId === pending.workspaceId);
      let body;
      if (catalog === null) body = error || '加载中…';
      else if (workspace === undefined) body = `工作区不存在：${pending.title}`;
      else {
        body = h(WorkspaceEditForm, {
          workspace,
          catalogs: { presets: catalog.presets, permissions: catalog.permissions, models: catalog.models },
          defaults: { preset: catalog.defaultPreset, permission: catalog.defaultPermission, model: catalog.defaultModel },
          onSave: async (workspaceId, settings) => { await api('save', { workspaceId, settings }); },
          onCancel: () => { dialogState.set(null); },
        });
      }
      return h('div', { style: MASK }, h('div', { style: cardStyle(480) },
        body,
        h('button', { type: 'button', style: { marginTop: 12 }, onClick: () => { dialogState.set(null); } }, '关闭')));
    }

    /** 清掉移动对话框的轮询/超时两个兜底定时器并复位句柄（卸载、关闭、成功收尾三处共用） */
    const clearMoveTimers = (pollRef, guardRef) => {
      clearInterval(pollRef.current);
      clearTimeout(guardRef.current);
      pollRef.current = null;
      guardRef.current = null;
    };

    /** 移动到工作区对话框（moveState 挂起时显示，当前工作区加粗 √） */
    function MoveSessionDialog() {
      const pending = useSignal(moveState);
      const [catalog, setCatalog] = React.useState(null);
      const [collapsed, setCollapsed] = React.useState(() => new Set());
      const [error, setError] = React.useState(''); // 错误提示
      const [busy, setBusy] = React.useState(false); // 移动进行中标志

      const pollRef = React.useRef(null); // 移动结果轮询定时器（HTTP 响应丢失时兜底）
      const guardRef = React.useRef(null); // 长时间无响应提示定时器
      React.useEffect(() => () => { // 组件卸载时清理两个定时器
        clearMoveTimers(pollRef, guardRef);
      }, []);

      React.useEffect(() => { // ESC 关闭对话框
        if (pending === null) return; // 未挂起不监听
        const onKey = (event) => { if (event.key === 'Escape') moveState.set(null); }; // ESC 关闭
        document.addEventListener('keydown', onKey); // 挂监听
        return () => { document.removeEventListener('keydown', onKey); }; // 卸载清理
      }, [pending]);

      React.useEffect(() => { // 打开/切换目标会话时拉目录
        if (pending === null) { // 对话框已关闭：停掉可能仍在跑的轮询与超时提示
          clearMoveTimers(pollRef, guardRef);
          return; // 不拉目录
        }
        let alive = true; // 卸载/切换标记
        setCollapsed(new Set()); // 每次打开对话框恢复全部展开
        setError(''); // 清掉上一次的错误提示
        setBusy(false); // 复位忙碌态
        api('catalog').then((value) => { if (alive) setCatalog(value); }).catch((reason) => { if (alive) setError(String(reason)); }); // 拉目录
        return () => { alive = false; }; // 卸载取消
      }, [pending?.sessionId]); // 目标会话变化才重拉
      if (pending === null) return null;
      if (catalog === null) return h('div', { style: MASK }, h('div', { style: cardStyle(520) }, error || '加载中…'));
      ensureMoveHoverStyle();
      const current = currentWorkspaceRow(catalog.workspaces, pending.sessionId);
      const currentKey = normPath(current?.path);
      const rows = visibleWorkspaceTree(orderedWorkspaceTree(catalog.workspaces), collapsed);
      const toggleCollapse = (id) => setCollapsed((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
      });
      return h('div', { style: MASK }, h('div', { style: { ...cardStyle(520), overflow: 'hidden' }, 'data-dsh-wsc-move-dialog': '' },
        h('div', null, `把「${pending.title}」移动到工作区`),
        h('div', { style: { opacity: 0.66, fontSize: 12, marginBottom: 10 } }, '点 ▾/▸ 收起或展开子目录；当前工作区加黑加粗标 √ 不可直接点，点其它工作区即移动（历史保留）。'),
        h('ul', { 'data-move-list': '', style: { listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 6 } },
          rows.map(({ key, node, depth, hasChildren }) => {
            const isCurrent = key === currentKey && node.workspaceId === current?.workspaceId;
            const isCollapsed = collapsed.has(node.workspaceId);
            const indent = Math.min(depth, 8) * 14;
            return h('li', { key: node.workspaceId }, h('button', {
              type: 'button',
              'data-move-row': '',
              ...(isCurrent ? { 'data-move-current': '' } : {}),
              style: {
                display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left',
                padding: `8px 10px 8px ${10 + indent}px`, borderRadius: 6, borderWidth: isCurrent ? 2 : 1,
                cursor: isCurrent || busy ? 'default' : 'pointer',
                fontWeight: isCurrent ? 700 : 400,
                border: isCurrent ? '2px solid var(--dsw-alias-state-business-primary, #3975ea)' : '1px solid transparent',
                background: isCurrent ? 'var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.04))' : 'var(--dsw-alias-bg-layer-1, transparent)',
                color: 'inherit', fontSize: 13,
              },
              onClick: () => { // 点击工作区行：发起移动
                if (isCurrent || busy) return; // 当前所在或移动中不可点
                setBusy(true); // 进入“移动中”状态
                setError(''); // 清掉旧错误提示
                const sessionId = pending.sessionId; // 待移动的会话 id
                const before = new Set((catalog.workspaces ?? []).find((ws) => ws.workspaceId === node.workspaceId)?.sessionIds ?? []); // 目标工作区点击前的会话集合
                let settled = false; // 是否已收尾（防重复）
                const stop = () => { // 清掉轮询与超时定时器并复位句柄
                  clearMoveTimers(pollRef, guardRef);
                };
                const finish = () => { if (settled) return; settled = true; stop(); moveState.set(null); }; // 成功收尾：关对话框
                const fail = (reason) => { if (settled) return; settled = true; stop(); setBusy(false); setError(String(reason)); }; // 失败收尾：复位并显示原因
                pollRef.current = setInterval(() => { // 兜底轮询宿主 catalog：即使 HTTP 响应丢失也能判定成功
                  api('catalog').then((value) => { // 拉最新目录
                    if (settled) return; // 已收尾跳过
                    const archived = (value?.archivedSessionIds ?? []).includes(sessionId); // 源会话进归档集 = 移动完成
                    const targetIds = (value?.workspaces ?? []).find((ws) => ws.workspaceId === node.workspaceId)?.sessionIds ?? []; // 目标工作区当前会话
                    const attached = targetIds.some((id) => id !== sessionId && !before.has(id)); // 目标区出现新会话 = 副本已挂载
                    if (archived || attached) finish(); // 任一信号成立即判成功
                  }).catch(() => {}); // 轮询失败静默等下次
                }, 1500); // 每 1.5 秒一次
                guardRef.current = setTimeout(() => { // 15 秒仍无结果：给出提示，避免只剩“移动中”没有任何说明
                  if (settled) return; // 已收尾跳过
                  setError('宿主响应较慢，仍在后台处理：成功会自动关闭，也可点“关闭”稍后刷新查看'); // 提示仍在处理
                }, 15000); // 15 秒超时提示
                api('move-session', { sessionId, workspaceId: node.workspaceId }) // 正常发起移动请求
                  .then(finish) // 成功 → 收尾
                  .catch(fail); // 失败 → 复位并示错
              },
            },
              h('span', hasChildren ? {
                role: 'button', title: isCollapsed ? '展开子目录' : '收起子目录',
                style: { width: 14, flex: 'none', cursor: 'pointer', opacity: 0.75, fontSize: 11 },
                onClick: (event) => { event.stopPropagation(); toggleCollapse(node.workspaceId); },
              } : { style: { width: 14, flex: 'none', opacity: 0.2, fontSize: 11 } }, hasChildren ? (isCollapsed ? '▸' : '▾') : '·'),
              h('span', null, isCurrent ? '√' : ''),
              h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, node.title ?? node.path),
              h('span', { style: { opacity: 0.55, fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '40%' } }, node.path),
              h('span', { style: { opacity: isCurrent ? 0.85 : 0.4, fontSize: 11 } }, isCurrent ? '当前' : '')));
          })),
        error !== '' ? h('div', { style: { color: 'var(--dsw-alias-state-error, #d33)', marginTop: 10 } }, error) : null,
        h('button', { type: 'button', style: { marginTop: 12 }, onClick: () => { moveState.set(null); } }, busy ? '移动中…' : '关闭')));
    }

    /** 菜单图标组件（contextMenu.icon keyed 槽） */
    function WorkspaceChangeIcon(props) {
      const icon = props?.icon;
      if (icon?.src !== undefined) return h('img', { src: icon.src, width: 14, height: 14, alt: '', draggable: false });
      return h('span', null, '⚙');
    }

    /** 插件挂载入口 */
    function apply(ctx) {
      settingsCtx = ctx; // 供设置页读取会话快照（slot 渲染不向组件传 ctx）
      void refreshCatalog();
      // —— 全域 DOM 自愈合并：一个观察器 + 帧调度，替代三处独立 subtree 观察 ——
      let domScheduled = false; // 同帧去重标志
      const domTasks = new Set(); // 每帧待执行自愈任务集合
      const domHandlers = new Set(); // 已注册的自愈回调（统一观察器分发）
      const scheduleDom = (task) => {
        domTasks.add(task); // 合并同帧内多个观察回调
        if (domScheduled) return;
        domScheduled = true;
        requestAnimationFrame(() => { // 每帧最多扫描一次，降低 DOM 频繁变更时的回调开销
          domScheduled = false;
          const tasks = [...domTasks];
          domTasks.clear();
          for (const run of tasks) run();
        });
      };
      const onDomChange = () => { // 唯一观察器入口
        // 闪动修复（2026-12-26）：文件夹头被原生重渲染清掉时**同步**补画——观察器回调先于浏览器
        // 绘制执行，同步重渲染把"头缺失一帧"的窗口压到零；rAF 帧调度保留为兜底路径。
        // 只有真的存在"已注入但被清出 DOM"的头才触发，多数观察器回调（无关节点变动）零开销跳过。
        if (folderHeads.size > 0) { // 有注入过头才需要检查
          let detached = 0; // 被清出 DOM 的头计数（parentElement === null 且仍在登记表）
          for (const head of folderHeads.values()) if (head.parentElement === null) detached += 1;
          if (detached > 0) { // 原生重建把头拆了：立即补画（renderFolders 幂等，内部先清理再重注入）
            renderFolders(folderRenderCtx); // 同步补画（ctx 为空时 renderFolders 自守卫静默返回）
          }
        }
        for (const handler of domHandlers) scheduleDom(handler); // 其余自愈任务照旧帧调度合并
      };
      // —— 最近对话模块（DOM 注入工作区区块最上面）——
      try {
        recentRenderCtx = ctx;
        const refresh = () => { renderRecentModule(); };
        const offSessions = ctx.sessions.list.subscribe(refresh);
        const offWorkspaces = ctx.workspaces.list.subscribe(refresh);
        injectRecentModule(ctx);
        const recentHandler = () => { // 容器晚出现/被清出 DOM 时自愈（统一观察器 + 帧调度）
          if (recentContainer === null) {
            if (document.querySelector('[data-slot="sidebar.workspaces"]') !== null) injectRecentModule(ctx);
          } else if (!document.contains(recentContainer)) {
            recentContainer = null;
            injectRecentModule(ctx);
          }
        };
        domHandlers.add(recentHandler);
        let tries = 0;
        const retry = setInterval(() => { // 兜底重试：注入成功立即停表，最多 3 秒
          if (recentContainer !== null || tries >= 6) { clearInterval(retry); return; }
          tries += 1;
          injectRecentModule(ctx);
          if (recentContainer !== null) clearInterval(retry); // 成功即停，避免空转轮询
        }, 500);
        ctx.effect(() => () => {
          offSessions(); offWorkspaces(); domHandlers.delete(recentHandler); clearInterval(retry);
          if (recentContainer !== null) recentContainer.remove();
          recentContainer = null;
        }, 'dsh-workspace-change.recent-sessions');
      } catch (error) { console.warn('[dsh-workspace-change] 最近对话模块初始化失败：', error); }

      // —— 侧栏会话行收藏星标 ——
      try {
        const starRows = new Map(); // 行元素 → 会话 id
        const paintStars = () => {
          for (const [row, id] of starRows) {
            const star = row.querySelector('[data-wsc-star]');
            if (star === null) continue;
            const on = catalogCache?.favoriteSessionIds?.includes?.(id) === true;
            star.textContent = on ? '★' : '☆';
            star.style.opacity = on ? '1' : '0.55';
          }
        };
        const injectStars = () => {
          const tree = document.querySelector('[data-slot="sidebar.workspaces"]');
          if (tree === null) return;
          for (const row of tree.querySelectorAll('[data-row-key^="session:"]')) {
            const id = (row.getAttribute('data-row-key') ?? '').slice('session:'.length);
            if (id === '' || starRows.has(row)) continue;
            starRows.set(row, id);
            const star = document.createElement('span');
            star.setAttribute('data-wsc-star', '1');
            star.textContent = '☆';
            star.style.cssText = 'cursor:pointer;padding:0 4px;font-size:12px;opacity:0.55;user-select:none';
            star.title = '收藏/取消收藏';
            star.addEventListener('click', (event) => {
              event.stopPropagation();
              void toggleFavoriteFromMenu(id);
              setTimeout(paintStars, 300);
            });
            row.appendChild(star);
          }
        };
        const starsHandler = injectStars; // 星标自愈任务（同帧合并）
        domHandlers.add(starsHandler);
        const offStarSessions = ctx.sessions.list.subscribe(() => { injectStars(); paintStars(); });
        injectStars();
        paintStars();
        ctx.effect(() => () => {
          offStarSessions(); domHandlers.delete(starsHandler);
          for (const [row] of starRows) { const star = row.querySelector('[data-wsc-star]'); if (star !== null) star.remove(); }
          starRows.clear();
        }, 'dsh-workspace-change.favorite-stars');
      } catch (error) { console.warn('[dsh-workspace-change] 收藏星标初始化失败：', error); }

      // —— 侧栏导航折叠开关（全局面板导航行让位工作区）——
      try {
        navCollapsed = readNavCollapsed(); // 读取持久化状态
        injectNavToggle(); // 首注入（未就绪时返回 false，由观察器/重试兜底）
        const navHandler = () => { // nav 晚出现/开关被 React 重渲染清掉时自愈
          if (navToggleEl === null || !navToggleEl.isConnected) injectNavToggle();
          syncNavCollapse(); // 折叠属性被清掉时按状态补回
        };
        domHandlers.add(navHandler);
        let navTries = 0;
        const navTimer = setInterval(() => { // 兜底重试：注入成功立即停表，最多 3 秒
          if ((navToggleEl !== null && navToggleEl.isConnected) || navTries >= 6) { clearInterval(navTimer); return; }
          navTries += 1;
          injectNavToggle();
          if (navToggleEl !== null && navToggleEl.isConnected) clearInterval(navTimer); // 成功即停
        }, 500);
        ctx.effect(() => () => {
          domHandlers.delete(navHandler); clearInterval(navTimer);
          if (navToggleEl !== null) navToggleEl.remove();
          navToggleEl = null;
          document.getElementById(NAV_CSS_ID)?.remove(); // 折叠样式随插件卸载清理
        }, 'dsh-workspace-change.nav-collapse');
      } catch (error) { console.warn('[dsh-workspace-change] 导航折叠初始化失败：', error); }

      // —— 虚拟文件夹（会话收纳）：首次拉取 + 全域观察器自愈 ——
      try {
        folderRenderCtx = ctx; // 先绑定渲染上下文：写操作后的重渲染（folderApi 内）依赖它，不能等首次渲染成功
        folderCollapsed = readFolderCollapsed(); // 恢复持久化的折叠状态（重启不丢收纳）
        document.addEventListener('dragstart', (event) => { // 会话行开始拖 → 记录会话 id（不阻断原生排序）
          const row = event.target.closest('[data-row-key^="session:"]');
          if (row === null) return;
          draggedSessionId = (row.getAttribute('data-row-key') ?? '').slice('session:'.length);
          event.dataTransfer.setData(FOLDER_DROP_MIME, draggedSessionId); // 自定义 MIME 隔离原生会话拖拽
          event.dataTransfer.effectAllowed = 'move';
        });
        document.addEventListener('dragend', () => { // 拖拽结束（无论成败）清状态与残留高亮
          draggedSessionId = '';
          for (const head of document.querySelectorAll('[data-dsh-wsc-folder-head].wsc-folder-drop')) {
            head.classList.remove('wsc-folder-drop');
          }
        });
        document.addEventListener('dragover', (event) => { // 悬停：文件夹头高亮；工作区头 = 移出落点
          if (draggedSessionId === '') return;
          const head = event.target.closest('[data-dsh-wsc-folder-head]');
          if (head !== null) {
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            head.classList.add('wsc-folder-drop');
            return;
          }
          if (event.target.closest('[data-row-key^="workspace:"]') !== null) {
            event.preventDefault(); // 允许落会话回工作区头 = 移出文件夹
            event.dataTransfer.dropEffect = 'move';
          }
        });
        document.addEventListener('drop', (event) => { // 落点判定：文件夹头归组 / 工作区头移出
          if (draggedSessionId === '') return;
          const sessionId = draggedSessionId;
          draggedSessionId = '';
          const head = event.target.closest('[data-dsh-wsc-folder-head]');
          if (head !== null) {
            event.preventDefault();
            head.classList.remove('wsc-folder-drop');
            void folderApi('assign', { sessionId, folderId: head.dataset.folderId });
            return;
          }
          if (event.target.closest('[data-row-key^="workspace:"]') !== null) {
            event.preventDefault();
            void folderApi('assign', { sessionId, folderId: '' }); // folderId 空串 = 移出文件夹
          }
        });
        void folderApi('list'); // 首次拉取（内部渲染，容器未就绪时静默）
        const folderHandler = () => renderFolders(ctx); // 行重建/文件夹头被清时重写 order 与头（帧调度合并）
        domHandlers.add(folderHandler);
        const offFolderSessions = ctx.sessions.list.subscribe(() => scheduleDom(folderHandler)); // 会话增删后 order 重写
        let folderTries = 0;
        const folderTimer = setInterval(() => { // 兜底重试：数据空补拉、渲染成功即停表，最多 3 秒
          if (folderTries >= 6) { clearInterval(folderTimer); return; }
          folderTries += 1;
          if (folderData.folders.length === 0) void folderApi('list'); // 数据空：先补拉再渲染
          else if (!folderRenderedOnce) renderFolders(ctx);
          else clearInterval(folderTimer); // 数据在且已渲染：停表
        }, 500);
        ctx.effect(() => () => { // 插件卸载清理：解订 + 清注入节点与样式
          offFolderSessions(); domHandlers.delete(folderHandler); clearInterval(folderTimer);
          for (const head of folderHeads.values()) head.remove();
          folderHeads.clear();
          document.getElementById(FOLDER_CSS_ID)?.remove();
        }, 'dsh-workspace-change.virtual-folders');
      } catch (error) { console.warn('[dsh-workspace-change] 虚拟文件夹初始化失败：', error); }

      // —— 活跃度排序：快照订阅 + 键盘解锁 ——
      const onSnapshot = () => {
        const activity = maxSessionActivity(ctx.sessions.list.getSnapshot());
        if (isNewActivity(activity, lastSeenActivity)) { // 会话有新活动：解锁重排并更新基线
          lastSeenActivity = activity;
          armInput(ctx);
          return;
        }
        if (!inputArmed) return; // 载入/浏览期：静默
        attempts = 0;
        schedule(ctx);
      };
      const offWorkspaces = ctx.workspaces.list.subscribe(onSnapshot);
      const offSessions = ctx.sessions.list.subscribe(onSnapshot);
      keydownListener = () => { armInput(ctx); };
      document.addEventListener('keydown', keydownListener);
      lastSeenActivity = maxSessionActivity(ctx.sessions.list.getSnapshot());
      schedule(ctx);

      // —— 槽位注册辅助（惰性注入 + 幂等注册 + 卸载注销）——
      const slot = (name, label, spec, component) => {
        ctx.slots.inject(name, () => {
          let off;
          off ??= ctx.slots.register({ name, ...spec }, component);
          return () => { off?.(); };
        }, label);
      };
      slot('settings.section', 'dsh-workspace-change.settings-section', { id: 'workspace-change', order: 30, label: () => '工作区设置', locale: 'workspace-change', inject: () => ({}) }, WorkspaceSettingsSection);
      slot('shell.overlay', 'dsh-workspace-change.move-dialog', { id: 'workspace-change-move-dialog', locale: 'workspace-change', inject: () => ({}) }, MoveSessionDialog);
      slot('shell.overlay', 'dsh-workspace-change.dialog', { id: 'workspace-change-dialog', locale: 'workspace-change', inject: () => ({}) }, WorkspaceSettingsDialog);
      ctx.slots.inject('contextMenu.icon', function* () {
        for (const key of ['workspace-change-settings', 'workspace-change-move', 'workspace-change-folder']) {
          yield ctx.slots.register({ name: 'contextMenu.icon', key }, WorkspaceChangeIcon);
        }
      }, 'dsh-workspace-change.menu-icon');

      // —— 右键菜单贡献 ——
      const menu = (id, target, order, resolve) => ctx.effect(
        () => ctx.contextMenus.register({ id, target, order, resolve }),
        `dsh-workspace-change.${id}`,
      );
      menu('workspace-change', 'workspace', 100, (target) => [{
        id: 'open-settings', label: '工作区设置', icon: { key: 'workspace-change-settings', src: ICON_SRC },
        run: () => { dialogState.set({ workspaceId: target.workspaceId, title: target.displayTitle ?? target.path }); },
      }]);
      menu('workspace-change.move', 'session', 610, (target) => [{
        id: 'move-to-workspace', label: '移动到工作区…', icon: { key: 'workspace-change-move', src: ICON_SRC },
        run: () => { moveState.set({ sessionId: target.sessionId, title: target.displayTitle ?? '(未命名)' }); },
      }]);
      menu('workspace-change.favorite', 'session', 445, (target) => [{
        id: 'toggle-favorite', label: '收藏', icon: { key: 'workspace-change-move' },
        run: () => { void toggleFavoriteFromMenu(target.sessionId); },
      }]);
      menu('workspace-change.session-actions', 'session', 611, (target) => [{
        id: 'delete-session', label: '删除（永久）', icon: { key: 'workspace-change-move' }, danger: true,
        run: () => { void organizeFromMenu('delete', [target.sessionId]); },
      }]);
      menu('workspace-change.workspace-actions', 'workspace', 101, (target) => {
        const hidden = catalogCache?.hiddenWorkspaceIds?.includes?.(String(target.workspaceId)) === true;
        return [
          {
            id: 'toggle-hide-workspace', label: hidden ? '恢复显示工作区' : '归档工作区（隐藏）', icon: { key: 'workspace-change-move' },
            run: () => { void toggleHideWorkspaceFromMenu(target.workspaceId, hidden); },
          },
          {
            id: 'copy-workspace-path', label: '复制目录路径', icon: { key: 'workspace-change-move' },
            run: () => { void copyText(target.path ?? target.displayTitle ?? ''); },
          },
        ];
      });
      menu('workspace-change.folders', 'workspace', 102, (target) => [{ // 右键工作区 → 新建虚拟文件夹（会话收纳）
        id: 'new-folder', label: '新建文件夹', icon: { key: 'workspace-change-folder', src: FOLDER_ICON_SRC },
        run: () => { void folderApi('create', { workspaceId: target.workspaceId }); },
      }]);

      // —— 每轮回复图标行：工作区路径徽章（conversation.chat.assistant-actions 会话级槽位）——
      try {
        function WsTurnBadge({ sessionId }) {
          const dir = React.useSyncExternalStore(
            (cb) => ctx.sessions.list.subscribe(cb),
            () => wsDirOf(ctx.sessions.list.getSnapshot(), sessionId),
          );
          if (dir === '') return null;
          return h('span', {
            title: dir,
            style: {
              display: 'inline-flex', color: 'var(--dsw-alias-label-tertiary)',
              fontSize: 'calc(var(--dsh-content-font-size-secondary,13px) - 1px)',
              lineHeight: 'calc(24px + var(--dsh-content-font-delta,0px))',
              whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 'min(56vw,520px)',
            },
          }, dir);
        }
        slot('conversation.chat.assistant-actions', 'dsh-workspace-change.turn-badge', { inject: (sessionId) => ({ sessionId }) }, WsTurnBadge);
      } catch (error) { console.warn('[dsh-workspace-change] 图标行工作区徽章初始化失败：', error); }

      // —— 对话框工作区目录徽章：[data-composer-seat] 顶部显示当前会话工作区目录 ——
      try {
        let composerBadgeEl = null; // 徽章 DOM
        let composerBadgePath = null; // 路径文本子元素
        let composerBadgeCtx = null; // 渲染上下文
        let composerBadgeDir = ''; // 当前展示目录（点击打开本地目录用）
        /** 渲染徽章：DOM 取会话 id → 工作区列表定位目录；无变化零写入（防观察器自激） */
        function renderComposerBadge() {
          if (composerBadgeEl === null || composerBadgeCtx === null) return;
          const ctx = composerBadgeCtx;
          const seat = document.querySelector('[data-composer-seat]'); // 输入框容器
          const sessionEl = seat !== null ? seat.closest('[data-conversation-session]') : null; // 会话容器
          const domSessionId = sessionEl?.getAttribute('data-conversation-session') ?? '';
          const wss = ctx.workspaces.list.getSnapshot();
          const ws = (wss?.items ?? []).find((row) => (row.sessionIds ?? []).includes(domSessionId));
          let dir = ws?.path ?? '';
          if (dir === '') { // 兜底：主会话 + 投影/cwd
            const list = ctx.sessions.list.getSnapshot();
            const fallbackId = mainSessionIdOf(list);
            dir = fallbackId === undefined ? '' : wsDirOf(list, fallbackId);
          }
          if (dir === '') {
            composerBadgeDir = '';
            if (composerBadgeEl.hidden === false) composerBadgeEl.hidden = true;
            return;
          }
          composerBadgeDir = dir;
          if (composerBadgeEl.hidden === false && composerBadgePath.textContent === dir && composerBadgeEl.title === dir) return;
          composerBadgeEl.hidden = false;
          composerBadgePath.textContent = dir;
          composerBadgeEl.title = dir;
        }
        /** 注入徽章到 composer seat 最前（输入框上方）；未就绪返回 false */
        function injectComposerBadge(ctx) {
          const seat = document.querySelector('[data-composer-seat]');
          if (seat === null) return false;
          if (composerBadgeEl !== null && composerBadgeEl.parentElement === seat) return true;
          if (composerBadgeEl !== null) composerBadgeEl.remove();
          const badge = document.createElement('div');
          badge.setAttribute('data-dsh-wsc-composer-badge', '');
          badge.style.cssText = 'display:flex;align-items:center;gap:6px;width:100%;padding:2px 10px 6px;font-size:11px;color:var(--dsw-alias-label-tertiary);opacity:0.75;';
          const icon = document.createElement('span');
          icon.textContent = '📄';
          const path = document.createElement('span');
          path.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;';
          badge.append(icon, path);
          path.addEventListener('click', () => { // 点击路径 → 宿主打开本地目录
            if (composerBadgeDir === '') return;
            void postJson('/api/workspace-change/open-path', { path: composerBadgeDir }).catch(() => {});
          });
          badge.addEventListener('mouseenter', () => { if (composerBadgeDir !== '') path.style.textDecoration = 'underline'; });
          badge.addEventListener('mouseleave', () => { path.style.textDecoration = ''; });
          seat.insertBefore(badge, seat.firstChild);
          composerBadgeEl = badge;
          composerBadgePath = path;
          composerBadgeCtx = ctx;
          renderComposerBadge();
          return true;
        }
        injectComposerBadge(ctx);
        const offComposerSessions = ctx.sessions.list.subscribe(() => renderComposerBadge());
        const composerHandler = () => { // 自愈：seat 重建/徽章脱离/会话切换
          if (composerBadgeEl === null || !composerBadgeEl.isConnected) {
            injectComposerBadge(ctx);
            return;
          }
          renderComposerBadge();
        };
        domHandlers.add(composerHandler);
        let composerTries = 0;
        const composerTimer = setInterval(() => { // 兜底重试：注入成功立即停表，最多 3 秒
          if ((composerBadgeEl !== null && composerBadgeEl.isConnected) || composerTries >= 6) { clearInterval(composerTimer); return; }
          composerTries += 1;
          injectComposerBadge(ctx);
          if (composerBadgeEl !== null && composerBadgeEl.isConnected) clearInterval(composerTimer); // 成功即停
        }, 500);
        ctx.effect(() => () => {
          offComposerSessions(); domHandlers.delete(composerHandler); clearInterval(composerTimer);
          if (composerBadgeEl !== null) composerBadgeEl.remove();
          composerBadgeEl = null;
        }, 'dsh-workspace-change.composer-badge');
      } catch (error) { console.warn('[dsh-workspace-change] 对话框工作区徽章初始化失败：', error); }

      // —— 唯一全域 DOM 观察器：分发三处自愈回调，由帧调度器合并执行 ——
      const domObserver = new MutationObserver(onDomChange);
      domObserver.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-conversation-session', 'data-sidebar-scrollport'] });
      ctx.effect(() => () => { domObserver.disconnect(); domHandlers.clear(); domTasks.clear(); }, 'dsh-workspace-change.dom-observer');

      ctx.effect(() => () => { // 插件卸载清理
        offWorkspaces(); offSessions();
        document.removeEventListener('keydown', keydownListener);
        clearTimeout(armTimer); clearTimeout(timer);
      }, 'dsh-workspace-change.unsubscribe');
    }

    return { apply, inject, __algo: { targetOrder, rollupActivity, pathHierarchy, maxSessionActivity, isNewActivity, applyOrder, recentSessions, currentWorkspaceRow, orderedWorkspaceTree, visibleWorkspaceTree, ancestorKeys, titleOfSession } };
  },
});
