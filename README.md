---
display_name: DSH 工作区统一设置插件
display_name_en: DSH Workspace Change
description_zh: DSH 工作区插件：按活跃度自动排序工作区与会话，支持每工作区默认设置与右键设置入口。
description_en: Sorts DSH workspaces and sessions by activity, with per-workspace defaults and a right-click settings shortcut.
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

### 自动排序（活跃度驱动）

- **工作区排序**：按"活跃度"倒序——排序键 = `max(工作区创建时间, 区内最新会话活动时间)`。最新创建或最新会话活动的工作区自动排最上面（"工作区旧但会话新"同样置顶）
- **组内会话排序**：每个工作区内的会话按最后活动时间倒序，最新活动的会话排本组最上面；视图切到"手动"模式同样被纠正回时间序
- **输入驱动，不打扰**：载入/打开会话期间列表静默不动（保证能稳定选定会话）；用户开始在输入框打字后才解锁上升，30 秒无输入重新锁定
- 两个开关独立（`sortWorkspaces` / `sortSessions`，默认均开启）

### 每工作区会话默认设置

- **模式（agent preset）** / **权限预设** / **模型 + 推理力度**，按工作区保存（canonical path 键控，重命名工作区不丢设置）
- 该工作区新建的空白会话自动继承全部默认值；会话内显式选择永远优先
- **模型载入按钮**：模型选择器选 provider 后点"载入"，实时拉取该 provider 当前可用模型（绕过宿主目录的惰性载入）
- **保存即生效**：保存工作区模型后，该工作区下所有已打开会话立即切换到新模型

### 设置入口

- 设置 → **工作区设置** 页：工作区列表 + 设置摘要 + 编辑表单（改动即保存）
- **右键工作区行 → "工作区设置"**：直入该工作区设置对话框（带图标，与原生菜单项同规格）

### 最近对话

- 工作区区块最上面内嵌"**最近对话**"模块：全局视角列出最新五次对话（跨工作区、按最后活动时间），每行只显标题前 10 字，点击直接打开对应会话；标题行右侧"收起"按钮可折叠列表；随侧栏滚动自然跟随

### 工作区层级

- 把一个工作区行**拖到**另一个工作区行上，即成为其子工作区（最多 5 层）：子行按层级缩进，并**自动排到父工作区下方**
- **折叠跟随 DSH 原生**：点父工作区行收起（或展开）时，虚拟子级一并收起/展开，不需要额外操作
- 右键子工作区选"**移出父工作区**"即可解除，整棵子树回到原位
- 纯显示层级：**磁盘路径、会话归属全部不变**，解除映射即恢复平铺
- 仅原生"工作区"视图生效；"文件夹浏览"模式暂不支持
- 拖放建立层级时接管了原生"工作区拖动排序"这一手势，会话拖动排序不受影响

### 虚拟文件夹

- 右键工作区行 → **新建文件夹**：直接进入改名（Enter 保存、Esc 取消，之后双击名字也能改）
- 把会话行**拖到文件夹头**上即归入该文件夹；拖回**工作区头**即移出
- **嵌套文件夹**：右键文件夹头（或悬停点 **＋**）在该文件夹下建子文件夹，最多 5 层；子文件夹按层级缩进，跟随父文件夹折叠
- 点文件夹头折叠/展开其中的会话（连同子文件夹一起收起）；悬停文件夹头右侧 **✕** 删除文件夹（只解散分组，**不会删除任何会话**，子文件夹提升为顶层）
- 新建的文件夹头与 DSH 原生工作区行同款外观：同高、同配色、同圆角、同字号；平时显示文件夹图标，鼠标悬停切成展开三角（原生同款交互）；新建/删除按钮也在悬停时出现
- 点父行折叠/展开工作区时，新建的文件夹会跟着一起收起/展开

## 安装

需要 DSH `>=0.2.2-rc.5 <0.3.0-0`（Web UI + 插件支持）。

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
{ "sortWorkspaces": true, "sortSessions": true }
```

关闭某个开关即恢复该维度原生手动排序。每工作区会话设置存储于 `$DSH_HOME/storages/workspace-change/settings.json`。

## 架构

| 文件 | 职责 |
|------|------|
| `index.js` | 宿主半：JSON 存储（原子落盘）、`/api/workspace-change/{catalog,save,load-models,hierarchy,folders}` 路由、`agent/created` 继承（preset/权限经公共 setter，模型经 Agent 级请求覆盖 + `model/selection` 事件）、保存后已开会话切模型、层级校验（自引用/成环/5 层深度）、文件夹校验与归属 |
| `client.js` | 客户端半：活跃度排序（G1/G2，输入驱动）、settings.section 设置页、contextMenus 菜单贡献 + contextMenu.icon 图标、shell.overlay 自绘对话框、虚拟父子层级（缩进、CSS order 排序、跟随原生 `aria-expanded` 折叠、自定义 MIME 拖放）、虚拟文件夹（文件夹头、会话归组、折叠/改名/删除） |
| `cordis.patch.yml` | bundle patch（profile 插件树插入） |
| `test/` | 离线检查（排序、宿主半、层级映射/顺序/调度器、包元数据；另有需要 jsdom 的可选 DOM 冒烟） |

设计原则：只走公开 service 命令与 slot 契约（`ctx.workspaces`、`ctx.sessions`、`ctx.slots`、`ctx.contextMenus`、`ctx.llm.listModels`、`agentPresets`、`permissionPresets`），全部服务防御式取用；会话日志保持权威，插件只写标准事件。

## 离线检查

```sh
node --check client.js && node --check index.js
node test/package.check.mjs     # 包元数据：无 BOM / JSON 可解析 / 版本一致 / files 齐全（无依赖）
node test/sort.check.mjs        # 排序算法（无依赖）
node test/host.check.mjs        # 宿主半纯函数（无依赖）
node test/hierarchy.check.mjs   # 层级映射、显示顺序、帧调度器（无依赖）
node test/folders.check.mjs     # 文件夹清洗、会话归组顺序、折叠隐藏（无依赖）
WSC_JSDOM=<jsdom 目录> node test/hierarchy.dom.mjs   # 可选 DOM 冒烟（需要 jsdom）
```

## 许可证

[MIT](LICENSE) © CuillaUI

## 插件市场收录声明

This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information.
