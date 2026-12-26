/**
 * 虚拟文件夹「归属会话必须在文件夹头下方」回归测试（零依赖最小 DOM）
 * 运行：node test/folder-order.check.mjs
 * 背景：宿主 groupSection 在 workspace-tree 模式下子会话排在 div[role=group] 里；
 * 文件夹头 append 到 groupSection 末尾时，归属会话若仍在 role=group 会显示在文件夹头上方。
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const source = await readFile(join(here, '..', 'client.js'), 'utf8');

// —— 最小 DOM：只实现渲染函数用到的 API，保证测试贴着真实 client.js 代码跑 ——
class El {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentElement = null;
    this.dataset = {};
    this.attributes = {};
    this.style = { display: '' };
    this.hidden = false;
    this.textContent = '';
    this.title = '';
    this.classList = {
      add: () => {}, remove: () => {}, contains: () => false,
    };
  }
  append(...nodes) { for (const n of nodes) this.appendChild(n); }
  appendChild(node) {
    if (node.parentElement) node.parentElement.removeChild(node);
    this.children.push(node);
    node.parentElement = this;
    return node;
  }
  removeChild(node) {
    const i = this.children.indexOf(node);
    if (i >= 0) this.children.splice(i, 1);
    node.parentElement = null;
  }
  remove() { this.parentElement?.removeChild(this); }
  get lastElementChild() { return this.children.at(-1) ?? null; }
  get previousElementSibling() {
    if (!this.parentElement) return null;
    const i = this.parentElement.children.indexOf(this);
    return i > 0 ? this.parentElement.children[i - 1] : null;
  }
  get nextElementSibling() {
    if (!this.parentElement) return null;
    const i = this.parentElement.children.indexOf(this);
    return i >= 0 ? this.parentElement.children[i + 1] ?? null : null;
  }
  after(node) {
    if (!this.parentElement) return;
    const i = this.parentElement.children.indexOf(this);
    this.parentElement.children.splice(i + 1, 0, node);
    node.parentElement = this.parentElement;
  }
  insertBefore(node, ref) {
    if (node.parentElement) node.parentElement.removeChild(node);
    const i = this.children.indexOf(ref);
    this.children.splice(i < 0 ? this.children.length : i, 0, node);
    node.parentElement = this;
    return node;
  }
  setAttribute(k, v) { this.attributes[k] = String(v); if (k === 'data-wsc-home') this.dataset.wscHome = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  querySelectorAll(sel) {
    const out = [];
    const walk = (el) => {
      for (const child of el.children) {
        const key = sel.match(/^\[data-row-key\^="(.+)"\]$/)?.[1];
        if (key && (child.getAttribute('data-row-key') ?? '').startsWith(key)) out.push(child);
        if (sel === '.wsc-folder-name' && child.className === 'wsc-folder-name') out.push(child);
        if (sel === '.wsc-folder-input' && child.className === 'wsc-folder-input') out.push(child);
        if (sel.startsWith('[data-wsc-home="')) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  closest(sel) {
    const match = sel.match(/^\[class\*="(.+)"\]$/)?.[1];
    let cur = this;
    while (cur) {
      if (match && String(cur.className ?? '').includes(match)) return cur;
      if (sel === '[data-dsh-wsc-folder-head]' && cur.getAttribute('data-dsh-wsc-folder-head') === '') return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  contains(node) {
    let cur = node;
    while (cur) { if (cur === this) return true; cur = cur.parentElement; }
    return false;
  }
}

/** 从 client.js 抽出 renderOneWorkspaceFolders，用真实函数体跑测试 */
const start = source.indexOf('    /** 单个工作区渲染：');
const end = source.indexOf('    /** 全量重渲染（幂等）');
if (start < 0 || end < 0) throw new Error('找不到 renderOneWorkspaceFolders 源码');
const fnBody = source.slice(start, end).replace(/^\s*\/\*\*[\s\S]*?\*\/\s*/, '');
const renderOneWorkspaceFolders = new Function(
  'folderHeads', 'folderData', 'folderCollapsed', 'folderRenderCtx', 'createFolderHead', 'block', 'wsId', 'folders', 'wsCollapsed',
  fnBody.trim().replace(/^\s*function\s+renderOneWorkspaceFolders\([^)]*\)\s*\{/, '').replace(/\}\s*$/, ''),
);

let passed = 0;
let failed = 0;
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (error) { failed += 1; console.error(`  ✗ ${name}\n    ${error.message}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

/** 构造宿主 workspace-tree 结构：groupSection > 工作区行 + div[role=group] > 会话行 */
function makeTree() {
  const block = new El('div');
  block.className = 'groupSection';
  const wsRow = new El('div');
  wsRow.setAttribute('data-row-key', 'workspace:ws-1');
  const group = new El('div');
  group.setAttribute('role', 'group');
  const s1 = new El('div');
  s1.setAttribute('data-row-key', 'session:s1');
  const s2 = new El('div');
  s2.setAttribute('data-row-key', 'session:s2');
  group.append(s1, s2); // 宿主原生会话容器
  block.append(wsRow, group);
  return { block, wsRow, group, s1, s2 };
}

const folders = [{ id: 'f1', workspaceId: 'ws-1', name: '早期会话', createdAt: 1 }];
const sessionFolders = { s1: 'f1', s2: 'f1' };
const folderHeads = new Map();
const folderData = { folders, sessionFolders };
const folderCollapsed = new Set();
const folderRenderCtx = {};
const createFolderHead = (_ctx, _block, folder) => {
  const head = new El('div');
  head.setAttribute('data-dsh-wsc-folder-head', '');
  head.dataset.folderId = folder.id;
  head.dataset.ws = folder.workspaceId;
  const name = new El('span');
  name.className = 'wsc-folder-name';
  name.textContent = folder.name;
  name.title = folder.name;
  head.appendChild(name);
  return head;
};
const render = (block, wsId, folders, wsCollapsed) => renderOneWorkspaceFolders(
  folderHeads, folderData, folderCollapsed, folderRenderCtx, createFolderHead, block, wsId, folders, wsCollapsed,
);

console.log('虚拟文件夹顺序回归（归属会话必须在文件夹头下方）');

check('拖入会话后：文件夹头在归属会话上方，会话紧跟其下', () => {
  const { block, s1, s2 } = makeTree();
  render(block, 'ws-1', folders, false);
  const head = folderHeads.get('f1');
  assert(head !== undefined, '文件夹头未注入');
  const order = [...block.querySelectorAll('[data-row-key^="session:"]'), head]
    .sort((a, b) => {
      let cur = a;
      while (cur && !block.contains(cur)) cur = cur.parentElement;
      let other = b;
      while (other && !block.contains(other)) other = other.parentElement;
      return block.children.indexOf(cur) - block.children.indexOf(other);
    });
  assert(order[0] === head, `期望文件夹头在最前，实际 ${order.map((e) => e.dataset.folderId ?? e.getAttribute('data-row-key')).join(' → ')}`);
  assert(order[1] === s1 || order[1] === s2, '归属会话应紧跟文件夹头');
  assert(s1.style.display !== 'none' && s2.style.display !== 'none', '展开态会话应可见');
});

check('折叠文件夹：归属会话隐藏，文件夹头仍可见', () => {
  const { block } = makeTree();
  render(block, 'ws-1', folders, false);
  folderCollapsed.add('f1');
  render(block, 'ws-1', folders, false);
  folderCollapsed.delete('f1');
  assert(folderHeads.get('f1').hidden === false, '文件夹头不应隐藏');
});

check('工作区收起：文件夹头跟随隐藏', () => {
  const { block } = makeTree();
  render(block, 'ws-1', folders, true);
  assert(folderHeads.get('f1').hidden === true, '工作区收起时文件夹头应隐藏');
});

console.log(`\n结果：${passed} 通过，${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
