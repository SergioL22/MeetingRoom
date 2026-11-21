// Meeting Room desktop app: starts the room's server on a free port and shows
// it in its own window. Closing the window shuts everything down.
const { app, BrowserWindow, Menu, dialog, shell, nativeTheme } = require('electron');
const path = require('path');
const { buildMenu } = require('./menu');

nativeTheme.themeSource = 'dark'; // dark menus and dialogs where Windows supports it

// Apps opened from a shortcut don't always get the same PATH as a terminal.
// Make sure the folder where npm installs `claude` and `codex` is on it.
if (process.platform === 'win32' && process.env.APPDATA) {
  const npmBin = path.join(process.env.APPDATA, 'npm');
  const parts = (process.env.PATH || '').split(path.delimiter);
  if (!parts.some((p) => p.toLowerCase() === npmBin.toLowerCase())) process.env.PATH = `${npmBin}${path.delimiter}${process.env.PATH}`;
}

const { startServer } = require('./server');

let win;
let serverHandle;

// Only one Meeting Room window: opening the shortcut again focuses it.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.setAppUserModelId('MeetingRoom');
  app.whenReady().then(open).catch((err) => {
    dialog.showErrorBox('Meeting Room', `Couldn't start: ${err.message}`);
    app.quit();
  });
}

async function open() {
  serverHandle = await startServer(0); // any free port
  const origin = new URL(serverHandle.url).origin;

  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 820,
    minHeight: 560,
    title: 'Meeting Room',
    backgroundColor: '#0f1115',
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenu(buildMenu(win, serverHandle.room));
  // The page sets its own <title>; keep the window title simple.
  win.on('page-title-updated', (e) => e.preventDefault());

  // Stay on the room; anything else opens in the normal browser.
  win.webContents.on('will-navigate', (e, url) => {
    if (new URL(url).origin !== origin) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // Right-click menu: spelling suggestions for a misspelled word (Electron's
  // built-in spell checker underlines it), plus the usual edit commands.
  win.webContents.on('context-menu', (_e, params) => {
    const items = [];
    if (params.misspelledWord) {
      const suggestions = (params.dictionarySuggestions || []).slice(0, 5);
      for (const word of suggestions) {
        items.push({ label: word, click: () => win.webContents.replaceMisspelling(word) });
      }
      if (!suggestions.length) items.push({ label: 'No suggestions', enabled: false });
      items.push({
        label: 'Add to dictionary',
        click: () => win.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
      });
      items.push({ type: 'separator' });
    }
    const f = params.editFlags || {};
    if (params.isEditable) {
      items.push(
        { label: 'Cut', role: 'cut', enabled: !!f.canCut },
        { label: 'Copy', role: 'copy', enabled: !!f.canCopy },
        { label: 'Paste', role: 'paste', enabled: !!f.canPaste },
        { type: 'separator' },
        { label: 'Select all', role: 'selectAll' },
      );
    } else if (params.selectionText) {
      items.push({ label: 'Copy', role: 'copy' });
    }
    while (items.length && items[items.length - 1].type === 'separator') items.pop();
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });

  // Don't lose a meeting by accident.
  win.on('close', (e) => {
    if (serverHandle && serverHandle.room.status === 'running') {
      const choice = dialog.showMessageBoxSync(win, {
        type: 'question',
        buttons: ['Keep open', 'Stop meeting and close'],
        defaultId: 0,
        cancelId: 0,
        title: 'Meeting Room',
        message: 'A meeting is still running.',
        detail: 'Closing stops the current turn. Changes from finished turns are already saved as Git checkpoints.',
      });
      if (choice === 0) e.preventDefault();
    }
  });

  win.loadURL(serverHandle.url);
}

app.on('window-all-closed', () => {
  if (serverHandle) serverHandle.close();
  app.quit();
});
