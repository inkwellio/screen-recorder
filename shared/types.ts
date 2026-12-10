import type { MachineProfile } from './quality'

export type CaptureMode = 'screen' | 'region' | 'window'
export type PipPosition = 'tl' | 'tr' | 'bl' | 'br'
export type PipShape = 'circle' | 'square'
export type AppView = 'setup' | 'settings' | 'export'
export type RecordStatus = 'idle' | 'countdown' | 'recording' | 'paused' | 'finalizing'
export type ExportPreset = 'high' | 'source'
/** A fixed frame rate, or 'auto' to follow the display's refresh rate. */
export type FpsSetting = 30 | 60 | 'auto'

/** Shown when the display being recorded is in HDR mode. */
export const HDR_NOTE = '这块屏幕开启了 HDR，录制画面可能偏灰或过曝。追求准确色彩时，可在 Windows 设置 > 显示 中暂时关闭 HDR 再录制'

/** Highest frame rate 'auto' will record at, whatever the display refresh rate. */
export const MAX_AUTO_FPS = 120

/** Frame rate actually recorded for a setting on a display refreshing at `refreshRate` Hz. */
export function resolveFps(setting: FpsSetting, refreshRate: number | undefined): number {
  if (setting !== 'auto') return setting
  const hz = Math.round(refreshRate ?? 0)
  if (!Number.isFinite(hz) || hz <= 0) return 60
  return Math.max(30, Math.min(MAX_AUTO_FPS, hz))
}

export interface RegionRect {
  x: number
  y: number
  width: number
  height: number
  displayId: number
}

export interface DisplayInfo {
  id: number
  label: string
  bounds: { x: number; y: number; width: number; height: number }
  scaleFactor: number
  primary: boolean
  /** Refresh rate in Hz (0 when unknown). */
  refreshRate: number
  /** The display is in HDR mode; desktop capture then looks washed out or clipped. */
  hdr: boolean
}

export interface DeviceInfo {
  id: string
  name: string
  kind: 'system' | 'mic' | 'camera'
}

export interface WindowInfo {
  id: string
  name: string
  thumbnail: string
  appIcon?: string
}

export interface Hotkeys {
  toggle: string
  stop: string
  region: string
}

export interface Settings {
  hotkeys: Hotkeys
  saveDir: string
  systemDeviceId: string
  micDeviceId: string
  cameraDeviceId: string
}

export interface DraftConfig {
  mode: CaptureMode
  region: RegionRect | null
  windowId: string | null
  windowTitle: string | null
  displayId: number | null
  systemAudioEnabled: boolean
  systemVolume: number
  micEnabled: boolean
  micVolume: number
  cameraEnabled: boolean
  cameraOnly: boolean
  pipPosition: PipPosition
  pipSize: number
  pipShape: PipShape
  cursorEffects: boolean
  fps: FpsSetting
  /** Record with full 4:4:4 chroma so small coloured text stays crisp. */
  chroma444: boolean
  /** Let the app pick frame rate, chroma and camera size from the detected hardware. */
  autoQuality: boolean
  lockAspect: boolean
}

export interface RecordingPublic {
  status: RecordStatus
  elapsedMs: number
  backend: string | null
  micEnabled: boolean
  cameraEnabled: boolean
  paused: boolean
}

export interface RecordingResult {
  id: string
  filename: string
  previewPath: string
  previewUrl: string
  directory: string
  width: number
  height: number
  fps: number
  durationSec: number
  sizeBytes: number
  hasSystemAudio: boolean
  hasMicAudio: boolean
  createdAt: string
  /** Codec of the master, e.g. 'h264' or 'hevc'. */
  videoCodec: string
  /** The master keeps full 4:4:4 chroma. */
  chroma444: boolean
}

export interface ExportJob {
  status: 'idle' | 'running' | 'done' | 'error'
  progress: number
  preset: ExportPreset | null
  outputPath: string | null
  error: string | null
}

export interface DeviceLists {
  system: DeviceInfo[]
  mic: DeviceInfo[]
  camera: DeviceInfo[]
}

export interface AppState {
  view: AppView
  draft: DraftConfig
  settings: Settings
  devices: DeviceLists
  displays: DisplayInfo[]
  recording: RecordingPublic
  result: RecordingResult | null
  exportJob: ExportJob
  error: string | null
  warning: string | null
  platform: string
  /** Detected hardware, or null until the first detection finishes. */
  machine: MachineProfile | null
  machineDetecting: boolean
  /** True until the first device listing after startup finishes. */
  devicesLoading: boolean
}

export interface CursorEvent {
  x: number
  y: number
  type: 'move' | 'down' | 'up'
  button: number
}

export interface RegionInit {
  origin: { x: number; y: number }
  size: { width: number; height: number }
  displays: DisplayInfo[]
  lockAspect: boolean
  region: RegionRect | null
}

export const DEFAULT_HOTKEYS: Hotkeys = {
  toggle: 'Ctrl+Alt+R',
  stop: 'Ctrl+Alt+S',
  region: 'Ctrl+Alt+A',
}

export function defaultDraft(): DraftConfig {
  return {
    mode: 'region',
    region: null,
    windowId: null,
    windowTitle: null,
    displayId: null,
    systemAudioEnabled: true,
    systemVolume: 85,
    micEnabled: true,
    micVolume: 78,
    cameraEnabled: true,
    cameraOnly: false,
    pipPosition: 'br',
    pipSize: 24,
    pipShape: 'circle',
    cursorEffects: true,
    fps: 60,
    chroma444: false,
    autoQuality: true,
    lockAspect: true,
  }
}
