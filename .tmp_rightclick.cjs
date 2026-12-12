const fs = require('fs');
const path = 'D:\\Programs\\agent-skill\\dsh-workspace-change\\client.js';
const text = fs.readFileSync(path, 'utf8');
const lines = text.split('\r\n');

// 找到包含 'pointerleave' 的行（在 bindRecentMarquees 内）
let pointerLeaveIdx = -1;
for (let i = 0; i < lines.length; i++) {
  if (lines[i].includes("row.addEventListener('pointerleave'")) { pointerLeaveIdx = i; break; }
}
if (pointerLeaveIdx === -1) { console.log('POINTERLEAVE LINE NOT FOUND'); process.exit(1); }

// 向下找到下一个单独的 '        })'（pointerleave 回调结束），在其后插入 contextmenu 监听
let insertIdx = -1;
for (let i = pointerLeaveIdx + 1; i < lines.length; i++) {
  if (lines[i] === '        })') { insertIdx = i; break; }
}
if (insertIdx === -1) { console.log('INSERT POINT NOT FOUND'); process.exit(1); }

const contextMenuBlock = [
  '        row.addEventListener(\'contextmenu\', (event) => { // 最近对话行右键：把事件派发到同 id 的原生会话行，复用宿主右键菜单',
  '          event.preventDefault() // 不弹浏览器默认菜单',
  '          const sessionId = row.getAttribute(\'data-id\') // 最近对话行上的会话 id',
  '          const nativeRow = document.querySelector(`[data-row-key="session:${sessionId}"]`) // 宿主原生会话行',
  '          if (nativeRow !== null) { // 原生行在场：派发 contextmenu，宿主菜单随之弹出',
  '            nativeRow.dispatchEvent(new MouseEvent(\'contextmenu\', {',
  '              bubbles: true, // 向上冒泡到宿主监听器',
  '              cancelable: true,',
  '              button: 2, // 右键',
  '              buttons: 2, // 右键按下',
  '              clientX: event.clientX, // 保持鼠标位置',
  '              clientY: event.clientY,',
  '              view: window,',
  '            }))',
  '          }',
  '        })',
];

lines.splice(insertIdx + 1, 0, ...contextMenuBlock);
fs.writeFileSync(path, lines.join('\r\n'), 'utf8');
console.log('RIGHT-CLICK PATCH APPLIED at line', insertIdx + 1);
