# 投稿 awesome-dsh-plugin 操作说明

本目录的 `CuillaUI__dsh-workspace-change.yml` 是投稿 awesome-dsh-plugin 社区目录的完整文件，一次投稿只有这一个文件。

## 投稿步骤

1. fork `awesome-dsh-plugin/awesome-dsh-plugin` 到自己的 GitHub 账号。
2. 在 fork 的仓库里新建 `data/plugins/CuillaUI__dsh-workspace-change.yml`，内容直接复制本文件。
3. 本地自查（可选，跑的就是 CI 那套校验）：
   ```sh
   cd awesome-dsh-plugin
   npm ci && node scripts/generate-readme.mjs
   ```
4. 开 PR 到上游 `main`，等 CI 绿 + 维护者读码核对描述后合并。合并后网站自动重建，无需改 README。

## 投稿文件为什么这样写

- `url` 用仓库地址原样（GitHub 显示的地址），CI 自动检查。
- `name` 用 `owner/repo`，作为列表链接文字。
- `category: usage` —— 插件改的是工作区/会话列表的排列与默认设置，属使用体验类。
- 描述一句话说功能、以句号结尾、无营销词与夸大数字；英文含冒号+空格已加单引号（YAML 必需）。
- `icon` 指向 GitHub raw 托管的位图 PNG（市场 tile 只收 png/jpg/jpeg/webp，SVG 会被拒）。

## 插件仓库已满足的收录硬门槛

- `package.json` 声明 `dsh.bundle.patch: ./cordis.patch.yml`（不是只有 `dsh.client`）。
- 仓库根有 `cordis.patch.yml`，含真实的 `- insert: [{id, name}]`。
- 仓库有真实可运行代码（`index.js` / `client.js` + 离线测试），非占位/README-only。
- 仓库创建满 1 天，`dsh-plugin` topic 已在仓库设置中添加。
- `package.json` 的 `repository` 字段指回本仓库（npm 包与条目自动关联）。

## 提 PR 前再确认

- 仓库 Settings 里 `dsh-plugin` topic 已勾选（贡献指南强制项）。
- 如发过 npm 包，`registry.npmjs.org/dsh-workspace-change` 的 `dist-tags.latest` 与 `dist.tarball` 均可下载。
