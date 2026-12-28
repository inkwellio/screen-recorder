import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { LightRecBridge } from '../shared/bridge'
import type { CursorPath } from '../shared/cursorPath'
import type { AppState, CursorEvent, DenoiseLevel, ShortsOptions, DraftConfig, ExportPreset, GifOptions, LogCategory, LogLevel, RegionInit, RegionRect, Settings, ThumbnailResult, WindowInfo } from '../shared/types'

function listen<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => cb(payload)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.removeListener(channel, handler)
  }
}

const api: LightRecBridge = {
  getState: (): Promise<AppState> => ipcRenderer.invoke('state:get'),
  updateDraft: (patch: Partial<DraftConfig>): Promise<AppState> => ipcRenderer.invoke('state:update-draft', patch),
  updateSettings: (patch: Partial<Settings>): Promise<AppState> => ipcRenderer.invoke('state:update-settings', patch),
  refreshDevices: (): Promise<AppState> => ipcRenderer.invoke('devices:refresh'),
  listWindows: (): Promise<WindowInfo[]> => ipcRenderer.invoke('windows:list'),
  pickDirectory: (): Promise<string | null> => ipcRenderer.invoke('dialog:directory'),
  openRegion: (): Promise<void> => ipcRenderer.invoke('region:open'),
  getRegionInit: (): Promise<RegionInit> => ipcRenderer.invoke('region:init'),
  confirmRegion: (region: RegionRect): Promise<void> => ipcRenderer.invoke('region:confirm', region),
  cancelRegion: (): Promise<void> => ipcRenderer.invoke('region:cancel'),
  setAspectLock: (lock: boolean): Promise<void> => ipcRenderer.invoke('region:lock', lock),
  startRecording: (): Promise<void> => ipcRenderer.invoke('rec:start'),
  pauseRecording: (): Promise<void> => ipcRenderer.invoke('rec:pause'),
  resumeRecording: (): Promise<void> => ipcRenderer.invoke('rec:resume'),
  stopRecording: (): Promise<void> => ipcRenderer.invoke('rec:stop'),
  toggleMic: (): Promise<void> => ipcRenderer.invoke('rec:toggle-mic'),
  toggleCamera: (): Promise<void> => ipcRenderer.invoke('rec:toggle-camera'),
  cutoutFrame: (frame: Uint8Array): void => ipcRenderer.send('cutout:frame', frame),
  cutoutFailed: (message: string): void => ipcRenderer.send('cutout:failed', message),
  finishCountdown: (): Promise<void> => ipcRenderer.invoke('countdown:done'),
  cancelCountdown: (): Promise<void> => ipcRenderer.invoke('countdown:cancel'),
  exportVideo: (preset: ExportPreset, shorts?: ShortsOptions, gif?: GifOptions): Promise<void> => ipcRenderer.invoke('export:start', preset, shorts, gif),
  cancelExport: (): Promise<void> => ipcRenderer.invoke('export:cancel'),
  cursorPath: (): Promise<CursorPath | null> => ipcRenderer.invoke('export:cursor-path'),
  denoiseClip: (start: number, level: DenoiseLevel): Promise<string | null> => ipcRenderer.invoke('export:denoise-clip', { start, level }),
  captureThumbnail: (time: number): Promise<ThumbnailResult> => ipcRenderer.invoke('export:thumbnail', time),
  revealPath: (target: string): Promise<void> => ipcRenderer.invoke('shell:reveal', target),
  openLogDir: (): Promise<void> => ipcRenderer.invoke('logs:open'),
  logEvent: (category: LogCategory, event: string, data?: Record<string, unknown>, level?: LogLevel): void => {
    ipcRenderer.send('logs:event', { category, event, data, level })
  },
  backToSetup: (): Promise<void> => ipcRenderer.invoke('nav:setup'),
  openSettings: (): Promise<void> => ipcRenderer.invoke('nav:settings'),
  redetectMachine: (): Promise<void> => ipcRenderer.invoke('machine:detect'),
  togglePrompter: (): Promise<void> => ipcRenderer.invoke('prompter:toggle'),
  hidePrompter: (): Promise<void> => ipcRenderer.invoke('prompter:hide'),
  resizePrompter: (width: number, height: number): Promise<void> => ipcRenderer.invoke('prompter:resize', { width, height }),
  windowControl: (action: 'minimize' | 'maximize' | 'close'): Promise<void> => ipcRenderer.invoke('window:control', action),
  onState: (cb: (state: AppState) => void): (() => void) => listen('state', cb),
  onTick: (cb: (elapsedMs: number) => void): (() => void) => listen('rec:tick', cb),
  onExportProgress: (cb: (progress: number) => void): (() => void) => listen('export:progress', cb),
  onCursor: (cb: (event: CursorEvent) => void): (() => void) => listen('cursor', cb),
}

contextBridge.exposeInMainWorld('lightrec', api)
