---
display_name: DSH 工作区统一设置插件
display_name_en: DSH Workspace Change
description_zh: DSH 工作区插件：按活跃度自动排序工作区与会话，支持每工作区默认设置与右键设置入口。
description_en: Sorts DSH workspaces and sessions by activity, with per-workspace defaults and a right-click settings shortcut.
author: CuillaUI
homepage: cuillaui.github.io
---

# HANDOFF · 交接记录

> **最新状态（1.1.59，2026-12-25）**：新增侧栏导航折叠——「全面上板」导航区一键收起给工作区让位（详见文末 1.1.59 节）；发布脚本修复 4 个 Windows 坑（命令解析/无扩展名 npm/commit 退出码/market sha）；npm + GitHub 已推送，市场已收录无需再投稿。

## 一、项目目标一句话（v2 · 已回退 v3）

工作区按创建时间倒序自动排列、组内会话按 updatedAt 倒序自动排列，并以一个统一设置面板整合工作区设置（核心：每工作区会话默认设置）；本机已装三插件**保留安装、长期共存**（v3 的"完整纳入+卸载"约束已于 2026-12-07 撤销）。

## 二、约束现状

- ~~C1 三插件完整功能纳入~~ → **已撤销**（回退 1.0.1）：重量层不重写，设置面板只做统一入口跳转。
- ~~C2 完工后卸载三插件~~ → **已撤销**：三插件保留安装。
- C3 借鉴研读源码放 `_research/`、P9 整目录删除、不进 profile → **保留**（市场借鉴插件本就未安装本机，无需卸载）。

## 三、已完成

- [x] v1/v2 可行性分析与源码取证。
- [x] v3 尝试（三插件完整整合+卸载）→ 用户回退，恢复 v2 分层整合规划，版本回到 1.0.1。
- [x] 借鉴插件调研（名单见 PLAN 第三节）。

## 四、源码取证笔记（DSH 0.2.2-rc.5）

取证根目录：DSH 安装包 `resources/app/dsh/node_modules/@deepseek-ai/`（DSH 0.2.2-rc.5）

| 结论 | 证据文件 | 关键点 |
|------|----------|--------|
| 工作区组顺序 = 宿主持久顺序，可写 | `dsh-api-workspace-controller/src/commands.ts` | `insertBefore()`；`WorkspaceInsertBeforeRequest` |
| 工作区创建时间可用 | `dsh-client-ui-workspace/src/client/tree.ts` | `Date.parse(workspace.createdAt)`，`WorkspaceView.createdAt` |
| 组内会话按 updatedAt 降序 | 同上 `tree.ts` + `stores.ts` | `orderByRecency()`；默认 `orderBy: 'updated'`（persist `dsh.workspace.view.v5`） |
| 排序三层结构 | 同上 `tree.ts` | 组顺序(Host) → 组内(投射 order + pinned 前置) → 归档/空白/subagent 可见性规则 |
| 置顶/归档/手动顺序命令 | `dsh-api-workspace-controller/src/commands.ts` | `pinSession` / `unpinSession` / `insertSessionBefore` / `archiveSession`（access：`workspace/*`） |
| 侧栏浏览区是独占洞 | `dsh-client-ui-sidebar/src/client/contract/slots.ts` | `sidebar.workspaces` single → 统一设置面板走独立面板/设置页入口 |
| 行级装饰槽位可用 | `dsh-client-ui-workspace/src/client/contract/slots.ts` | `sidebar.session.row.leading/trailing/hover`、`sidebar.workspaces.session.menu.item` |
| 本地插件注册先例 | `profiles/desktop/node_modules/dsh-workspace-browser/package.json` | `dsh.bundle.patch: ./cordis.patch.yml` + `dsh.client.inject` 清单（workspace-controller、session-controller、ui-workspace、ui-sidebar、ui-layout、ui-context-menu、client-locale、api-remotes） |
| 三插件均为标准 bundle 可共存 | 本机三插件 `package.json` / README | workspace-browser 带 `dsh.bundle.patch`；better-sidebar 提供 `ctx.betterSidebar` 扩展点与聚合 auto-yield；archive-manager 以 `ui-workspace-archive-manager` id 注册不冲突 |
| profile 树组成 | `profiles/desktop/cordis.yml`（4 行） | 根为空数组，树 = package.json bundles + `cordis.patch.yml`（364 行，`- id/name/config` 条目）+ `--patch` overlay |

## 五、借鉴插件名单

- 本机已装（保留安装，仅借鉴实现）：`dsh-workspace-browser` 0.4.19、`dsh-better-sidebar` 0.33.0、`@michengai/dsh-archive-manager` 1.5.4
- 市场（未安装本机，仅信息借鉴）：`dsh-workspace-settings` 1.1.0（会话设置核心参考）、`dsh-workspace-status` 0.3.7、`dsh-better-workspace` 0.48.1、`dsh-workspace-scope` 0.5.4、`dsh-workspace-plus` 0.9.2、`dsh-workspace-archiver` 0.3.1、`dsh-workspace-grid` 1.0.1、`dsh-workspace-api-key` 0.3.1、`dsh-workspace-memories` 1.2.2、`dsh-move-to-workspace` 0.2.0、`@junerver/dsh-workspace` 1.3.0、`dsh-drag-workspace` 0.2.1、`dsh-plugin-no-workspace` 1.5.7

## 六、P2 关键验证 —— 已完成（2026-12-07）

| 验证项 | 结论 | 证据 |
|--------|------|------|
| ① 工作区列表订阅 + 重排调用 | ✅ 客户端 service `ctx.workspaces`：`list.getSnapshot()/list.subscribe()`（WorkspaceSource）、`insertBefore(workspaceId, beforeWorkspaceId?)`（乐观本地排序 + remote 转宿主 `@Remote('insertBefore')`） | `dsh-api-workspace-controller/src/client/service.ts`、`model.ts:144-155`、`index.ts:139` |
| ② access 授权 | ✅ 宿主侧 `follow` 流按 `remoteAccess.allows({kind:'workspace'})` 过滤可见性；同 peer 客户端插件调用 service 无额外闸门（与 UI 行级 `workspace/pinSession` access 检查是两回事） | `dsh-api-workspace-controller/src/index.ts:207-210` |
| ③ 会话列表订阅 | ✅ `ctx.sessions`（ISessions，Context 声明合并）；活动事件 `api-session/activity → handleSessionActivity(sessionId, updatedAt)` 实时刷新 updatedAt | `dsh-api-session-controller/src/client/index.ts:90-123` |
| ④ 本地插件注册先例 | ✅ `dsh-workspace-browser/cordis.patch.yml` 仅 3 行 `- insert: [{id, name}]`；client entry 契约 = `window.__ModuleLoader__.load({ id, factory(require){ ... return { apply, inject } } })`，entry `inject` 为服务名数组（如 `['workspaces']`），package.json `dsh.client.inject` 为包名数组 | 本机 `dsh-workspace-browser/lib/client.js:1623`、`package.json` |
| ⑤ `dsh-workspace-settings` 研读 | ✅ README 全文取得（未装机、未下载文件，零残留）：七项每工作区默认（Mode/Permissions/Model/Effort/Work details/Collapse timing/Agent teamwork）；存储 `$DSH_HOME/storages/workspace-settings/settings.json`（按工作区 canonical path 为 key）；宿主半监听 `agent/created` 在空白会话应用默认，用 `workspaceRegistry/agentPresets/permissionPresets/sessionController/agentDefaultModel` 公共服务；模型覆盖走 Agent-scoped `system-prompt/assemble` + `agent/request` 首次请求后停止；客户端注册 `settings.section` 页 + `shell.overlay` 层 + `contextMenus` API 贡献右键菜单；零构建（index.js/client.js 单文件） | github.com/Thunderunruly/workspace-settings README |
| ⑥ G1 逆序归位算法推演 | ✅ 目标序 T 从尾部往前逐个 `insertBefore(T[i], T[i+1])`（i=n-1..1，末位无后继则 append），任意当前排列均可收敛，已收敛时逐位比对零开销退出 | 手推多组用例（[x,a,b,c]、[c,b,a,x]、[b,c,a]） |

G2（组内 updatedAt）结论：原生默认 `orderBy:'updated'` 已满足"最新会话在本组最上"；"纠正 manual 模式"需访问 ui-workspace view store（persist 键 `dsh.workspace.view.v5`，存储介质待查），降级为 P5 设置页提供开关时一并实现。

## 七、风险提示

- 自动排序与手动拖拽互斥（同一份持久数据）：G1/G2 独立开关，默认开。
- 重量层功能（文件浏览/归档/双工作台）不重写，只做统一入口，避免重复造轮子。
- 不改动已装三插件的注册条目与数据，只读引用，保证共存。
- DSH 升级后按第四节表格逐项复核依赖 API。

## 八、装机状态（2026-12-07）

- ✅ profile `package.json`：`dependencies["dsh-workspace-change"] = "file:D:/Programs/agent-skill/dsh-workspace-change"` + `dsh.profile.bundles` 追加条目（JSON 校验通过，无重复键）
- ✅ `pnpm-lock.yaml` 有条目（官方 `dsh plugin add` 实际完成依赖安装，仅末尾 bundle 预检因既有断链报错）
- ✅ `node_modules/dsh-workspace-change` 包就位（含 dsh.bundle.patch + dsh.client 声明）
- ✅ 改前备份：profile package.json 备份于本机备份目录（时间戳命名）
- ✅ **已生效并验证（18:50）**：用户完全退出并重开 Desktop 应用后，读取 `~/.dsh/storages/workspace.json`——26 个工作区在 `workspaceIds` 中严格按 `createdAt` 降序（最新 agent-skill 12-06 居首、最旧 Stock 10-25 居尾），与原生 append 升序行为相反，证明插件加载成功并执行了全量顺序纠正；G1 验收达成
- desktop profile 受 Electron 专属管理：`dsh --profile desktop --dump-config` 拒绝执行属预期，装机验证改用配置文件直读

## 九、P4 设置中心（2026-12-07 完成，版本 1.0.5）

- ✅ 宿主半 `index.js`：存储 `~/.dsh/storages/workspace-change/settings.json`（canonical path 键控、原子落盘）；路由 `/api/workspace-change/{catalog,save}`（connection.fetch 优先、webServer 前缀回退、同源校验）；`agent/created` 继承（preset 经 `agentPresets.select`、权限经 `permissionPresets.set`、模型经 Agent 级 `system-prompt/assemble`+`agent/request` 首次请求覆盖 + 空白会话 `model/selection` 事件）；全部服务 `ctx.get` 防御式取用；`mayApplyValue` 保证不覆盖用户显式选择；离线检查 24 项（test/host.check.mjs）
- ✅ 客户端半 `client.js`：`settings.section` 注册"工作区设置"页（order 30）——工作区列表 + 设置摘要 + 编辑表单（preset/权限/模型两级+力度联动），fetch 驱动、改动即保存；模块 inject 增加 `slots`
- ✅ 重启后实测（19:24）：① 活跃度排序 UI 生效（agent-skill 居顶）；② catalog 路由 `POST /api/workspace-change/catalog` 返回完整工作区列表+设置摘要；③ save 路由返回新目录且 `~/.dsh/storages/workspace-change/settings.json` 已创建（56 字节空存储）——宿主半全链路通
- ✅ 模型载入（19:45，v1.0.6）：编辑表单模型区"载入"按钮 → `POST /api/workspace-change/load-models`（宿主 `ctx.llm.listModels(provider)` + `resolveModelInfo` 补推理力度），绕过 Host 生成级目录惰性；取证依据 `dsh-llm/src/index.ts:733`（单 provider 模型发现）与 `dsh-api-session-controller/src/catalog.ts:27`（目录构建即 listModels，惰性/隔离失败导致部分 provider 无模型）
- ⚠️ 验证限制：DSH 宿主窗口禁止桌面输入（HOST_INPUT_DENIED）、宿主地址禁止浏览器通道（WCU_POLICY_DENIED）→ 设置页 UI 无法自动化验证，需用户手动看一眼：设置 → 工作区设置
- ✅ P5 右键菜单直入（20:05，v1.0.8）：取证链——`MenuContribution`（id/target/order/observe?/resolve，registry.ts:30）、`MenuAction`（id/label/run/disabled/children，types.ts:78-84）、workspace target 形状（`{workspaceId, path, displayTitle}`，ui-workspace 声明）；实现：`ctx.contextMenus.register` 贡献（resolve 返回"工作区设置"动作，run 写 dialogState）+ `shell.overlay` 常驻条目渲染 `WorkspaceSettingsDialog`（fetch 目录定位工作区 → 复用 WorkspaceEditForm → 保存/取消关闭）；**宿主设置面板无程序化打开 API**（openSettings 仅传给 settings.launcher 占位者）→ 采用 dsh-workspace-settings 同款自绘对话框模式；dialogState 为零依赖自实现响应式（getSnapshot/set/subscribe）
- ✅ 菜单项图标（20:15，v1.0.9）：`contextMenu.icon` keyed 槽注册（`slots.inject` + generator yield `slots.register({ name: 'contextMenu.icon', key })`，file-actions 先例）；组件按 `props.icon.src` 渲染 img（14px，ContextMenuApplicationIcon 同款）；动作 `icon: { key: 'workspace-change-settings', src: 齿轮 SVG data URI }`；图标为 URL 编码 SVG（circle + 八向辐条）
- ✅ 用户实测成功（19:36）：`settings.json` 已存在真实配置——agent-skill 工作区 model = tianyi/TIANYI_Xing4.1-Preview（preset/permission 继承默认）——设置页 UI、载入按钮、保存路由全链路用户侧验证通过
- ✅ G2 组内会话时间序（20:35，v1.1.0）：`sessionTargetOrder`（updatedAt 降序，未知会话沉底）+ `applySessionOrder`（组内逆序归位，经 `insertSessionBefore` 持久化——手动模式下同样强制时间序）；config 增加 `sortSessions` 开关（默认开）；tick 双维度（G1 工作区 + G2 组内会话）共享防抖与收敛判定；算法测试 11 项全过
- ✅ P9 复审完成（20:35）：通读 client.js 全文 570 行——守卫/防抖/收敛/清理链路完整无阻塞问题；修复两处文档瑕疵（头部注释过期、行尾杂分号）；G2 写放大评估：收敛后 tick 零写操作，仅活动变化时 O(n) insertSessionBefore，与 G1 同模式可接受
- ✅ "最近对话"模块（13:15，v1.1.2）：`recentSessions` 纯函数（过滤 subagent/归档/blank + updatedAt 倒序 + 截断 5）+ `RecentSessionsModule`（shell.overlay，fixed 定位侧栏顶部 top:132px 工作区区块之上，折叠态随宽态隐藏）；点击经 `ctx.get('uiWorkspace').openSession(id)`（navigation.ts:195 取证的公开 Service）；零写操作不改目录归属；算法测试 15 项全过
- ✅ 最近对话交互优化（13:40，v1.1.3）：每行标题截断前 10 字（超长加省略号，悬停 title 显完整）+ 标题行右侧"收起/展开"折叠按钮（React useState，折叠时仅隐藏列表）
- ✅ 最近对话模块改 DOM 注入（13:50，v1.1.4）：注入宿主滚动容器 `[data-sidebar-scrollport]` 顶部（`insertBefore(container, firstChild)`）= 工作区区块最上面，随滚动跟随；React 组件重写为手写 DOM（`escapeHtml` 标题转义防注入、`mainSessionIdOf`（retainedBy.mainView>0）当前会话高亮、容器级事件委托）；容器未就绪 200ms×10 重试；卸载清理 DOM+退订+清定时器；风险：依赖宿主 DOM 属性（dsh-workspace-browser 同款先例），DSH 升级变动时回退浮层方案
- ✅ 最近对话注入自愈（14:00，v1.1.5）：注册移至 apply() 最前（try 隔离）+ MutationObserver（容器晚出现自动注入/被清自动重注入）+ 3 秒兜底定时器 + 注入成功 console.info 诊断日志
- 项目状态：version 1.1.5 已同步 profile 副本与 GitHub；若重启后仍不显示，按 Ctrl+Shift+I 开控制台查 [dsh-workspace-change] 日志定位

## 十、下一步

按 PLAN.md 第四节执行 P2（关键验证）→ P3（排序核心）→ P4（设置中心）→ P5（统一入口）。

## 虚拟父子工作区（2026-12-10，v1.1.17）

> ⚠️ **本节是被取代的初版实现**：渲染、折叠、拖放都在 v1.1.18 重写了（见下一节），这里只保留数据/API 设计作为历史记录。

- **需求**：把已注册工作区拖成另一个工作区的子级（最多 5 层），只改显示，磁盘路径零改动
- **数据**：`settings.json` 新增 `hierarchy: {子id: 父id}`；`normalizeStore` 清洗非字符串/自引用
- **API**：`POST /api/workspace-change/hierarchy`，`{action:'list'}` 读、`{action:'set',childId,parentId|null}` 写；拒绝 self-reference / cycle / too-deep / child-not-found / parent-not-found
- **纯函数**：`MAX_HIERARCHY_DEPTH=5`、`depthOf`、`subtreeDepth`、`validateHierarchySet`（index.js）
- **渲染（已废弃）**：起初是"行加 padding-left（每层 16px）+ 左边框 + 自制折叠箭头"，这个写法会自激死循环，v1.1.18 已全部换掉
- **拖放**：自定义 MIME `application/x-wsc-workspace` 隔离原生 `text/plain`；dragstart 捕获阶段写入，drop 时调用 set（v1.1.18 沿用）
- **边界**：仅原生"工作区"视图生效；"文件夹浏览"模式（workspace-browser 自绘）不生效，映射数据保留
- **测试（已更新）**：层级用例现在集中在 `test/hierarchy.check.mjs`，`test/sort.check.mjs` 不再混放
- **验收清单（已更新）**：见 v1.1.18 节与 `RELEASE.md` 的"发布前验收"

## 虚拟文件夹（2026-12-10，v1.1.19）

- **需求**：右键工作区可新建"文件夹"，把该工作区下的会话拖进文件夹做分组
- **已确认取舍**：纯虚拟（不落盘、不注册工作区）；会话 cwd/磁盘路径全程不变。依据：`dsh-workspace/src/entity.ts` 的 `attachSession` 校验 `header.cwd` 必须等于工作区路径并注明两者不可变，全库没有修改会话 cwd 或跨工作区移动会话的 API
- **数据**：`settings.json` 新增 `folders: {id: {id, workspaceId, name, createdAt}}` 与 `sessionFolders: {sessionId: folderId}`；`normalizeStore` 清洗非法条目并丢弃悬空引用
- **API**：`POST /api/workspace-change/folders`，`action` = `list | create | rename | delete | assign`；`create` 校验工作区存在与名字（1–60 字，缺省"新建文件夹"）；`delete` 只删文件夹与归属，不碰会话
- **渲染**：区块内用 CSS `order` 排成"工作区头 → 原生子级 → 文件夹（各自紧跟其会话）→ 未归组会话 → 显示更多按钮"；需要 `order` 时区块临时 `display:flex;flex-direction:column`；**最终 `display` 由层级渲染统一写**（折叠隐藏 > 文件夹 flex > 原生），避免两边互相覆盖（踩过：文件夹渲染把折叠的 `display:none` 还原了）
- **交互**：拖会话用自定义 MIME `application/x-wsc-session`，不阻断原生会话排序；点击文件夹头折叠、双击名字改内联输入框、悬停 ✕ 删除；会话拖回工作区头 = 移出文件夹
- **测试**：`test/folders.check.mjs`（21 项：名字清洗/新建校验/存储清洗/显示顺序/折叠隐藏）；`test/hierarchy.dom.mjs` 增加文件夹渲染、顺序、折叠、删除共 13 项 DOM 断言
- **验收**：右键建文件夹 → 拖会话进去 → 折叠/展开 → 双击改名 → ✕ 删除后会话回到未归组 → 重启后分组保留 → 会话 cwd 与磁盘目录未变

## 文件夹外观与工作区折叠跟随（2026-12-10，v1.1.23）

- **用户反馈两点**：① 原生工作区（如 Shopping Pick）点收起会折叠，新建的文件夹不跟随；② 新建文件夹外观要跟原生文件夹一致
- **根因 ①**：文件夹头是我注入的节点，原生 React 收起工作区时不会处理它；需自己按所在工作区的 `aria-expanded` 决定显示/隐藏
- **修复 ①**：`renderFolders` 读 `entry.row.getAttribute('aria-expanded') === 'false'` 传给 `renderWorkspaceFolders`，工作区收起 → 文件夹头 `display:none`，展开恢复；观察器本来就盯 `aria-expanded`，所以点击后会重绘
- **修复 ②**：按 DSH `dsh-client-ui-workspace/src/client/rows/Rows.module.css` 的 `.projectRow`/`.slot`/`.title`/`.arrow` 取证，重写文件夹头 DOM 与注入样式：32px 高、`gap:var(--dsh-sidebar-label-gap)`、`border-radius:var(--dsw-radius-md)`、原生 padding 计算式、`--dsw-alias-*` token 配色、14px/20px 标题；前导两个 16x20 槽（默认显文件夹图标、hover 切成实心三角并旋转 90°），操作按钮 hover 显示
- **验证**：隔离 DSH 真机对比计算样式（高度/字号/颜色/圆角/padding 全部与原生行一致）；收起工作区后文件夹头 display=none、展开恢复，全通过

## 虚拟文件夹修复与嵌套（2026-12-10，v1.1.22）

- **问题 1（拖会话进文件夹无效）**：取证发现 DSH 的会话/工作区行外面套了一层 `<span>`（HoverCard），`AnimatedRows` 的 flex 直接子项是那个 span；原来把 `order`/`display` 写在 `[data-row-key^="session:"]` 行上不生效。修复：新增 `directItemOf(container, element)` 上溯到直接子项，排序与隐藏一律写在这个 span 上（DOM 冒烟 fixture 也已改为 span 包裹）
- **问题 2（右键文件夹应建在该文件夹下）**：原来右键菜单只有工作区级的"新建文件夹"。修复：文件夹头新增右键菜单与悬停 ＋ 按钮，`createFolder(workspaceId, parentId)` 带父 id；宿主 `/folders` create 校验父存在/同工作区/深度 ≤ 5；`folders` 表新增 `parentId` 字段，`normalizeStore` 清洗自引用/成环/跨工作区（退回顶层）
- **嵌套渲染**：`folderLayout` 递归产出 `folder:`/`session:` 序列，新增 `hiddenFolders`（祖先折叠隐藏子文件夹头）；子文件夹头按深度缩进 12px；删除父文件夹时子文件夹 `parentId` 置 null（提升顶层），会话归属只清指向被删文件夹的
- **测试**：`test/folders.check.mjs` 增加嵌套清洗与 3 层布局/折叠用例；`test/hierarchy.dom.mjs` 增加嵌套顺序、缩进、折叠隐藏子文件夹用例；均通过

## 虚拟父子工作区修复（2026-12-10，v1.1.18）

- **事故**：v1.1.17 装进 `C:\Users\zuime\.dsh\profiles\desktop\node_modules\dsh-workspace-change` 后，DSH 启动一直停在载入界面
- **根因**：观察器回调里同步写 DOM —— `MutationObserver`（childList+subtree）→ `applyHierarchyDom()` 里 `insertBefore` 箭头 / 写 `textContent` → 又产生 childList 记录 → 微任务级无限重绘，主线程被占满，载入界面画不出来
- **修复要点**：
  1. 观察器只 `scheduler.request()`；帧级合并（`createFrameScheduler`），一帧最多一轮
  2. 渲染前 `observer.disconnect()`、渲染后 `observe()`，自身写入不会再触发自己
  3. 缩进改为注入 `[data-row-key^="workspace:"],[data-row-key^="session:"]` 规则 + 插件自有变量 `--dsh-wsc-indent`，不碰 React 管的 `--dsh-workspace-indent`；变量始终显式写（含 `0px`）以压住自定义属性继承
  4. 层级顺序用 CSS `order`（容器临时 `display:flex;flex-direction:column`），**绝不移动 DOM 节点**（移动会与 React 兄弟节点失配，`insertBefore` 抛 `NotFoundError`）
  5. 折叠隐藏整个区块（`row.parentElement` 上溯到树或 `role="group"` 的块），子级会话一并隐藏
  6. 解除关系改为右键"移出父工作区"（原"拖到自己身上"实际无法完成）
- **回归测试**：`test/hierarchy.check.mjs` 追加客户端用例（映射清洗、深度、折叠隐藏、显示顺序、调度器合并/顺延/flush），共 42 项
- **第二个坑（同日）**：改版本时用 PowerShell `Set-Content -Encoding UTF8` 重写 `package.json`，Windows PowerShell 5.1 写入了 BOM；DSH 加载器 `JSON.parse` 报 `Unexpected token '﻿'`，插件状态显示"包不可用/未运行"，表现就是侧栏没有层级、拖放毫无反应、插件像"消失"了。已于 1.1.18 清除 BOM，并新增 `test/package.check.mjs` 守住（无 BOM / JSON 可解析 / 版本一致 / files 齐全）
- **折叠联动**：改成跟随原生 `aria-expanded` —— 用户点过的行才跟随（`hierarchyToggled` 集合），否则 DSH 默认 `groupExpansion[key] = false` 会把刚拖进来的子级直接藏起来；观察器因此增加了 `attributes: ['aria-expanded']`；自制的折叠箭头已移除（它只折叠虚拟子树，会跟原生手势打架）
- **新增踩坑记录**：改本插件版本必须同时更新仓库和 profile 里 `node_modules` 的拷贝（profile 用 `file:D:/Programs/agent-skill/dsh-workspace-change`，pnpm hoisted 复制一份）；回退时两处都要换，否则重启仍加载旧代码

## 新会话置顶（2026-12-11，v1.1.24）

- **用户反馈**：工作区已建有虚拟文件夹时，在该工作区新建会话不会自动升到该工作区最上面，仍排在虚拟文件夹下面
- **根因**：`folderLayout` 固定"未归组会话排最后"，而新建会话（原生 append 到区块末尾 + 未归组）永远进不了文件夹之前的位置；G2 排序只在会话之间排序，不跨文件夹维度
- **修复**：`folderLayout(folders, sessionIds, assign, collapsed, activity)` 新增活动时间表参数——未归组里 updatedAt 最大的会话提到所有文件夹之前（"最新会话置顶"），其余未归组仍排文件夹后；活动表 `sessionActivity`（模块级 Map）由 apply() 的快照回调持续刷新（放在 inputArmed 判断之前，与解锁状态无关）；无活动数据/空表保持旧布局（向后兼容）；最新会话在文件夹内时不触发提顶（提顶只作用于未归组）
- **测试**：folders.check.mjs 补 4 项用例（提顶生效/无数据兼容/空表兼容/文件夹内最新不提顶），全套通过；hierarchy.dom.mjs 因本机无 jsdom 跳过（环境限制，非回归）；host.check.mjs 第 75 行失败为改动前既有问题（备份副本同样报错，normalizeStore 对坏 preset 记录的保留策略与测试期望不一致），未在本次扩大范围
- **验收**：重启 DSH → 在有文件夹的工作区新建会话 → 新会话应出现在该工作区最上面（所有文件夹之上）；会话活动更新后置顶者跟随切换

## 文件夹活跃度排序（2026-12-11，v1.1.25）

- **用户反馈**：文件夹 1 下有子文件夹 2 和 3，在 3 里新建会话或继续对话后，3 不会升到 2 前面；同级文件夹顺序是死的（只按创建时间）
- **根因**：`folderLayout` 只对顶层/子级做父子分类，同级顺序沿用 `renderFolders` 传入的 createdAt 升序，与"活跃度"无关；会话活动只影响会话行，不影响文件夹头
- **修复**：`folderLayout` 内计算 `folderRank` = max(文件夹 createdAt, 其直接会话 updatedAt 最大值)，`roots` 与每个 `childrenOf` 桶都按 rank 降序重排；再沿 `parentId` 链向祖先传播 rank（深层有活动时整条父链抬升）；无活动数据时按创建时间倒序（与工作区 G1 语义一致）
- **测试**：folders.check.mjs 补 6 项（文件夹内最新推动其文件夹升顶/不提未归组/无数据按创建倒序/子文件夹升到兄弟前/顶层活跃覆盖创建序/孙辈活动沿父链传播），全套通过
- **验收**：重启 DSH → 在子文件夹 3 里继续对话 → 3 升到同级 2 之前；在 4（3 的子级）里有活动 → 3 也随之上移

## 虚拟与实际文件夹同层混排（2026-12-11，v1.1.26）

- **用户反馈**：项目区 1 级文件夹里的 2 级虚拟文件夹与实际文件夹位置没对齐，虚拟的始终比实际的高
- **根因**：`renderWorkspaceFolders` 里 `group`（实际子文件夹容器，React 渲染的 `role="group"`）被固定 `sequence.push(group)` 排在所有虚拟文件夹头之前；`group` 是单一 DOM 节点，CSS `order` 无法拆开其内部子行
- **修复**：同层内 `group` 块与虚拟文件夹头按活跃度统一排序后插入 `sequence`——`group` 活跃度 = 区内实际子工作区会话 `updatedAt` 最大值（无数据时排最后），虚拟文件夹头用 `folderRank`（v1.1.25 的活跃度）；`folderLayout` 返回 `folderRanks` 供混排用；会话行仍紧跟其文件夹后
- **限制**：`group` 是整块 DOM，无法拆开其内部子行与虚拟文件夹交错；只能整块参与排序。若实际子文件夹有多个，它们内部的相对顺序由 React 原生决定（我们只控制 group 块与虚拟文件夹头的相对位置）
- **验收**：重启 DSH → 在 2 级同时有虚拟文件夹与实际文件夹的工作区里，某实际文件夹有新会话活动时，它应升到虚拟文件夹之前（不再固定排后）；反之虚拟文件夹活跃度更高时排前

## 虚拟文件夹缩进修复（2026-12-12，v1.1.27）

- **用户反馈**：agent-skill 工作区里的虚拟文件夹 webmail-large-attachment 显示位置与父目录 agent-skill 一样（没缩进），和 agent-skill 下面的实际子目录位置不一样
- **根因**：文件夹头的缩进变量 `--dsh-wsc-indent` 直接覆盖 section 继承的值，且顶层文件夹（depth=1）拿到 `0px`——与 workspace 头同级，没缩进
- **修复**：文件夹头改用独立变量 `--dsh-wsc-folder-indent`（值 `depth*12`，顶层文件夹也缩进一层 = 12px），CSS 在 `wsc-folder-row` 的 padding 里叠加在 section 继承的 `--dsh-wsc-indent` 之上，不再覆盖；子工作区里的文件夹也能正确叠加 section 缩进
- **附带**：package.json 因编码损坏重写（中文 description 乱码恢复）
- **验收**：重启 DSH → agent-skill 工作区里的虚拟文件夹应缩进一层（与实际子工作区同级），不再与 workspace 头平齐

## 真实子目录活跃度排序修复（2026-12-12，v1.1.28）

- **用户反馈**：真实子目录的排序比虚拟子目录高，但没有关联子目录里的会话活跃度——真实子目录应该根据其内部会话的活跃度来排序
- **根因**：`renderWorkspaceFolders` 里 `sessionActivity.get(id)` 用 **workspaceId** 去查 `sessionActivity`（key 是 **sessionId**）——永远 miss，`groupRank` 恒 0，真实子目录固定排最后
- **修复**：新增模块级 `workspaceActivity` 表（workspaceId → 区内会话 max updatedAt），在 `onSnapshot` 回调里从 workspace 快照构建（遍历各工作区的 sessionIds，取 sessionActivity 最大值）；`renderWorkspaceFolders` 改用 `workspaceActivity.get(id)` 查真实子目录活跃度
- **验收**：重启 DSH → 在有真实子目录和虚拟文件夹的工作区里，真实子目录内部有新会话活动时，它应升到虚拟文件夹之前（不再固定排最后）

## 移除虚拟文件夹功能（2026-12-13，v1.1.29）

> 上方 v1.1.19～v1.1.28 的虚拟文件夹小节保留为历史沿革；本版起该功能已整体移除。

- **用户决定**："关于虚拟目录的代码也都删除掉，现在这个虚拟目录一直有问题，占着位置，其他目录上升不到虚拟目录的前面" —— 连续多轮反馈虚拟文件夹挡住其它目录上升、修复反复无效，用户选择彻底移除
- **删除范围**（client.js / index.js 的文件夹代码 grep 均 0 处残留）：
  - client.js：`FOLDER_ICON_SRC`、`normalizeFolders`/`normalizeSessionFolders`/`folderLayout`、文件夹状态变量、`.wsc-folder-*` CSS、`createFolderHeader`/`updateFolderHeader`/`directItemOf`/`renderWorkspaceFolders`/`renderFolders`、`refreshFolders`/`folderApi`/`createFolder`/`deleteFolder`/`renameFolder`/`assignSession`/`beginFolderRename`、`clearFolderHighlight`、会话拖进文件夹与文件夹头交互监听、`sessionActivity`/`workspaceActivity` 活动表及快照构建、renderHierarchy 的 flexSections、菜单"新建文件夹"项与图标槽、`__algo` 导出
  - index.js：folders/sessionFolders 存储字段、`normalizeStore` 合入逻辑、`FOLDER_DEPTH_MAX`/`normalizeFolderParent`/`normalizeFoldersMap`/`FOLDER_NAME_MAX`/`FOLDER_DEFAULT_NAME`/`normalizeFolderName`/`validateFolderCreate`、`/folders` 路由块与 API 注册
  - 测试：删 `test/folders.check.mjs`；`hierarchy.dom.mjs` 去掉文件夹钩子字段与文件夹用例（保留层级测试）
  - 文档：README(.en)/RELEASE/package.json description 去掉虚拟文件夹；CHANGELOG 顶部记录
- **保留**：工作区虚拟层级（hierarchy 全套）、活跃度排序 G1/G2、最近对话、设置中心
- **注意（旧数据处理）**：用户 storage 里已有的 `folders`/`sessionFolders` 字段不再被 `normalizeStore` 读取；`readStore()` 归一化后这两个键丢失，随后任何一次 `persist()`（`save`/`hierarchy` 等触发）都会用 `JSON.stringify(data)` 整体覆盖文件，因此旧文件夹数据会在**下一次保存时被永久清除**，并非"原样保留为孤儿"。若日后需要回滚虚拟文件夹，须从本版之前的备份恢复这些数据。
- **验证**：语法检查 + package/hierarchy/sort/host 全套离线检查绿；版本 1.1.28 → 1.1.29

## 工作区活跃度支持虚拟层级上卷（2026-12-13，v1.1.31）

- **起因**：用户问答"为什么当前会话的父目录 agent-skill 不会自动升到工作区最顶部"——查明 G1 活跃度 `targetOrder` 只统计每个工作区**直属会话**的 updatedAt，父目录自身无新会话时 rank 恒为 createdAt，子目录再热闹也不会带动父目录
- **实现**：
  - client.js 新增纯函数 `rollupActivity(selfRank, hierarchy)`：把每个工作区的自身活跃度沿"子→父"链贡献给所有在场祖先（取 max），`seen` 防成环、祖先须在场防悬空父
  - `targetOrder(items, sessions, hierarchy = {})` 增第三参数：先算各区 selfRank（原逻辑），再 `rollupActivity` 上卷；默认 `{}` 保证旧调用行为不变
  - `tick()`（G1 纠序）与 `inOrderResolved()`（收敛判定）两个调用点同步传入 `hierarchyMap`，两处用同一套规则，避免纠序/判定不一致抖动
  - `__algo` 导出 `rollupActivity` 供离线测试
- **测试**：sort.check.mjs 新增 5 项（父随子升顶 / 多层孙辈上卷到子与父 / 兄弟取最活跃子 / 成环不死循环不丢节点 / 不传层级向后兼容），全套 20 项通过
- **注意**：hierarchyMap 是模块闭包变量、由 API 异步同步；层级在建好后下次输入解锁时生效，不会即时重排
- **验证**：语法检查 + package/sort/host/hierarchy 离线检查 + jsdom DOM 冒烟 25 项 + npm pack 全绿；版本 1.1.30 → 1.1.31

## 活跃度上卷改按磁盘路径自动推导（2026-12-13，v1.1.32）

- **起因**：用户反馈"重启后父目录没上升"——诊断发现上一版（v1.1.31）的上卷依赖**手动 hierarchy 映射**（拖放建立的虚拟父子），而真实的磁盘嵌套（`D:\Programs\agent-skill\dsh-workspace-change` → `agent-skill`）并不在 hierarchy 里；现有 hierarchy 只有 `DS BOT→agent-skill`、`bjjl→Windows System` 两条，与用户期望无关
- **用户决策**：选 A——按磁盘路径自动推导父子（一级即可）；`D:\Programs` 未注册为工作区，不做"爷目录"这层
- **实现**：
  - client.js 新增 `pathHierarchy(items)`：用 `WorkspaceView.path`（DSH 快照含该字段，required），把路径规范化（统一斜杠/大小写/去尾分隔符），对每个工作区找其**直接父目录**且该父已注册在场 → 建"子 id → 父 id"映射；隔级祖先不算，`D:\Programs` 未注册故 agent-skill 无父
  - `tick()` 与 `inOrderResolved()` 两个 targetOrder 调用点改传 `pathHierarchy(items)`；`__algo` 导出 pathHierarchy
- **真实数据验证**：34 个工作区，agent-skill 原生 index 9 → 上卷后 index 1（local-llm/basalt 等子目录活跃度抬升所致）；`dsh-workspace-change` 的父正确识别为 agent-skill，`agent-skill` 无父
- **已知行为**：父与子活跃度打平时按原生 index 稳定排序，不保证父一定压过子（本场景 dws 活跃时 dws=0、agent=1）。若需父严格在最上，后续可在排序键给祖先加极小加成
- **测试**：sort.check.mjs 新增 7 项（路径父子识别/隔级不连/顶层无父/父随子升顶/父超其它顶层/无层级对照）
- **版本**：1.1.31 → 1.1.32

## 修复"老会话重新对话后不升顶"（2026-12-13，v1.1.34）

- **现象**：用户在老会话里重新对话（会话重新活跃），该会话没升到当前工作区最上面；连带父工作区/文件夹也没上升。注：虚拟文件夹功能已在 v1.1.29 删除，用户口中的"文件夹"按磁盘子目录→父工作区理解
- **根因**：`onSnapshot`（订阅会话/工作区快照刷新）开头有 `if (!inputArmed) return` 闸门，`inputArmed` 仅在 keydown 时解锁 30 秒（`ARM_WINDOW_MS`）。完整时序：打字解锁 30 秒 → 发消息等回复（常超 30 秒）→ 窗口到，重新锁定 → 回复完成、`handleSessionActivity` 刷新会话 updatedAt 并通知 → `onSnapshot` 被 `!inputArmed` 直接丢弃 → G1/G2 不重排。启动时虽排过一次，但用的是旧活动时间
- **证据**：DSH session-controller 源码确认 `updatedAt = max(summary.updatedAt, metadata.lastPromptAt)`，`handleSessionActivity` 经 `recordMutation('activity')` + Notifier(microtask/frame) 通知订阅者；真实数据里最活跃会话（3b6fe5ab，目录 mtime 11:45）排在较旧会话（b59f0ae0，10:46）之后
- **实现**：
  - client.js 新增 `maxSessionActivity(snapshot)`（取 byId 里最大 updatedAt，忽略非法值）与 `isNewActivity(activity, lastSeen)`（数值且严格变大才 true）
  - `onSnapshot` 改为：会话活动较基线前进 → 即使宽限期已过也 `inputArmed=true` + 重置计时器 + `schedule(ctx)` 重排；活动未变且未解锁才静默跳过（保载入/浏览期稳定）
  - `apply()` 启动时用当前会话快照初始化 `lastSeenActivity`，避免历史活动被误判为新活跃
  - `__algo` 导出 maxSessionActivity / isNewActivity
- **测试**：sort.check.mjs 新增 8 项（活动探测：最大值/空/非法/缺失 4 项；解锁判定：前进/相等/回退/非法 4 项）
- **需重启 DSH 验证**：会话顺序写入走 `workspaces.insertSessionBefore` 改原生注册表，修复后须重启观察会话是否真的按活动时间重排
- **版本**：1.1.33 → 1.1.34

## 修复 DSH 0.3.0-rc.2 空白占位会话污染工作区活跃度（2026-12-15，v1.1.35）

- **起因**：用户反馈今天更新小版本（DSH 0.3.0-rc.2，新增原生 workspace-tree 工作区树视图）后，工作区树里的文件夹不再随会话活跃度在工作区里上升
- **诊断**：实测当前 localStorage 视图状态为 `groupBy:"workspace-tree"`、`orderBy:"manual"`。真实数据里 ViNote 在 2026-12-15T01:03:58Z 出现一个新建空白占位会话（projcache `blank:true`、`lastPromptAt:null`、`createdAt:1797296638366`），workspace.json 在其后 1 秒被重排为 `[agent-skill, ViNote, dsh-workspace-change, ...]`——G1 的 `targetOrder` 把 blank 占位会话的 updatedAt/createdAt 当成会话活动，并在路径上卷中把 ViNote/agent-skill 抬到刚活跃的 dsh-workspace-change 之前
- **修复**：client.js `targetOrder` 遍历会话时 `summary?.blank === true` 直接 continue（不算工作区活跃度、不参与父目录上卷）；`maxSessionActivity` 同样跳过 blank（避免新建占位会话造成假活动通知）；与已有 `recentSessions` 的空白占位过滤口径对齐
- **测试**：`test/sort.check.mjs` 新增 3 项——空白占位会话不抬升工作区、不沿路径上卷父目录、活动探测忽略占位。修复前前两项失败（`['blank','real']`、`['parent','child','other']`），修复后全套通过
- **真实数据核验**：过滤 blank 后预期顶层顺序 `agent-skill > dsh-workspace-change > ViNote > DS BOT …`，`agent-skill` 子目录 `dsh-workspace-change > ViNote > …` 符合预期
- **附带观察（未在本版改动）**：rc.2 的 `orderBy:"manual"` 模式下工作区会话显示顺序走浏览器本地 `sessionOrderByAccount` 缓存，会覆盖插件 G2 写入的 `workspace.sessionIds` 服务器顺序；当前 UI 里 dsh-workspace-change 下的当前会话仍排在旧会话后，若需在 manual 模式强制时间序需另处理该本地缓存
- **版本**：1.1.34 → 1.1.35


## 精简：移除被 DSH 0.3.0-rc.2 原生替代的旧逻辑（2026-12-15，v1.1.36）

- **决策**：DSH 0.3.0-rc.2 已原生支持 `groupBy:"workspace-tree"`（按路径嵌套的工作区树、折叠、同级拖拽排序）与 `orderBy:"updated"`（组内会话按更新时间倒序），插件不再重复实现这两块
- **删除范围**：client.js 删除手动虚拟父子层级全套（hierarchyMap/缩进/CSS order/折叠同步/拖放/观察器/帧调度器）、G2 会话排序（sessionTargetOrder/applySessionOrder）与 sortSessions 配置、右键菜单"移出父工作区"项；index.js 删除 hierarchy 存储字段、深度/成环校验与 /api/workspace-change/hierarchy 路由；删除 test/hierarchy.check.mjs、test/hierarchy.dom.mjs 与 sort.check.mjs 的 G2 用例；README(.en)/RELEASE/package.json 同步
- **保留（未改行为）**：G1 工作区按活跃度倒序（含 pathHierarchy 磁盘路径活跃度上卷、blank 占位过滤、onSnapshot 活动解锁、输入宽限）、最近对话模块、每工作区会话默认设置（preset/权限/模型+力度、保存后已开会话切模型）、设置中心与右键设置入口
- **存储兼容**：旧 settings.json 里的 `hierarchy` 字段不再读取；下次 persist 时随整体覆盖消失（手动虚拟层级已由原生路径树取代）
- **rc.2 说明**：组内会话排序改由 DSH 原生视图选项 `排序=按更新时间` 提供；插件不再强制覆盖 manual 模式的本地缓存顺序
- **测试**：package/sort/host 全套通过；版本 1.1.35 → 1.1.36


## 修复 1.1.36 精简误删最近对话实现（2026-12-15，v1.1.37）

- **现象**：重启后侧栏“最近对话”模块不显示
- **根因**：删虚拟层级区间从 HIERARCHY_INDENT_PX 到 inject 常量，把原夹在层级函数之间的最近对话模块实现（recentContainer/recentCollapsed/recentRenderCtx/recentStyleInjected/escapeHtml/mainSessionIdOf/MARQUEE_PX_PER_MS/bindRecentMarquees/renderRecentModule/injectRecentModule，约 170 行）一并删掉；apply() 里仍调用 injectRecentModule/renderRecentModule，被 try/catch 静默吞掉
- **修复**：从精简前备份（_backup/dsh-workspace-change_精简前_20261215-092605/client.js）逐字恢复最近对话整块到 relativeTime 之后、inject 常量之前；对比函数清单确认当前版本仅缺少刻意删除的虚拟层级/G2 符号；sort.check.mjs 新增 3 项静态回归断言防止再误删
- **版本**：1.1.36 → 1.1.37


## 新增"移动到工作区"（2026-12-19，v1.1.38）

- **需求**：工作区里右键当前会话 → "移动到工作区…" → 打开工作区目录列表，对话框里把此会话当前所在工作区的目录名加黑加粗边框 + √ 标志，点击其它工作区即移动
- **关键约束**：DSH 会话的工作区归属由 `SessionHeader.cwd` 固定，`attachSession` 校验 cwd 必须等于工作区路径——会话无法直接改目录归属。参照市场插件 dsh-move-to-workspace（MIT，npm 源码已下载研读）按 **relocate** 实现：复制完整事件日志到绑定目标目录的新会话 → 挂载 → 归档原会话 → 继承置顶 → 广播 `api-session/added`（持久化直建不触发 controller 的 session/created，不广播侧栏不显示）
- **宿主半（index.js）**：注入 `workspaceRegistry`/`sessionPersistence`/`sessionQuery`（cordis 依赖声明，核心服务恒在）；新增 `POST /api/workspace-change/move-session`；`rewriteSessionReferences` 重定向 delivery-accepted 标记（否则新日志加载即损坏）；catalog 补 `sessionIds` 字段；拒绝条件：归档/子代理/空白会话、目标目录缺失、同工作区、运行中有工作（waterfall `workspace/session-activity`）、复制期间源会话变动（复核 seq 后放弃）
- **客户端半（client.js）**：`moveState` 挂起状态 + `MoveSessionDialog`（overlay 第二条目 `workspace-change-move-dialog`）；`currentWorkspaceRow` 纯函数定位当前工作区（√ 高亮）；会话行右键菜单贡献（target='session'，order 100，复用齿轮图标）
- **测试**：sort.check.mjs 新增 5 项（√ 定位/未分组/空表/容错），全部 47 项通过；node --check 双文件通过
- **注意**：移动后新会话 id 不同（历史完整保留）；未自动打开新会话（需手动点击，避免抢占当前视图）
- **版本**：1.1.37 → 1.1.38


## 移植 dsh-archive-manager 全部功能（2026-12-19，v1.1.39）

- **背景**：用户确认"移动到工作区"的原生来源是 dsh-archive-manager（会话右键"移动到工作区"子菜单 + 归档管理面板），要求把它的功能全部移植进本插件后卸载它；功能类似的插件只保留一个
- **宿主半（index.js）**：存储扩展 favorites（收藏会话表）/ hiddenWorkspaces（归档隐藏工作区表）；新增路由 organize（批量归档/恢复/删除，移植 runSessionBatch 单项失败跳过继续语义）、search-sessions（标题+正文检索，extractConversation 抽 user/assistant 文本）、preview-session（previewConversation 命中前后 8 条）、favorites、hidden-workspaces、orphans（母会话已删的 subagent 检测）、cache-rebuild（sessionProjectionCache.coldSnapshot 重建列表缓存）；deleteSession 移植 deleteSessionCore 语义（flush 活动会话→摘除列表登记→删投影行→级联删子代理→清工件目录→广播 api-session/removed）；catalog 补 archivedSessionIds/hiddenWorkspaceIds/favoriteSessionIds + 每工作区 hidden 标记
- **客户端半（client.js）**：ArchiveSection 设置页组件（双页签已归档/未归档、搜索、只看收藏、收藏星切换、恢复/归档/删除按钮、闲置天数预览+批量归档、孤儿检测+一键清理、缓存重建）；会话右键菜单第二贡献（收藏/归档会话/复制会话ID/删除，order 101）；工作区右键菜单第二贡献（归档工作区隐藏/恢复显示、复制目录路径）；侧栏收藏星标注入（☆/★ 点击切换，MutationObserver 自愈）
- **注意**：archive-manager 的"移动到工作区"走 workspaceRegistry.moveSessionToWorkspace 物理搬移（保原会话 id）；本插件 v1.1.38 的 relocate 是复制式（新会话 id）——两套并存，菜单 id 不同（workspace-change.move vs archive-manager），卸载 archive-manager 后移动走本插件的 relocate
- **测试**：host.check 新增 12 项（对话抽取 5 + 闲置判定 7 + 引用重定向 3）、sort.check 新增 5 项静态回归+5 项定位；全部通过
- **版本**：1.1.38 → 1.1.39
- **流程教训**：1.1.38 未经用户测试就发布平台被要求回滚——本次只同步本机副本等用户实测，通过后才发 npm/GitHub

## 修复对话框徽章观察器自激致界面无法点击（2026-12-19，v1.1.42）

- **现象**：用户改完 1.1.41（对话框徽章会话 id 改从 DOM 拿）后重启 DSH，界面完全无法点击
- **根因**：composerObserver 观察 documentElement 全域（childList+subtree+attributes），回调里徽章还在时无条件调用 renderComposerBadge；render 无条件写 `composerBadgePath.textContent = dir`——textContent 赋值替换文本节点 → 产生 childList 记录 → 观察器再触发 → 再写，微任务级无限重绘占满主线程（v1.1.17 事故同款：观察器回调同步写 DOM）
- **修复**：render 写 DOM 前先比对（hidden/路径文本/title 与目标一致则零写入返回）；hidden 分支仅状态变化时写；循环第二轮自然收敛
- **教训（已两次踩坑）**：全局 MutationObserver 的回调路径上，任何渲染函数都必须"比对后再写"；无条件的 textContent/title/className 写入都会自我触发。sort.check.mjs 已加 2 项静态回归（守卫存在 + 守卫在写入之前）
- **版本**：1.1.41 → 1.1.42（双副本同步）

## 修复对话框徽章观察器自激致界面无法点击（2026-12-19，v1.1.42）

- **现象**：用户改完 1.1.41（对话框徽章会话 id 改从 DOM 拿）后重启 DSH，界面完全无法点击
- **根因**：composerObserver 观察 documentElement 全域（childList+subtree+attributes），回调里徽章还在时无条件调用 renderComposerBadge；render 无条件写 `composerBadgePath.textContent = dir`——textContent 赋值替换文本节点 → 产生 childList 记录 → 观察器再触发 → 再写，微任务级无限重绘占满主线程（v1.1.17 事故同款：观察器回调同步写 DOM）
- **修复**：render 写 DOM 前先比对（hidden/路径文本/title 与目标一致则零写入返回）；hidden 分支仅状态变化时写；循环第二轮自然收敛
- **教训（已两次踩坑）**：全局 MutationObserver 的回调路径上，任何渲染函数都必须"比对后再写"；无条件的 textContent/title/className 写入都会自我触发。sort.check.mjs 已加 2 项静态回归（守卫存在 + 守卫在写入之前）
- **版本**：1.1.41 → 1.1.42（双副本同步）

## 徽章路径点击打开本地目录（2026-12-19，v1.1.43）

- **需求**：对话框徽章显示的工作区路径点击后直接打开本地对应目录
- **实现**：宿主半新增 `POST /api/workspace-change/open-path`——canonical 键（normalizePathKey）匹配 workspaceRegistry 已注册工作区目录（**安全边界：只放行注册目录，防任意路径被打开**）、stat 确认存在后按平台 `explorer.exe`/`open`/`xdg-open` spawn 脱离启动（explorer 成功也常返回非零退出码，故不检查退出码）
- **客户端**：路径 span `cursor:pointer` + 徽章 hover 下划线（style 变化被观察器 attributeFilter 过滤，不会触发自激）；点击 fetch 路由传 `composerBadgeDir`（render 时记录的当前目录，空目录不响应）
- **测试**：sort.check.mjs 新增 4 项静态回归；版本 1.1.42 → 1.1.43（双副本同步）


## 侧栏导航折叠（2026-12-25，v1.1.59）

- **需求**：各插件把导航入口都注册进侧栏顶部「全面上板」区（任务工作台/插件/自动化任务/定时任务/运行中任务/待处理/上下文洞察/代码评审/技能中心/Purge/更多），工作区列表被挤下去；要求可折叠、把纵向空间让给工作区
- **取证**：导航行由宿主 `dsh-client-ui-sidebar` 的 `SidebarRoot` 原生渲染（`nav[aria-label]` 面板列表），插件不能搬动其 DOM 节点（与 React 兄弟节点失配，v1.1.18 教训）——只能注入开关 + 属性驱动 CSS
- **实现**（client.js）：导航列表最前注入「收起导航」开关；折叠时给 nav 挂 `data-dsh-wsc-nav-collapsed`，CSS 规则 `nav[data-dsh-wsc-nav-collapsed] > *:not([data-dsh-wsc-nav-toggle]){display:none!important}` 整块隐藏导航、保留开关；状态存 localStorage（`dsh-workspace-change:navCollapse:v1`）重启保持；开关被宿主重渲染清掉时由统一观察器自愈（500ms×6 兜底）；侧栏收起再展开（`data-sidebar-scrollport` 属性）也触发自愈；文案比对后写（防观察器自激）；插件卸载清理按钮与样式
- **测试**：sort.check.mjs 新增 12 项静态回归（含窄栏不注入、属性观察、文案守卫），全套 89 项通过
- **发布**：用户实测通过后发布——npm 1.1.59 生效、GitHub main=d2a8064、dsh-plugin topic 已打；**awesome 上游已收录**（核验 sha 133f8c1），无需再开 PR；fork 里的 yml 是同步副本，PUT 更新无害
- **发布脚本修复（同日）**：publish.py 四个 Windows 坑——① subprocess 不认 npm.ps1，加 `resolve_cmd` 用 shutil.which 解析绝对路径；② node 目录无扩展名 npm（sh 脚本）触发 WinError 193，命中无扩展名时改优先 .cmd/.exe；③ `git diff --cached --quiet` 在 capture=True 下拿到的是 stdout 文本而非退出码（`"" == 0` 恒 False，无改动也硬跑 commit），改 capture=False；④ 市场投稿 PUT 已存在文件不带 sha 必 422，先 GET 取 sha 再 PUT。技能双位置已同步
- **文档**：README(.en) 功能小节/架构表/配置键、RELEASE.md 市场状态、HANDOFF 本节；纯文档改动按发布规则不单独 commit，随下次代码改动一并提交


## 虚拟文件夹重建（2026-12-26，v1.1.61）

> v1.1.29 曾整体移除虚拟文件夹（连续多轮修复无效、用户决定删除）；本次按**纯收纳**语义重建，砍掉旧版反复出问题的活跃度混排。

- **需求**：工作区几十条会话大多是早期会话不需要看到 → 右键工作区新建虚拟文件夹 → 把不想看到的会话拖进去 → 折叠后收纳，工作区目录变短
- **关键取舍**：纯虚拟不落盘不注册工作区；会话 cwd/磁盘路径全程不变（`attachSession` 校验不可变，全库无改 cwd API）；**不做文件夹活跃度排序**（旧版 v1.1.24-28 的 folderRank/混排/上卷全部砍掉——那是"占着位置、其他目录升不上去"的根源）；文件夹顺序按创建顺序，无拖动排序
- **宿主半（index.js）**：`emptyStore` 加 `folders`/`sessionFolders`；`normalizeStore` 清洗坏记录（悬空归属保留由渲染端过滤）；纯函数 `normalizeFolderName`（1-60 字）/`validateFolderCreate` 导出供测试；`POST /api/workspace-change/folders` 五分支 list/create/rename/delete/assign（assign 的 folderId 空串 = 移出）
- **客户端半（client.js）**：状态 `folderData`/`folderCollapsed`（localStorage `dsh-workspace-change:folderCollapse:v1` 持久化）/`folderHeads`（folderId→头 DOM 幂等注入）；`renderFolders` 遍历 `[data-row-key^="workspace:"]` 行 → `wsRow.parentElement` 为区块 → `renderOneWorkspaceFolders` 注入头 + 写 order（文件夹头 900、组内会话 1000+，未归组会话 order auto 排最前）；折叠/工作区收起（`aria-expanded='false'`，v1.1.23 教训）→ 组内会话 display:none；文件夹头仿原生行外观（32px、12px 缩进、feather 文件夹图标、▾ 箭头、hover ✕）
- **交互**：点击头折叠、双击名字内联改名（Enter/blur 提交、Esc 取消）、✕ 删除（只解散归属）、拖会话进头归组、拖回工作区头移出；拖放走 document 级事件委托（容器重建不丢监听）+ 自定义 MIME `application/x-wsc-folder-drop`（隔离原生 text/plain 排序）；dragstart 用模块级 `draggedSessionId` 变量（dragover 里 getData 不可靠）
- **渲染纪律（防 v1.1.17/22 事故复发）**：观察器回调只进统一帧调度（`domHandlers` + `scheduleDom`）；所有 style 写入比对后写；文件夹头只 `block.appendChild` 注入，绝不移动原生行；容器临时 `display:flex;flex-direction:column` 由渲染函数每次重写（React 重渲染重置后由观察器补）；Node 离线测试加载 factory 不触发 document 监听（绑定在 apply() 内）
- **自愈**：文件夹头被 React 重渲染清掉/会话行重建 → 全域观察器帧调度重渲染；会话快照订阅触发 order 重写；500ms×6 兜底定时器；卸载清理头 DOM + 样式 + 解订
- **右键菜单**：工作区 target 贡献"新建文件夹"（order 102，icon key `workspace-change-folder`）；图标槽注册同步加 key
- **测试**：新建 `test/folders.check.mjs` 20 项（名字清洗 6 + 新建校验 4 + 存储清洗 6 + 渲染纪律静态回归 4）；package/sort/host/folders 全套通过；node --check 双文件通过
- **未验证项**：DSH 真机 UI 无法自动化验证（HOST_INPUT_DENIED/WCU_POLICY_DENIED 历史限制）——需用户重启后实测：右键建文件夹 → 拖会话 → 折叠/改名/删除 → 重启后折叠状态与分组保留
- **版本**：1.1.60 → 1.1.61（双副本同步：仓库 + `profiles/desktop/node_modules`）

## 虚拟文件夹不显示修复（2026-12-26，v1.1.62）

- **现象**：用户实测右键"新建文件夹"成功（settings.json 落盘 3 个文件夹，createdAt 14:47-14:48），但侧栏看不到文件夹头
- **根因 ①（主因）**：apply() 里 `folderApi('list')` 首拉发生在 `folderRenderCtx` 赋值之前——渲染守卫 `ctx === null` 静默返回，`folderRenderCtx` 永远停留在 null；此后每次 folderApi 写操作后的重渲染全部被同一守卫挡掉，文件夹头从未被 append。创建成功只是数据层，渲染层全灭
- **根因 ②（潜伏）**：区块定位 `wsRow.parentElement` 直接当区块——若工作区行也外套 HoverCard span（v1.1.22 取证的会话行结构），文件夹头 append 进 span 内部不可见
- **修复**：① apply() 先 `folderRenderCtx = ctx` 再首拉；② 区块定位改为从 wsRow.parentElement 向上找「同时包含 session: 行的祖先」；③ renderFolders 加 console.info 诊断（workspace 行数/画头区块数/文件夹数），定位不了再查
- **教训**：插件里任何"异步拉取 → 依赖闭包变量渲染"的链路，闭包变量必须在拉取**之前**赋值（旧版 v1.1.19 用 renderFolders(folderRenderCtx) 参数传递躲开了这个坑，重建时改成闭包变量就踩回去了）
- **验证**：folders/package/sort/host 全套通过；双副本同步（10 文件哈希一致）
- **版本**：1.1.61 → 1.1.62（双副本同步：仓库 + `profiles/desktop/node_modules`）

## 虚拟文件夹渲染排障取证（2026-12-26，v1.1.63）

- **进展**：1.1.62 修复后用户实测仍不显示。**app.asar 源码取证**（临时解包脚本已清理）：`tree.ts` 确认 `group.key = workspace.workspaceId`（行选择器匹配无问题）；`Rows.tsx` 确认 workspace/session 行均外套 HoverCard（`GroupProjectRow` 有 createdAt 时包裹）；`WorkspaceBrowser.tsx` SessionTree 分支确认区块 = `div.groupSection`（内含工作区头 + `div[role=group]` 子工作区 + 会话行）；用户当前 `groupBy:"workspace-tree"`（rc.2 原生路径树模式）
- **决定性诊断**：客户端 `reportDomDiag`（10 秒节流）POST 容器/行/区块取证到 `POST /api/workspace-change/dom-diag`，宿主 `dispatch` 落盘 `%TEMP%\dsh-workspace-change-dom-diag.log`（append-only）；上报点：apply 进入、容器缺失（列页面上所有 data-slot）、无 workspace 行（附侧栏 HTML 片段）、有文件夹但画头区块为 0（附首行 HTML）
- **兜底**：容器选择器失效时 `wsContainer = document` 全页面找工作区行（slot 属性命名变化仍能渲染）
- **待办**：用户重启后读 `%TEMP%\dsh-workspace-change-dom-diag.log` 定位真实失败点（行选择器失效 / 区块定位失败 / 渲染未执行 / 其他）
- **版本**：1.1.62 → 1.1.63（双副本同步：仓库 + `profiles/desktop/node_modules`）

## 首次拉取静默失败修复（2026-12-26，v1.1.64）

- **诊断实证**：用户重启后 `%TEMP%\dsh-workspace-change-dom-diag.log` 只有一条 `apply-entered`——apply() 执行到了，但后续渲染诊断（container-missing / no-workspace-rows / folders-but-no-paint）一条都没有。唯一自洽解释：`folderApi('list')` 首次拉取 fetch 失败被 catch 静默吞掉，`folderData` 永远为空；且兜底重试定时器只调 renderFolders 不补拉——数据空就永远空，3 秒后停表
- **修复**：① folderApi 成功/失败都 `reportDomDiag`（`folder-api-ok` 带 folders 计数 / `folder-api-fail` 带错误信息）；② 重试定时器数据为空时补拉 `folderApi('list')`（500ms×6）；③ renderFolders 每次调用上报全量快照（工作区行数/画头区块数/文件夹数/容器是否兜底 document）
- **待办**：用户重启后读日志——若见 `folder-api-fail` 看错误（fetch 404/网络/解析）；若见 `folder-api-ok` + `render-folders` 快照则数据通、问题在渲染层；若仍只有 apply-entered 则 apply 后续代码没执行（异常被外层 catch 吞）
- **版本**：1.1.63 → 1.1.64（双副本同步：仓库 + `profiles/desktop/node_modules`）

## 渲染全通实证与 append 后回读取证（2026-12-26，v1.1.66）

- **诊断日志实证（决定性）**：`render-folders` 快照显示「工作区行 48，画头区块 48，文件夹 9→14」且 `folder-api-ok` 记录创建成功——数据层、API 层、区块定位层全部正常，文件夹头就是不出现在用户视野。嫌疑收敛到三点：① 文件夹 workspaceId 与行 data-row-key 对不上（byWsFoldersOf 过滤后无头可画，日志的"画头区块"只证明区块定位成功不证明头被创建）；② append 后被宿主 React 重渲染清除；③ append 了但 hidden/CSS/位置异常
- **新增取证**：`folder-unmatched`（文件夹归属对不上任何行时上报样本 id/workspaceId/name）；首个有文件夹的工作区 append 后回读——`head-present`（hidden、computed display、getBoundingClientRect 坐标、容器 display/flexDirection、子节点数）或 `head-missing-after-append`（append 调用后 DOM 里查不到头）；只报一次、跳过节流
- **教训**：`painted` 计数只证明区块定位循环跑完，不证明文件夹头创建——诊断要贴着"用户可见性"取证（append 后回读 DOM），不能只报流程计数
- **待办**：用户重启后读日志——`folder-unmatched` → workspaceId 口径不一致（右键 target vs 行 key）；`head-missing-after-append` → append 无效或被清；`head-present` + hidden=true → aria-expanded 误判；`head-present` + rect 异常 → 容器/滚动问题
- **版本**：1.1.64 → 1.1.66（双副本同步：仓库 + `profiles/desktop/node_modules`）

## 工作区设置支持修改文件夹路径（2026-12-26，v1.1.72）

- **起因**：用户把 `D:\Programs\agent-skill\ViNote` 改名成 `ReelEcho`，工作区注册表仍存旧路径（title 已是 ReelEcho），侧栏显示旧路径、会话找不到目录；要求工作区设置里能改本工作区文件夹路径
- **取证**：宿主 `dsh-workspace/src/entity.ts` 明确 `path`/`SessionHeader.cwd` 不可变且 `attachSession` 校验一致；`dsh-api-workspace-controller/src/commands.ts` 只有 `rename`（改 title）没有改 path 命令；`workspace.json` 是 `storage-json` 单文件域（global + tables.workspaces），会话日志是 `session.v4.jsonl.zstd` 拼接 zstd 帧（首帧首行 `{"type":"session",...,"cwd":...}`，有 checksum，目录键 `projectKey` 与宿主 `dsh-session-persistence-sqlite/src/paths.ts` 同规则）。因此改名后的修复必须同时改 workspace.json 的 path + 会话日志首帧 cwd + 会话存储目录，并重启 DSH 让宿主重新索引 header
- **实现**：
  - `client.js`：`WorkspaceEditForm` 新增「文件夹路径」输入框；保存时先 `api('save')` 写预设/权限/模型，再 `api('change-workspace-path', {workspaceId, path})`；成功后显示「路径已更新，请重启 DSH 让侧栏与新路径生效（已迁移 N 个会话）」；右键对话框 `onSave` 改为 async 透传错误，避免路径迁移报错被吞
  - `index.js`：新增 `validateWorkspacePath`（绝对、存在、目录、无非法字符、未被其它工作区占用）、`scanZstdFrames`（与宿主一致的 zstd 帧边界扫描）、`projectKey`、`rewriteSessionHeaderCwd`（按原帧边界重压首帧，保留余下帧与校验和）、`relocateWorkspacePath` 与 `POST /api/workspace-change/change-workspace-path`；写 `*.wsc-backup-*` 备份与 `relocate-<wsId>-<stamp>.json` 标记，迁移插件 settings.json 的路径键
- **测试**：host.check 新增 6 项（路径冲突/不存在/相对路径/合法通过/projectKey/zstd 首帧），sort.check 新增 4 项静态回归；隔离副本端到端模拟 workspace.json + zstd 日志头 + 会话目录全通过（changed=1, sessions=1, 新 header cwd 正确，旧目录清除）
- **发布**：按铁律只同步本机 desktop profile 待用户实测，暂不发布 npm/GitHub（实测通过后再发）
- **版本**：1.1.71 → 1.1.72

## 路径冲突合并并删除原工作区（2026-12-26，v1.1.73）

- **起因**：用户补充「碰到有重名的现象，被改名的工作区的所有会话合并到目标工作区里，并删除这个被改名的工作区」，例：`MakenoteMD` 改路径为 `SnapMD` 时，MakenoteMD 会话并入 SnapMD，MakenoteMD 工作区删除
- **实现**：
  - `index.js`：`validateWorkspacePath` 增 `allowConflict` 参数；新增 `findWorkspaceByPath`；`relocateWorkspacePath` 检测 `merge === true` 且目标路径已存在工作区时，会话日志首帧 cwd 改写为目标工作区 path、会话目录搬到目标 `projectKey` 目录，目标工作区 `sessionIds` 去重追加源会话，`tables.workspaces` 删除源记录、`global.workspaceIds` 删除源 id、`defaultWorkspaceId` 若指向源则改指目标，写备份与标记
  - `client.js`：保存时若返回「already registered as workspace」则显示确认条（列出冲突提示与「确认合并并删除原工作区 / 取消」），确认后带 `merge: true` 重调；提示重启 DSH 生效
- **测试**：host.check +3、sort.check +3；隔离副本端到端合并模拟通过（源会话日志 cwd 更新、目标会话列表含双方会话、源表项与排序项删除、旧会话目录清除）
- **发布**：仅同步本机 desktop profile 待用户实测；版本 1.1.72 → 1.1.73
