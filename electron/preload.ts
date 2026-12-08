import { contextBridge, ipcRenderer } from 'electron';
import type { StudioAPI, ProjectState } from '../shared/types';
import { exposeVideoImports, reportAppearance } from '../studio/native/preload-bridge';

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(`studio:${channel}`, ...args);
const api: StudioAPI = {
  getState: () => invoke('state'),
  createProject: (name, directory) => invoke('create', name, directory),
  openProject: directory => invoke('open', directory),
  importFiles: (paths, sourceId) => invoke('import', paths, sourceId),
  transcribe: (id, cpu) => invoke('transcribe', id, cpu),
  diagnostics: () => invoke('diagnostics'),
  mediaUrl: (id, relative) => `media://${encodeURIComponent(id)}/${relative.split(/[\\/]/).map(encodeURIComponent).join('/')}`,
  openExternal: url => invoke('external', url),
  onState: callback => { const listener = (_event: unknown, state: ProjectState) => callback(state); ipcRenderer.on('studio:state', listener); return () => ipcRenderer.removeListener('studio:state', listener); },
  onFlush: callback => {
    const listener = async (_event: unknown, requestId: string) => {
      try { await callback(); ipcRenderer.send('studio:flushed', requestId, null); }
      catch (error) { ipcRenderer.send('studio:flushed', requestId, String(error)); }
    };
    ipcRenderer.on('studio:flush', listener);
    return () => ipcRenderer.removeListener('studio:flush', listener);
  },
};
contextBridge.exposeInMainWorld('studio', api);
exposeVideoImports();
reportAppearance();
