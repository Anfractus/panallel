// Draws the app icon, build/icon.png, from the logo the window shows: a dark
// rounded square with the two panels. Run it with Electron when the logo
// changes: npx electron scripts/icon.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserWindow, app } from 'electron';

const SIZE = 1024;
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'build', 'icon.png');

// The logo is 21 units wide inside a 22-unit box; the icon keeps a margin
// around it, as icons on every system do.
const svg = `<svg xmlns="http://www.w3.org/2000/svg" style="display:block" width="${SIZE}" height="${SIZE}" viewBox="-1.22 -1.22 24.44 24.44">
  <rect x="0.5" y="0.5" width="21" height="21" rx="6.5" fill="#18181b"/>
  <rect x="5.25" y="5.5" width="5" height="11" rx="1.6" fill="#ffffff"/>
  <rect x="12.5" y="6.25" width="3.5" height="9.5" rx="1.2" fill="none" stroke="#ffffff" stroke-width="1.5"/>
</svg>`;
const page = `<!DOCTYPE html><html><body style="margin:0;overflow:hidden;background:transparent">${svg}</body></html>`;

app.disableHardwareAcceleration();
// The app is ready only once this file has run, so nothing waits for it at the top.
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: SIZE,
    height: SIZE,
    frame: false,
    transparent: true,
    useContentSize: true,
    webPreferences: { offscreen: true, javascript: false },
  });
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
  await new Promise((r) => setTimeout(r, 300));
  let image = await win.webContents.capturePage();
  if (image.getSize().width !== SIZE) image = image.resize({ width: SIZE, height: SIZE, quality: 'best' });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, image.toPNG());
  // The corners stay see-through.
  const bitmap = image.toBitmap();
  console.log(`${out}: ${image.getSize().width}x${image.getSize().height}, corner alpha ${bitmap[3]}, middle alpha ${bitmap[(SIZE * (SIZE / 2) + SIZE / 2) * 4 + 3]}`);
  app.quit();
});
