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

### Archived session management (ported from archive-manager)

- **Settings → Workspace Settings → Session Archive**: a single settings entry with first-level tabs; dual tabs for archived/active sessions with counts — search (title), favorites-only filter, star to favorite/unfavorite, restore, archive, permanent delete (with confirmation)
- **Idle cleanup**: set idle days → preview candidates → batch archive (favorites/current/open/running/pending-interaction sessions are protected)
- **Orphaned subagent cleanup**: detect subagents whose parent session was deleted; one-click cleanup
- **Rebuild list cache**: rebuild session titles and other list metadata on demand
- **Sidebar shortcuts**: session right-click → favorite / archive / copy session ID / delete; workspace right-click → archive workspace (hide) / restore / copy folder path
- **Favorite stars**: a ☆/★ star at the end of each sidebar session row; click to toggle

### Per-workspace session defaults

- **Mode (agent preset)** / **permission preset** / **model + reasoning effort**, saved per workspace (keyed by canonical path, so renaming a workspace keeps the settings).
- New blank sessions in that workspace inherit all defaults; an explicit choice inside a session always wins.
- **Load models button**: pick a provider in the model selector and click "Load" to fetch that provider's currently available models in real time (bypassing the host's lazy catalog).
- **Saves take effect immediately**: after saving a workspace model, all already-open sessions in that workspace switch to the new model at once.
- **Edit folder path**: change the "Folder path" field in the edit form (for example after renaming the on-disk directory from ViNote to ReelEcho). Saving migrates that workspace's session logs and session directory with full history preserved; restart DSH to apply.
- **Merge on path conflict**: if the new path already belongs to another workspace (for example MakenoteMD → SnapMD), confirm to merge all sessions of the current workspace into the target workspace and delete the current workspace; restart DSH to apply.

### Settings entry

- Settings → **Workspace Settings** page (the only settings entry): first-level tabs for **Workspace Settings** (workspace list + summary + edit form, changes save on submit) and **Session Archive** (archive/restore/delete, idle cleanup, orphan cleanup, cache rebuild).
- **Right-click a workspace row → "Workspace Settings"**: jump straight into that workspace's settings dialog (with an icon, same spec as native menu items).

### Recent conversations

- A "**Recent conversations**" module is embedded at the top of the workspace block: a global view of the five most recent conversations (across workspaces, by last activity). Each row shows only the first 10 characters of the title; click to open the session directly. A "collapse" button on the title row folds the list; it scrolls naturally with the sidebar.

### Move a session to another workspace

- **Right-click a session row** → "**Move to workspace…**": opens a picker of workspace directories — the workspace the session currently lives in is shown **bold with a colored border and a √ badge**; click another workspace to move it there.
- A move is a **full-history migration**: a session's directory is fixed at creation, so the plugin copies the whole conversation into a new session in the target workspace (new session id, full history and title preserved) and archives the original; when the target directory equals the session's starting directory it is attached directly with no copy.
- Sessions with running work, subagent sessions, blank sessions and archived sessions cannot be moved; the moved session appears in the sidebar immediately (no refresh needed).
- Read-only shortcut area: it does not change conversations' directory ownership or workspace grouping.

### Sidebar navigation collapse

- The "Global panels" navigation area at the top of the sidebar (task workbench / plugins / automation tasks / schedules / running tasks / pending / context insights / code review / skill center / Purge / more… — every plugin contributes its launcher there) can be collapsed with a toggle injected at the top of the list: "Collapse navigation".
- When collapsed, the whole navigation block is hidden (the toggle stays), giving the vertical space back to the workspace list; the collapse state persists across restarts (localStorage key `dsh-workspace-change:navCollapse:v1`).
- The toggle re-injects itself if the host re-renders the list, and the plugin cleans up both the button and its stylesheet on unload.

### Virtual folders (session tuck-away)

- **Right-click a workspace row** → "New folder": a purely virtual folder (nothing on disk, no workspace registered); a session's cwd and disk path never change
- **Drag older sessions onto a folder header** to tuck them into the group; **drag back onto the workspace header** to take them out; click the header to **collapse** (tucked sessions hide, the workspace list gets shorter), **double-click the name to rename**, hover **✕ to delete** (sessions return to ungrouped)
- Sessions inside a folder sink below that workspace's freshest sessions (display-layer order only); the collapse state persists across restarts (localStorage key `dsh-workspace-change:folderCollapse:v1`)
- Folder headers match the native row look; they hide together with a collapsed workspace and re-inject after host re-renders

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

Turning `sortWorkspaces` off restores native manual workspace ordering. Per-workspace session settings are stored in `$DSH_HOME/storages/workspace-change/settings.json`. The sidebar navigation collapse state is stored in the localStorage key `dsh-workspace-change:navCollapse:v1` (`{ "collapsed": true }`).

## Architecture

| File | Role |
|------|------|
| `index.js` | Host half: JSON storage (atomic writes), `/api/workspace-change/{catalog,save,load-models,move-session,organize,favorites,hidden-workspaces,orphans,cache-rebuild,open-path}` routes, `agent/created` inheritance (preset/permission via public setters, model via Agent-scoped request override + `model/selection` event), model catalog via `modelController.catalog()` (fallback `sessionController.modelCatalog()`), batch archive/restore/delete, orphan detection, cache rebuild |
| `client.js` | Client half: workspace activity sorting (with on-disk path activity rollup, input-driven), recent-conversations module, sidebar navigation collapse toggle (attribute-driven CSS, persisted in localStorage), single `settings.section` page with Workspace Settings / Session Archive tabs, `contextMenus` contribution + `contextMenu.icon`, `shell.overlay` custom dialogs, favorite stars, workspace path badges |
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
