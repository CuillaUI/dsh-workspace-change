---
display_name: DSH 工作区统一设置插件
display_name_en: DSH Workspace Change
description_zh: DSH 工作区插件：按活跃度自动排序工作区（子目录活跃度上卷），虚拟文件夹收纳早期会话，支持每工作区默认设置与右键设置入口。
description_en: Sorts DSH workspaces by activity with child activity rolled up, virtual folders to tuck away older sessions, plus per-workspace defaults and a right-click settings shortcut.
author: CuillaUI
homepage: cuillaui.github.io
---

# CHANGELOG

2026-12-26 17:00(北京时间) 路径冲突支持合并并删除原工作区（1.1.72 → 1.1.73）：编辑工作区填新路径如果已属于另一个工作区（如 MakenoteMD → SnapMD），先给出「目标路径已有工作区」确认条；确认后原工作区全部会话日志首帧 cwd 改写为目标路径、会话目录并入目标工作区目录键，目标工作区 `sessionIds` 追加这些会话，原工作区从 `tables.workspaces` 与 `global.workspaceIds` 删除（defaultWorkspaceId 同步改指目标），重启 DSH 生效。`host.check` 新增 3 项、`sort.check` 新增 3 项静态回归；隔离副本端到端合并模拟（5 文件 + 会话日志 + 目录键 + 删除源记录）全通过；仅同步本机 desktop profile 待用户实测，暂不发布平台。

2026-12-26 16:45(北京时间) 工作区设置支持修改文件夹路径（1.1.71 → 1.1.72）：编辑工作区表单新增「文件夹路径」输入框，改名/迁移后填新目录保存即可，先保存 preset/权限/模型设置再调 `POST /api/workspace-change/change-workspace-path` 迁移——校验新路径绝对、存在、为目录且未被其它工作区占用，改写宿主 `workspace.json` 的 `path` 与该工作区所有会话日志首帧 `header.cwd`、搬运会话存储目录（`projectKey` 与压缩 zstd 帧规则对齐宿主），同时迁移插件设置存储键并写 `*.wsc-backup-*` 备份与完成标记；成功后提示重启 DSH 让侧栏生效。`host.check` 新增 6 项路径/帧校验用例、`sort.check` 新增 4 项静态回归，隔离副本端到端模拟（workspace.json + zstd 日志头 + 会话目录）全通过；仅同步本机 desktop profile 副本待用户实测，暂不发布平台。

2026-12-26 16:20(北京时间) 虚拟文件夹沉底与创建时间排序（1.1.70 → 1.1.71）：文件夹头从紧跟工作区行改为追加到父工作区区块末尾（本区会话之后），同父工作区多个文件夹按 `createdAt` 升序排列，新建的排在最下面。归属会话折叠/展开逻辑不变。`test/folders.check.mjs` 24 项 + jsdom 端到端（沉底、按创建时间追加）通过；已同步本机 desktop profile 副本。

2026-12-26 16:20(北京时间) 虚拟文件夹右键改名与默认展开（1.1.69 → 1.1.70）：新建文件夹不再默认折叠（折叠态键升 v2 清空旧默认折叠状态），放进去的会话展开可见、点击文件夹头折叠收起；文件夹头新增右键菜单「重命名 / 删除文件夹」（宿主右键菜单不认虚拟 DOM 头），保留双击改名；改名提交后即时恢复名字显示，空名/未改取消，Esc 取消。修正渲染重绘吞掉改名输入框的问题。`test/folders.check.mjs` 23 项 + jsdom 端到端（默认展开/右键改名/折叠收起与展开恢复）通过；已同步本机 desktop profile 副本。

2026-12-26 16:12(北京时间) 重建虚拟文件夹可见性（1.1.68 → 1.1.69）：根因是此前把文件夹头 append 到 `groupSection` 末尾并强加 `display:flex` + `order:900`，而宿主 `WorkspaceBrowser` 的 `groupSection` 是普通块容器，头被排到该工作区所有会话之后、沉出侧栏滚动视口（取证 `head-present rectTop:1140`，UIA/OCR 均无头）。重写渲染：头紧跟工作区行插入（HoverCard 包裹层之后），不改原生容器布局、不写 flex/order；归属会话按折叠态隐藏包裹层；右键新建默认折叠，拖入会话即刻收纳；工作区收起时文件夹头跟随隐藏。移除诊断轮 TEST 徽章、`dom-diag` 路由与取证上报。修正 `FOLDER_CSS` 缺失的闭合花括号；`test/folders.check.mjs` 22 项 + jsdom 真实 DOM 烟雾检查通过；已同步本机 desktop profile 副本。

2026-12-26 15:50(北京时间) 代码精简（1.1.67 → 1.1.68）：纯内部重构、行为不变、四个离线检查零改动全绿。宿主半：散落三处的动态 import（rm/spawn/appendFile+tmpdir+join）收敛为顶部静态导入；normalizeStore 复用 normalizeModel 取消内联模型校验重复（单源规则，函数调用开销在现代引擎可忽略，回退 1.1.58 的过度优化）；readWebJson/readNodeJson 提取公共 parseBodyText；save 分支去掉 `{ ...normalized, model: normalized.model }` 冗余展开；agent/created 与启动循环改 void+catch 一行流。客户端半：删 dirKey 别名（= normPath，调用点直用）；提取 readStored 统一 readConfig/readNavCollapsed/readFolderCollapsed 三处 localStorage 读取；提取 postJson 统一 folderApi/reportDomDiag/打开目录三处手写 fetch JSON；提取 armInput（解锁窗口）、clearMoveTimers（移动对话框三处定时器清理）、RECENT_HEADER_STYLE/RECENT_ROW_BASE（渲染样式常量）；escapeHtml 改单正则替换。诊断轮（TEST 徽章/dom-diag 取证）按用户排障进度原样保留

2026-12-26 16:45(北京时间) 渲染链路二元判定（1.1.66 → 1.1.67）：日志已排除三种可能——folder-unmatched 未出现（workspaceId 口径一致）、head-missing-after-append 未出现（append 后头存活）、head-present 显示 hidden:false/display:flex/真实矩形（日志实例里头可见）。用户仍不可见 → 嫌疑收敛到「用户看的窗口 ≠ 写日志的窗口」（apply-entered 出现两次=两个实例，可能其中一个跑浏览器缓存的旧代码或折叠态不同）。本轮做二元判定：文件夹头加黄底「TEST」徽章（用户看到=其窗口渲染链路通，问题是感知/折叠态；看不到=其窗口跑的不是这份代码）；每条诊断带 boot 实例指纹 + tag 标记，head-present 补 wsCollapsed 字段

2026-12-26 16:20(北京时间) 虚拟文件夹渲染实证与 append 后回读取证（1.1.64 → 1.1.66）：诊断日志证实渲染全通（48 工作区行/48 区块/文件夹 9→14 数据在、folder-api-ok 记录创建成功）但用户不可见——数据层与渲染执行层均无问题，嫌疑收敛到：① 文件夹 workspaceId 与行 key 对不上（渲染盲区）② append 后被宿主重渲染清除 ③ append 了但被 CSS 隐藏/位置异常。新增取证：folder-unmatched（文件夹归属对不上任何行时上报样本）、append 后回读 head-present/head-missing（hidden/computed display/getBoundingClientRect/容器 display 与 flexDirection，首个有文件夹的工作区，只报一次、跳过节流）

2026-12-26 16:35(北京时间) 文件夹可见性取证（1.1.65 → 1.1.66）：用户反馈重启后仍看不到新建的文件夹——清空 store 里 14 个「新建文件夹」（直接改文件，宿主内存随重启消亡），并补决定性诊断：renderOneWorkspaceFolders 渲染后逐个检查文件夹头真实可见性（offsetParent===null 或矩形宽高为 0 视为不可见），不可见时上报头 HTML 片段 + 区块标签/类名（head-invisible，10 秒节流）。上一轮 painted=48 只证明 appendChild 执行，不证明在可视区——若 append 进了 React 会重建/隐藏的包装层，头就在但看不见，本轮日志直接给出答案

2026-12-26 16:20(北京时间) 修复新建文件夹界面闪动（1.1.64 → 1.1.65）：用户实测右键"新建文件夹"界面闪动、误以为没落盘——取证证实数据层正常（settings.json 已存 11 个文件夹、渲染诊断 48 区块全部画头），根因在渲染时序：文件夹头注入后被原生重渲染清出 DOM，原自愈路径走 rAF 帧调度，下一帧才补画，这个"缺失一帧"窗口就是肉眼可见的闪动。修复：全域观察器入口 onDomChange 增加同步补画——检测到登记表里的头 parentElement===null（被原生重建拆掉）时立即同步 renderFolders（观察器回调先于浏览器绘制执行，窗口压到零），rAF 帧调度保留为兜底；无关节点变动时零开销跳过

2026-12-26 16:00(北京时间) 虚拟文件夹首次拉取静默失败修复（1.1.63 → 1.1.64）：诊断日志证实 apply-entered 后无任何渲染诊断——folderApi('list') 首次拉取被 catch 静默吞掉（folderData 永远空，重试定时器只重渲染不补拉，数据空就永远空）。修复：folderApi 成功/失败都上报取证（folder-api-ok/fail 带 action 与错误信息）；重试定时器数据为空时补拉 list（500ms×6）；renderFolders 每次调用上报全量快照（工作区行数/画头区块数/文件夹数/容器兜底）

2026-12-26 15:40(北京时间) 虚拟文件夹渲染排障取证（1.1.62 → 1.1.63）：1.1.62 修复后用户实测仍不显示——从 app.asar 解包 DSH 0.3.0 源码取证确认：group.key = workspaceId（行选择器匹配无问题）、workspace/session 行均外套 HoverCard、区块为 groupSection div（会话行同区块）；用户当前为 workspace-tree 分组模式（localStorage groupBy="workspace-tree"），走 SessionTree 渲染分支。新增决定性诊断：客户端 reportDomDiag 把容器/行/区块取证 POST 到 /api/workspace-change/dom-diag，宿主落盘 %TEMP%\dsh-workspace-change-dom-diag.log；容器选择器失效时全页面兜底找工作区行

2026-12-26 15:10(北京时间) 重建虚拟文件夹（1.1.60 → 1.1.61）：右键工作区"新建文件夹"（纯虚拟不落盘），拖早期会话进文件夹收纳，文件夹头点击折叠（localStorage 持久化）、双击改名、悬停 ✕ 删除（会话回到未归组）、拖回工作区头移出；会话 cwd 与磁盘路径全程不变（DSH 无改 cwd 的 API）；渲染纪律沿用 v1.1.17/22 事故教训（观察器只进帧调度、渲染比对后写、只 append 注入头不动原生节点、自定义 MIME 隔离原生拖拽排序）；刻意不做文件夹活跃度排序（旧版 v1.1.19-28 反复出问题被移除的根源，本次只做纯收纳）；新增 /api/workspace-change/folders 路由（list/create/rename/delete/assign）、folders/sessionFolders 存储字段、test/folders.check.mjs 20 项；package/sort/host/folders 全套离线检查通过
2026-12-26 15:20(北京时间) 修复虚拟文件夹不显示（1.1.61 → 1.1.62）：用户实测右键新建成功（数据落盘 3 个文件夹）但侧栏无文件夹头——根因 ①：apply() 首拉 folderApi('list') 时 folderRenderCtx 尚未赋值（null 守卫挡掉全部重渲染，后续创建/归组重渲染全部静默失败）；②：区块定位用 wsRow.parentElement 直接当区块，若工作区行外套 HoverCard span（v1.1.22 取证结构）则文件夹头 append 进 span 不可见。修复：apply 先绑定 folderRenderCtx 再首拉；区块定位改为向上找到同时含会话行的祖先；渲染加 console.info 诊断（workspace 行数/画头区块数/文件夹数）

2026-12-25 20:45(北京时间) 文档补全发布（1.1.59 功能不变，仅说明文件随包更新）：README(.en) 架构表补侧栏导航折叠、配置节补 `dsh-workspace-change:navCollapse:v1` 键；RELEASE.md 市场状态更新为 awesome 已收录（上游 sha 133f8c1 核验）；HANDOFF 追加 1.1.59 节与发布脚本四坑记录；用户明确要求 GitHub 与 npm 说明同步更新，故按规则 +0.0.1 重发

2026-12-25 20:20(北京时间) 新增侧栏导航折叠：插件装上后各插件的导航入口（任务工作台/插件/自动化任务/定时任务/运行中任务/待处理/上下文洞察/代码评审/技能中心/Purge/更多）全部堆进侧栏顶部"全局面板"区，把工作区列表挤下去。导航行是宿主原生 React 渲染，插件不移动其 DOM 节点（与 React 兄弟节点失配），只注入一个开关按钮 + 属性驱动 CSS：`nav[data-dsh-wsc-nav-collapsed] > *:not([data-dsh-wsc-nav-toggle])` 折叠后整块导航隐藏（!important 压过原生行样式），开关按钮保留；折叠状态存 localStorage（`dsh-workspace-change:navCollapse:v1`），重启保持；开关文案比对后写（防观察器自激，v1.1.17/42 教训）；开关注入失败由统一观察器 + 500ms×6 兜底重试自愈；插件卸载时清按钮与样式。sort.check 新增 11 项静态回归；版本 1.1.58 → 1.1.59

2026-12-25 11:45(北京时间) 全面性能优化：宿主半 `rewriteSessionReferences` 无命中时零拷贝复用原数组、`summaryProjectionsOf` 改 switch 单次类型分派、`organizeSessions` 复用快照传给 `deleteSession` 消除重复清单扫描与竞态、`save` 单次 `buildCatalog` 后增量更新工作区行并作废旧 preset 缓存、`applyToAgent` 使用 preset 30 秒缓存、`normalizeStore` 内联模型校验；客户端半 `pathHierarchy`/`orderedWorkspaceTree` 预计算规范化路径与祖先键、`recentSessions` 单趟收集、三处全域 MutationObserver 合并为单一观察器 + requestAnimationFrame 帧调度、兜底轮询注入成功即停表；host.check / sort.check 新增 6 项性能回归；版本 1.1.57 → 1.1.58

2026-12-25 09:50(北京时间) 修复工作区设置里模型选择器只剩「跟随全局默认」：DSH 0.3.0-rc.5 将模型目录从 `sessionController.modelCatalog()` 迁至 `modelController.catalog()`（远程 `models/catalog`，返回 `{default, groups, failures}`），旧调用取不到任何模型。新增 `pickModelCatalogService(ctx)` 优先新服务、回退旧服务，`modelCatalog()` 统一调用两者；host.check 新增 3 项服务选择用例；版本 1.1.56 → 1.1.57

2026-12-25 09:49(北京时间) 修复合并设置页后点击「会话归档」整页空白且点不回去：1.1.55 的 `WorkspaceSettingsSection` 把 `{ ctx }` 传给 `ArchiveSection`，但 `ctx` 只存在于 `apply(ctx)` 作用域，`settings.section` 组件在模块工厂作用域渲染，触发 `ReferenceError: ctx is not defined` 使 React 树崩溃。新增模块级 `let settingsCtx = null` 并在 `apply(ctx)` 首行赋值，设置页改传 `{ ctx: settingsCtx }`；`ArchiveSection` 读标题用可选链兜底；sort.check 新增 3 项 `settingsCtx` 静态回归；版本 1.1.55 → 1.1.56

2026-12-25 09:44(北京时间) 合并设置页入口：把原独立的「归档会话」设置页并入「工作区设置」，设置面板只保留「工作区设置」一个入口。页面采用一级页签「工作区设置 / 会话归档」（默认工作区设置），二级页签「已归档 (N) / 未归档 (N)」带数量统计；`ArchiveSection` 改为接收 `ctx` 的内嵌子组件，删除独立 `settings.section` 注册与重复关闭按钮；README 与 sort.check 静态回归同步；版本 1.1.54 → 1.1.55

2026-12-25 09:34(北京时间) 修复右键「删除（永久）」会话始终无效的根因：宿主 `index.js` 里 `organizeSessions`/`deleteSession` 用 `ctx.get('sessions')?.list?.getSnapshot?.()` 取会话清单，但宿主侧 `ctx.get('sessions')` 是 `SessionStore`，`list()` 是**方法**、没有 `getSnapshot()`（带快照的是客户端 `ISessions`），导致 `snapshot.byId` 恒为空、所有删除被静默跳过且无报错。新增 `hostSessionSnapshot(ctx)` 从 `sessionQuery.listSessions()`（回退 `sessionPersistence.list()`）构建真实快照；`deleteSession` 改为 `flush` → `liveEntryFor`+`detachEntered` 摘除宿主 live session → 删投影缓存 → 级联子代理 → 按 `sessionPersistence.list()` 的 `location.path` 删磁盘工件 → `ws.detachSession` 摘工作区 → `registry.setState` 摘归档/置顶集 → 清收藏 → 广播 `api-session/removed`。host.check 新增 2 项宿主快照用例；版本 1.1.53 → 1.1.54

2026-12-25 09:06(北京时间) 修复「归档会话」面板全显示 ☆ (未命名) 与右键删除会话无效：① `ArchiveSection.reload` 把每个会话标题硬编码为 `'(未命名)'`，从不读会话快照；改为 `titleOfSession(byId, id)` 从 `ctx.sessions.list.getSnapshot().byId` 取真实 `title`（与 `recentSessions` 同口径），无标题才回退 `(未命名)`。② 宿主 `organizeSessions` 的 `delete` 分支误沿用 `if (!archived.includes(id)) return false` 守卫，导致未归档会话右键删除被静默跳过、会话仍在原位；抽出 `canOrganizeSession(kind, id, archived, snapshot)` 统一准入（删除不限归档态，归档/恢复保持原守卫），并让 `deleteSession` 在删除后调用宿主 `Workspace.detachSession` 从所有工作区 `sessionIds` 摘除该会话，避免删完残留幽灵行；`host.check` 新增 7 项准入用例、`sort.check` 新增 3 项标题用例；版本 1.1.51 → 1.1.53

2026-12-24 09:05(北京时间) 修复移动会话后新会话在侧栏显示“未命名”、需手动点一下才显示名字：0.3.0-rc.5 的会话列表标题来自投影 `title`（`session/title` 事件折叠），而客户端列表只认 `api-session/added` 广播里的 `projections`；宿主 rc.5 已无 `coldSnapshot`，旧 `copy.projections` 恒为 undefined，我们广播的新会话摘要不带 projections → 侧栏取不到 title 显示“未命名”，点开会话加载投影后才恢复。新增 `summaryProjectionsOf(events)`（导出）：从复制后的日志折叠 `{kind:'cached', values:{title?, sessionListMetadata:{blank,lastPromptAt}}}`；`announceMovedSession` 在无 `copy.projections` 时用它兜底并随 `api-session/added` 一起广播，`updatedAt` 也改用折叠出的 `lastPromptAt`；客户端收到后 `applyCached` 直接落 title，侧栏立即显示会话名。host.check 新增 6 项用例（cached/水位/取最后一条标题/元数据/无标题不带键/空日志）；版本 1.1.49 → 1.1.50

2026-12-24 08:26(北京时间) 修复「移动到工作区」选择目标后一直卡在“移动中”、没有下文：实查 08:02 的失败现场——宿主侧其实已完成移动（08:02:58 新会话复制落盘并挂到 Clash Verge 工作区，源会话也已在归档集），但客户端只等 move-session 的 HTTP 响应，响应一旦迟迟不到或丢失，对话框就永远停在 busy 的“移动中”，用户不知道结果。修复：点击工作区行后同时启动 3 组保险——① 每 1.5 秒轮询 `/api/workspace-change/catalog` 作兜底判定：源会话进入 `archivedSessionIds`（=归档成功）或目标工作区出现新的会话 id（=副本已挂载）即判成功并自动关对话框；② 15 秒仍无结果时在对话框内提示“宿主响应较慢，仍在后台处理：成功会自动关闭，也可点关闭稍后刷新查看”，不再只显示“移动中”无说明；③ `settled` 去重守卫保证成功/失败只收尾一次，轮询与超时定时器在收尾、关对话框、组件卸载时全部清理；打开对话框时重置 error/busy；测试新增 4 项静态回归（轮询 ref / 归档成功信号 / 超时提示 / 去重守卫）；版本 1.1.48 → 1.1.49

2026-12-24 06:55(北京时间) 修复「移动到工作区」目录树撑破对话框、看不到下方目录：1.1.47 为容纳 hover 放大把对话框外层设为 overflow:visible，导致 46 行目录撑破高度且失去滚动。改为外层 overflow:hidden + 目录列表自带独立滚动区（overflow-y:auto、max-height:min(58vh,560px)、细滚动条可见、带内边距防放大裁切），支持鼠标滚轮和拖动滚动条浏览全部目录，保留 hover 黑框放大与折叠/展开；测试补 5 项滚动回归；版本 1.1.47 → 1.1.48

2026-12-24 06:50(北京时间) 「移动到工作区」目录行加鼠标悬停效果：注入一次性 CSS（作用域 data-dsh-wsc-move-dialog），指向可选目录时黑框（2px #111）+ 轻微放大（scale 1.03、字号 14px、阴影）+ 120ms 过渡，当前所在工作区不触发 hover；对话框容器 overflow:visible 防放大被裁切；测试补 5 项静态回归；版本 1.1.46 → 1.1.47

2026-12-24 06:45(北京时间) 「移动到工作区」目录树支持收起/展开：有子目录的工作区行前加 ▾/▸ 折叠箭头，点击只切换子树显示（stopPropagation 不触发移动），点行主体仍执行移动；每次打开对话框默认全部展开，折叠状态仅在本次对话框内有效。orderedWorkspaceTree 补 hasChildren 标记，新增 visibleWorkspaceTree 纯函数按折叠集合过滤整棵子树；测试补 6 项折叠用例，真实 46 工作区核验（收起 agent-skill 后 46→34 行）；版本 1.1.45 → 1.1.46

2026-12-24 06:15(北京时间) 修复「移动到工作区」对话框不显示二级/三级目录层级：原实现对 catalog.workspaces 全部拍平为同样式单行，深层子目录混在一级目录里看不出父子关系。新增 orderedWorkspaceTree/ancestorKeys 纯函数——按磁盘路径把工作区挂到最近的已注册父工作区下，子目录紧跟父目录并带缩进（└ 标记 + padding-left），对话框改用树形呈现（保留 √ 当前标记、点击移动、ESC 关闭）；真实 46 个工作区核验：agent-skill 下 12 个子目录、git-update 下 1 个、Windows System 下 2 个均正确缩进；测试补 8 项层级用例；版本 1.1.44 → 1.1.45

2026-12-19 16:55(北京时间) 彻底精简（nano-coding 重构，功能与对外契约不变）：client.js 1452→868 行（101KB→55KB）、index.js 1470→821 行（79KB→46KB）。客户端：`h = React.createElement` 别名压缩样板、`api()` 统一 POST+解包+抛错、`signal()`/`useSignal()` 合并 dialogState/moveState 两套响应式状态、`slot()`/`menu()` 表驱动注册去掉重复样板、遮罩/卡片/行内样式提为共享常量，最近对话/收藏星标/徽章保留原行为。宿主：`warn` 统一告警、`isObject` 形状助手、删除客户端从不调用的 `search-sessions`/`preview-session` 两个死接口及 extractConversation/findLoweredTextRange/findContentMatch/previewConversation 辅助（同步删 host.check 对应用例）、organizeSessions 去掉无意义的 refresh 空 Promise。仓库清理：删根目录乱码 sort.check.mjs 旧副本、patch-turn-usage-ws.ps1（宿主补丁残留，宿主未应用）、PLAN.md（乱码旧规划）、docs/superpowers（已移除的虚拟层级旧设计文档）。离线检查全绿：package 6 项、host 34 项、sort 57 项；版本 1.1.43 → 1.1.44

2026-12-19 16:50(北京时间) 对话框徽章路径可点击打开本地目录：客户端给徽章路径 span 加 cursor:pointer 与悬停下划线（mouseenter/mouseleave，style 属性变化被观察器 attributeFilter 过滤不会自激），点击经 POST /api/workspace-change/open-path 传当前目录；宿主半新增 open-path 路由——canonical 键匹配 workspaceRegistry 已注册工作区（只放行注册目录，防任意路径打开）、stat 确认目录存在后按平台 spawn explorer.exe/open/xdg-open 脱离启动（不看退出码，explorer 成功也常返回非零）；当前目录记入 composerBadgeDir（render 时更新，空目录点击不响应）；测试新增 4 项静态回归（路由/光标/目录变量/悬停提示）；版本 1.1.42 → 1.1.43

2026-12-19 16:45(北京时间) 修复"启动后界面无法点击"：1.1.41 的对话框徽章刷新逻辑让 composerObserver（documentElement 全域 childList+subtree+attributes 观察）在每次 DOM 变更时无条件调用 renderComposerBadge，而 render 无条件写 composerBadgePath.textContent——textContent 赋值即替换文本节点、产生新的 childList 记录 → 观察器再次触发 → 再写，微任务级无限重绘占满主线程，整个界面无法点击（v1.1.17 观察器写 DOM 事故同款）。修复按 v1.1.18 教训：render 任何写入前先比对（hidden 状态、路径文本、title 均一致则零写入直接返回），循环第二轮自然收敛；hidden 分支同样改为仅状态变化时写。sort.check.mjs 新增 2 项静态回归（守卫存在/守卫位于 textContent 写入之前）；版本 1.1.41 → 1.1.42

2026-12-19 16:45(北京时间) 修复"启动后界面无法点击"：1.1.41 的对话框徽章刷新逻辑让 composerObserver（documentElement 全域 childList+subtree+attributes 观察）在每次 DOM 变更时无条件调用 renderComposerBadge，而 render 无条件写 composerBadgePath.textContent——textContent 赋值即替换文本节点、产生新的 childList 记录 → 观察器再次触发 → 再写，微任务级无限重绘占满主线程，整个界面无法点击（v1.1.17 观察器写 DOM 事故同款）。修复按 v1.1.18 教训：render 任何写入前先比对（hidden 状态、路径文本、title 均一致则零写入直接返回），循环第二轮自然收敛；hidden 分支同样改为仅状态变化时写。sort.check.mjs 新增 2 项静态回归（守卫存在/守卫位于 textContent 写入之前）；版本 1.1.41 → 1.1.42

2026-12-19 16:30(北京时间) 修复对话框工作区徽章"新建会话时显示、之后消失"：根因是徽章依赖 mainSessionIdOf（retainedBy.mainView）拿会话 id——会话快照变化（blank 转正/消息流）后失效，renderComposerBadge 拿到空目录即 hidden。修复：① 会话 id 改从 DOM 直接拿（seat.closest('[data-conversation-session]')，宿主 ConversationContent 的会话容器自标记，React 写入 100% 准）；② 目录改走工作区列表定位（workspaces.items.find(ws.sessionIds.includes(sessionId))，宿主第 93-95 行同款逻辑），不再依赖投影/cwd 时序；③ mainSessionIdOf + wsDirOf 降为兜底；④ 观察器加 attributeFilter: ['data-conversation-session']——会话切换只改属性不重建 DOM，原 childList-only 观察不到，属性变化现在也触发刷新（徽章还在只刷内容、脱离才重注入）；测试新增 3 项静态回归（DOM 会话 id/sessionIds 定位/属性观察）；版本 1.1.40 → 1.1.41

2026-12-19 16:20(北京时间) 新增"对话框工作区目录显示"：输入框容器（[data-composer-seat]，宿主 ConversationContent 的 composerSeat）顶部注入工作区目录徽章——当前主会话的工作区目录（📄 + 路径，超宽省略，悬停看全路径）；数据复用 wsDirOf（投影 workingDirectory 优先、回退会话登记 cwd，从 WsTurnBadge 内联逻辑抽为模块级纯函数）与 mainSessionIdOf；空白会话无目录不占位（hidden）；MutationObserver 自愈（seat 晚出现/被宿主重建/徽章脱离文档自动重注入，内部幂等）+ 3 秒内 500ms 兜底重试；订阅会话快照在目录变化（会话切换/新会话）时刷新；卸载清理（退订/停观察/清定时器/移除 DOM）；独立 try/catch 容错；测试新增 4 项静态回归（锚点/自标记/渲染函数/卸载注册）；版本 1.1.39 → 1.1.40

2026-12-19 11:10(北京时间) 移植 dsh-archive-manager 全部功能（用户将卸载该插件，功能类似只保留一个）：宿主半新增 organize（批量归档/恢复/删除，移植 runSessionBatch 语义）、search-sessions（标题+正文检索）、preview-session（快速预览）、favorites（收藏读写，独立存储表）、hidden-workspaces（工作区归档隐藏）、orphans（孤儿子代理检测）、cache-rebuild（列表缓存重建）；deleteSession 移植 deleteSessionCore 语义（flush→摘除→投影缓存→级联子代理→清工件→广播 removed）；存储扩展 favorites/hiddenWorkspaces 两张表；客户端新增归档会话管理面板（设置页第二入口，双页签+搜索+只看收藏+闲置整理+孤儿清理+缓存重建）、会话右键菜单（收藏/归档/复制ID/删除）、工作区右键菜单扩展（归档工作区/复制路径）、侧栏收藏星标注入；catalog 补 archivedSessionIds/hiddenWorkspaceIds/favoriteSessionIds；"移动到工作区"对话框补 ESC 关闭（用户实测反馈）；"移动到工作区"及收藏/归档/删除菜单项移到原生项之后（order 610/611，位于"在应用中打开"下面）；删除本插件重复的"复制会话 ID"项（原生"复制 Session ID"保留）；"收藏"菜单项单独注册到 order 445（置于原生"复制 Session ID"(450) 之上）；删除本插件重复的"归档会话"项（原生归档项 order 600 保留）；修复"移动到工作区"对话框打不开的回归（ESC useEffect 依赖数组在 pending 声明前求值 → 渲染期 TDZ ReferenceError 致组件崩溃；pending 声明上移，并补静态回归断言防再犯）；移动对话框说明文案改写（更直白：当前工作区加黑加粗标 √ 不可直接点，点击其它即移动，历史保留）；测试新增 15 项（对话抽取/闲置判定/引用重定向/面板静态回归）；版本 1.1.38 → 1.1.39

2026-12-19 10:45(北京时间) 新增"移动到工作区"：会话行右键 → 移动到工作区… → overlay 对话框列出全部工作区目录，会话当前所在工作区加黑加粗边框 + √ 标志，点击其它工作区即移动。DSH 会话目录创建时固定（attachSession 校验 cwd），移动按 dsh-move-to-workspace（MIT）的 relocate 语义实现：复制完整事件日志（重定向 delivery-accepted 标记）到绑定目标目录的新会话、挂载、归档原会话、继承置顶、广播 api-session/added 让侧栏立即可见；同目录会话直接挂载不复制。宿主半新增 /api/workspace-change/move-session 路由（注入 workspaceRegistry/sessionPersistence/sessionQuery），catalog 目录补 sessionIds 供客户端定位当前工作区；客户端新增 currentWorkspaceRow 纯函数（5 项用例）与 MoveSessionDialog；运行中有工作/子代理/空白/归档会话拒绝移动，复制期间源会话变动则放弃并保留原会话；版本 1.1.37 → 1.1.38

2026-12-15 09:38(北京时间) 修复 1.1.36 精简误删最近对话模块实现：删虚拟父子层级区间时把夹在中间的 recentContainer/escapeHtml/mainSessionIdOf/MARQUEE_PX_PER_MS/bindRecentMarquees/renderRecentModule/injectRecentModule（约 170 行）一并删掉，apply() 仍调用 renderRecentModule/injectRecentModule 被 try/catch 吞掉导致重启后不显示；从精简前备份恢复这整块（代码逐字未改），sort.check.mjs 增加 3 项静态回归断言（渲染函数/注入函数/容器状态声明存在），其余虚拟层级/G2 删除保持不动；版本 1.1.36 → 1.1.37
2026-12-15 09:30(北京时间) 精简：DSH 0.3.0-rc.2 已原生提供按路径嵌套的工作区树（展开/折叠/同级排序）和按更新时间排序会话，移除被替代的插件旧逻辑——client.js 删除手动虚拟父子层级（hierarchyMap/缩进/CSS order/折叠同步/拖放/观察器/帧调度器）、删除 G2 组内会话排序（sessionTargetOrder/applySessionOrder）与 sortSessions 配置；index.js 删除 hierarchy 存储字段、深度/成环校验与 /api/workspace-change/hierarchy 路由；删除 test/hierarchy.check.mjs、test/hierarchy.dom.mjs 及 sort.check.mjs 的 G2 用例；README/RELEASE/package.json 同步。保留 G1 工作区活跃度排序（含路径上卷+空白占位过滤）、最近对话、每工作区默认设置与右键设置中心；版本 1.1.35 → 1.1.36
2026-12-15 09:20(北京时间) 修复 DSH 0.3.0-rc.2 后工作区文件夹不按活动上升：新版点开新会话会建 blank 占位会话（updatedAt=createdAt、无真实 prompt），G1 活跃度把它当会话活动、经路径上卷把该工作区及其父目录抬到前面；targetOrder 与 maxSessionActivity 现在跳过 summary.blank===true（与"最近对话"过滤规则一致），只认真实会话活动。sort.check.mjs 新增 3 项占位会话用例（不抬升工作区/不上卷父目录/活动探测忽略占位）；版本 1.1.34 → 1.1.35
2026-12-13 13:40(北京时间) 修复"老会话重新对话后不升顶"：根因是 onSnapshot 的 inputArmed 30 秒闸门——消息生成完成后会话 updatedAt 才刷新，此时打字解锁窗口已过，会话快照通知被 !inputArmed 丢弃，G1/G2 不重排（连带父工作区/文件夹也不动）。新增 maxSessionActivity/isNewActivity：会话最大活动时间较基线前进时即使宽限期已过也重新解锁并调度重排，载入/浏览期（活动未变）仍保稳定；apply 启动时初始化活动基线避免误触发。sort.check.mjs 新增 8 项（活动探测 4 + 解锁判定 4）全套通过；版本 1.1.33 → 1.1.34

2026-12-13 12:40(北京时间) DSH 升级 0.3.0-rc.1 后插件被 preflight 禁用（engines 上限 <0.3.0-0 拦截，semver 实测不满足）——GUI 状态栏显示"当前此插件没有启用"。逐项核对插件依赖的全部宿主契约（insertBefore/insertSessionBefore/getSnapshot/subscribe/contextMenus.open 三参可选/settings.section/contextMenu.icon/shell.overlay/agentPresets/permissionPresets/sessionController/agentDefaultModel/workspaceRegistry/sessionProjections/uiWorkspace/agent-created/model-selection/api-session-activity）在 0.3.0 源码全部存在且签名未变，判定为声明过时而非代码不兼容：engines 上限放宽为 <0.4.0-0，版本 1.1.32 → 1.1.33；README(.en) 安装段版本约束同步；重启 DSH 后生效

2026-12-13 11:49(北京时间) 发布 v1.1.32：发布前检查说明文档——修正 CHANGELOG frontmatter 错位（原本被顶到第 8 行且重复一段，归位到顶部并删重复段）；README(.en)/RELEASE/package.json/VERSION/投稿 yml 逐项核对与代码一致；node --check + 4 项离线测试 + npm pack 全绿；发布前三处目录（agent-skill 源 / profile desktop 安装副本 / G:\SYSTEM\skill 备份）全部同步至 1.1.32、17 个根文件哈希一致；npm publish 成功（registry latest=1.1.32、tarball HTTP 200、integrity sha512-Unjizj7…）；GitHub main 推送至 aae8224；dsh-plugin topic 已打、awesome fork 投稿文件已刷新（上游 PR #21910 早已 MERGED）。用户反馈发布脚本 push 后误报重试失败，实际已推送成功，已用 gh api 核实 HEAD 一致

2026-12-13 11:25(北京时间) 活跃度上卷改为按磁盘路径自动推导父子（不再依赖手动拖放的 hierarchy 映射）：新增 pathHierarchy(items)，按工作区 path 找直接父目录且该父已注册，建立"子 id→父 id"；targetOrder 的两个调用点（tick 纠序 / inOrderResolved 收敛判定）改传 pathHierarchy(items)。解决"子目录(dsh-workspace-change)活跃但父目录(agent-skill)不上升"——此前插件只认手动 hierarchy，磁盘嵌套不认；现按路径自动认。真实数据验证：agent-skill 从原生 index 9 升到 1。sort 测试新增 7 项（路径父子/隔级不连/顶层无父/父随子升顶/兄弟对照）全套通过；版本 1.1.31 → 1.1.32
2026-12-13 10:57(北京时间) 工作区活跃度排序支持虚拟层级上卷：新增 rollupActivity，让父目录活跃度 = max(自身, 所有后代工作区的活跃度)，改变 targetOrder 并传入 hierarchyMap——子目录里聊得热闹时父目录随之升顶（此前父目录只算自己直属会话，永远不动）；tick 与 inOrderResolved 两个调用点同步传层级，保证纠序与收敛判定同规则；__algo 导出 rollupActivity，sort.check.mjs 新增 5 项用例（父随子升顶/多层孙辈上卷/兄弟取最大/成环保护/无层级兼容），全套通过；版本 1.1.30 → 1.1.31
2026-12-13 10:52(北京时间) 对抗审查修复 3 项：client.js 删除残留死代码 sessionActivity/workspaceActivity 两个空 Map（声明处全文件无引用）；HANDOFF.md 修正旧文件夹数据的失实描述（实际是 normalizeStore 丢弃 + persist 整体覆盖，下次保存即永久清除，非"原样保留为孤儿"）；test/hierarchy.dom.mjs 修复 jsdom 加载路径脆弱（兼容 WSC_JSDOM 指向包目录或 node_modules 父目录，按包名解析替代 require('.')）且显式指定却加载失败改为非零退出（杜绝静默假绿）。全套离线检查 + jsdom 真实 DOM 冒烟 25 项通过；版本 1.1.29 → 1.1.30
2026-12-13 10:35(北京时间) 移除虚拟文件夹功能——用户反馈该功能一直导致其它目录无法上升、问题反复，彻底删除：client.js 删文件夹状态/CSS/头行渲染/会话归组/拖放交互/folderLayout 及其活跃度混排；index.js 删 folders/sessionFolders 存储字段、normalizeFoldersMap 等校验函数、/folders 路由与 API 注册；删 test/folders.check.mjs 与 hierarchy.dom.mjs 的文件夹用例；README/RELEASE/package.json 描述同步。保留工作区虚拟层级（hierarchy）与活跃度排序；版本 1.1.28 → 1.1.29
2026-12-12 21:21(北京时间) 修复：最近对话区 5 条会话行右键无菜单——recentContainer 内是手写<button data-action="open">DOM，非宿主原生[data-row-key^="session:"]行，右键菜单系统不覆盖；新增contextmenu监听把事件派发到同 id 的原生会话行（bubbles + button=2），宿主原生右键菜单随之弹出，与正常对话同等选项；版本 1.1.27 → 1.1.28
2026-12-12 20:28(北京时间) 修复：虚拟目录与真实目录混排层级错乱——renderWorkspaceFolders 按 folderLayout 返回的 order 组织成"不可拆分块"：顶层虚拟目录及其所有后代（嵌套二级文件夹+会话）作为整体块，会话紧跟其所属文件夹，不再被活跃度重排拆散；group（真实子工作区容器）作为整体块与顶层虚拟目录按活跃度混排，group 内部子行不拆开；修复前会话统一沉到末尾、二级虚拟文件夹被从父目录拆开；版本 1.1.26 → 1.1.27
2026-12-12 21:00(北京时间) 修复：真实子目录排序未关联会话活跃度——renderWorkspaceFolders 里 sessionActivity.get(id) 用 workspaceId 查 sessionId 键的表（永远 miss，groupRank 恒 0，真实子目录固定排最后）；新增 workspaceActivity 表（workspaceId → 区内会话 max updatedAt），在快照回调里构建，renderWorkspaceFolders 改用 workspaceActivity.get(id)；版本 1.1.27 → 1.1.28
2026-12-12 20:40(北京时间) 修复：虚拟文件夹缩进与 workspace 头同级——文件夹头改用独立变量 `--dsh-wsc-folder-indent`（值 `depth*12`，顶层文件夹也缩进一层），CSS 叠加在 section 继承的 `--dsh-wsc-indent` 之上，不再覆盖；package.json 重写（编码损坏恢复）；版本 1.1.26 → 1.1.27
2026-12-11 16:15(北京时间) 修复：2级虚拟文件夹始终排在实际文件夹之上——renderWorkspaceFolders 新增同层混排：group（实际子文件夹容器）与虚拟文件夹头按活跃度统一排序（实际块活跃度 = 区内会话 updatedAt 最大值，无数据时排最后），不再固定实际块在前；folderLayout 返回 folderRanks 供混排用；版本 1.1.25 → 1.1.26
2026-12-11 15:45(北京时间) 修复：虚拟文件夹不随内部会话活动上升——folderLayout 内新增文件夹活跃度计算 = max(创建时间, 直接会话最新活动)，同级文件夹按活跃度倒序；活跃度沿父链向祖先传播（孙文件夹有新对话时其上层同级也抬升）；无活动数据时按创建时间倒序（与工作区 G1 语义一致）；folders.check.mjs 补 6 项用例；版本 1.1.24 → 1.1.25
2026-12-11 13:40(北京时间) 修复：工作区建有虚拟文件夹时新建会话不置顶——folderLayout 新增 activity 参数，未归组里活动时间最新的会话提到所有文件夹之前（新会话升到该工作区最上面）；sessionActivity 表由 sessions 快照持续刷新（与解锁状态无关）；无活动数据时保持旧布局向后兼容；folders.check.mjs 补 4 项用例（原布局兼容/空表/文件夹内最新不提顶）；版本 1.1.23 → 1.1.24，三处目录已同步
2026-12-10 09:57(北京时间) 发布 v1.1.23：npm publish 成功（registry latest=1.1.23、tarball HTTP 200、integrity sha512-mrJvJ5Y…）；GitHub main 推送至 399ab65（从 dddca90 前进 2 个提交）；市场自动收录等待上游扫描
2026-12-10 09:52(北京时间) 发布前核查：三处目录同步到 1.1.23 —— agent-skill 源 / profile desktop 安装副本（补同步 VERSION）/ G:\SYSTEM\skill\dsh-workspace-change 备份（上一轮漏同步，已整目录覆盖）；源与 G 盘全量哈希一致、profile 运行时 9 个文件哈希一致
2026-12-10 09:45(北京时间) 文件夹头外观完全对齐原生工作区行（32px 高、原生 token 配色/圆角/padding、14px 标题、文件夹图标 hover 切三角、填充三角旋转动效、操作按钮 hover 显示）；修复"原生收起工作区后新建文件夹不跟随收起"——文件夹头按所在工作区 aria-expanded 隐藏/恢复；版本 1.1.22 → 1.1.23
2026-12-10 09:30(北京时间) 发布 v1.1.22：三处目录（agent-skill 源 / profile desktop / G 盘 skill 备份）全部同步至 1.1.22；GitHub 推送 15 个提交（217a82b）；npm 发布成功（registry latest=1.1.22、tarball HTTP 200）；市场自动收录等待上游扫描
2026-12-10 09:20(北京时间) 修复文件夹两大问题并支持嵌套：① DSH 会话行外有 span 包裹，排序/隐藏的 order/display 必须写在直接子项上（原来写在行上无效，导致拖会话进文件夹不生效）；② 右键文件夹头/悬停 ＋ 可在该文件夹下新建子文件夹（最多 5 层，parentId 存储、成环/跨工作区清洗），折叠父文件夹连子文件夹头和子树会话一起隐藏；版本 1.1.21 → 1.1.22
2026-12-10 09:05(北京时间) 帧调度器增加 250ms 兜底定时器（窗口最小化/后台时 rAF 可能暂停，保证拖放、折叠等操作最终一定重绘）；文件夹改名收尾加幂等保护，避免 blur 与回车重复触发导致 replaceWith 抛错；版本 1.1.20 → 1.1.21
2026-12-10 08:44(北京时间) 右键菜单"新建文件夹"改用自绘文件夹图标（新增 contextMenu.icon 的 workspace-change-folder 键），不再复用工作区设置的齿轮图标；版本 1.1.19 → 1.1.20
2026-12-10 08:33(北京时间) 新增虚拟文件夹：右键工作区"新建文件夹"（不落盘、不注册工作区），侧栏按文件夹分组显示会话；把会话拖到文件夹头上即归入、拖回工作区头即移出；文件夹可点击折叠、双击改名、悬停 ✕ 删除（只解散分组，不删会话）；会话 cwd 与磁盘路径全程不变（DSH 没有改会话 cwd 的 API）；新增 /api/workspace-change/folders 路由、folders/sessionFolders 存储、test/folders.check.mjs 与 DOM 冒烟用例；版本 1.1.18 → 1.1.19
2026-12-10 08:40(北京时间) 事故复盘与规则固化：定位 v1.1.17 宕机根因为观察器回调直接写 DOM 自激死循环 + 插入 React 拥有的节点 + PowerShell 写 BOM；已复核 1.1.18 修复（调度器/disconnect/CSS order/包检查）与全部测试；全局 AGENTS.md 新增「DSH 插件开发」硬规则（7 条）
2026-12-10 08:14(北京时间) 折叠改为跟随 DSH 原生展开态：点父工作区行收起/展开时虚拟子级一并收起/展开（用户点过的行才跟随，避免原生默认收起把刚拖进来的子级藏起来）；移除注入的自制折叠箭头；版本仍为 1.1.18（未发布）

2026-12-10 07:55(北京时间) 修复 1.1.17 导致 DSH 卡在载入界面的死循环：观察器回调不再直接写 DOM（改为帧级合并调度 + 写入期间断开观察器），缩进改走插件自定义 CSS 变量并与 React 管的 --dsh-workspace-indent 解耦，层级顺序改用 CSS order（不再移动 DOM 节点），折叠隐藏整棵区块（含其会话行），新增右键"移出父工作区"解除映射；补客户端纯函数与调度器回归测试；另修复改版本时 PowerShell 给 package.json 写入 BOM 导致 DSH 报"包不可用"不加载的问题，新增 test/package.check.mjs（BOM/JSON/版本/files 一致性）；版本 1.1.17 → 1.1.18

2026-12-10 07:05(北京时间) 新增虚拟父子工作区（最多 5 层）：hierarchy 存储 + /hierarchy API（自引用/环/深度校验）+ 侧栏缩进与层级线渲染 + 折叠箭头 + 拖放建立关系（自定义 MIME 隔离原生拖放）；仅原生工作区视图生效，磁盘路径零改动；版本 1.1.16 → 1.1.17

2026-12-09 13:56(北京时间) 中英 README 安装段补 GitHub 源安装可选命令（github:CuillaUI/dsh-workspace-change）；版本 1.1.15 → 1.1.16；按约定本轮暂不发布
2026-12-09 08:56(北京时间) 新增 README.en.md 英文版（frontmatter 英文描述，正文忠实翻译，含中文文档互链）；版本 1.1.14 → 1.1.15；按用户要求本轮暂不发布，留待下次一并提交发布
2026-12-09 08:45(北京时间) 精简四份 md 的 frontmatter 描述（中英各一句，marketplace 友好，供发布脚本自动生成投稿文案）；版本 1.1.13 → 1.1.14
2026-12-09 08:35(北京时间) npm 发布完成（1.1.12，已验证 latest=1.1.12、tarball HTTP 200、integrity 在位，无需网页批准自动生效）；新增 RELEASE.md 固化发版流程（本地改→npm publish→GitHub push 三处同步，各市场自动跟进）；版本 1.1.12 → 1.1.13
2026-12-09 08:05(北京时间) npm 发布准备：package.json 补 publishConfig（public）+ 版本 1.1.11 → 1.1.12；README 安装命令改为 npm 单行 dsh plugin --profile web add dsh-workspace-change；VERSION 同步。待 npm 登录后执行 npm publish
2026-12-09 07:58(北京时间) README 末尾补 dsh-plugin.org 强制授权声明（"This project authorizes DSH Plugin..."），满足自动扫描收录硬要求；版本 1.1.10 → 1.1.11
2026-12-09 07:50(北京时间) 按 awesome-dsh-plugin 收录要求改造：package.json 补 repository 字段（npm 包与仓库自动关联）、files 增收 icon-256.png 与 screenshots.json；新增 screenshots.json（市场详情页截图顺序）；新增 submission/CuillaUI__dsh-workspace-change.yml 投稿文件（category=usage，中英描述与代码一致、以句号结尾，icon 指向 GitHub 位图）；生成 icon-256.png（市场 tile 只收位图，SVG 会被拒）；版本 1.1.9 → 1.1.10
2026-12-08 14:55(北京时间) 展示图配色改浅色（无色）：00-banner 封面与 03-gallery 拼版背景由黑改白、卡片改浅灰、文字改深灰；版本不变（纯文档资源）
2026-12-08 14:50(北京时间) 展示图调整：按用户要求从拼版中移除 141331 截图（影响布局），4 张重新拼版（1200×1228，两行各两张），README 无需改动（仍引用同一文件名）
2026-12-08 14:45(北京时间) 展示图更新：删除 01/02 两张自制截图，改用用户提供的 5 张截图（Screenshots 目录）智能拼版为 03-screenshots-gallery.png（1200×1680，宽图独占/竖图并排），README 预览区改引用拼版图；版本不变（纯文档资源）
2026-12-08 14:35(北京时间) GitHub 详情页展示图：新增 docs/images/（00-banner 功能总览封面 + 01-sidebar-recent 真实侧栏截图 + 02-recent-dialogs 最近对话特写），README 顶部与预览区引用；版本不变（纯文档资源）
2026-12-08 14:25(北京时间) 最近对话 marquee 对齐原生速度：取证原生 TITLE_MARQUEE_PX_PER_MS=0.03px/ms（web_fetch Rows.tsx），CSS animation 改 requestAnimationFrame 匀速 scrollLeft + 两端渐隐遮罩（data-scrolled/data-clipped）+ 离开复位；版本 1.1.8 → 1.1.9
2026-12-08 14:20(北京时间) 最近对话 hover 标题滚动：注入 marquee 样式（hover 时 5s 往返滚动露出长标题后段），对齐原生会话行 hover 体验；版本 1.1.7 → 1.1.8
2026-12-08 14:15(北京时间) 最近对话样式对齐原生：取消行默认黑框（button 加 border:none/background:transparent），标题不再硬截前 10 字（改完整文本 + CSS ellipsis，与其它会话一致）；版本 1.1.6 → 1.1.7
2026-12-08 14:10(北京时间) 修正最近对话锚点：原插入滚动容器最顶（全局面板之前，从新会话往下排）→ 改插工作区 slot 内会话树 [role=tree] 之前，真正"工作区里最上面"；容器样式加 margin 对齐工作区行；版本 1.1.5 → 1.1.6
2026-12-08 14:00(北京时间) 修复最近对话不显示：模块注册移至 apply() 最前（排除前序异常）+ MutationObserver 自愈（容器晚出现自动注入、被宿主重渲染清除自动重注入）+ 兜底定时器延长至 3 秒 + 注入成功打诊断日志；版本 1.1.4 → 1.1.5
2026-12-08 13:50(北京时间) 最近对话模块改为 DOM 注入（用户要求"放在工作区里面最上面"）：注入宿主滚动容器 [data-sidebar-scrollport] 顶部（insertBefore firstChild），随侧栏滚动自然跟随；React 组件改为手写 DOM（escapeHtml 防注入、mainSessionIdOf 高亮、事件委托）；容器未就绪 2 秒内 200ms 重试；移除原 shell.overlay 浮层注册；版本 1.1.3 → 1.1.4，profile 副本与 GitHub 已同步（b2a7f01）
2026-12-08 13:40(北京时间) 最近对话交互优化（用户需求）：每行标题只显前 10 字（超长加省略号，悬停显完整标题）+ 标题行右侧折叠按钮（收起/展开切换）；清理一处冗余守卫；版本 1.1.2 → 1.1.3，profile 副本与 GitHub 已同步（2bff9a1）
2026-12-08 13:15(北京时间) 新增"最近对话"模块（shell.overlay 自绘，fixed 定位于侧栏顶部工作区区块之上）：全局最新五次会话（过滤 subagent/归档/blank），点击经 uiWorkspace 服务打开，零写操作不改目录归属；recentSessions 纯函数 + 相对时间文案，算法测试扩至 15 项全过，版本 1.1.1 → 1.1.2，profile 副本与 GitHub 已同步（90ece4e）
2026-12-08 13:05(北京时间) 插件 logo 对齐 dsh-download-progress：复制同款 icon.svg（蓝底白下载箭头）+ package.json files 收录，版本 1.1.0 → 1.1.1，profile 副本同步，GitHub 已推送（6db52d5）
2026-12-07 20:20(北京时间) 修复 frontmatter YAML 解析错误（用户报错）：description_en 中半角冒号+空格破坏 YAML 映射，四份 md 冒号改破折号，逐行校验通过
2026-12-07 20:15(北京时间) GitHub 发布完成：仓库 CuillaUI/dsh-workspace-change（公开）已创建并推送 main 分支（提交 6f49631，12 项文件全部就位，API 验证通过）；本地 .git/config 无凭据残留，token 仅经环境变量传入未落盘
2026-12-07 20:50(北京时间) GitHub 发布整理：新增 LICENSE（MIT）与 .gitignore；README 重写为发布版（功能清单/安装/使用/配置/架构/离线检查/免责声明）；HANDOFF/PLAN 泛化本机路径（敏感信息清零）；四份 md frontmatter 描述统一；目录清理（_research 空目录不入库）
2026-12-07 20:35(北京时间) G2+P9 完成：① 菜单图标换真齿轮（8 齿旋转生成 SVG）；② G2 组内会话时间序——sessionTargetOrder + applySessionOrder（insertSessionBefore 持久化，手动模式同样强制时间序），config 增加 sortSessions 开关（默认开），tick 双维度共享防抖，算法测试扩至 11 项全过；③ P9 复审完成（守卫/防抖/收敛/清理链路完整无阻塞，两处文档瑕疵修复），版本 1.0.9 → 1.1.0（待重启生效）
2026-12-07 20:15(北京时间) 菜单项图标（用户需求"与重命名/复制目录整体性对齐"）：注册 contextMenu.icon keyed 槽图标组件（gear SVG data URI，14px）+ 菜单项 icon: { key, src } 引用；取证链 View.tsx:27（renderSlot keyed）、file-actions 先例（generator yield 注册）、ContextMenuApplicationIcon（src 渲染 img）；版本 1.0.8 → 1.0.9（待重启生效）
2026-12-07 20:05(北京时间) P5 右键菜单直入落地：client.js 注册 contextMenus 贡献（工作区行右键加"工作区设置"项）+ shell.overlay 自绘对话框（复用编辑表单，响应式状态零依赖自实现）；取证 MenuContribution/MenuAction 契约（registry.ts/types.ts）与 workspace target 形状；版本 1.0.7 → 1.0.8（待重启生效）
2026-12-07 19:55(北京时间) 修复（用户反馈）：保存工作区模型后同工作区已打开会话未切换——save 分支新增 applyModelToLiveSessions：对该工作区 live 会话强制 append model/selection（用户显式保存=显式意图，幂等跳过已在新模型）；同时补上空白会话补应用（applyToWorkspaceBlankSessions），版本 1.0.6 → 1.0.7（待重启生效）
2026-12-07 19:45(北京时间) 模型载入按钮（用户需求）：编辑表单模型区加"载入"按钮——选 provider（如 tianyi）后点击实时拉取该 provider 可用模型（绕过 Host 生成级目录惰性）；宿主半新增 `/api/workspace-change/load-models` 路由（ctx.llm.listModels + resolveModelInfo 补力度）；双侧语法与 32 项离线检查全过，版本 1.0.5 → 1.0.6（待重启生效）
2026-12-07 19:40(北京时间) P4 重启验收：活跃度排序 UI 生效（agent-skill 居顶）；catalog/save 路由实测全通（curl 直测，返回完整工作区列表+设置摘要，settings.json 存储文件已创建）；设置页 UI 因宿主窗口输入策略限制无法自动化验证，交用户手动确认
2026-12-07 19:35(北京时间) P4 设置中心落地：宿主半（index.js 重写：JSON 存储 + catalog/save 路由 + agent/created 继承 preset/权限/模型+力度，含模型请求覆盖与"不覆盖用户显式选择"判定，24 项离线检查全过）+ 客户端半（settings.section 注册"工作区设置"页：工作区列表 + preset/权限/模型+力度编辑表单，改动即保存）；版本 1.0.4 → 1.0.5（待重启生效）
2026-12-07 19:15(北京时间) 行为修订 v3（用户反馈"上升太快没法选定会话"）：重排改为输入驱动——载入/打开会话期间快照静默不重排，用户开始打字（document keydown）解锁上升，30 秒无输入重新锁定；client.js 增加输入监听与解锁状态机，版本 1.0.3 → 1.0.4
2026-12-07 19:00(北京时间) 排序规则修订（用户需求）：工作区排序键改为活跃度 = max(自身创建时间, 区内最新会话 updatedAt)，"工作区旧但会话新"同样置顶；client.js 双源订阅（workspaces+sessions）、inject 增加 session-controller，算法测试扩至 8 项全过，profile 副本已同步（待重启生效），版本 1.0.2 → 1.0.3
2026-12-07 18:50(北京时间) 装机验证通过：重启后读取 ~/.dsh/storages/workspace.json，26 个工作区在 workspaceIds 中严格按 createdAt 降序（最新 agent-skill 12-06 在最顶、最旧 Stock 10-25 在最底），与原生 append 升序行为相反，证明插件已加载并执行顺序纠正；G1 验收达成
2026-12-07 18:38(北京时间) 装机完成（文件层）：desktop profile 写入 dependencies（file: 形态，与 lockfile 一致）+ dsh.profile.bundles 条目，node_modules 包就位，配置 JSON 校验通过（备份 profile-desktop-package.json.bak-1796639637）；剩余步骤：用户完全退出并重开 Desktop 应用生效（CLI 对 desktop profile 受 Electron 专属管理限制，dump-config 验证被拒属预期）
2026-12-07 18:28(北京时间) P2 关键验证完成（六项取证闭合：insertBefore 调用链/access/会话订阅/插件注册先例/workspace-settings 蓝图/逆序归位算法推演）+ P3 G1 排序核心落地：新增 package.json、cordis.patch.yml、index.js、client.js、test/sort.check.mjs，语法检查与算法 7 项离线检查全过（装机 spike 待重启窗口），版本 1.0.1 → 1.0.2
2026-12-07 18:15(北京时间) 需求回退：撤销"三插件完整纳入+完工卸载"约束，本机三个插件保留安装、长期共存，规划恢复 v2 分层整合模式（重量层只做统一入口），版本 1.0.2 → 1.0.1
2026-12-07 18:10(北京时间) 需求升级 v3：三插件（workspace-browser/better-sidebar/archive-manager）完整功能必须纳入、完工后卸载旧插件、借鉴源码用完即清；推荐路径 A（依赖聚合+自研核心），新增三插件功能验收清单与 P8 迁移卸载/P9 清理阶段，版本 1.0.1 → 1.0.2
2026-12-07 18:00(北京时间) 需求变更 v2：目标改为工作区按创建时间/会话按活动时间自动排序 + 统一设置中心整合工作区插件功能（含每工作区会话设置），完成借鉴插件调研（本机 3 个 + 市场 12 个），重写 PLAN/README/HANDOFF，版本 1.0.0 → 1.0.1
2026-12-07 17:50(北京时间) 立项：完成 DSH 会话自动置顶插件可行性分析与工作规划，创建项目骨架（PLAN/README/HANDOFF/VERSION 1.0.0）
