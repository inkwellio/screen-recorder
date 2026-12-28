import type { MachineProfile } from './quality'

export type CaptureMode = 'screen' | 'region' | 'window'
export type PipPosition = 'tl' | 'tr' | 'bl' | 'br'
export type PipShape = 'circle' | 'square'
export type AppView = 'setup' | 'settings' | 'export'
export type RecordStatus = 'idle' | 'countdown' | 'recording' | 'paused' | 'finalizing'
/**
 * 'tracks' writes each audio track (system audio, microphone) to its own WAV instead of a video;
 * 'gif' writes a chosen stretch of the recording as an animated GIF.
 */
export type ExportPreset = 'high' | 'source' | 'shorts' | 'tracks' | 'gif'

/** A stretch of the recording to export as a looping GIF. Times in seconds on the video timeline. */
export interface GifOptions {
  start: number
  end: number
  /** Output width in pixels (height follows the aspect ratio); never above the recording's own width. */
  width: number
  fps: number
}

export const GIF_WIDTHS = [480, 720, 960] as const
export const GIF_FPS = [10, 15, 20] as const
export const GIF_DEFAULTS = { width: 720, fps: 15, length: 5 }
/** GIF files grow quickly: a hint above this length, and a hard limit. */
export const GIF_WARN_SECONDS = 15
export const GIF_MAX_SECONDS = 60
export const GIF_MIN_SECONDS = 0.2

/** How a landscape recording becomes a 9:16 Short. */
export interface ShortsOptions {
  /** 'crop' keeps a vertical slice; 'follow' slides it after the mouse; 'fit' keeps the whole frame over a blurred fill. */
  mode: 'crop' | 'follow' | 'fit'
  /** Horizontal position of the crop window, 0 (left edge) … 1 (right edge). */
  position: number
}

export const SHORTS_SIZE = { width: 1080, height: 1920 }
/** YouTube treats uploads up to this long as Shorts. */
export const SHORTS_MAX_SECONDS = 180

/** The 9:16 slice of a width×height frame (even sizes), and how much it is scaled up to 1080×1920. */
export function shortsCrop(width: number, height: number, position: number): { x: number; y: number; width: number; height: number; upscale: number } {
  const evenDown = (value: number) => Math.max(2, Math.floor(value / 2) * 2)
  // Keep the full height when the source is wide enough, then take the 9:16 width (rounded to even);
  // deriving height from an already-rounded width would throw away a few rows.
  const cropHeight = evenDown(Math.min(height, (width * 16) / 9))
  const cropWidth = Math.min(evenDown(width), evenDown(Math.round((cropHeight * 9) / 16)))
  const p = Math.min(1, Math.max(0, position))
  return {
    // Offsets are rounded down to even numbers so 4:2:0 chroma stays aligned.
    x: Math.min(width - cropWidth, Math.max(0, Math.floor(((width - cropWidth) * p) / 2) * 2)),
    y: Math.max(0, Math.floor((height - cropHeight) / 4) * 2),
    width: cropWidth,
    height: cropHeight,
    upscale: SHORTS_SIZE.height / cropHeight,
  }
}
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

/** Sentinel device ID that always follows Windows' current default audio endpoint. */
export const DEFAULT_DEVICE_ID = 'default'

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

export type PrompterTheme = 'ink' | 'paper' | 'black' | 'sage'

/**
 * Prompter colour themes. `panel`, `text` and `mark` (bold / emphasis) are "r, g, b" triplets so the panel opacity can be
 * applied on top; `light` themes use dark text and therefore a light text shadow.
 */
export const PROMPTER_THEMES: ReadonlyArray<{ id: PrompterTheme; name: string; panel: string; text: string; mark: string; light: boolean }> = [
  { id: 'ink', name: '墨色', panel: '30, 26, 20', text: '251, 247, 238', mark: '255, 204, 120', light: false },
  { id: 'paper', name: '纸张', panel: '250, 247, 239', text: '42, 37, 30', mark: '176, 58, 38', light: true },
  { id: 'black', name: '纯黑', panel: '0, 0, 0', text: '255, 255, 255', mark: '255, 214, 102', light: false },
  { id: 'sage', name: '护眼', panel: '31, 44, 36', text: '230, 239, 224', mark: '246, 216, 140', light: false },
]

export function prompterTheme(id: PrompterTheme | undefined): (typeof PROMPTER_THEMES)[number] {
  return PROMPTER_THEMES.find((theme) => theme.id === id) ?? PROMPTER_THEMES[0]
}

/** Teleprompter shown during recording; its window is excluded from capture. */
export interface PrompterSettings {
  text: string
  /** Show the prompter window while recording (when there is text). */
  enabled: boolean
  /** Font size in px. */
  fontSize: number
  /** Auto-scroll speed 0–100; 0 means scroll by hand only. */
  speed: number
  /** Panel background opacity 0–100; 0 leaves only the (shadowed) text over the screen. */
  opacity: number
  theme: PrompterTheme
  /** Last window position and size in DIP, or null for the default spot above the recording. */
  bounds: { x: number; y: number; width: number; height: number } | null
}

export const PROMPTER_FONT = { min: 16, max: 64, default: 26 }
/** Default font size of earlier builds; settings still at it are moved to the new default. */
export const LEGACY_PROMPTER_FONT = 34
/** Smallest prompter window, in DIP. */
export const PROMPTER_MIN = { width: 360, height: 150 }

/** Default prompter spot: a tall column on the left of the display's work area, vertically centred. */
export function defaultPrompterBounds(area: { x: number; y: number; width: number; height: number }): { x: number; y: number; width: number; height: number } {
  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
  const margin = 32
  const width = Math.min(area.width - margin * 2, clamp(Math.round(area.width * 0.3), 380, 560))
  const height = Math.min(area.height - margin * 2, clamp(Math.round(area.height * 0.6), 320, 680))
  return { x: area.x + margin, y: Math.round(area.y + (area.height - height) / 2), width, height }
}

export function defaultPrompter(): PrompterSettings {
  return { text: '', enabled: true, fontSize: PROMPTER_FONT.default, speed: 30, opacity: 45, theme: 'ink', bounds: null }
}

/** Auto-scroll speed in px per second for a 0–100 setting, scaled with the font so lines pass at a similar pace. */
export function prompterPxPerSecond(speed: number, fontSize: number): number {
  return (Math.max(0, Math.min(100, speed)) / 100) * fontSize * 3
}

/** Microphone noise reduction applied when exporting (the recorded master keeps the raw mic). */
export type DenoiseLevel = 'off' | 'light' | 'standard' | 'strong'

export const DENOISE_LEVELS: ReadonlyArray<{ id: DenoiseLevel; name: string }> = [
  { id: 'off', name: '关' },
  { id: 'light', name: '轻' },
  { id: 'standard', name: '标准' },
  { id: 'strong', name: '强' },
]

export interface Settings {
  hotkeys: Hotkeys
  saveDir: string
  systemDeviceId: string
  micDeviceId: string
  cameraDeviceId: string
  prompter: PrompterSettings
  micDenoise: DenoiseLevel
  /** Mix system audio and microphone into one output track on export. */
  mixAudio: boolean
  /** Landscape exports zoom in towards clicks and follow the cursor (needs a recorded cursor path). Off by default. */
  autoZoom?: boolean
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
  /** Remove the camera background and show only the person (Windows only; the shape is then unused). */
  pipCutout: boolean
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
  /** The prompter window is currently on screen. */
  prompterVisible?: boolean
  /** Live low-disk alert shown on the floating recording bar. */
  diskWarning?: string | null
}

export interface RecordingResult {
  id: string
  filename: string
  previewPath: string
  previewUrl: string
  /** Extracted mic-only stream for in-app dual-track preview playback. */
  previewMicPath?: string
  previewMicUrl?: string
  directory: string
  width: number
  height: number
  fps: number
  durationSec: number
  sizeBytes: number
  hasSystemAudio: boolean
  hasMicAudio: boolean
  createdAt: string
  /** A cursor path was recorded (screen / region recordings), so Shorts can follow the mouse. */
  hasCursorPath?: boolean
  /** Codec of the master, e.g. 'h264' or 'hevc'. */
  videoCodec: string
  /** The master keeps full 4:4:4 chroma. */
  chroma444: boolean
}

/** Outcome of saving a cover image: the PNG's path and a URL the renderer can show, or an error. */
export type ThumbnailResult = { path: string; url: string; time: number } | { error: string }

export interface ExportJob {
  status: 'idle' | 'running' | 'done' | 'error'
  progress: number
  preset: ExportPreset | null
  outputPath: string | null
  /** Every file the job wrote (the 'tracks' preset writes one WAV per track); outputPath is the first. */
  outputPaths?: string[]
  error: string | null
}

export interface DeviceLists {
  system: DeviceInfo[]
  mic: DeviceInfo[]
  camera: DeviceInfo[]
}

export type LogLevel = 'info' | 'warn' | 'error'
export type LogCategory = 'app' | 'record' | 'audio' | 'export' | 'preview' | 'disk' | 'ui'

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
  logDir: string
  /** Detected hardware, or null until the first detection finishes. */
  machine: MachineProfile | null
  machineDetecting: boolean
  /** True until the first device listing after startup finishes. */
  devicesLoading: boolean
  /**
   * Windows can hide our overlay windows from screen capture (Windows 10 2004+).
   * Without it the prompter and recording bar would end up in the video.
   */
  captureExclusion: boolean
  /** The main window is maximized (the caption button then shows "restore"). */
  windowMaximized: boolean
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
    pipCutout: false,
    cursorEffects: true,
    fps: 60,
    chroma444: false,
    autoQuality: true,
    lockAspect: true,
  }
}
