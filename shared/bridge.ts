import type {
  AppState,
  CursorEvent,
  DraftConfig,
  ExportPreset,
  RegionInit,
  RegionRect,
  Settings,
  WindowInfo,
} from './types'

export interface LightRecBridge {
  getState: () => Promise<AppState>
  updateDraft: (patch: Partial<DraftConfig>) => Promise<AppState>
  updateSettings: (patch: Partial<Settings>) => Promise<AppState>
  refreshDevices: () => Promise<AppState>
  listWindows: () => Promise<WindowInfo[]>
  pickDirectory: () => Promise<string | null>
  openRegion: () => Promise<void>
  getRegionInit: () => Promise<RegionInit>
  confirmRegion: (region: RegionRect) => Promise<void>
  cancelRegion: () => Promise<void>
  setAspectLock: (lock: boolean) => Promise<void>
  startRecording: () => Promise<void>
  pauseRecording: () => Promise<void>
  resumeRecording: () => Promise<void>
  stopRecording: () => Promise<void>
  toggleMic: () => Promise<void>
  toggleCamera: () => Promise<void>
  finishCountdown: () => Promise<void>
  cancelCountdown: () => Promise<void>
  exportVideo: (preset: ExportPreset) => Promise<void>
  cancelExport: () => Promise<void>
  revealPath: (target: string) => Promise<void>
  backToSetup: () => Promise<void>
  openSettings: () => Promise<void>
  redetectMachine: () => Promise<void>
  togglePrompter: () => Promise<void>
  hidePrompter: () => Promise<void>
  resizePrompter: (width: number, height: number) => Promise<void>
  windowControl: (action: 'minimize' | 'maximize' | 'close') => Promise<void>
  onState: (cb: (state: AppState) => void) => () => void
  onTick: (cb: (elapsedMs: number) => void) => () => void
  onExportProgress: (cb: (progress: number) => void) => () => void
  onCursor: (cb: (event: CursorEvent) => void) => () => void
}
