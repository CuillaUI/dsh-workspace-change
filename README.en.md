---
display_name: DSH Workspace Change
display_name_en: DSH Workspace Change
description_zh: DSH 工作区插件：按活跃度自动排序工作区（子目录活跃度上卷），支持每工作区默认设置与右键设置入口。
description_en: Sorts DSH workspaces by activity with child activity rolled up, plus per-workspace defaults and a right-click settings shortcut.
author: CuillaUI
homepage: cuillaui.github.io
---

# DSH Workspace Change

![Feature overview](docs/images/00-banner.png)

A workspace plugin for DSH (DeepSeek Harness): **one plugin for the whole workspace** — automatic sorting + per-workspace session defaults + right-click access.

Community plugin, not an official DeepSeek AI product.

[中文文档](README.md)

## Screenshots

![Five UI screenshots](docs/images/03-screenshots-gallery.png)

## Features

### Automatic workspace sorting (activity-driven)

- **Workspace order**: descending by "activity" — sort key = `max(workspace creation time, latest session activity in the workspace)`, and a **parent derived from the on-disk path inherits the activity of all its child workspaces** (a busy child lifts its parent; e.g. activity in `D:\Programs\agent-skill\dsh-workspace-change` lifts `agent-skill`). The most recently created or most recently active workspace rises to the top (an old workspace with a fresh session also goes to the top).
- **Blank placeholders are not activity**: a blank placeholder session created by DSH does not count toward workspace activity.
- **Input-driven, non-intrusive**: the list stays still while loading or opening a session (so you can reliably pick one); rising unlocks after typing or real session activity, and re-locks after 30 seconds of no input.
- In-group session order and workspace-tree nesting use DSH 0.3.0-rc.2 native capabilities (view options: groupBy=workspace-tree, orderBy=updated).

### Per-workspace session defaults

- **Mode (agent preset)** / **permission preset** / **model + reasoning effort**, saved per workspace (keyed by canonical path, so renaming a workspace keeps the settings).
- New blank sessions in that workspace inherit all defaults; an explicit choice inside a session always wins.
- **Load models button**: pick a provider in the model selector and click "Load" to fetch that provider's currently available models in real time (bypassing the host's lazy catalog).
- **Saves take effect immediately**: after saving a workspace model, all already-open sessions in that workspace switch to the new model at once.

### Settings entry

- Settings → **Workspace Settings** page: workspace list + settings summary + edit form (changes save as you go).
- **Right-click a workspace row → "Workspace Settings"**: jump straight into that workspace's settings dialog (with an icon, same spec as native menu items).

### Recent conversations

- A "**Recent conversations**" module is embedded at the top of the workspace block: a global view of the five most recent conversations (across workspaces, by last activity). Each row shows only the first 10 characters of the title; click to open the session directly. A "collapse" button on the title row folds the list; it scrolls naturally with the sidebar.
- Read-only shortcut area: it does not change conversations' directory ownership or workspace grouping.

## Installation

Requires DSH `>=0.2.2-rc.5 <0.4.0-0` (Web UI + plugin support).

```sh
dsh plugin --profile web add dsh-workspace-change
```

Or install from GitHub source (optional, no npm package needed):

```sh
dsh plugin --profile web add github:CuillaUI/dsh-workspace-change
```

After installing, restart DSH (fully exit and reopen the Desktop app) and hard-refresh the browser once.

## Usage

1. **Sorting**: no action needed — workspaces/sessions arrange themselves automatically after creation or activity (takes effect once you type).
2. **Configure a workspace**: right-click a workspace row → Workspace Settings → pick mode/permission/model → save.
3. **Verify inheritance**: create a new session in that workspace; the composer should show the workspace's chosen model automatically.

## Configuration

Plugin settings are stored in the localStorage key `dsh-workspace-change:config:v1`:

```json
{ "sortWorkspaces": true }
```

Turning `sortWorkspaces` off restores native manual workspace ordering. Per-workspace session settings are stored in `$DSH_HOME/storages/workspace-change/settings.json`.

## Architecture

| File | Role |
|------|------|
| `index.js` | Host half: JSON storage (atomic writes), `/api/workspace-change/{catalog,save,load-models}` routes, `agent/created` inheritance (preset/permission via public setters, model via Agent-scoped request override + `model/selection` event), switching already-open sessions to the new model after save |
| `client.js` | Client half: workspace activity sorting (with on-disk path activity rollup, input-driven), `settings.section` settings page, `contextMenus` contribution + `contextMenu.icon`, `shell.overlay` custom dialog, recent-conversations module |
| `cordis.patch.yml` | Bundle patch (inserted into the profile plugin tree) |
| `test/` | Offline checks (sorting, host-half, package metadata) |

Design principle: only public service commands and slot contracts (`ctx.workspaces`, `ctx.sessions`, `ctx.slots`, `ctx.contextMenus`, `ctx.llm.listModels`, `agentPresets`, `permissionPresets`), all services accessed defensively; the session log stays authoritative, and the plugin only writes standard events.

## Offline checks

```sh
node --check client.js && node --check index.js
node test/package.check.mjs      # package metadata: no BOM, valid JSON, version/files consistency
node test/sort.check.mjs         # sorting algorithm (no dependencies)
node test/host.check.mjs         # host-half pure functions (no dependencies)
```

## License

[MIT](LICENSE) © CuillaUI

## Marketplace listing statement

This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information.
