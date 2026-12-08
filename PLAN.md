---
display_name: DSH 工作区统一设置插件
display_name_en: DSH Workspace Change
description_zh: DSH 工作区插件：按活跃度自动排序（工作区与组内会话）、每工作区会话默认设置（模式/权限/模型+推理力度）、右键菜单直入设置
description_en: A DSH workspace plugin — activity-based auto-sorting (workspaces and in-group sessions), per-workspace session defaults (mode / permission / model + reasoning effort), and a right-click menu shortcut into settings
author: CuillaUI
homepage: cuillaui.github.io
---

# DSH 工作区统一设置插件 · 工作规划（v1.0.1 · 分层整合版）

> 2026-12-07 用户确认回退：**撤销**"三插件完整功能纳入 + 完工后卸载"约束，本机三个插件（`dsh-workspace-browser`、`dsh-better-sidebar`、`@michengai/dsh-archive-manager`）**保留安装、继续共存**；规划恢复 v2 分层整合模式。

## 一、需求分析（v2 目标）

用户目标：**一个插件完整设置整个工作区的功能**，拆解为三个子目标：

| # | 子目标 | 说明 |
|---|--------|------|
| G1 | 工作区按创建时间自动排序 | 最新创建的工作区自动排在工作区列表最上面 |
| G2 | 会话按活动时间自动排序 | 最新会话自动在其所在工作区内排最上面 |
| G3 | 统一设置中心 | 整合现有几个工作区插件的功能（含会话设置），一个插件管完工作区设置 |

> v1 的"最新 3 个会话 pin 置顶"目标已被 G1/G2 的纯时间排序取代（pin 机制降级为可选能力，不再作为核心）。

## 二、可行性结论：**可行**

取证根目录：DSH 安装包 `resources/app/dsh/node_modules/@deepseek-ai/`（DSH 0.2.2-rc.5）

### G1 · 工作区按创建时间排序 —— 可行（写宿主持久顺序）

- 工作区组顺序 = 宿主持久 registry 顺序，`deriveGroups` 按 "Host group order" 迭代（`dsh-client-ui-workspace/src/client/tree.ts`）
- 有正式写命令：`insertBefore()`（"Move one Workspace within the durable registry order"，`dsh-api-workspace-controller/src/commands.ts`），`WorkspaceView.createdAt` 提供创建时间
- 实现：订阅工作区列表 → 校验是否 createdAt 降序 → 不符则批量 `insertBefore` 纠正
- **已知冲突**：开启后手动拖拽工作区排序会被覆盖（原生/`dsh-workspace-browser`/`dsh-better-workspace` 的手动排序共用同一份持久数据）→ 提供配置开关，默认开、可关

### G2 · 会话在组内按活动时间排序 —— 可行（原生默认已满足，插件负责"保证"）

- 组内顺序由调用方按 `orderBy` 投射：`'updated'` 模式 = `orderByRecency()` 按 `updatedAt` 降序，**且 `stores.ts` 默认就是 `orderBy: 'updated'`**
- 用户切到"手动"模式或数据异常时，插件负责纠正回时间序（配置开关）
- 归档/空白/subagent 会话沿用原生可见性规则，不参与排序干预

### G3 · 统一设置中心 —— 可行（分层整合，不重复造轮子）

- 每工作区"会话设置"（agent preset / 权限预设 / 模型 / 推理力度随工作区保存、新会话自动应用）已有成熟市场实现 **dsh-workspace-settings**，其数据结构与注入方式可直接借鉴（npm 源码可下载研读，放 `_research/` 用完即删）
- 本地插件注册先例已确认：`dsh-workspace-browser` 的 `package.json` 带 `dsh.bundle.patch` + `dsh.client.inject`（workspace-controller、session-controller、ui-workspace 等）——本插件复用同套注入清单
- 整合分层（关键取舍，避免重复造轮子）：

| 层 | 功能 | 处理方式 |
|----|------|----------|
| 核心层 | G1/G2 时间排序自动化 | 本插件自研（数据驱动，量小） |
| 设置层 | 每工作区会话设置（模型/权限/preset）、Skills/MCP 范围 | **完整整合**（借鉴 dsh-workspace-settings、dsh-workspace-scope 实现） |
| 状态层 | 工作区状态标记、置顶会话区 | 借鉴 dsh-workspace-status，二期整合 |
| 重量层 | 文件资源管理器浏览、归档管理、双工作台 | **不重写**（数万行成熟代码，重写=重复造轮子）；设置面板留统一入口跳转，**与已装三插件长期共存** |

## 三、借鉴插件名单（来源：本机已安装清单 + npm 市场调研）

### 3.1 本机已安装（保留安装，借鉴实现，长期共存）

| 插件 | 版本 | 借鉴点 |
|------|------|--------|
| `dsh-workspace-browser` | 0.4.19 | 工作区/会话浏览交互、视图选项（分组/排序模式）、`dsh.bundle.patch` 插件注册结构、inject 清单 |
| `dsh-better-sidebar` | 0.33.0 | 双工作台架构、`ctx.betterSidebar` 扩展点设计、设置项持久化到 mount row 的做法 |
| `@michengai/dsh-archive-manager` | 1.5.4 | 归档/恢复/跨工作区移动、侧栏右键菜单注入、设置面板（entryLocation 等配置项）交互 |

### 3.2 市场重点借鉴（未安装本机，仅信息借鉴；研读源码入 `_research/` 用完即删）

| 插件 | 版本 | 借鉴点 |
|------|------|--------|
| `dsh-workspace-settings` | 1.1.0 | **会话设置核心参考**：每工作区保存 agent preset/权限/模型/推理力度并应用于新会话 |
| `dsh-workspace-status` | 0.3.7 | 工作区状态标记 + 置顶会话区 + 置顶通知 |
| `dsh-better-workspace` | 0.48.1 | 工作区树与宿主持久化分组、新建/拖拽/移动维护、视图选项同步 |
| `dsh-workspace-scope` | 0.5.4 | 每工作区 Skills / MCP 服务范围策略 |
| `dsh-workspace-plus` | 0.9.2 | 工作区多目录标签、删除工作区确认交互 |
| `dsh-workspace-archiver` | 0.3.1 | 工作区级归档/隐藏/恢复（Host 持久记录） |
| `dsh-workspace-grid` | 1.0.1 | 工作区三列网格视图（视图选项菜单入口写法） |
| `dsh-workspace-api-key` | 0.3.1 | 每工作区绑定独立 API Key |
| `dsh-workspace-memories` / `@flowingspring/dsh-workspace-memory` | 1.2.2 / 0.3.2 | 每工作区持久记忆与自动注入 |
| `dsh-move-to-workspace` / `@junerver/dsh-workspace` / `dsh-drag-workspace` | 0.2.0 / 1.3.0 / 0.2.1 | 会话跨工作区移动（菜单/拖拽两条实现路径） |
| `dsh-plugin-no-workspace` | 1.5.7 | 免工作区独立会话（反向参考：如何保留原生工作区 UI） |

> 许可证：以上均为 MIT / Apache-2.0，只借鉴思路、交互与 API 用法，不复制代码；本插件全部代码逐行中文注释。

## 四、阶段工作计划（v2）

| 阶段 | 内容 | 验收标准 |
|------|------|----------|
| P1 骨架 | 项目文件就位 | 三件套 + VERSION |
| P2 关键验证 | ① 订阅工作区/会话列表的官方途径；② `insertBefore` 批量重排的调用与节流；③ 下载研读 `dsh-workspace-settings` 源码（`_research/`），确认每工作区会话设置的存储与应用链路；④ 本地插件注册先例复用（`dsh-workspace-browser` 的 bundle patch 结构） | spike 插件跑通"新工作区创建后自动排到最前" |
| P3 排序核心 | G1：createdAt 降序校验 + `insertBefore` 纠正（防抖）；G2：强制/保证组内 `updatedAt` 降序（纠正 manual 模式） | ≥3 个工作区新建后依次到顶；组内最新会话始终在本组最上 |
| P4 设置中心（设置层） | 每工作区会话设置面板：agent preset / 权限 / 模型 / 推理力度，保存到工作区、新会话自动应用（借鉴 dsh-workspace-settings） | 切换工作区后新会话自动继承该区设置 |
| P5 统一入口（重量层） | 设置面板聚合页：本插件设置 + 已装三插件的入口跳转（浏览器/归档/工作台），不重写其功能 | 一个面板触达全部工作区设置与入口 |
| P6 配置与开关 | 排序强制开关（G1/G2 各一，默认开）、设置项持久化 | 开关即时生效，关闭后恢复原生手动排序 |
| P7 测试验收 | 单测（排序校验/纠正逻辑）+ DSH web 多会话多工作区场景截图验收 | 达成第五节总标准 |
| P8 安装联调 | 注册进 desktop profile（bundle patch + 依赖），重启 dsh web | 生效无报错 |
| P9 收尾复审 | 三件套完整记录、`_research/` 删除、版本递增、代码复审 | 复审通过，本机无借鉴残留 |

## 五、总验收标准（Done 定义）

1. 新建工作区后，工作区列表自动把它排到最上面（全列表按创建时间倒序），≤2 秒生效。
2. 任一工作区内，最后活动的会话始终排在该工作区最上面，≤2 秒生效。
3. 每个工作区可独立设置会话默认（agent preset / 权限 / 模型 / 推理力度），该区新会话自动应用。
4. 一个设置面板可触达：排序开关、会话设置、已装三插件（浏览器/归档/工作台）的统一入口。
5. 关闭排序开关后恢复 DSH 原生手动排序，无残留错乱。
6. 与已安装的 `dsh-workspace-browser`、`dsh-better-sidebar`、`@michengai/dsh-archive-manager` **长期共存无冲突**（三插件保留安装）。

## 六、风险与对策

| 风险 | 对策 |
|------|------|
| 自动排序覆盖手动拖拽（含 dsh-better-workspace 的分组） | G1/G2 各自独立开关（默认开）；HANDOFF 明确记录冲突面 |
| 整合范围膨胀 | 分层分期：设置层一期、状态层二期、重量层只做入口不重写 |
| 与已装三插件的数据/入口冲突 | 不改其注册条目与数据，只读引用；P7 共存回归验收 |
| 借鉴插件 API 随 DSH 升级变动 | 只依赖公开 service 命令与 slot 契约；HANDOFF 维护依赖 API 清单 |
| `insertBefore` 频繁调用抖动 | 批量 + 防抖，仅在顺序实际不符时执行 |
| 每工作区会话设置的应用链路未验证 | P2 下载 `dsh-workspace-settings` 源码研读后才进入 P4 |

## 七、项目目录结构

```
dsh-workspace-change/
├── VERSION                # 版本号单一承载（当前 1.0.1）
├── README.md              # 项目说明
├── HANDOFF.md             # 交接记录（取证笔记 + 借鉴清单 + 依赖 API 清单）
├── CHANGELOG.md           # 变更日志
├── PLAN.md                # 本规划
├── _research/             # 借鉴源码临时研读目录（P9 整目录删除，不进 profile）
└── src/                   # 实现阶段创建（每行中文注释）
    ├── index.ts           # 宿主入口（排序命令 + 设置存储）
    └── client/            # 客户端入口（列表订阅、排序纠正、设置面板）
```

## 八、"最近对话"模块规划（2026-12-08）

### 需求（用户确认）

侧栏工作区区块**上方**新增"最近对话"模块：列出**最新五次对话**（全局视角、跨工作区、按最后活动时间），点击可打开对应会话；**只列出，不改变对话原有的目录归属与工作区分组结构**。

### 可行性复查（全部取证闭合）

| 点 | 结论 | 证据 |
|----|------|------|
| 位置 | `sidebar.workspaces` 是 single 洞被 ui-workspace 声明占用（"declaring is claiming"），其上方**无**可注入槽位 → 走 `shell.overlay` 自绘模块（fixed 定位侧栏顶部，宽态显示/折叠态隐藏） | `dsh-client-ui-sidebar/src/client/SidebarRoot.tsx:453-458`（regionArea 直接包 workspaces 洞，无前置槽位） |
| 会话数据 | `ctx.sessions.list.getSnapshot()`：ids + byId（updatedAt/title），与 G1/G2 同源 | `dsh-api-session-controller/src/client/contract/sessions.ts:51` |
| 打开会话 | `ctx.get('uiWorkspace').openSession(sessionId)`——ui-workspace 把导航服务注册为公开 ctx Service `'uiWorkspace'` | `dsh-client-ui-workspace/src/client/navigation.ts:195`（`super(ctx, 'uiWorkspace')`）、`:293-295`（openSession 实现） |
| 不改目录 | 纯只读列表：零 `insertBefore`/`insertSessionBefore` 调用，原有分组结构零影响 | 本插件 G1/G2 才有写操作，本模块无 |
| overlay 先例 | `shell.overlay` 已在本插件 P5 验证可用（对话框） | 本项目 client.js |

### 实现计划

1. **组件** `RecentSessionsModule`：订阅 `ctx.sessions.list` → 过滤（排除 subagent / 归档 / blank，同原生可见性规则）→ 按 updatedAt 取前 5 → 渲染标题行"最近对话" + 5 行（标题 + 相对时间）
2. **定位**：fixed 定位于侧栏宽态区域（工作区区块上方），折叠态（rail 56px）隐藏；主题 token 取色对齐原生行样式
3. **点击**：`ctx.get('uiWorkspace')?.openSession(id)`，防御式取用（服务缺失时行不可点）
4. **零写操作**：不触碰工作区顺序与会话顺序，G1/G2 完全不受影响
5. **测试**：离线检查——top-5 选取算法（过滤 + 排序 + 截断）抽为纯函数纳入 test/sort.check.mjs

### 风险与边界

- overlay 浮层不随侧栏滚动（fixed 常驻顶部）——快捷区常驻反而更好用；若用户要求流内嵌再评估 DOM 注入方案（dsh-workspace-browser 先例，依赖宿主 DOM，升级易碎，不作首选）
- `uiWorkspace` 服务依赖 ui-workspace 已装载（本机恒定成立）；防御式取用缺失即静默
- 归档会话按原生默认 filter 排除；空白会话不出现（原生列表也只显示当前 blank）
