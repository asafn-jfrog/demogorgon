import { app, BrowserWindow } from 'electron';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));

let controllerWin: BrowserWindow | null = null;

function createControllerWindow() {
  controllerWin = new BrowserWindow({
    width: 900,
    height: 700,
    title: 'agent_humanoide — Controller',
    backgroundColor: '#0f1115',
    webPreferences: {
      preload: resolve(__dirname, '../preload/controller.js'),
      contextIsolation: true,
      sandbox: false,
    },
  });

  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) {
    controllerWin.loadURL(`${devUrl}/controller/index.html`);
  } else {
    controllerWin.loadFile(resolve(__dirname, '../renderer/controller/index.html'));
  }
}

app.whenReady().then(() => {
  createControllerWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createControllerWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
