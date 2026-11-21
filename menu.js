// The Meeting Room's menu bar: File · Edit · Meeting · View · Help.
// Actions that change the meeting go through the page's own `api()` helper,
// so the window updates exactly as if you'd clicked the buttons.
const { Menu, dialog, shell, app } = require('electron');
const path = require('path');
const fs = require('fs');

function buildMenu(win, room) {
  const page = (code) => win.webContents.executeJavaScript(code).catch(() => {});
  const call = (endpoint, body = {}) => page(`api(${JSON.stringify(endpoint)}, ${JSON.stringify(body)}).catch((e) => alert(e.message))`);
  const project = () => (room.config && room.config.project) || null;
  const sessionsDir = path.join(__dirname, 'sessions');

  const template = [
    {
      label: '&File',
      submenu: [
        { label: 'New Meeting', accelerator: 'CmdOrCtrl+N', click: () => call('new') },
        {
          label: 'Choose Project Folder…',
          accelerator: 'CmdOrCtrl+O',
          click: async () => {
            const res = await dialog.showOpenDialog(win, { title: 'Choose the project folder', properties: ['openDirectory'] });
            if (res.canceled || !res.filePaths[0]) return;
            const dir = JSON.stringify(res.filePaths[0]);
            if (room.config) {
              dialog.showMessageBox(win, { type: 'info', message: 'Start a new meeting to use this folder.', detail: 'The folder is set for your next meeting (File → New Meeting).' });
            }
            page(`(() => { const f = document.querySelector('#setup'); f.project.value = ${dir}; try { localStorage.setItem('mr.project', ${dir}); } catch {} })()`);
          },
        },
        { type: 'separator' },
        {
          label: 'Open Project in File Explorer',
          click: async () => {
            const p = project() || await page(`document.querySelector('#setup').project.value`);
            if (p && fs.existsSync(p)) shell.openPath(p);
          },
        },
        { label: 'Open Saved Meetings Folder', click: () => { fs.mkdirSync(sessionsDir, { recursive: true }); shell.openPath(sessionsDir); } },
        { type: 'separator' },
        { label: 'Close Window', accelerator: 'CmdOrCtrl+W', click: () => win.close() },
        { label: 'Exit', accelerator: 'Alt+F4', click: () => win.close() },
      ],
    },
    {
      label: '&Edit',
      submenu: [
        { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
        { type: 'separator' },
        { label: 'Jump to Message Box', accelerator: 'CmdOrCtrl+L', click: () => page(`document.querySelector('#say').focus()`) },
      ],
    },
    {
      label: '&Meeting',
      submenu: [
        { label: 'Pause After This Turn', accelerator: 'CmdOrCtrl+Shift+P', click: () => call('pause') },
        { label: 'Stop Now', accelerator: 'CmdOrCtrl+.', click: () => call('stop') },
        { label: 'Continue', accelerator: 'CmdOrCtrl+Enter', click: () => call('continue') },
        { type: 'separator' },
        { label: 'Next: Ask Claude', accelerator: 'CmdOrCtrl+1', click: () => page(`document.querySelector('#sayTo').value = 'claude'`) },
        { label: 'Next: Ask Codex', accelerator: 'CmdOrCtrl+2', click: () => page(`document.querySelector('#sayTo').value = 'codex'`) },
        { label: 'Next: Whoever Is Next', accelerator: 'CmdOrCtrl+0', click: () => page(`document.querySelector('#sayTo').value = ''`) },
        { type: 'separator' },
        { label: 'Check Claude and Codex Are Working…', click: () => checkAgents(win) },
      ],
    },
    {
      label: '&View',
      submenu: [
        { role: 'reload', label: 'Reload Window' },
        { type: 'separator' },
        { role: 'zoomIn', accelerator: 'CmdOrCtrl+=' }, { role: 'zoomOut' }, { role: 'resetZoom' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools', label: 'Developer Tools' },
      ],
    },
    {
      label: '&Help',
      submenu: [
        { label: 'How to Use Meeting Room', click: () => shell.openPath(path.join(__dirname, 'README.md')) },
        { label: 'Open Meeting Room Folder', click: () => shell.openPath(__dirname) },
        { type: 'separator' },
        {
          label: 'About Meeting Room',
          click: () => dialog.showMessageBox(win, {
            type: 'info',
            title: 'About Meeting Room',
            message: `Meeting Room ${app.getVersion()}`,
            detail: 'Claude (Anthropic) and Codex (OpenAI) working together on your projects, while you watch and jump in.\n\nUses your own Claude and ChatGPT plans through the Claude Code and Codex command-line tools.',
          }),
        },
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

// Runs the same health check as `npm run check` and shows the result.
async function checkAgents(win) {
  const { AGENTS, runTurn } = require('./lib/agents');
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meetingroom-check-'));
  const lines = [];
  win.setTitle('Meeting Room · checking Claude and Codex… (about a minute)');
  for (const id of Object.keys(AGENTS)) {
    try {
      const reply = await runTurn(id, 'Health check. Do not use any tools. Reply with exactly: pong', dir, () => {}).promise;
      lines.push(`${AGENTS[id].name}: ${/pong/i.test(reply) ? '✓ working' : 'answered, but unexpectedly'}`);
    } catch (err) {
      lines.push(`${AGENTS[id].name}: ✗ ${err.message}`);
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });
  win.setTitle('Meeting Room');
  dialog.showMessageBox(win, { type: 'info', title: 'Health check', message: 'Claude and Codex', detail: lines.join('\n') });
}

module.exports = { buildMenu };
