import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { CHANNELS } from '../shared/ipc-contracts';

type Unsubscribe = () => void;

function on<P>(channel: string, cb: (payload: P) => void): Unsubscribe {
  const handler = (_e: IpcRendererEvent, payload: P) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('controllerApi', {
  sendChat: (text: string) => ipcRenderer.invoke(CHANNELS.ChatSend, { text }),
  start: (runbookId?: string) => ipcRenderer.invoke(CHANNELS.TransportStart, runbookId ? { runbookId } : {}),
  pause: () => ipcRenderer.invoke(CHANNELS.TransportPause, {}),
  resume: () => ipcRenderer.invoke(CHANNELS.TransportResume, {}),
  stop: () => ipcRenderer.invoke(CHANNELS.TransportStop, {}),
  listRunbooks: () => ipcRenderer.invoke(CHANNELS.ListRunbooks, {}),
  onAgentText: (cb: (text: string) => void): Unsubscribe =>
    on<{ text: string }>(CHANNELS.ChatAgentText, p => cb(p.text)),
  onSystemEvent: (cb: (e: { text: string; level: string }) => void): Unsubscribe =>
    on<{ text: string; level: string }>(CHANNELS.SystemEvent, p => cb(p)),
  onStateUpdate: (cb: (s: unknown) => void): Unsubscribe =>
    on<unknown>(CHANNELS.StateUpdate, p => cb(p)),
});
