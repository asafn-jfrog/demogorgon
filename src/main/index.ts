import { app, BrowserWindow, ipcMain } from 'electron';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { unlink } from 'node:fs/promises';
import { CHANNELS, TerminalInputSchema } from '../shared/ipc-contracts';
import { TerminalController } from './surfaces/terminal';
import { BrowserController } from './surfaces/browser';
import { DemoStateMachine } from './performer/state';
import { Performer } from './performer/performer';
import { ToolRegistry } from './mcp/registry';
import { narrateTools } from './mcp/tools/narrate';
import { pauseTool } from './mcp/tools/pause';
import { surfaceTool } from './mcp/tools/surface';
import { chatPostTool } from './mcp/tools/chat-post';
import { stepMarkerTool } from './mcp/tools/step-marker';
import { endDemoTool } from './mcp/tools/end-demo';
import { terminalTools } from './mcp/tools/terminal';
import { browserTools } from './mcp/tools/browser';
import { zodToJsonSchema } from './mcp/zod-json-schema';
import { listRunbooks, loadRunbookById } from './runbook/loader';
import { parseRunbook } from './runbook/parser';
import { writeSession } from './agent/session';
import { AgentCli } from './agent/cli';
import { sleep } from './performer/pacing';
import type { ToolContext } from './mcp/context';

const __dirname = dirname(fileURLToPath(import.meta.url));

let controllerWin: BrowserWindow | null = null;
let viewportWin: BrowserWindow | null = null;
let mcpSocketServer: net.Server | null = null;
let socketPath: string | null = null;

function loadRenderer(win: BrowserWindow, name: 'controller' | 'viewport') {
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) win.loadURL(`${devUrl}/${name}/index.html`);
  else win.loadFile(resolve(__dirname, `../renderer/${name}/index.html`));
}

function sendToController<T>(channel: string, payload: T): void {
  if (!controllerWin || controllerWin.isDestroyed()) return;
  controllerWin.webContents.send(channel, payload);
}

function sendToViewport<T>(channel: string, payload: T): void {
  if (!viewportWin || viewportWin.isDestroyed()) return;
  viewportWin.webContents.send(channel, payload);
}

function createControllerWindow() {
  controllerWin = new BrowserWindow({
    width: 900, height: 700, title: 'agent_humanoide — Controller', backgroundColor: '#0f1115',
    webPreferences: {
      preload: resolve(__dirname, '../preload/controller.js'),
      contextIsolation: true, sandbox: false,
    },
  });
  controllerWin.on('closed', () => { controllerWin = null; });
  loadRenderer(controllerWin, 'controller');
}

function createViewportWindow() {
  viewportWin = new BrowserWindow({
    width: 1280, height: 720, title: 'agent_humanoide — Viewport', backgroundColor: '#0a0a0a',
    webPreferences: {
      preload: resolve(__dirname, '../preload/viewport.js'),
      contextIsolation: true, sandbox: false,
    },
  });
  viewportWin.on('closed', () => { viewportWin = null; });
  loadRenderer(viewportWin, 'viewport');
}

const runbooksDir = process.env['RUNBOOKS_DIR']
  ? resolve(process.cwd(), process.env['RUNBOOKS_DIR'])
  : resolve(process.cwd(), 'runbooks');
const provider: 'claude' | 'cursor' = process.env['LLM_PROVIDER'] === 'cursor' ? 'cursor' : 'claude';

const terminal = new TerminalController();
const browser = new BrowserController();
const stateMachine = new DemoStateMachine();
const registry = new ToolRegistry();
const cli = new AgentCli();
let performer: Performer;
let currentSurface: 'terminal' | 'browser' = 'terminal';

function switchSurface(s: 'terminal' | 'browser') {
  currentSurface = s;
  browser.setVisible(s === 'browser');
  sendToViewport(CHANNELS.SurfaceSwitch, { surface: s });
}

stateMachine.subscribe(snap => sendToController(CHANNELS.StateUpdate, snap));

function buildToolContext(): ToolContext {
  return {
    performer, stateMachine, browser, terminal,
    sendToController, sendToViewport, switchSurface,
    CHANNELS, sleep,
  };
}

function registerAllTools() {
  const ctx = buildToolContext();
  for (const t of narrateTools(ctx)) registry.register(t);
  registry.register(pauseTool(ctx));
  registry.register(surfaceTool(ctx));
  registry.register(chatPostTool(ctx));
  registry.register(stepMarkerTool(ctx));
  registry.register(endDemoTool(ctx));
  for (const t of terminalTools(ctx)) registry.register(t);
  for (const t of browserTools(ctx)) registry.register(t);
}

function startMcpSocketServer(path: string): Promise<void> {
  return new Promise(resolveStart => {
    mcpSocketServer = net.createServer(socket => {
      let buf = '';
      socket.on('data', async chunk => {
        buf += chunk.toString('utf8');
        let idx: number;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          let msg: { id?: string; method?: string; params?: { name?: string; arguments?: unknown } };
          try { msg = JSON.parse(line); } catch { continue; }
          const id = msg.id ?? '';
          try {
            if (msg.method === 'tools/list') {
              const tools = registry.list().map(t => ({
                name: t.name,
                description: t.description,
                inputSchema: zodToJsonSchema(t.inputSchema),
              }));
              socket.write(JSON.stringify({ id, result: { tools } }) + '\n');
            } else if (msg.method === 'tools/call') {
              const name = msg.params?.name ?? '';
              const args = msg.params?.arguments ?? {};
              const result = await registry.invoke(name, args);
              socket.write(JSON.stringify({ id, result }) + '\n');
            } else {
              socket.write(JSON.stringify({ id, error: `Unknown method: ${msg.method ?? ''}` }) + '\n');
            }
          } catch (err) {
            socket.write(JSON.stringify({ id, error: String(err) }) + '\n');
          }
        }
      });
    });
    mcpSocketServer.listen(path, () => resolveStart());
  });
}

app.whenReady().then(async () => {
  createControllerWindow();
  createViewportWindow();

  terminal.start({ onData: chunk => sendToViewport(CHANNELS.TerminalData, { chunk }) });
  if (viewportWin) {
    browser.attach(viewportWin);
    browser.setVisible(false);
  }

  performer = new Performer({ browser, terminal });
  registerAllTools();

  socketPath = join(tmpdir(), `humanoide-mcp-${process.pid}.sock`);
  // Defensive: remove stale socket if a prior run crashed.
  try { await unlink(socketPath); } catch { /* ok */ }
  await startMcpSocketServer(socketPath);

  ipcMain.on(CHANNELS.TerminalInput, (_e, payload: unknown) => {
    const parsed = TerminalInputSchema.safeParse(payload);
    if (parsed.success) terminal.write(parsed.data.chunk);
  });

  ipcMain.handle(CHANNELS.ListRunbooks, async () => listRunbooks(runbooksDir));

  ipcMain.handle(CHANNELS.TransportStart, async (_e, payload: unknown) => {
    const startResult = stateMachine.dispatch({ type: 'start' });
    if (startResult === 'ignored') return;
    try {
      const list = await listRunbooks(runbooksDir);
      if (list.length === 0) {
        sendToController(CHANNELS.SystemEvent, { text: `No runbooks found in ${runbooksDir}`, level: 'error' });
        stateMachine.dispatch({ type: 'error', message: 'No runbooks found' });
        return;
      }
      const reqId = typeof (payload as { runbookId?: unknown })?.runbookId === 'string'
        ? (payload as { runbookId: string }).runbookId
        : undefined;
      const targetId = reqId && list.some(r => r.id === reqId) ? reqId : list[0]!.id;
      const { raw } = await loadRunbookById(runbooksDir, targetId);
      const parsed = parseRunbook(raw);
      const session = await writeSession(process.cwd(), parsed, provider);
      switchSurface(parsed.frontmatter.surface);
      if (parsed.frontmatter.surface === 'browser' && parsed.frontmatter.start_url) {
        await browser.goto(parsed.frontmatter.start_url);
        await browser.injectCursorOverlay();
      } else if (parsed.frontmatter.surface === 'terminal' && parsed.frontmatter.start_command) {
        terminal.write(parsed.frontmatter.start_command + '\r');
      }
      if (!socketPath) throw new Error('MCP socket not initialised');
      cli.start({
        provider,
        cwd: session.dir,
        mcpServerCommand: ['node', resolve(__dirname, 'mcp-stdio-runner.js')],
        extraEnv: { HUMANOIDE_MCP_SOCKET: socketPath },
        onEvent: e => {
          if (e.type === 'assistant') sendToController(CHANNELS.ChatAgentText, { text: e.text });
          else if (e.type === 'system') sendToController(CHANNELS.SystemEvent, { text: e.message, level: 'tool' });
        },
        onExit: code => {
          sendToController(CHANNELS.SystemEvent, { text: `CLI exited (${code})`, level: 'state' });
          const s = stateMachine.status;
          if (s === 'running' || s === 'paused' || s === 'starting') {
            stateMachine.dispatch({ type: 'end' });
          }
        },
      });
      stateMachine.dispatch({ type: 'ready' });
      cli.send('Begin the demo following runbook.md.');
    } catch (err) {
      stateMachine.dispatch({ type: 'error', message: String(err) });
      sendToController(CHANNELS.SystemEvent, { text: String(err), level: 'error' });
    }
  });

  ipcMain.handle(CHANNELS.TransportPause, async () => {
    performer.pause();
    stateMachine.dispatch({ type: 'pause' });
    if (cli.isRunning()) cli.send('Pause requested. Acknowledge in chat and wait for further instructions.');
  });

  ipcMain.handle(CHANNELS.TransportResume, async () => {
    performer.resume();
    stateMachine.dispatch({ type: 'resume' });
    if (cli.isRunning()) cli.send('Resume.');
  });

  ipcMain.handle(CHANNELS.TransportStop, async () => {
    cli.stop();
    performer.pause();
    stateMachine.dispatch({ type: 'stop' });
  });

  ipcMain.handle(CHANNELS.ChatSend, async (_e, payload: unknown) => {
    const p = payload as { text?: unknown };
    if (typeof p?.text !== 'string') return;
    if (cli.isRunning()) cli.send(p.text);
  });

  if (viewportWin) {
    viewportWin.webContents.once('did-finish-load', () => switchSurface('terminal'));
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createControllerWindow();
      createViewportWindow();
    }
  });
}).catch(err => {
  console.error('[main] app.whenReady() failed:', err);
  app.quit();
});

app.on('window-all-closed', () => {
  cli.stop();
  terminal.kill();
  browser.detach();
  mcpSocketServer?.close();
  if (socketPath) {
    unlink(socketPath).catch(() => { /* ok */ });
  }
  if (process.platform !== 'darwin') app.quit();
});
