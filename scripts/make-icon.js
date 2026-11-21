// Draws the Meeting Room icon and saves it as assets/icon.ico (+ icon.png).
// Run once with: npx electron scripts/make-icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const SIZE = 256;
const html = `<!doctype html><html style="overflow:hidden"><body style="margin:0;background:transparent;overflow:hidden"><style>::-webkit-scrollbar{display:none}svg{display:block}</style>
<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 256 256">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2e2e2a"/><stop offset="1" stop-color="#161615"/></linearGradient></defs>
  <rect x="8" y="8" width="240" height="240" rx="56" fill="url(#g)"/>
  <circle cx="92" cy="128" r="46" fill="#d97757"/>
  <circle cx="164" cy="128" r="46" fill="#10a37f" fill-opacity="0.92"/>
  <path d="M128 92a46 46 0 0 1 0 72a46 46 0 0 1 0-72z" fill="#ffffff" fill-opacity="0.9"/>
</svg></body></html>`;

// ICO files can hold a PNG directly (Windows Vista+).
function pngToIco(png) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(1, 4);
  const entry = Buffer.alloc(16);
  entry.writeUInt8(0, 0); entry.writeUInt8(0, 1); // 0 = 256px
  entry.writeUInt8(0, 2); entry.writeUInt8(0, 3);
  entry.writeUInt16LE(1, 4); entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(png.length, 8); entry.writeUInt32LE(6 + 16, 12);
  return Buffer.concat([header, entry, png]);
}

app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: SIZE, height: SIZE, show: false, transparent: true, frame: false, useContentSize: true, webPreferences: { offscreen: true } });
  await w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  await new Promise((r) => setTimeout(r, 300));
  const png = (await w.webContents.capturePage({ x: 0, y: 0, width: SIZE, height: SIZE })).resize({ width: SIZE, height: SIZE }).toPNG();
  const out = path.join(__dirname, '..', 'assets');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'icon.png'), png);
  fs.writeFileSync(path.join(out, 'icon.ico'), pngToIco(png));
  console.log('Wrote assets/icon.ico');
  app.quit();
});
