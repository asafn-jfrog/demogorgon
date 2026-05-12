import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { CHANNELS } from '../shared/ipc-contracts';

type Unsubscribe = () => void;

function on<P>(channel: string, cb: (payload: P) => void): Unsubscribe {
  const handler = (_e: IpcRendererEvent, payload: P) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('viewportApi', {
  onSurfaceSwitch: (cb: (surface: 'browser' | 'terminal') => void): Unsubscribe =>
    on<{ surface: 'browser' | 'terminal' }>(CHANNELS.SurfaceSwitch, p => cb(p.surface)),
  onTerminalData: (cb: (chunk: string) => void): Unsubscribe =>
    on<{ chunk: string }>(CHANNELS.TerminalData, p => cb(p.chunk)),
  onUrlUpdate: (cb: (url: string) => void): Unsubscribe =>
    on<{ url: string }>(CHANNELS.ViewportUrlUpdate, p => cb(p.url)),
  sendTerminalInput: (chunk: string) => ipcRenderer.send(CHANNELS.TerminalInput, { chunk }),
  sendTerminalResize: (cols: number, rows: number) =>
    ipcRenderer.send(CHANNELS.TerminalResize, { cols, rows }),
});
