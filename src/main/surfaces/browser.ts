// TODO: BrowserView is deprecated in Electron 30+. Migrate to WebContentsView / BaseWindow
// when we step Electron forward beyond the current ^32 pin.
import { BrowserWindow, BrowserView, type WebContents } from 'electron';

export interface BrowserClickByText {
  visibleText: string;
}
export interface BrowserClickBySelector {
  selector: string;
}
export type BrowserClickTarget = BrowserClickByText | BrowserClickBySelector;

export interface WaitForCondition {
  selector?: string;
  text?: string;
}

function isCoordinate(value: unknown): value is { x: number; y: number } {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { x: unknown }).x === 'number' &&
    typeof (value as { y: unknown }).y === 'number' &&
    Number.isFinite((value as { x: number }).x) &&
    Number.isFinite((value as { y: number }).y)
  );
}

export class BrowserController {
  private view: BrowserView | null = null;
  private host: BrowserWindow | null = null;
  private debuggerAttached = false;
  private resizeHandler: (() => void) | null = null;

  attach(host: BrowserWindow): void {
    if (this.view && this.host === host) return;
    if (this.view) {
      throw new Error('BrowserController already attached to a different host; call detach() first');
    }
    this.host = host;
    this.view = new BrowserView({ webPreferences: { contextIsolation: true } });
    host.setBrowserView(this.view);
    this.resizeToHost();
    this.resizeHandler = () => this.resizeToHost();
    host.on('resize', this.resizeHandler);
    try {
      this.view.webContents.debugger.attach('1.3');
      this.debuggerAttached = true;
    } catch (err) {
      if (process.env['NODE_ENV'] !== 'production') {
        console.warn('[browser] failed to attach debugger:', err);
      }
    }
  }

  private resizeToHost(): void {
    if (!this.view || !this.host) return;
    const { width, height } = this.host.getBounds();
    this.view.setBounds({ x: 0, y: 0, width, height });
    this.view.setAutoResize({ width: true, height: true });
  }

  private requireDebugger(): Electron.Debugger {
    if (!this.view) throw new Error('Browser surface not attached');
    if (!this.debuggerAttached) throw new Error('Browser debugger is not attached; clicks and key events are unavailable');
    return this.view.webContents.debugger;
  }

  setVisible(visible: boolean): void {
    if (!this.view || !this.host) return;
    if (visible) {
      this.host.setBrowserView(this.view);
      this.resizeToHost();
    } else {
      this.host.setBrowserView(null);
    }
  }

  async goto(url: string): Promise<void> {
    if (!this.view) throw new Error('Browser surface not attached');
    await this.view.webContents.loadURL(url);
  }

  async resolveTarget(target: BrowserClickTarget): Promise<{ x: number; y: number }> {
    if (!this.view) throw new Error('Browser surface not attached');
    const wc = this.view.webContents;
    const expr = 'selector' in target
      ? `(() => {
           const el = document.querySelector(${JSON.stringify(target.selector)});
           if (!el) return null;
           const r = el.getBoundingClientRect();
           return { x: r.left + r.width/2, y: r.top + r.height/2 };
         })()`
      : `(() => {
           const t = ${JSON.stringify(target.visibleText)}.toLowerCase();
           const all = Array.from(document.querySelectorAll('button, a, [role=button], input[type=submit], [role=link]'));
           const found = all.find(el => (el.textContent || '').trim().toLowerCase().includes(t));
           if (!found) return null;
           const r = found.getBoundingClientRect();
           return { x: r.left + r.width/2, y: r.top + r.height/2 };
         })()`;
    const result: unknown = await wc.executeJavaScript(expr, true);
    if (!result) throw new Error(`Click target not found: ${JSON.stringify(target)}`);
    if (!isCoordinate(result)) {
      throw new Error(`resolveTarget produced a non-coordinate value: ${JSON.stringify(result)}`);
    }
    return result;
  }

  async dispatchClickAt(x: number, y: number): Promise<void> {
    const dbg = this.requireDebugger();
    await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }

  async typeChar(char: string): Promise<void> {
    const dbg = this.requireDebugger();
    await dbg.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', text: char });
    await dbg.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', text: char });
  }

  async focus(selector: string): Promise<void> {
    if (!this.view) throw new Error('Browser surface not attached');
    await this.view.webContents.executeJavaScript(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); el && el.focus(); })()`,
      true,
    );
  }

  async waitFor(condition: WaitForCondition, timeoutMs: number): Promise<void> {
    if (!condition.selector && !condition.text) throw new Error('waitFor requires selector or text');
    const start = Date.now();
    const expr = condition.selector
      ? `!!document.querySelector(${JSON.stringify(condition.selector)})`
      : `document.body.innerText.toLowerCase().includes(${JSON.stringify((condition.text ?? '').toLowerCase())})`;
    while (true) {
      if (!this.view) throw new Error('Browser surface detached during waitFor');
      const ok = await this.view.webContents.executeJavaScript(expr, true);
      if (ok) return;
      if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
      await new Promise(r => setTimeout(r, 100));
    }
  }

  async screenshot(): Promise<Buffer> {
    if (!this.view) throw new Error('Browser surface not attached');
    const img = await this.view.webContents.capturePage();
    return img.toPNG();
  }

  async injectCursorOverlay(): Promise<void> {
    if (!this.view) throw new Error('Browser surface not attached');
    const js = `
      (function() {
        if (window.__humanoideCursor && document.documentElement.contains(window.__humanoideCursor)) return;
        const el = document.createElement('div');
        el.id = '__humanoide_cursor';
        Object.assign(el.style, {
          position: 'fixed', width: '20px', height: '20px', pointerEvents: 'none',
          zIndex: 2147483647, transform: 'translate(-2px, -2px)',
          background: 'radial-gradient(circle, rgba(91,141,239,1) 0%, rgba(91,141,239,0.2) 60%, transparent 70%)',
          borderRadius: '50%', left: '0px', top: '0px', transition: 'none',
        });
        document.documentElement.appendChild(el);
        window.__humanoideCursor = el;
        window.__humanoideCursorMove = (x, y) => { el.style.left = x + 'px'; el.style.top = y + 'px'; };
      })();
    `;
    await this.view.webContents.executeJavaScript(js, true);
  }

  async moveCursorTo(x: number, y: number): Promise<void> {
    if (!this.view) throw new Error('Browser surface not attached');
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    await this.view.webContents.executeJavaScript(
      `window.__humanoideCursorMove && window.__humanoideCursorMove(${x}, ${y})`,
      true,
    );
  }

  getWebContents(): WebContents | null {
    return this.view?.webContents ?? null;
  }

  detach(): void {
    if (this.debuggerAttached) {
      try {
        this.view?.webContents.debugger.detach();
      } catch { /* already detached */ }
      this.debuggerAttached = false;
    }
    if (this.host && this.resizeHandler) {
      try { this.host.off('resize', this.resizeHandler); } catch { /* host destroyed */ }
    }
    this.resizeHandler = null;
    if (this.host && this.view) {
      try { this.host.setBrowserView(null); } catch { /* host destroyed */ }
    }
    this.view = null;
    this.host = null;
  }
}
