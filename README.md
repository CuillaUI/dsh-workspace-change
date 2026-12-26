---
display_name: DSH 工作区统一设置插件
display_name_en: DSH Workspace Change
description_zh: DSH 工作区插件：按活跃度自动排序工作区（子目录活跃度上卷），支持每工作区默认设置与右键设置入口。
description_en: Sorts DSH workspaces by activity with child activity rolled up, plus per-workspace defaults and a right-click settings shortcut.
author: CuillaUI
homepage: cuillaui.github.io
---

# DSH Workspace Change

![功能总览](docs/images/00-banner.png)

DSH（DeepSeek Harness）工作区统一设置插件：**一个插件管完整个工作区**——自动排序 + 每工作区会话默认设置 + 右键直入。

社区插件，非 DeepSeek AI 官方产品。

[English](README.en.md)

## 界面预览

![五张界面截图](docs/images/03-screenshots-gallery.png)

## 功能

### 工作区自动排序（活跃度驱动）

- **工作区排序**：按"活跃度"倒序——排序键 = `max(工作区创建时间, 区内最新会话活动时间)`，并且**按磁盘路径推导的父目录会累加所有子目录工作区的活跃度**（子目录里聊得热闹，父目录随之升顶；如 `D:\Programs\agent-skill\dsh-workspace-change` 活跃会带动 `agent-skill`）。最新创建或最新会话活动的工作区自动排最上面（"工作区旧但会话新"同样置顶）
- **空白占位不算活跃**：DSH 新建的 blank 空白会话只作占位，不参与工作区活跃度计算
- **输入驱动，不打扰**：载入/打开会话期间列表静默不动（保证能稳定选定会话）；用户开始输入或会话有新活动时才解锁上升，30 秒无输入重新锁定
- 组内会话排序与工作区树形层级使用 DSH 0.3.0-rc.2 原生能力（视图选项：分组=工作区树、排序=按更新时间）

### 归档会话管理（移植自 archive-manager）

- **设置 → 工作区设置 → 会话归档**：单一设置入口内切换一级页签，双页签管理已归档/未归档会话——搜索（标题）、只看收藏、点击星标收藏/取消、恢复、归档、永久删除（二次确认）
- **闲置整理**：设定闲置天数 → 预览候选 → 批量归档（自动保护收藏/当前/打开中/运行中/等待交互的会话）
- **孤儿子代理清理**：检测母会话已删除的残留子代理，一键清理
- **重建列表缓存**：会话标题等列表信息缺失时按需重建
- **侧栏快捷操作**：会话行右键 → 收藏 / 归档会话 / 复制会话 ID / 删除；工作区行右键 → 归档工作区（隐藏）/ 恢复显示 / 复制目录路径
- **收藏星标**：侧栏会话行尾常驻 ☆/★ 星标，点击即收藏/取消

### 每工作区会话默认设置

- **模式（agent preset）** / **权限预设** / **模型 + 推理力度**，按工作区保存（canonical path 键控，重命名工作区不丢设置）
- 该工作区新建的空白会话自动继承全部默认值；会话内显式选择永远优先
- **模型载入按钮**：模型选择器选 provider 后点"载入"，实时拉取该 provider 当前可用模型（绕过宿主目录的惰性载入）
- **保存即生效**：保存工作区模型后，该工作区下所有已打开会话立即切换到新模型
- **修改文件夹路径**：在「编辑工作区」表单里直接改「文件夹路径」（例如磁盘目录改名 ViNote → ReelEcho 后），保存时同步迁移该工作区的会话日志与会话目录并保留全部历史；成功后重启 DSH 让侧栏与新路径生效
- **路径重名合并**：若新路径已属于另一个工作区（如 MakenoteMD → SnapMD），确认后把本工作区全部会话并入目标工作区并删除本工作区，重启 DSH 生效

### 设置入口

- 设置 → **工作区设置** 页（唯一设置入口）：一级页签「工作区设置」（工作区列表 + 设置摘要 + 编辑表单，改动即保存）与「会话归档」（会话归档/恢复/删除、闲置整理、孤儿清理、缓存重建）
- **右键工作区行 → "工作区设置"**：直入该工作区设置对话框（带图标，与原生菜单项同规格）

### 最近对话

- 工作区区块最上面内嵌"**最近对话**"模块：全局视角列出最新五次对话（跨工作区、按最后活动时间），每行只显标题前 10 字，点击直接打开对应会话；标题行右侧"收起"按钮可折叠列表；随侧栏滚动自然跟随

### 移动会话到工作区

- 工作区里**右键会话行** → "**移动到工作区…**"：打开工作区目录列表，**会话当前所在工作区加黑加粗边框并带 √ 标志**，点击其它工作区即移动
- 移动 = **完整历史迁移**：DSH 会话的目录在创建时固定，插件把整段对话复制到目标工作区的新会话（新会话 id，历史与标题完整保留），原会话归档；目标目录与会话起始目录相同时直接挂载不复制
- 运行中会话、子代理会话、空白会话、归档会话不可移动；移动后侧栏立即出现新会话（无需刷新）

### 侧栏导航折叠

- 侧栏顶部「全局面板」导航区（任务工作台/插件/自动化任务/定时任务/运行中任务/待处理/上下文洞察/代码评审/技能中心/Purge/更多……每个插件都把自己的导航入口塞进这里）支持一键折叠：列表最前注入「收起导航」开关
- 折叠后整块导航隐藏（开关保留），纵向空间还给工作区列表；折叠状态重启保持（localStorage 键 `dsh-workspace-change:navCollapse:v1`）
- 开关被宿主重渲染清掉时自动重注入，插件卸载时清理按钮与样式

### 虚拟文件夹（会话收纳）

- 工作区里**右键工作区行** → "**新建文件夹**"：纯虚拟文件夹（不落盘、不注册工作区），会话的磁盘目录与 cwd 全程不变
- **把早期会话拖进文件夹头**即收纳归组；**拖回工作区头**即移出；文件夹头**点击折叠**（收纳的会话隐藏，工作区目录立刻变短）、**双击名字改名**、悬停 **✕ 删除**（会话回到未归组）
- 文件夹内会话沉到该工作区最新会话之后（order 重排，纯显示层）；折叠状态重启保持（localStorage 键 `dsh-workspace-change:folderCollapse:v1`）
- 文件夹头外观与原生行一致；工作区收起时文件夹头跟随隐藏；文件夹被宿主重渲染清掉时自动重注入

### 工作区目录徽章

- **输入框顶部**：显示当前会话所属工作区目录（`📄 路径`，超宽省略，悬停看全路径，点击用系统文件管理器打开该目录）；切换会话实时更新
- **每轮回复图标行**：附带当前会话工作区目录徽章（超宽省略）

## 安装

需要 DSH `>=0.2.2-rc.5 <0.4.0-0`（Web UI + 插件支持）。

```sh
dsh plugin --profile web add dsh-workspace-change
```

从 GitHub 源码安装（可选，无需 npm 包）：

```sh
dsh plugin --profile web add github:CuillaUI/dsh-workspace-change
```

安装后重启 DSH（Desktop 应用完全退出再打开），浏览器硬刷新一次。

## 使用

1. **排序**：无需操作——新建工作区/会话活动后自动排列（打字后生效）
2. **配置工作区**：右键工作区行 → 工作区设置 → 选模式/权限/模型 → 保存
3. **验证继承**：在该工作区新建会话，composer 应自动显示该工作区所选模型

## 配置

插件设置存储于 localStorage 键 `dsh-workspace-change:config:v1`：

```json
{ "sortWorkspaces": true }
```

关闭 `sortWorkspaces` 即恢复工作区原生手动排序。每工作区会话设置存储于 `$DSH_HOME/storages/workspace-change/settings.json`。侧栏导航折叠状态存储于 localStorage 键 `dsh-workspace-change:navCollapse:v1`（`{ "collapsed": true }`）。

## 架构

| 文件 | 职责 |
|------|------|
| `index.js` | 宿主半：JSON 存储（内存缓存 + 串行原子落盘）、`/api/workspace-change/*` 路由（catalog/save/change-workspace-path/load-models/move-session/organize/favorites/hidden-workspaces/orphans/folders/cache-rebuild/open-path）、工作区文件夹路径迁移与重名合并（改写 workspace.json path + 会话日志首帧 cwd + 会话目录键）、`agent/created` 继承（preset/权限经公共 setter，模型经 Agent 级请求覆盖 + `model/selection` 事件）、模型目录取 `modelController.catalog()`（兼容旧 `sessionController.modelCatalog()`）、保存后已开会话切模型、归档批次/孤儿检测/缓存重建 |
| `client.js` | 客户端半：工作区活跃度排序（含磁盘路径活跃度上卷，输入驱动）、最近对话模块、侧栏导航折叠开关（属性驱动 CSS，localStorage 持久化）、虚拟文件夹（会话收纳：文件夹头注入 + order 重排 + 折叠/改名/删除/拖放归组）、settings.section 单一设置页（工作区设置 / 会话归档两页签）、contextMenus 菜单贡献 + contextMenu.icon 图标、shell.overlay 自绘对话框、收藏星标、工作区路径徽章 |
| `cordis.patch.yml` | bundle patch（profile 插件树插入） |
| `test/` | 离线检查（工作区排序、宿主半、包元数据、虚拟文件夹顺序） |

设计原则：只走公开 service 命令与 slot 契约（`ctx.workspaces`、`ctx.sessions`、`ctx.slots`、`ctx.contextMenus`、`ctx.llm.listModels`、`ctx.modelController`、`agentPresets`、`permissionPresets`），全部服务防御式取用；会话日志保持权威，插件只写标准事件。

## 离线检查

```sh
node --check client.js && node --check index.js
node test/package.check.mjs     # 包元数据：无 BOM / JSON 可解析 / 版本一致 / files 齐全（无依赖）
node test/sort.check.mjs        # 排序算法（无依赖）
node test/host.check.mjs        # 宿主半纯函数（无依赖）
```

## 许可证

[MIT](LICENSE) © CuillaUI

## 插件市场收录声明

This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information.
