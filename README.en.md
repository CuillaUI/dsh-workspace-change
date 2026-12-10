---
display_name: DSH Workspace Change
display_name_en: DSH Workspace Change
description_zh: DSH 工作区插件：按活跃度自动排序工作区与会话，支持每工作区默认设置与右键设置入口。
description_en: Sorts DSH workspaces and sessions by activity, with per-workspace defaults and a right-click settings shortcut.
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

### Automatic sorting (activity-driven)

- **Workspace order**: descending by "activity" — sort key = `max(workspace creation time, latest session activity in the workspace)`. The most recently created or most recently active workspace rises to the top (an old workspace with a fresh session also goes to the top).
- **In-group session order**: sessions inside each workspace are sorted by last activity, newest first; switching the view to "manual" mode is corrected back to time order as well.
- **Input-driven, non-intrusive**: the list stays still while loading or opening a session (so you can reliably pick one); rising unlocks only after you start typing, and re-locks after 30 seconds of no input.
- Two independent switches (`sortWorkspaces` / `sortSessions`, both on by default).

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

### Workspace hierarchy

- Drag one workspace row **onto** another and it becomes its child (up to 5 levels): the child row is indented to its depth and **moves directly below its parent**.
- **Collapse follows DSH natively**: collapsing a parent row (click it) also collapses its virtual children; expanding brings them back.
- Right-click a child workspace → "**Move out of parent**" to detach it; the whole subtree returns to its original place.
- Display-only: **paths on disk and session ownership never change**; detaching restores the flat list.
- Only the native "Workspaces" view; the folder-browsing view is not supported.
- Dragging a workspace row now builds a hierarchy instead of reordering workspaces; session drag reordering is unaffected.

### Virtual folders

- Right-click a workspace row → **New folder**: it starts in rename mode (Enter saves, Esc cancels; double-click the name later to rename).
- Drag a session row **onto a folder header** to put it in that folder; drag it back onto the **workspace header** to take it out.
- **Nested folders**: right-click a folder header (or hover and click **＋**) to create a subfolder under it, up to 5 levels; subfolders indent by depth and collapse with their parent.
- Click a folder header to collapse/expand its sessions (subfolders collapse too); hover the header and click **✕** to delete the folder (this only dissolves the grouping — **no session is ever deleted**, subfolders are promoted to top level).
- Folder headers match DSH's native workspace rows exactly: same height, colors, corner radius and font size; a folder icon shows by default and turns into the native-style chevron on hover; add/delete buttons also appear on hover.
- Collapsing/expanding the parent workspace collapses/expands the added folders along with it.

## Installation

Requires DSH `>=0.2.2-rc.5 <0.3.0-0` (Web UI + plugin support).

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
{ "sortWorkspaces": true, "sortSessions": true }
```

Turning a switch off restores that dimension's native manual sorting. Per-workspace session settings are stored in `$DSH_HOME/storages/workspace-change/settings.json`.

## Architecture

| File | Role |
|------|------|
| `index.js` | Host half: JSON storage (atomic writes), `/api/workspace-change/{catalog,save,load-models,hierarchy,folders}` routes, `agent/created` inheritance (preset/permission via public setters, model via Agent-scoped request override + `model/selection` event), switching already-open sessions to the new model after save, hierarchy validation (self-reference / cycle / 5-level depth), folder validation and session assignment |
| `client.js` | Client half: activity sorting (G1/G2, input-driven), `settings.section` settings page, `contextMenus` contribution + `contextMenu.icon`, `shell.overlay` custom dialog, virtual workspace hierarchy (indent, CSS-order placement, collapse following the native `aria-expanded`, drag-to-nest with a custom MIME), virtual folders (folder headers, session grouping, collapse/rename/delete) |
| `cordis.patch.yml` | Bundle patch (inserted into the profile plugin tree) |
| `test/` | Offline checks (sorting, host-half, hierarchy mapping/order/scheduler, package metadata; optional jsdom DOM smoke) |

Design principle: only public service commands and slot contracts (`ctx.workspaces`, `ctx.sessions`, `ctx.slots`, `ctx.contextMenus`, `ctx.llm.listModels`, `agentPresets`, `permissionPresets`), all services accessed defensively; the session log stays authoritative, and the plugin only writes standard events.

## Offline checks

```sh
node --check client.js && node --check index.js
node test/package.check.mjs      # package metadata: no BOM, valid JSON, version/files consistency
node test/sort.check.mjs         # sorting algorithm (no dependencies)
node test/host.check.mjs         # host-half pure functions (no dependencies)
node test/hierarchy.check.mjs    # hierarchy mapping, display order, frame scheduler (no dependencies)
node test/folders.check.mjs      # folder cleaning, session grouping order, collapse (no dependencies)
WSC_JSDOM=<dir>/node_modules/jsdom node test/hierarchy.dom.mjs   # optional DOM smoke (needs jsdom)
```

## License

[MIT](LICENSE) © CuillaUI

## Marketplace listing statement

This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information.
