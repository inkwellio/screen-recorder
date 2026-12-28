import type {
  AppState,
  CursorEvent,
  DenoiseLevel,
  ShortsOptions,
  DraftConfig,
  ExportPreset,
  GifOptions,
  LogCategory,
  LogLevel,
  RegionInit,
  RegionRect,
  Settings,
  ThumbnailResult,
  WindowInfo,
} from './types'
import type { CursorPath } from './cursorPath'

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
  /** From the hidden cutout window: one square RGBA frame, transparent where there is no person. */
  cutoutFrame: (frame: Uint8Array) => void
  cutoutFailed: (message: string) => void
  finishCountdown: () => Promise<void>
  cancelCountdown: () => Promise<void>
  /** Starts an export; `shorts` frames a Short, `gif` picks the stretch and size of a GIF. */
  exportVideo: (preset: ExportPreset, shorts?: ShortsOptions, gif?: GifOptions) => Promise<void>
  cancelExport: () => Promise<void>
  /** The current recording's cursor path, for previewing the follow-the-mouse Short. */
  cursorPath: () => Promise<CursorPath | null>
  /** URL of an A/B clip of the mic track from `start` (seconds); level 'off' gives the raw clip. */
  denoiseClip: (start: number, level: DenoiseLevel) => Promise<string | null>
  /** Saves the frame at `time` (seconds) as a 1280×720 PNG cover image in the save folder. */
  captureThumbnail: (time: number) => Promise<ThumbnailResult>
  revealPath: (target: string) => Promise<void>
  openLogDir: () => Promise<void>
  logEvent: (category: LogCategory, event: string, data?: Record<string, unknown>, level?: LogLevel) => void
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
