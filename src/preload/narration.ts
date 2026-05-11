import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { CHANNELS } from '../shared/ipc-contracts';

type Unsubscribe = () => void;

contextBridge.exposeInMainWorld('narrationApi', {
  onNarrate: (cb: (text: string, verbatim: boolean) => void): Unsubscribe => {
    const handler = (_e: IpcRendererEvent, p: { text: string; verbatim: boolean }) =>
      cb(p.text, p.verbatim);
    ipcRenderer.on(CHANNELS.NarrationCaption, handler);
    return () => ipcRenderer.removeListener(CHANNELS.NarrationCaption, handler);
  },
});
