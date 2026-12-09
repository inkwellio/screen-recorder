export type CaptureMode = 'screen' | 'region' | 'window'
export type PipPosition = 'tl' | 'tr' | 'bl' | 'br'
export type PipShape = 'circle' | 'square'
export type AppView = 'setup' | 'settings' | 'export'
export type RecordStatus = 'idle' | 'countdown' | 'recording' | 'paused' | 'finalizing'
export type ExportPreset = 'high' | 'source'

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
  fps: 30 | 60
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
    lockAspect: true,
  }
}
