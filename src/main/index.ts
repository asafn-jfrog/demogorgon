import { app, BrowserWindow, ipcMain } from 'electron';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { CHANNELS, TerminalInputSchema } from '../shared/ipc-contracts';
import { TerminalController } from './surfaces/terminal';
import { BrowserController } from './surfaces/browser';
import { listRunbooks } from './runbook/loader';
import { DemoStateMachine } from './performer/state';

const __dirname = dirname(fileURLToPath(import.meta.url));

const terminal = new TerminalController();
const browser = new BrowserController();
const stateMachine = new DemoStateMachine();

const runbooksDir = process.env['RUNBOOKS_DIR']
  ? resolve(process.cwd(), process.env['RUNBOOKS_DIR'])
  : resolve(process.cwd(), 'runbooks');

type ChannelValue = (typeof CHANNELS)[keyof typeof CHANNELS];
type ControllerChannel = (typeof CHANNELS)[
  'ChatAgentText' | 'SystemEvent' | 'StateUpdate'
];
type ViewportChannel = (typeof CHANNELS)[
  'Narrate' | 'SurfaceSwitch' | 'TerminalData' | 'CursorMove'
];

let controllerWin: BrowserWindow | null = null;
let viewportWin: BrowserWindow | null = null;

function loadRenderer(win: BrowserWindow, name: 'controller' | 'viewport') {
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) {
    win.loadURL(`${devUrl}/${name}/index.html`);
  } else {
    win.loadFile(resolve(__dirname, `../renderer/${name}/index.html`));
  }
}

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
  controllerWin.on('closed', () => { controllerWin = null; });
  loadRenderer(controllerWin, 'controller');
}

function createViewportWindow() {
  viewportWin = new BrowserWindow({
    width: 1280,
    height: 720,
    title: 'agent_humanoide — Viewport',
    backgroundColor: '#0a0a0a',
    webPreferences: {
      preload: resolve(__dirname, '../preload/viewport.js'),
      contextIsolation: true,
      sandbox: false,
    },
  });
  viewportWin.on('closed', () => { viewportWin = null; });
  loadRenderer(viewportWin, 'viewport');
}

export function sendToController<T>(channel: ControllerChannel, payload: T): void {
  if (!controllerWin || controllerWin.isDestroyed()) return;
  controllerWin.webContents.send(channel, payload);
}

export function sendToViewport<T>(channel: ViewportChannel, payload: T): void {
  if (!viewportWin || viewportWin.isDestroyed()) return;
  viewportWin.webContents.send(channel, payload);
}

// Re-export so call sites that send via a precomputed channel value still typecheck.
export type { ChannelValue };

let currentSurface: 'terminal' | 'browser' = 'terminal';
export function switchSurface(s: 'terminal' | 'browser'): void {
  currentSurface = s;
  browser.setVisible(s === 'browser');
  sendToViewport(CHANNELS.SurfaceSwitch, { surface: s });
}
export function getCurrentSurface(): 'terminal' | 'browser' {
  return currentSurface;
}

app
  .whenReady()
  .then(() => {
    createControllerWindow();
    createViewportWindow();

    if (viewportWin) {
      browser.attach(viewportWin);
      browser.setVisible(false); // default to terminal surface
    }

    stateMachine.subscribe(snap => sendToController(CHANNELS.StateUpdate, snap));

    terminal.start({
      onData: chunk => sendToViewport(CHANNELS.TerminalData, { chunk }),
    });

    ipcMain.on(CHANNELS.TerminalInput, (_e, payload: unknown) => {
      const parsed = TerminalInputSchema.safeParse(payload);
      if (parsed.success) terminal.write(parsed.data.chunk);
    });

    // Placeholder IPC handlers — wired up to real handlers in later tasks.
    ipcMain.handle(CHANNELS.ChatSend, async () => undefined);
    ipcMain.handle(CHANNELS.TransportStart, async () => {
      const r1 = stateMachine.dispatch({ type: 'start' });
      if (r1 === 'ignored') return;
      // Tasks 18-20 will gate this on real CLI/runbook readiness. For now, mark ready synchronously.
      stateMachine.dispatch({ type: 'ready' });
    });
    ipcMain.handle(CHANNELS.TransportPause, async () => {
      stateMachine.dispatch({ type: 'pause' });
    });
    ipcMain.handle(CHANNELS.TransportResume, async () => {
      stateMachine.dispatch({ type: 'resume' });
    });
    ipcMain.handle(CHANNELS.TransportStop, async () => {
      stateMachine.dispatch({ type: 'stop' });
    });
    ipcMain.handle(CHANNELS.ListRunbooks, async () => listRunbooks(runbooksDir));

    if (viewportWin) {
      viewportWin.webContents.once('did-finish-load', () => switchSurface('terminal'));
    }

    // Dev-only smoke test: send a caption to the viewport ~600ms after boot.
    if (process.env['NODE_ENV'] !== 'production') {
      setTimeout(() => {
        sendToViewport(CHANNELS.Narrate, { text: 'Viewport is alive.', verbatim: false });
      }, 600);
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createControllerWindow();
        createViewportWindow();
      }
    });
  })
  .catch(err => {
    console.error('[main] app.whenReady() failed:', err);
    app.quit();
  });

app.on('window-all-closed', () => {
  terminal.kill();
  browser.detach();
  if (process.platform !== 'darwin') app.quit();
});
