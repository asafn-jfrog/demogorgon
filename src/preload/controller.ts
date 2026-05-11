import { contextBridge, ipcRenderer } from 'electron';
import { CHANNELS } from '../shared/ipc-contracts';

contextBridge.exposeInMainWorld('controllerApi', {
  sendChat: (text: string) => ipcRenderer.invoke(CHANNELS.ChatSend, { text }),
  start: () => ipcRenderer.invoke(CHANNELS.TransportStart, {}),
  pause: () => ipcRenderer.invoke(CHANNELS.TransportPause, {}),
  resume: () => ipcRenderer.invoke(CHANNELS.TransportResume, {}),
  stop: () => ipcRenderer.invoke(CHANNELS.TransportStop, {}),
  listRunbooks: () => ipcRenderer.invoke(CHANNELS.ListRunbooks, {}),
  onAgentText: (cb: (text: string) => void) =>
    ipcRenderer.on(CHANNELS.ChatAgentText, (_e, p) => cb(p.text)),
  onSystemEvent: (cb: (e: { text: string; level: string }) => void) =>
    ipcRenderer.on(CHANNELS.SystemEvent, (_e, p) => cb(p)),
  onStateUpdate: (cb: (s: unknown) => void) =>
    ipcRenderer.on(CHANNELS.StateUpdate, (_e, p) => cb(p)),
});
