---
display_name: DSH 工作区统一设置插件
display_name_en: DSH Workspace Change
description_zh: DSH 工作区插件：按活跃度自动排序、每工作区会话设置、最近对话、虚拟父子工作区层级（只改显示不动磁盘路径）
description_en: A DSH workspace plugin: activity-based auto-sorting, per-workspace session defaults, recent dialogs, and a virtual parent-child workspace hierarchy (display-only, no disk path changes)
author: CuillaUI
homepage: cuillaui.github.io
---

# 设计文档：虚拟父子工作区（路线 B）

日期：2026-12-10
状态：**已确认（2026-12-10），进入实现规划**

## 0. 已确认决策

| # | 决策 | 结论 |
|---|---|---|
| 1 | 实现路线 | 路线 B：虚拟父子映射（只改显示，不动磁盘路径） |
| 2 | 层级深度 | 最多 **5 层**（不是单层） |
| 3 | 视图范围 | **先只做原生"工作区"视图**；"文件夹浏览"模式暂不支持（用户已确认可接受，后续按需再加） |

## 1. 需求

用户要把一个**已注册工作区**（例：DS BOT）用鼠标拖放到另一个工作区（例：agent-skill）里，作为其**虚拟子工作区**。

**硬约束**：
1. 只改变工作区树里的**显示结构**；
2. **绝不改动磁盘真实路径**（DS BOT 的 path、sessionIds、会话日志、文件目录全部原样）；
3. 关系持久化，重启 DSH 后保留；
4. 可逆：删除映射即恢复原状。

## 2. 取证结论

| 事实 | 证据 |
|---|---|
| 原生工作区是扁平注册 | `dsh-workspace/src/index.ts`：state 只有 `workspaceIds` 顺序数组 + records `{path, sessionIds}` |
| 原生树按磁盘路径派生 | `dsh-client-ui-workspace/src/client/tree.ts:629` `owningParentFolder()`：只有子路径真实在父路径下才显示父子 |
| 原生无虚拟父子 API | 命令只有 `insertBefore`（显示顺序）/ `insertSessionBefore`（区内会话顺序） |
| 工作区行有稳定 DOM 标记 | `Rows.tsx:298` `data-row-key="workspace:<group.key>"`，`role="treeitem"` |
| 原生行已 draggable | `Rows.tsx:303` `draggable={drag !== undefined}`——原生拖放用于会话排序，需隔离，不能复用它的 drop 语义 |

## 3. 架构设计

### 3.1 数据层：虚拟父子映射（新增）

在插件宿主存储 `~/.dsh/storages/workspace-change/settings.json` 增加节点：

```json
{
  "hierarchy": {
    "<childWorkspaceId>": "<parentWorkspaceId>"
  }
}
```

- key = 子工作区 id，value = 父工作区 id
- **支持最多 5 层父子关系**（例如 L1 父 → L2 子 → L3 子 → L4 子 → L5 子；第 6 层拖放会被拒绝并提示）
- 新增 API：`POST /api/workspace-change/hierarchy`，方法 `set`（childId, parentId|null）/ `list`
- 校验：
  ① childId/parentId 都是已注册工作区；
  ② 不允许自引用；
  ③ **环检测**：沿 parent 链向上走，若遇到 childId 自己则拒绝（防止 A→B→C→A）；
  ④ **深度检测**：set 前先算 childId 现有子树深度 + parentId 所在链的深度，合并后 > 5 层则拒绝（防止把一棵 3 层子树拖到另一棵 3 层树下变成 6 层）；
  ⑤ parentId=null 表示解除该节点的直接父子关系（其子树整体保持原结构，成为独立树根）；
  ⑥ 一个父可有多个子，一个子只有一个父（树结构，非图）。

### 3.2 显示层：DOM 注入 + MutationObserver（复用"最近对话"先例）

注入脚本常驻监听侧栏会话树（`[data-slot="sidebar.workspaces"] [role="tree"]`），每次 DOM 变动后执行 `applyHierarchy()`：

1. 遍历 `[data-row-key^="workspace:"]` 行，读出每个工作区 id；
2. 对每个有映射的子工作区行，按其**层级深度**加缩进（每层约 16px，最多 5 层 = 80px）+ 左侧层级竖线；层级 = 沿 parent 链走到根的节点数；
3. 每行行首插入一个折叠箭头（▾/▸）：点击切换该节点**整棵子树**的显示/隐藏（折叠只影响视觉，不改原生 expanded 状态，避免冲突）；
4. 对可作为放置目标的工作区行加"放置目标"样式钩子：拖动经过时高亮边框；拖放时若目标深度 + 源子树深度 > 5，高亮变红并拒绝 drop；
5. 标记已处理的行（`data-wsc-hierarchy="applied"`）避免重复处理，原生重渲染后标记消失会自动重新应用。

### 3.3 交互层：拖放（隔离原生）

- **源**：子工作区行——监听 `dragstart`，`event.dataTransfer.setData('application/x-wsc-workspace', childId)`，同时 `event.stopPropagation()` 阻止原生会话排序处理器读到这个 drag；
- **目标**：父工作区行——监听 `dragover`（`preventDefault` 允许 drop）+ `drop`（读取自定义 MIME 里的 childId，调 `/hierarchy` set API，成功后触发 applyHierarchy）；
- **隔离**：只用自定义 MIME type，原生会话 drag 用的是 `text/plain`，两者互不干扰；若 event 里没有我们的 MIME，不拦截；
- **视觉**：拖动中目标行加虚线高亮；drop 完成闪烁一下确认。

### 3.4 约束与边界

1. **只影响"分组方式 = 工作区/工作区树"两种原生视图**（行有 `data-row-key="workspace:"`）；"文件夹浏览"/"列表"等由 workspace-browser 插件自绘，不在范围（视图选项切过去时映射仍在，切回来生效）；
2. **纯视觉层级**：子工作区的会话仍挂在它自己的 workspace 下——DS BOT 的会话不会因为拖到 agent-skill 下就变成 agent-skill 的会话（这正是"虚拟"的语义，也是"不改真实路径"的必然结果）；
3. **折叠状态**只在当前会话内记忆（不做持久化），与原生展开状态独立；
4. **拖放冲突**：如果原生 workspace 行的拖放占用了 `dragstart` 且 stopPropagation 不够，退化方案——在子工作区行的菜单/悬停区加一个小"归入…"按钮（点击弹出父工作区选择），仍满足"改结构不改路径"，只是不是纯拖放。这个退化方案在 spike 阶段验证。

## 4. 测试

- 纯函数单测：映射校验（自引用/环/解除/**深度上限 5 层**、子树深度计算、合并深度拒绝）、DOM 选择器匹配（模拟 data-row-key）、层级计算（5 层链）
- 实景验收：本机把 DS BOT 拖到 agent-skill 下 → 显示缩进层级 → 重启 DSH 后保持 → 删除映射后恢复 → 磁盘路径全程不变（对比 workspace.json 的 path 字段）
- 回归：G1/G2 排序、最近对话、设置中心、右键菜单全部不受影响

## 5. 版本与文件

- 版本：从当前 1.1.9 起，本次改动最终版本按规则递增
- 改动文件：`index.js`（hierarchy API + 存储）、`client.js`（DOM 注入 + 拖放）、`test/*.mjs`（纯函数）、README/HANDOFF/CHANGELOG

## 6. 已确认的取舍（原待确认项）

1. ✅ 设计路线：虚拟父子映射（只改显示，不动磁盘路径）
2. ✅ 多层：最多 5 层（见 3.1/3.2 校验与限制）
3. ✅ 视图范围：先做原生"工作区"视图；"文件夹浏览"模式暂不生效，映射数据保留，切回原生视图即恢复

## 7. 实现修订（2026-12-10，v1.1.18）

1.1.17 的首版实现在本机把 DSH 卡在载入界面，原因是**渲染器自己的 DOM 写入又触发自己的观察器**：`MutationObserver`（childList + subtree）回调里直接 `applyHierarchyDom()`，而该函数会 `insertBefore` 折叠箭头、写 `textContent`，每次写入都产生新的 childList 记录 → 微任务级无限重绘，主线程被独占，载入界面再也画不出来。

修订后的实现（v1.1.18）：

| 项 | 1.1.17（坏） | 1.1.18（现） |
|---|---|---|
| 观察器回调 | 直接 `applyHierarchyDom()` | 只 `scheduler.request()`；帧级合并，一帧最多跑一轮 |
| 自身写入 | 会再次触发观察器 | 写入前 `observer.disconnect()`，写完 `observe()` |
| 缩进 | 直接改行 `paddingLeft` | 注入一条 `[data-row-key^="workspace:"]` 规则，在原生 padding 表达式后追加插件变量 `--dsh-wsc-indent`（与 React 管的 `--dsh-workspace-indent` 解耦） |
| 显示顺序 | 不处理（子级留在原位置） | 容器临时 `display:flex; flex-direction:column` + 逐块 `order`，**不移动 DOM 节点**（移动会让 React 的兄弟节点失配并抛 `NotFoundError`） |
| 折叠 | 自制箭头，只折叠虚拟子树；点父行收起时子级不跟随 | **跟随原生 `aria-expanded`**：点父行收起/展开，虚拟子级一并收起/展开；只对用户点过的行跟随（DSH 默认 `groupExpansion[key] = false`，一开始就跟随会把刚拖进来的子级藏起来）；自制箭头已移除 |
| 折叠范围 | 只隐藏头行，子级会话仍显示 | 隐藏整个区块（含其会话行） |
| 解除关系 | 拖到自己身上（实际做不到） | 右键菜单"移出父工作区" |
| 变量继承 | —— | `--dsh-wsc-indent` 始终显式写（含 `0px`），否则原生子级会继承父区块的额外缩进 |
| 加载校验 | —— | `package.json` 曾被写入 BOM 导致 DSH 报"包不可用"，已加 `test/package.check.mjs`（无 BOM / JSON 可解析 / 版本一致 / files 齐全） |

回归测试：`test/hierarchy.check.mjs` 覆盖深度、折叠隐藏、显示顺序、映射清洗，以及"50 次请求合并为 1 帧、执行中再请求顺延下一帧"的调度器用例；`test/hierarchy.dom.mjs` 用 jsdom 搭真实树结构跑 DOM 冒烟（缩进/顺序/跟随原生收起展开/结构变动只触发一轮且不再排队），需要本机有 jsdom，缺省自动跳过。

## 8. 虚拟文件夹（2026-12-10，v1.1.19）

**需求**：右键工作区 → 新建文件夹；把该工作区下的会话拖进文件夹分组。

**已确认取舍：纯虚拟**（不落盘、不注册工作区、不建目录）。会话的 cwd、磁盘目录、日志一律不动。

**依据**（硬限制，取证自 DSH 0.2.2-rc.5）：

| 事实 | 证据 |
|---|---|
| 会话归属由 cwd 决定 | `dsh-workspace/src/entity.ts` `attachSession` 校验 `header.cwd` 必须等于工作区路径，注释写明"stored header cwd 与 workspace path 不可变" |
| 没有跨工作区移动会话的 API | `insertSessionBefore`（`dsh-api-workspace-controller/src/types.ts`）只接受 `workspaceId + sessionId + beforeSessionId`，会话不在该工作区直接抛 `WorkspaceMoveInvalidError` |
| 没有修改会话 cwd 的 API | 全库无 session cwd setter；会话头文件属于 DSH 内部数据 |

**数据**：`folders: {id → {id, workspaceId, name, createdAt}}`、`sessionFolders: {sessionId → folderId}`；`normalizeStore` 丢弃非法条目与悬空引用。

**API**：`POST /api/workspace-change/folders`，`action` = `list | create | rename | delete | assign`。`delete` 只解散分组，绝不删会话。

**显示**：块内布局 `工作区头 → 原生子级 → 文件夹（每个紧跟自己的会话）→ 未归组会话 → 显示更多`，通过 CSS `order` 实现；需要 `order` 时区块临时 `display:flex;flex-direction:column`。**区块最终 `display` 由层级渲染统一决定**（折叠隐藏 > 文件夹 flex > 原生），因为文件夹渲染曾把折叠的 `display:none` 覆盖成空值。

**交互**：拖会话用自定义 MIME `application/x-wsc-session`，与原生会话排序（`text/plain`）隔离，不阻断原生排序；文件夹头点击折叠、双击改名（内联 input）、悬停 ✕ 删除；会话拖回工作区头 = 移出。观察器新增的写入仍遵守"只在调度器里写、写入前 disconnect"。

**测试**：`test/folders.check.mjs`（宿主清洗 + 客户端顺序/隐藏纯函数）；`test/hierarchy.dom.mjs` 增加文件夹相关的 DOM 断言。

## 9. 文件夹修复与嵌套（v1.1.22）

| 问题 | 根因 | 修复 |
|---|---|---|
| 拖会话进文件夹无效 | DSH 的会话/工作区行外有一层 `<span>`（HoverCard），`order`/`display` 必须写在直接子项上；写在 `[data-row-key]` 行上无效 | `directItemOf()` 上溯到直接子项，排序与隐藏都写 span |
| 右键文件夹应建在其下 | 只有工作区级"新建文件夹"菜单 | 文件夹头右键 + 悬停 ＋ 按钮；`createFolder(workspaceId, parentId)`；宿主校验父/深度 ≤ 5 |
| 子文件夹跟随折叠 | 原 `hidden` 只含会话 | `folderLayout` 新增 `hiddenFolders`（祖先折叠 → 隐藏子文件夹头）；子文件夹头按深度缩进 12px |
| 删除父文件夹 | —— | 子文件夹 `parentId` 置 null 提升顶层；只清指向被删文件夹的会话归属 |

数据新增 `folders[id].parentId`（`normalizeStore` 清洗自引用/成环/跨工作区）。

## 10. 外观对齐与工作区折叠跟随（v1.1.23）

| 项 | 实现 |
|---|---|
| 外观 | 按原生 `Rows.module.css` 取证：32px 高、原生 `dsh-sidebar-label-gap`/`dsw-radius-md`/`dsh-sidebar-row-padding`、原生 `--dsw-alias-*` token、14px/20px 标题；前导两槽（文件夹图标 ↔ hover 实心三角，带 90° 旋转动效），操作按钮 hover 显示 |
| 工作区折叠跟随 | 注入的文件夹头不受原生 React 控制，需按所在工作区行的 `aria-expanded` 自行隐藏/恢复；`renderFolders` 把工作区收起态传入 `renderWorkspaceFolders`，收起 → `display:none` |
| 验证 | 隔离 DSH 真机对比计算样式全部一致；收起/展开工作区 → 文件夹头隐藏/恢复，通过 |
