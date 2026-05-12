// TODO: BrowserView is deprecated in Electron 30+. Migrate to WebContentsView / BaseWindow
// when we step Electron forward beyond the current ^32 pin.
import { BrowserWindow, BrowserView, type WebContents } from 'electron';
import { CHANNELS } from '../../shared/ipc-contracts';

const ADDRESS_BAR_HEIGHT = 36;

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
    // Mask Electron's default UA — many sites (CNN, others) reject requests whose
    // User-Agent contains "Electron/x.y.z". Use a vanilla Chrome string built from
    // the actual Chromium version Electron is shipping.
    const chromeVersion = process.versions.chrome || '131.0.0.0';
    this.view.webContents.setUserAgent(
      `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`,
    );
    try {
      this.view.webContents.debugger.attach('1.3');
      this.debuggerAttached = true;
    } catch (err) {
      if (process.env['NODE_ENV'] !== 'production') {
        console.warn('[browser] failed to attach debugger:', err);
      }
    }
    this.view.webContents.on('did-finish-load', () => {
      this.injectCursorOverlay().catch(() => { /* page may have unloaded */ });
    });
    const pushUrl = (url: string) => {
      if (this.host && !this.host.isDestroyed()) {
        this.host.webContents.send(CHANNELS.ViewportUrlUpdate, { url });
      }
    };
    this.view.webContents.on('did-navigate', (_e, url) => pushUrl(url));
    this.view.webContents.on('did-navigate-in-page', (_e, url) => pushUrl(url));
  }

  private resizeToHost(): void {
    if (!this.view || !this.host) return;
    const { width, height } = this.host.getBounds();
    this.view.setBounds({ x: 0, y: ADDRESS_BAR_HEIGHT, width, height: height - ADDRESS_BAR_HEIGHT });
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

  async clearStorage(): Promise<void> {
    if (!this.view) return;
    await this.view.webContents.session.clearStorageData({
      storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage'],
    });
  }

  /**
   * Navigate to `url`. Resolves on did-finish-load. Rejects on did-fail-load
   * for the main frame (e.g. ERR_CONNECTION_REFUSED, ERR_NAME_NOT_RESOLVED),
   * OR if no terminal load event fires within `timeoutMs` (default 15s) —
   * Electron's `loadURL` will otherwise hang indefinitely if the remote
   * silently holds the connection (e.g. CNN's anti-bot path).
   *
   * Note: `loadURL` itself resolves successfully when Chromium navigates to
   * its internal `chrome-error://chromewebdata/` error page on a connection
   * failure — we cannot rely on it alone to surface network errors. The
   * did-fail-load listener catches those cases.
   */
  async goto(url: string, timeoutMs = 15_000): Promise<void> {
    if (!this.view) throw new Error('Browser surface not attached');
    const view = this.view;
    let timer: NodeJS.Timeout | undefined;
    type DidFailLoadHandler = (
      event: Electron.Event,
      errorCode: number,
      errorDescription: string,
      validatedURL: string,
      isMainFrame: boolean,
    ) => void;
    let failListener: DidFailLoadHandler | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        try { view.webContents.stop(); } catch { /* ignore */ }
        reject(new Error(`navigation to ${url} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });
    const failPromise = new Promise<never>((_, reject) => {
      failListener = (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        // -3 (ERR_ABORTED) fires for legitimate same-page replacements and
        // for subresource cancellations during teardown; ignore those.
        if (!isMainFrame || errorCode === -3) return;
        reject(new Error(`${errorDescription} (${errorCode}) loading '${validatedURL}'`));
      };
      view.webContents.on('did-fail-load', failListener);
    });
    try {
      await Promise.race([view.webContents.loadURL(url), timeoutPromise, failPromise]);
    } finally {
      if (timer) clearTimeout(timer);
      if (failListener) {
        try { view.webContents.off('did-fail-load', failListener); } catch { /* webContents may be destroyed */ }
      }
    }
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

  async selectorExists(selector: string): Promise<boolean> {
    if (!this.view) return false;
    try {
      const ok = await this.view.webContents.executeJavaScript(
        `!!document.querySelector(${JSON.stringify(selector)})`,
        true,
      );
      return Boolean(ok);
    } catch {
      return false;
    }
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
        if (!window.__humanoideCursor || !document.documentElement.contains(window.__humanoideCursor)) {
          const el = document.createElement('div');
          el.id = '__humanoide_cursor';
          Object.assign(el.style, {
            position: 'fixed', width: '44px', height: '44px', pointerEvents: 'none',
            zIndex: '2147483647', transform: 'translate(-22px, -22px)',
            left: '0px', top: '0px',
          });
          el.innerHTML = ''
            + '<div style="position:absolute;inset:0;border-radius:50%;'
            +   'background:radial-gradient(circle, rgba(91,141,239,1) 0%, rgba(91,141,239,0.35) 55%, transparent 70%);"></div>'
            + '<div style="position:absolute;inset:0;border-radius:50%;'
            +   'border:2px solid rgba(91,141,239,0.8);'
            +   'animation: __humanoide_pulse 1.4s ease-out infinite;"></div>'
            + '<style>@keyframes __humanoide_pulse {'
            +   '0% { transform: scale(0.6); opacity: 0.9; }'
            +   '100% { transform: scale(1.6); opacity: 0; }'
            + '}</style>';
          document.documentElement.appendChild(el);
          window.__humanoideCursor = el;
          window.__humanoideCursorMove = (x, y) => { el.style.left = x + 'px'; el.style.top = y + 'px'; };
        }
        if (!window.__humanoideSnapshot) {
          window.__humanoideSnapshot = function() {
            const seen = document.querySelectorAll(
              'button, a[href], input, select, [role="button"], [role="link"]'
            );
            const interactive = [];
            for (let i = 0; i < seen.length && interactive.length < 20; i++) {
              const el = seen[i];
              const r = el.getBoundingClientRect();
              if (r.width === 0 || r.height === 0 || r.top >= innerHeight || r.bottom <= 0) continue;
              const tag = el.tagName;
              const role = tag === 'A' ? 'link'
                         : tag === 'INPUT' ? 'input'
                         : tag === 'SELECT' ? 'select'
                         : 'button';
              const labelRaw = el.getAttribute('aria-label') || el.innerText || el.value || '';
              const cy = el.getAttribute('data-cy');
              const selector = cy ? '[data-cy="' + cy + '"]' : (el.id ? '#' + el.id : '');
              interactive.push({ role: role, label: String(labelRaw).trim().slice(0, 60), selector: selector });
            }
            return {
              url: location.href,
              title: document.title,
              visible_text: (document.body && document.body.innerText || '').slice(0, 800),
              interactive: interactive,
            };
          };
        }
      })();
    `;
    await this.view.webContents.executeJavaScript(js, true);
  }

  async captureBrowserSnapshot(): Promise<import('../../shared/types').ScreenSnapshotBrowser | null> {
    if (!this.view) return null;
    try {
      const json = await this.view.webContents.executeJavaScript(
        'JSON.stringify(window.__humanoideSnapshot ? window.__humanoideSnapshot() : null)',
        true,
      );
      if (typeof json !== 'string' || json === 'null') return null;
      return JSON.parse(json) as import('../../shared/types').ScreenSnapshotBrowser;
    } catch {
      return null;
    }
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
