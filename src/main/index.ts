import { app, BrowserWindow, ipcMain } from 'electron';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { CHANNELS, TerminalInputSchema, TerminalResizeSchema } from '../shared/ipc-contracts';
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
import { listRunbooks, loadRunbookById } from './runbook/loader';
import { parseRunbook } from './runbook/parser';
import { writeSession } from './agent/session';
import { AgentCli } from './agent/cli';
import { startHttpToolServer, type HttpToolServer } from './agent/http-tool-server';
import { sleep } from './performer/pacing';
import type { ToolContext } from './mcp/context';
import { createTtsService, nextUtteranceId, type TtsService } from './tts';
import { ScreenService } from './surfaces/screen';
import { expectScreenTool } from './mcp/tools/expect-screen';
import { log, logFilePath } from './log';

const __dirname = dirname(fileURLToPath(import.meta.url));

let controllerWin: BrowserWindow | null = null;
let viewportWin: BrowserWindow | null = null;
let narrationWin: BrowserWindow | null = null;
let toolServer: HttpToolServer | null = null;

function loadRenderer(win: BrowserWindow, name: 'controller' | 'viewport' | 'narration') {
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
      preload: resolve(__dirname, '../preload/controller.mjs'),
      contextIsolation: true, sandbox: false,
    },
  });
  controllerWin.on('closed', () => { controllerWin = null; });
  if (!app.isPackaged && process.env['HUMANOIDE_DEVTOOLS'] === '1') controllerWin.webContents.openDevTools({ mode: 'detach' });
  loadRenderer(controllerWin, 'controller');
}

function createViewportWindow() {
  viewportWin = new BrowserWindow({
    width: 1280, height: 720, title: 'agent_humanoide — Viewport', backgroundColor: '#0a0a0a',
    webPreferences: {
      preload: resolve(__dirname, '../preload/viewport.mjs'),
      contextIsolation: true, sandbox: false,
    },
  });
  viewportWin.on('closed', () => { viewportWin = null; });
  if (!app.isPackaged && process.env['HUMANOIDE_DEVTOOLS'] === '1') viewportWin.webContents.openDevTools({ mode: 'detach' });
  loadRenderer(viewportWin, 'viewport');
}

function sendToNarration<T>(channel: string, payload: T): void {
  if (!narrationWin || narrationWin.isDestroyed()) {
    narrationWin = createNarrationWindow();
  }
  const win = narrationWin;
  if (win.webContents.isLoading()) {
    win.webContents.once('did-finish-load', () => {
      if (!win.isDestroyed()) {
        win.webContents.send(channel, payload);
      }
    });
    return;
  }
  win.webContents.send(channel, payload);
}

function createNarrationWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280, height: 260,
    title: 'agent_humanoide — Narration',
    backgroundColor: '#0a0a0a',
    frame: false,
    webPreferences: {
      preload: resolve(__dirname, '../preload/narration.mjs'),
      contextIsolation: true,
      sandbox: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  win.on('closed', () => { if (narrationWin === win) narrationWin = null; });
  if (!app.isPackaged && process.env['HUMANOIDE_DEVTOOLS'] === '1') win.webContents.openDevTools({ mode: 'detach' });
  loadRenderer(win, 'narration');
  // No warmup call here: WorkerTtsEngine spawns lazily on first synthesize()
  // and warmup() would audibly speak silence-or-greeting at app startup.
  // The kickoff narration in startDemo() pays the one-time sherpa cold start
  // under demo-setup time instead.
  narrationWin = win;
  return win;
}

const runbooksDir = process.env['RUNBOOKS_DIR']
  ? resolve(process.cwd(), process.env['RUNBOOKS_DIR'])
  : resolve(process.cwd(), 'runbooks');

function resolveVoiceDir(): string {
  const fromEnv = process.env['HUMANOIDE_TTS_VOICE'];
  if (fromEnv) return fromEnv;
  if (app.isPackaged) {
    return resolve(process.resourcesPath, 'voices/en_US-ryan-high');
  }
  return resolve(app.getAppPath(), 'resources/voices/en_US-ryan-high');
}

function resolveScriptPath(): string {
  if (app.isPackaged) {
    return resolve(process.resourcesPath, 'scripts/tts-worker.mjs');
  }
  return resolve(app.getAppPath(), 'scripts/tts-worker.mjs');
}

const terminal = new TerminalController();
const browser = new BrowserController();
const stateMachine = new DemoStateMachine();
const screenService = new ScreenService({
  captureBrowserSnapshot: () => browser.captureBrowserSnapshot(),
  captureTerminalSnapshot: () => terminal.captureTerminalSnapshot(),
  getCurrentSurface: () => currentSurface,
  browserSelectorExists: (sel: string) => browser.selectorExists(sel),
});
// Placeholder TTS service (disabled). Task 13 reassigns this with the real
// instance BEFORE registerAllTools() runs, so the tool context captures the
// real reference.
let ttsService: TtsService = createTtsService({
  voiceDir: '/dev/null', // placeholder; reassigned in app.whenReady()
  scriptPath: '/dev/null', // placeholder; reassigned in app.whenReady()
  disabled: true,        // starts disabled until reassignment enables it
  sendToNarration,
  sendToController,
});
const ttsRate = Number(process.env['HUMANOIDE_TTS_RATE'] ?? '1.0');
const ttsDisabled = process.env['HUMANOIDE_TTS_DISABLED'] === '1';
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

let lastTtsStatus: 'running' | 'paused' | 'stopped' | 'other' = 'other';
stateMachine.subscribe(snap => {
  if (snap.status === 'starting' && lastTtsStatus === 'stopped') {
    ttsService.reset();
    lastTtsStatus = 'other';
    return;
  }
  if (snap.status === 'paused' && lastTtsStatus !== 'paused') {
    ttsService.pause();
    lastTtsStatus = 'paused';
  } else if (snap.status === 'running' && lastTtsStatus === 'paused') {
    ttsService.resume();
    lastTtsStatus = 'running';
  } else if (snap.status === 'stopped' || snap.status === 'done' || snap.status === 'errored') {
    ttsService.stop();
    lastTtsStatus = 'stopped';
  } else if (snap.status === 'running') {
    lastTtsStatus = 'running';
  }
});

function summarizeToolResult(content: unknown): { text: string; isError: boolean } {
  let text: string;
  let isError = false;
  if (content === null || content === undefined) text = '<no content>';
  else if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const c of content as Array<Record<string, unknown>>) {
      if (c && typeof c === 'object' && typeof c['text'] === 'string') parts.push(c['text']);
    }
    text = parts.join(' ') || JSON.stringify(content);
  } else {
    try { text = JSON.stringify(content); } catch { text = String(content); }
  }
  if (/error|fail|not\s+found|invalid/i.test(text)) isError = true;
  if (text.length > 200) text = text.slice(0, 197) + '…';
  return { text, isError };
}

function summarizeToolInput(input: unknown): string {
  if (input === null || input === undefined) return '()';
  if (typeof input !== 'object') return `(${String(input)})`;
  try {
    const json = JSON.stringify(input);
    return json.length > 120 ? `(${json.slice(0, 117)}…)` : `(${json})`;
  } catch {
    return '(…)';
  }
}

function buildToolContext(): ToolContext {
  return {
    performer, stateMachine, browser, terminal, screen: screenService,
    sendToController, sendToViewport, sendToNarration,
    switchSurface,
    CHANNELS, sleep,
    tts: ttsService,
    nextUtteranceId,
  };
}

function registerAllTools() {
  const ctx = buildToolContext();
  for (const t of narrateTools(ctx)) registry.register(t);
  registry.register(expectScreenTool(ctx));
  registry.register(pauseTool(ctx));
  registry.register(surfaceTool(ctx));
  registry.register(chatPostTool(ctx));
  registry.register(stepMarkerTool(ctx));
  registry.register(endDemoTool(ctx));
  for (const t of terminalTools(ctx)) registry.register(t);
  for (const t of browserTools(ctx)) registry.register(t);
}

async function startDemo(requestedId: string | undefined): Promise<void> {
  const startResult = stateMachine.dispatch({ type: 'start' });
  if (startResult === 'ignored') return;
  try {
    const list = await listRunbooks(runbooksDir);
    if (list.length === 0) {
      sendToController(CHANNELS.SystemEvent, { text: `No runbooks found in ${runbooksDir}`, level: 'error' });
      stateMachine.dispatch({ type: 'error', message: 'No runbooks found' });
      return;
    }
    const targetId = requestedId && list.some(r => r.id === requestedId) ? requestedId : list[0]!.id;
    const { raw } = await loadRunbookById(runbooksDir, targetId);
    const parsed = parseRunbook(raw);
    const session = await writeSession(process.cwd(), parsed);

    // Kickoff narration: speak the runbook title immediately so the audience
    // hears voice from second zero (and so the sherpa cold start happens
    // during the rest of the demo setup, not in awkward silence).
    const kickoffText = `Starting ${parsed.frontmatter.title}`;
    sendToNarration(CHANNELS.NarrationCaption, { text: kickoffText, verbatim: false });
    ttsService.speak(nextUtteranceId(), kickoffText);

    switchSurface(parsed.frontmatter.surface);
    if (parsed.frontmatter.surface === 'browser' && parsed.frontmatter.start_url) {
      try {
        await browser.goto(parsed.frontmatter.start_url);
      } catch (navErr) {
        sendToController(CHANNELS.SystemEvent, {
          text: `start_url navigation failed: ${String(navErr)} — the agent can retry from chat`,
          level: 'error',
        });
      }
    } else if (parsed.frontmatter.surface === 'terminal' && parsed.frontmatter.start_command) {
      terminal.write(parsed.frontmatter.start_command + '\r');
    }
    if (!toolServer) throw new Error('tool server not initialised');
    log('main', `start demo id=${targetId} surface=${parsed.frontmatter.surface} sessionDir=${session.dir}`);
    sendToController(CHANNELS.SystemEvent, {
      text: `spawning claude (cwd=${session.dir}, port=${toolServer.port})`,
      level: 'state',
    });
    cli.start({
      cwd: session.dir,
      extraEnv: {
        HUMANOIDE_PORT: String(toolServer.port),
        PATH: `${session.binDir}:${process.env['PATH'] ?? ''}`,
      },
      onEvent: e => {
        if (e.type === 'assistant') {
          sendToController(CHANNELS.ChatAgentText, { text: e.text });
        } else if (e.type === 'tool_use') {
          const argsSummary = summarizeToolInput(e.input);
          sendToController(CHANNELS.SystemEvent, { text: `→ ${e.name}${argsSummary}`, level: 'tool' });
        } else if (e.type === 'result') {
          const summary = summarizeToolResult(e.content);
          const level = summary.isError ? 'error' : 'tool';
          sendToController(CHANNELS.SystemEvent, { text: `← ${summary.text}`, level });
        } else if (e.type === 'system') {
          sendToController(CHANNELS.SystemEvent, { text: e.message, level: 'tool' });
        }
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
    const beginMsg = 'Begin the demo now. Execute the runbook embedded in your preamble, step by step, by invoking `humanoide <tool> \'<json>\'` via the Bash tool.';
    sendToController(CHANNELS.SystemEvent, { text: `→ user: ${beginMsg}`, level: 'state' });
    cli.send(beginMsg);
  } catch (err) {
    stateMachine.dispatch({ type: 'error', message: String(err) });
    sendToController(CHANNELS.SystemEvent, { text: String(err), level: 'error' });
  }
}

function whenWebContentsReady(win: BrowserWindow | null): Promise<void> {
  return new Promise(resolve => {
    if (!win) return resolve();
    if (!win.webContents.isLoading()) return resolve();
    win.webContents.once('did-finish-load', () => resolve());
  });
}

app.whenReady().then(async () => {
  createControllerWindow();
  createViewportWindow();
  createNarrationWindow();

  terminal.start({ onData: chunk => sendToViewport(CHANNELS.TerminalData, { chunk }) });
  if (viewportWin) {
    browser.attach(viewportWin);
    browser.setVisible(false);
  }

  const charDelayEnv = Number(process.env['HUMANOIDE_CHAR_DELAY_MS']);
  const cursorMsEnv = Number(process.env['HUMANOIDE_CURSOR_MS']);
  const charDelayMs = Number.isFinite(charDelayEnv) && charDelayEnv >= 0 ? charDelayEnv : 35;
  const cursorDurationMs = Number.isFinite(cursorMsEnv) && cursorMsEnv >= 0 ? cursorMsEnv : 400;
  log('main', `performer pacing charDelayMs=${charDelayMs} cursorDurationMs=${cursorDurationMs}`);
  performer = new Performer({ browser, terminal, charDelayMs, cursorDurationMs });
  ttsService = createTtsService({
    voiceDir: resolveVoiceDir(),
    scriptPath: resolveScriptPath(),
    disabled: ttsDisabled,
    speed: Number.isFinite(ttsRate) && ttsRate > 0 ? ttsRate : 1.0,
    sendToNarration,
    sendToController,
  });
  registerAllTools();

  toolServer = await startHttpToolServer(registry);
  log('main', `tool server listening on http://127.0.0.1:${toolServer.port}`);
  log('main', `log file: ${logFilePath()}`);

  ipcMain.on(CHANNELS.TerminalInput, (_e, payload: unknown) => {
    const parsed = TerminalInputSchema.safeParse(payload);
    if (parsed.success) terminal.write(parsed.data.chunk);
  });

  ipcMain.on(CHANNELS.TerminalResize, (_e, payload: unknown) => {
    const parsed = TerminalResizeSchema.safeParse(payload);
    if (parsed.success) terminal.resize(parsed.data.cols, parsed.data.rows);
  });

  ipcMain.handle(CHANNELS.ListRunbooks, async () => listRunbooks(runbooksDir));

  ipcMain.handle(CHANNELS.TransportStart, async (_e, payload: unknown) => {
    const reqId = typeof (payload as { runbookId?: unknown })?.runbookId === 'string'
      ? (payload as { runbookId: string }).runbookId
      : undefined;
    await startDemo(reqId);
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
    if (cli.isRunning()) {
      sendToController(CHANNELS.SystemEvent, { text: `→ user: ${p.text}`, level: 'state' });
      cli.send(p.text);
    }
  });

  if (viewportWin) {
    viewportWin.webContents.once('did-finish-load', () => switchSurface('terminal'));
  }

  // Autostart: if HUMANOIDE_AUTOSTART is set (truthy value or runbook id),
  // automatically begin the demo once both renderers have loaded. Useful for
  // troubleshooting and kiosk-style runs.
  const autostart = process.env['HUMANOIDE_AUTOSTART'];
  if (autostart && autostart !== '0' && autostart.toLowerCase() !== 'false') {
    const requestedId =
      autostart === '1' || autostart.toLowerCase() === 'true' ? undefined : autostart;
    Promise.all([
      whenWebContentsReady(controllerWin),
      whenWebContentsReady(viewportWin),
      whenWebContentsReady(narrationWin),
    ])
      .then(async () => {
        log('main', `HUMANOIDE_AUTOSTART=${autostart} — auto-starting demo`);
        sendToController(CHANNELS.SystemEvent, {
          text: `autostart: HUMANOIDE_AUTOSTART=${autostart}`,
          level: 'state',
        });
        await startDemo(requestedId);
      })
      .catch(err => {
        log('main', 'autostart failed', { err: String(err) });
      });
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createControllerWindow();
      createViewportWindow();
      createNarrationWindow();
    }
  });
}).catch(err => {
  log('main', 'app.whenReady() failed', { err: String(err) });
  app.quit();
});

let ttsDisposed = false;
app.on('before-quit', async (e) => {
  if (ttsDisposed) return;
  e.preventDefault();
  ttsDisposed = true;
  try {
    await ttsService.dispose();
  } catch (err) {
    log('main', 'tts.dispose() failed during before-quit', { err: String(err) });
  }
  app.quit();
});

app.on('window-all-closed', () => {
  cli.stop();
  terminal.kill();
  browser.detach();
  toolServer?.close().catch(() => { /* ok */ });
  if (process.platform !== 'darwin') app.quit();
});
