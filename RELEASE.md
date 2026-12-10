# 发版流程

本插件的发布链路已全部打通，今后每次发版按本文执行。**网页端无需人工批准**：npm 发布后几分钟内自动生效，各市场靠 GitHub 推送自动同步。

## 一、发版要同步的三处

| 顺序 | 地方 | 动作 | 触发方式 |
|---|---|---|---|
| 1 | 本地代码 | 改代码 → 版本号 +0.0.1 → CHANGELOG 追加 → 备份 | 手动（AGENTS.md 规则） |
| 2 | npm | `npm publish` → 等几分钟 → 验证 latest | 手动执行命令，自动生效 |
| 3 | GitHub + 各市场 | commit + push → 市场自动重新扫描 | push 一次，下游全自动 |

真正的手工动作只有两个：本地改 + `npm publish`。GitHub 一 push，awesome-dsh-plugin、dsh-plugin.org、dsh-m 社区目录都在下一次刷新自动跟上，无需重新投稿。

## 二、发版步骤（逐条执行）

### 步骤 1：改代码与版本号（本地）

1. 备份镜像到 `D:\Programs\_backup\`（坑：Programs 后是「反斜杠+下划线」再接 backup），跑一次 prune 预览。
2. 改代码，每行新增/修改加中文注释。
3. 版本号 +0.0.1，同步三个文件：`package.json` 的 `version`、`VERSION`、`CHANGELOG.md` 顶部追加一行（YYYY-MM-DD HH:mm 北京时间 + 工作概要）。
4. 自检：`node --check client.js && node --check index.js`、`node test/package.check.mjs`、`node test/sort.check.mjs`、`node test/host.check.mjs`、`node test/hierarchy.check.mjs`、`node test/folders.check.mjs`、`npm pack --dry-run`；改了层级/文件夹渲染再跑一次 DOM 冒烟 `WSC_JSDOM=<jsdom 目录> node test/hierarchy.dom.mjs`（需要 jsdom，仓库不装依赖）。
   - **坑（2026-12-10 踩过）**：不要用 PowerShell 的 `Set-Content` / `Out-File` 改 `package.json`、`VERSION` —— Windows PowerShell 5.1 的 `-Encoding UTF8` 会写入 BOM，DSH 解析 JSON 直接报 `Unexpected token '﻿'`，插件显示"包不可用"且完全不加载（侧栏无层级、拖放无反应）。要改就用编辑工具，或 `[System.IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding($false)))`。
5. 同步本机 DSH 安装副本：profile 用 `file:D:/Programs/agent-skill/dsh-workspace-change` 依赖，pnpm hoisted 会**复制一份**到 `C:\Users\zuime\.dsh\profiles\desktop\node_modules\dsh-workspace-change\`。改完要一起覆盖（`client.js`、`index.js`、`package.json`、`README.md`），逐文件比对 SHA256 一致后再重启 DSH 验证。
6. 回退预案：出问题就**两处同时**换回（仓库 `git reset --hard <上一个好提交>` + 安装副本覆盖），只改一处重启后仍加载旧代码。

### 步骤 1.5：发布前验收（本机）

重启 DSH 后逐条确认：插件页显示运行中（不是"包不可用"）、侧栏层级缩进/顺序正确、拖放能建立父子、点父行能连带收起、右键能解除、重启后关系仍在。

### 步骤 2：发布到 npm

```sh
cd D:\Programs\agent-skill\dsh-workspace-change
npm whoami                      # 确认登录（显示 cuillaui）
npm publish --prefer-online     # 发布
```

首次发布新包时 registry 会短暂显示 `0.0.0-stage` 占位符，属正常处理延迟，几分钟后真实版本自动挂上，**无需网页批准**。验证生效：

```sh
npm view dsh-workspace-change version --prefer-online    # 应输出新版本号
```

或查 registry：`curl -s https://registry.npmjs.org/dsh-workspace-change`，确认 `dist-tags.latest` 等于新版本、tarball 可下载（HTTP 200）。

### 步骤 3：提交并推送到 GitHub

```sh
git add -A
git commit -m "chore: release vX.Y.Z"
GH_TOKEN=$(gh auth token) git push origin main
```

注意：本机没有配置 git 全局身份，已在仓库内设过 `user.name=CuillaUI` / `user.email=cuillaui@users.noreply.github.com`；push 用 `GH_TOKEN=$(gh auth token) git push` 注入 gh 凭据，不改全局配置。网络偶发 Connection reset，重试 2-3 次即可。

push 后各市场自动同步，无需再投 PR 或开 issue。

## 三、npm token 说明

- 当前 token：Granular Access Token，`dsh-workspace-change-publish2`，权限 All packages + Read and write (publish and stage)，本机存于 `~/.npmrc`。
- All packages 全局权限，可发布账号下任意包，不要外泄。
- 当前 npm CLI 10.9.9，`npm stage` 子命令不可用（需 11.15+）；本插件当前发布流程不依赖 stage，直接 `npm publish` 即可。
- 若某次 `npm publish` 报 `E409 Cannot publish over previously staged version`，说明该版本进了 staged 审核队列，要么在 npmjs.com 包页面点 Approve（需 2FA），要么换个新版本号重发。

## 四、各市场收录状态

| 市场 | 机制 | 当前状态 |
|---|---|---|
| awesome-dsh-plugin | PR #21910 投稿，CI + 维护者核对 | 已投稿，待合并；合并后自动进 format-1 索引，下游全跟进 |
| dsh-plugin.org | 扫 GitHub `dsh-plugin` topic + README 授权声明 | 已打 topic + 已补声明，等下个刷新周期收录 |
| dsh-m 社区目录 | 同步 awesome-dsh-plugin 上游 | 待 awesome 收录后自动出现 |
| DSH 内置 Plugin Hub | 只列有 npm 包的插件 | 已发 npm，具备条件 |

## 五、发布后验收清单

- [ ] `npm view dsh-workspace-change version` = 新版本
- [ ] registry `dist-tags.latest` = 新版本，tarball HTTP 200
- [ ] `git ls-remote origin refs/heads/main` = 本地 HEAD
- [ ] CHANGELOG 顶部有本次记录
- [ ] `VERSION` 与 `package.json` 版本一致
