import { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, screen, shell, systemPreferences } from 'electron'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { AttemptInput } from './attempts'
import { backendLabel, buildAttempts, H264_HW_MAX, preferBackend } from './attempts'
import { startAudioPump, type PumpHandle } from './audio-feed'
import { resolveAudioHelper, resolveFfmpeg, resolveFfprobe } from './binaries'
import { CUTOUT_FPS, CUTOUT_MAX_SIZE, startCutoutPump, type CutoutPump } from './cutout-feed'
import { startCursorTracker } from './cursor-track'
import { avfoundationScreenId, explainMacCaptureFailure, isLoopbackName, listDevices, pickCameraMode, probeCameraModes, type DeviceCatalog } from './devices'
import { compactError, LiveEncode, remuxPreview } from './engine'
import { classifyDiskSpace, DISK_CHECK_INTERVAL_MS, DISK_CRITICAL_BYTES, formatDiskSize, freeDiskBytes, freeDiskBytesAsync } from './disk'
import { createLogger, parseFfmpegStats, type AppLogger } from './logger'
import { startExport, startGifExport, startTrackExport, type ExportHandle } from './export'
import { handleMediaProtocol, mediaUrl, registerMediaScheme } from './media-protocol'
import { probeCaps, probeMedia } from './media-info'
import { buildDenoisePreviewArgs, buildNoiseFloorArgs, buildThumbnailArgs, captureRect, clampThumbnailTime, DEFAULT_NOISE_FLOOR_DB, denoiseFilter, even, micStreamIndex, fileTimeLabel, parseNoiseFloor, thumbnailSuffix, type CameraMode, type EncoderKind } from './plan'
import { runCommand } from './proc'
import { dropSegments, purgeStaleSessions, removeDir, samePath, sessionsRoot } from './sessions'
import { debouncedSaver, ensureDir, loadPersisted, savePersisted, SETTINGS_VERSION } from './store'
import {
  closeWindow,
  closeWindowAndWait,
  createBarWindow,
  createPrompterWindow,
  setPrompterVisible,
  createCountdownWindow,
  createCursorWindow,
  createCutoutWindow,
  createMainWindow as buildMainWindow,
  createRegionWindow,
  setCaptureExcluded,
} from './windows'
import type { AudioRequest } from './plan'
import type {
  AppState,
  DeviceInfo,
  DisplayInfo,
  DraftConfig,
  ExportPreset,
  LogCategory,
  LogLevel,
  RecordingResult,
  RegionInit,
  RegionRect,
  Settings,
  ThumbnailResult,
} from '../shared/types'
import { GIF_FPS, GIF_MAX_SECONDS, GIF_MIN_SECONDS, GIF_WIDTHS, type GifOptions } from '../shared/types'
import { DEFAULT_DEVICE_ID, type DenoiseLevel, type ShortsOptions, defaultPrompterBounds, shortsCrop, HDR_NOTE, PROMPTER_MIN, resolveFps } from '../shared/types'
import { autoQuality, type MachineProfile } from '../shared/quality'
import { followCommands, followTrack, mapCursorSamples, type CursorPath, type SegmentTiming } from '../shared/cursorPath'
import { sliceZoomTrack, zoomCommands, zoomSpans, zoomTrack } from '../shared/zoomPath'
import { detectMachine, gpuNameFrom, machineFingerprint } from './machine'

registerMediaScheme()

if (process.platform === 'linux') app.commandLine.appendSwitch('enable-transparent-visuals')
app.setName('LightRec')
app.setAppUserModelId('io.inkwell.lightrec')

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) app.quit()

let ffmpegBin = ''
let ffprobeBin = ''
let helperPath: string | null = null
let caps: AttemptInput['caps'] = {
  nvenc: false, qsv: false, amf: false, ddagrab: false, gdigrab: false, x11grab: false, avfoundation: false, videotoolbox: false,
}
/** What the ffmpeg build contains; `caps` narrows this to what actually works once detection ran. */
let compiledCaps: AttemptInput['caps'] = caps
let machineTask: Promise<MachineProfile | null> | null = null
/** Resolves once ffmpeg capabilities and device lists are known; started after the window opens. */
let ready: Promise<void> = Promise.resolve()
/** Delay after the main window appears before background work that competes for the CPU. */
const IDLE_DELAY_MS = 2000
let catalog: DeviceCatalog = { system: [], mic: [], camera: [], dshowAudio: [], screens: [] }
let state: AppState
let storeFile = ''
let logDir = ''
let logger: AppLogger | null = null
const processStartAt = Date.now()
let bootTimings = { electronReadyMs: 0, resolveBinariesMs: 0, loadStoreMs: 0, createWindowMs: 0 }
let windowCreatedAt = 0
let recordClickAt = 0
let mainWindow: BrowserWindow | null = null
let regionWindow: BrowserWindow | null = null
let countdownWindow: BrowserWindow | null = null
let barWindow: BrowserWindow | null = null
let cursorWindow: BrowserWindow | null = null
let prompterWindow: BrowserWindow | null = null

/**
 * WDA_EXCLUDEFROMCAPTURE (Windows 10 2004, build 19041) hides content-protected windows from
 * both ddagrab and gdigrab. Older Windows draws them as black boxes instead.
 */
const captureExclusion = process.platform === 'win32' && Number(os.release().split('.')[2] ?? 0) >= 19041
let pendingStart = false
let regionConfirmed = false
let encode: LiveEncode | null = null
let pump: PumpHandle | null = null
/** The hidden background-removal window and its feed to ffmpeg, kept while segments rotate. */
let cutout: { win: BrowserWindow; pump: CutoutPump; device: string; ready: Promise<void> } | null = null
/** Bumped by every start and stop, so a start overtaken by a stop does not leave a window behind. */
let cutoutRun = 0
let cursorCtl: { stop: () => void } | null = null
let exportJob: ExportHandle | null = null
/** Set once the current result has been exported, so its session folder may be removed. */
let resultExported = false
let lastBackend: string | null = null
let tickTimer: NodeJS.Timeout | null = null
let lastDiskCheckAt = 0
let diskCheckInFlight = false
let diskAutoStopping = false
let segmentStartedAt = 0
let elapsedBase = 0
let sessionLocked = false
let quitting = false
let hotkeysOn = true
/** Serializes recording lifecycle transitions so overlapping clicks never spawn competing ffmpeg processes. */
let recQueue: Promise<void> = Promise.resolve()
function serializeRec(task: () => Promise<void>): Promise<void> {
  const run = recQueue.then(task, task)
  recQueue = run.catch(() => undefined)
  return run
}
let session: {
  dir: string
  id: string
  filename: string
  segments: string[]
  hasSystem: boolean
  hasMic: boolean
  micVolume: number
  /**
   * Backend + encoder of the first segment. Later segments must use the same one,
   * otherwise the stream-copy concat in remuxPreview mixes incompatible streams.
   */
  backend: string | null
  /** Frame rate, chroma and camera cap chosen for the first segment and reused for the rest. */
  quality: { fps: number; chroma444: boolean; cameraMaxPixels: number } | null
  /** Captured screen area in physical pixels (screen / region only); the cursor path is relative to it. */
  captureRect: { x: number; y: number; width: number; height: number } | null
  /** Raw cursor samples, flat [wallMs, x, y, …] in physical screen pixels, taken while recording. */
  cursorSamples: number[]
  /** Raw mouse-button presses, same layout as cursorSamples; drive the auto zoom. */
  cursorClicks: number[]
  /** Wall-clock time each segment's capture was asked to stop, in segment order. */
  segmentStops: number[]
  /** Avoids repeating the low-disk banner warning during one recording session. */
  diskLowWarned: boolean
} | null = null

function log(line: string, level: LogLevel = 'info'): void {
  if (logger) logger.log(line, level)
  else console.log(`[${new Date().toISOString()}] [${level.toUpperCase()}] ${line}`)
}

function logEvent(category: LogCategory, event: string, data?: Record<string, unknown>, level: LogLevel = 'info'): void {
  if (logger) logger.event(category, event, data, level)
  else log(`[${category}:${event}]${data ? ` ${JSON.stringify(data)}` : ''}`, level)
}

/** Whether the main window is currently excluded from screen capture. */
let mainCaptureExcluded = false

/**
 * The main window is excluded from capture only while a recording runs (countdown to finalizing),
 * so it never ends up in the video even if restored mid-recording. The rest of the time it must
 * show up in screenshots and screen sharing like any other window.
 */
function syncMainCaptureExclusion(): void {
  const excluded = state.recording.status !== 'idle'
  if (!mainWindow || mainWindow.isDestroyed() || excluded === mainCaptureExcluded) return
  setCaptureExcluded(mainWindow, excluded)
  mainCaptureExcluded = excluded
}

function broadcast(): void {
  syncMainCaptureExclusion()
  const snapshot = structuredClone(state)
  for (const win of [mainWindow, barWindow, prompterWindow]) {
    if (win && !win.isDestroyed()) win.webContents.send('state', snapshot)
  }
}

const saver = debouncedSaver(() => {
  if (!storeFile) return
  try {
    savePersisted(storeFile, { version: SETTINGS_VERSION, settings: state.settings, draft: state.draft, lastBackend, machine: state.machine })
  } catch (error) {
    log(`无法保存设置 ${error instanceof Error ? error.message : String(error)}`)
  }
})

function persist(): void {
  saver.schedule()
}

/** Deletes the finished recording's working folder once it has been exported. */
function releaseResult(): void {
  const result = state.result
  if (result && resultExported) removeDir(path.dirname(result.previewPath), log)
  resultExported = false
  lastThumbnailPath = null
}

/** Chromium reports an HDR desktop as a PQ / scRGB / *_HDR colour space. */
function isHdrDisplay(display: Electron.Display): boolean {
  const space = String((display as { colorSpace?: string }).colorSpace ?? '')
  return /hdr|\bpq\b|smpte_?st_?2084|scrgb/i.test(space)
}

/** Restricts the encoders tried to the ones detection saw working, so recording starts without failed attempts. */
function applyMachineCaps(profile: MachineProfile): void {
  caps = {
    ...compiledCaps,
    nvenc: profile.h264.includes('nvenc'),
    qsv: profile.h264.includes('qsv'),
    amf: profile.h264.includes('amf'),
    hevc_nvenc: profile.hevc.includes('nvenc'),
    hevc_qsv: profile.hevc.includes('qsv'),
    hevc_amf: profile.hevc.includes('amf'),
  }
}

async function currentGpuName(): Promise<string> {
  try {
    return gpuNameFrom(await app.getGPUInfo('complete'))
  } catch {
    return ''
  }
}

/** Detects the hardware once (or reuses the cached profile) and shares the result. */
function ensureMachine(force = false): Promise<MachineProfile | null> {
  if (machineTask && !force) return machineTask
  machineTask = (async () => {
    const t0 = Date.now()
    await ready
    const gpuName = await currentGpuName()
    const cached = state.machine
    if (!force && cached && cached.fingerprint === machineFingerprint(gpuName, ffmpegBin)) {
      applyMachineCaps(cached)
      logEvent('app', 'machine_cached', { tier: cached.tier, elapsedMs: Date.now() - t0 })
      return cached
    }
    state.machineDetecting = true
    broadcast()
    try {
      const profile = await detectMachine({
        ffmpeg: ffmpegBin,
        gpuName,
        compiled: { nvenc: compiledCaps.nvenc, qsv: compiledCaps.qsv, amf: compiledCaps.amf },
        log,
      })
      state.machine = profile
      applyMachineCaps(profile)
      persist()
      logEvent('app', 'machine_detected', {
        tier: profile.tier,
        gpuName: profile.gpuName,
        h264: profile.h264,
        hevc: profile.hevc,
        nvenc444: profile.nvenc444,
        x264Fps1080: profile.x264Fps1080,
        detectMs: Date.now() - t0,
      })
      return profile
    } catch (error) {
      log(`配置检测失败 ${error instanceof Error ? error.message : String(error)}`)
      return state.machine
    } finally {
      state.machineDetecting = false
      broadcast()
    }
  })()
  return machineTask
}

/** Frame rate, chroma and camera cap for a new recording, automatic or as the user set them. */
async function chooseQuality(width: number, height: number, refreshRate: number, cameraOnly: boolean): Promise<{ fps: number; chroma444: boolean; cameraMaxPixels: number }> {
  if (!state.draft.autoQuality) {
    return { fps: resolveFps(state.draft.fps, refreshRate), chroma444: state.draft.chroma444, cameraMaxPixels: 1920 * 1080 }
  }
  // Detection normally finished long before; never hold a recording for more than a few seconds.
  const profile = await Promise.race([
    ensureMachine(),
    new Promise<MachineProfile | null>((resolve) => setTimeout(() => resolve(state.machine), 8000)),
  ])
  const quality = autoQuality(profile, { width: cameraOnly ? 0 : width, height: cameraOnly ? 0 : height, refreshRate })
  log(`auto quality ${JSON.stringify(quality)}`)
  return quality
}

function displaysNow(): DisplayInfo[] {
  return screen.getAllDisplays().map((display, index) => ({
    id: display.id,
    label: display.label || `显示器 ${index + 1}`,
    bounds: display.bounds,
    scaleFactor: display.scaleFactor,
    primary: display.id === screen.getPrimaryDisplay().id,
    refreshRate: Math.round(display.displayFrequency || 0),
    hdr: isHdrDisplay(display),
  }))
}

/** Camera capture modes per device name, probed once and reused for every segment. */
const cameraModeCache = new Map<string, Promise<CameraMode[]>>()

function cameraModes(name: string): Promise<CameraMode[]> {
  if (process.platform !== 'win32' || !name) return Promise.resolve([])
  let pending = cameraModeCache.get(name)
  if (!pending) {
    const t0 = Date.now()
    pending = probeCameraModes(ffmpegBin, name)
      .then((modes) => {
        logEvent('app', 'camera_modes_probed', {
          camera: name,
          modesCount: modes.length,
          elapsedMs: Date.now() - t0,
        })
        return modes
      })
      .catch((error) => {
        log(`无法读取摄像头模式 ${error instanceof Error ? error.message : String(error)}`, 'warn')
        return []
      })
    cameraModeCache.set(name, pending)
  }
  return pending
}

function defaultRegion(display: DisplayInfo): RegionRect {
  const bounds = display.bounds
  let width = Math.round(bounds.width * 0.72)
  let height = Math.round((width * 9) / 16)
  if (height > bounds.height * 0.8) {
    height = Math.round(bounds.height * 0.8)
    width = Math.round((height * 16) / 9)
  }
  return {
    x: Math.round(bounds.x + (bounds.width - width) / 2),
    y: Math.round(bounds.y + (bounds.height - height) / 2),
    width: Math.max(160, width),
    height: Math.max(90, height),
    displayId: display.id,
  }
}

function ensureRegion(): void {
  const displays = state.displays
  if (!displays.length) return
  if (!state.draft.displayId || !displays.some((item) => item.id === state.draft.displayId)) {
    state.draft.displayId = (displays.find((item) => item.primary) ?? displays[0]).id
  }
  if (!state.draft.region) {
    const display = displays.find((item) => item.id === state.draft.displayId) ?? displays[0]
    state.draft.region = defaultRegion(display)
  }
}

function ensureDevices(): void {
  const pickAudio = (current: string, list: DeviceInfo[]) => {
    if (process.platform === 'win32') {
      if (!current || current === DEFAULT_DEVICE_ID) return DEFAULT_DEVICE_ID
      return list.some((item) => item.id === current) ? current : DEFAULT_DEVICE_ID
    }
    return current && list.some((item) => item.id === current) ? current : list[0]?.id ?? ''
  }
  const pick = (current: string, list: DeviceInfo[]) => (current && list.some((item) => item.id === current) ? current : list[0]?.id ?? '')
  state.settings.systemDeviceId = pickAudio(state.settings.systemDeviceId, state.devices.system)
  state.settings.micDeviceId = pickAudio(state.settings.micDeviceId, state.devices.mic)
  state.settings.cameraDeviceId = pick(state.settings.cameraDeviceId, state.devices.camera)
}

async function refreshDevices(): Promise<void> {
  catalog = await listDevices({ platform: process.platform, ffmpeg: ffmpegBin, helperPath })
  state.devices = { system: catalog.system, mic: catalog.mic, camera: catalog.camera }
  state.displays = displaysNow()
  ensureDevices()
  ensureRegion()
  persist()
  // Devices may have been swapped; probe the selected camera now so recording starts without waiting.
  cameraModeCache.clear()
  void cameraModes(state.settings.cameraDeviceId)
}

/** Merges new warnings into the banner without repeating ones already shown. */
function addWarnings(notes: string[]): void {
  const all = new Set([...(state.warning ? state.warning.split('；') : []), ...notes])
  state.warning = all.size ? [...all].join('；') : null
}

function toPhysical(rect: { x: number; y: number; width: number; height: number }): { x: number; y: number; width: number; height: number } {
  const api = screen as typeof screen & {
    dipToScreenRect?: (win: BrowserWindow | null, value: typeof rect) => typeof rect
    dipToScreenPoint?: (point: { x: number; y: number }) => { x: number; y: number }
  }
  if (typeof api.dipToScreenRect === 'function') return api.dipToScreenRect(null, rect)
  if (typeof api.dipToScreenPoint === 'function') {
    const origin = api.dipToScreenPoint({ x: rect.x, y: rect.y })
    const far = api.dipToScreenPoint({ x: rect.x + rect.width, y: rect.y + rect.height })
    return { x: origin.x, y: origin.y, width: Math.max(2, far.x - origin.x), height: Math.max(2, far.y - origin.y) }
  }
  const display = screen.getDisplayMatching(rect)
  const scale = display.scaleFactor || 1
  return {
    x: Math.round(rect.x * scale),
    y: Math.round(rect.y * scale),
    width: Math.round(rect.width * scale),
    height: Math.round(rect.height * scale),
  }
}

function activeDisplay(): DisplayInfo | undefined {
  const id = state.draft.mode === 'region' ? state.draft.region?.displayId ?? state.draft.displayId : state.draft.displayId
  return state.displays.find((item) => item.id === id) ?? state.displays.find((item) => item.primary) ?? state.displays[0]
}

function geometry(): {
  display: DisplayInfo
  outputIndex: number
  absoluteX: number
  absoluteY: number
  relativeX: number
  relativeY: number
  width: number
  height: number
} | null {
  const display = activeDisplay()
  if (!display) return null
  const ordered = [...state.displays].sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
  const outputIndex = Math.max(0, ordered.findIndex((item) => item.id === display.id))
  const dip = state.draft.cameraOnly || state.draft.mode === 'screen' || state.draft.mode === 'window' || !state.draft.region
    ? display.bounds
    : { x: state.draft.region.x, y: state.draft.region.y, width: state.draft.region.width, height: state.draft.region.height }
  return { display, outputIndex, ...captureRect(toPhysical(display.bounds), toPhysical(dip)) }
}

function looseMatch(candidate: string, friendly: string): boolean {
  const left = candidate.toLowerCase().replace(/[()]/g, ' ')
  const right = friendly.toLowerCase().replace(/[()]/g, ' ')
  if (!left.trim() || !right.trim()) return false
  return left.includes(right.trim()) || right.includes(left.trim())
}

function deviceAudio(kind: 'system' | 'mic', volume: number): { kind: 'dshow' | 'pulse' | 'avfoundation'; device: string; volume: number } | null {
  const id = kind === 'system' ? state.settings.systemDeviceId : state.settings.micDeviceId
  if (process.platform === 'darwin') {
    if (!id) return null
    return { kind: 'avfoundation', device: id, volume }
  }
  if (process.platform !== 'win32') {
    if (!id) return null
    return { kind: 'pulse', device: id, volume }
  }
  let name = id.startsWith('dshow:') ? id.slice('dshow:'.length) : ''
  if (!name) {
    const list = kind === 'system' ? state.devices.system : state.devices.mic
    const friendly = id === DEFAULT_DEVICE_ID ? list[0]?.name ?? '' : list.find((item) => item.id === id)?.name ?? ''
    name = catalog.dshowAudio.find((candidate) => looseMatch(candidate, friendly))
      ?? catalog.dshowAudio.find((candidate) => (kind === 'system' ? isLoopbackName(candidate) : !isLoopbackName(candidate)))
      ?? ''
  }
  if (!name) return null
  return { kind: 'dshow', device: name, volume }
}

function stopPump(): void {
  if (pump) {
    const s = pump.stats()
    if (s.ticks > 0) logEvent('audio', 'pump_stats', { ...s })
    pump.stop()
  }
  pump = null
}

function stopCutout(): void {
  cutoutRun += 1
  const current = cutout
  cutout = null
  if (!current) return
  current.pump.stop()
  if (!current.win.isDestroyed()) current.win.destroy()
}

/** Starts background removal for the camera (or reuses the running one) and waits for its first frame. */
async function ensureCutout(sizePx: number): Promise<CutoutPump> {
  const size = Math.min(CUTOUT_MAX_SIZE, even(sizePx))
  const device = state.settings.cameraDeviceId
  if (!cutout || cutout.pump.size !== size || cutout.device !== device || cutout.win.isDestroyed()) {
    stopCutout()
    const run = cutoutRun
    const startedAt = Date.now()
    const feed = await startCutoutPump(size, log)
    if (run !== cutoutRun) {
      feed.stop()
      throw new Error('已取消')
    }
    const win = createCutoutWindow(device, size)
    win.webContents.on('render-process-gone', (_event, details) => {
      log(`cutout window gone: ${details.reason}`, 'error')
      feed.fail(new Error('抠图进程意外退出'))
    })
    const firstFrame = feed.waitFirstFrame(20000)
    firstFrame.then(() => logEvent('record', 'cutout_ready', { size, elapsedMs: Date.now() - startedAt }), () => undefined)
    cutout = { win, pump: feed, device, ready: firstFrame }
  }
  const current = cutout
  try {
    await current.ready
  } catch (error) {
    if (cutout === current) stopCutout()
    // Recording the plain camera instead would show the background the user asked to hide.
    throw new Error(`无法去除摄像头背景：${error instanceof Error ? error.message : String(error)}。可以把摄像头「背景」改为「显示」后重试`)
  }
  return current.pump
}

async function prepareAudio(): Promise<AudioRequest> {
  stopPump()
  const wantSystem = sessionLocked && session ? session.hasSystem : state.draft.systemAudioEnabled
  const wantMic = sessionLocked && session ? session.hasMic : state.draft.micEnabled
  const micVolume = sessionLocked && session && !state.recording.micEnabled ? 0 : (sessionLocked && session ? session.micVolume : state.draft.micVolume)
  const systemVolume = state.draft.systemVolume
  if (!wantSystem && !wantMic) return { type: 'none' }

  if (process.platform === 'win32' && helperPath) {
    const systemId = state.settings.systemDeviceId
    const micId = state.settings.micDeviceId
    const systemWasapi = wantSystem && !systemId.startsWith('dshow:')
    const micWasapi = wantMic && !micId.startsWith('dshow:')
    if (systemWasapi || micWasapi) {
      try {
        pump = await startAudioPump({
          helperPath,
          systemDeviceId: systemWasapi ? systemId || 'default' : null,
          micDeviceId: micWasapi ? micId || 'default' : null,
          log,
        })
      } catch (error) {
        log(`WASAPI 启动失败 ${error instanceof Error ? error.message : String(error)}`)
        pump = null
      }
      if (pump && ((systemWasapi && !pump.systemAlive) || (micWasapi && !pump.micAlive))) {
        log('WASAPI 采集未保持连接，尝试 DirectShow')
        pump.stop()
        pump = null
      }
      if (pump) {
        if (session && !sessionLocked) {
          session.hasSystem = systemWasapi
          session.hasMic = micWasapi
          session.micVolume = state.draft.micVolume
        }
        return {
          type: 'pcm',
          channels: pump.channels,
          pipe: pump.pipe,
          system: systemWasapi ? { volume: systemVolume } : null,
          mic: micWasapi ? { volume: micVolume } : null,
        }
      }
    }
  }

  const system = wantSystem ? deviceAudio('system', systemVolume) : null
  const mic = wantMic ? deviceAudio('mic', micVolume) : null
  if (session && !sessionLocked) {
    session.hasSystem = Boolean(system)
    session.hasMic = Boolean(mic)
    session.micVolume = state.draft.micVolume
  }
  if (!system && !mic) {
    if (wantSystem || wantMic) {
      state.warning = process.platform === 'darwin' && wantSystem && !catalog.system.length
        ? 'macOS 不能直接采集系统声音。请安装 BlackHole 等虚拟声卡，并在设置里把它选为系统声音输入。本次只录制画面'
        : '没有可用的音频设备，本次只录制画面'
    }
    return { type: 'none' }
  }
  if (wantSystem && !system) {
    state.warning = process.platform === 'darwin'
      ? 'macOS 不能直接采集系统声音。请安装 BlackHole 等虚拟声卡，并在设置里把它选为系统声音输入。已录制能打开的那一路'
      : '有一路音频不可用，已录制能打开的那一路'
  } else if (wantMic && !mic) {
    state.warning = '有一路音频不可用，已录制能打开的那一路'
  }
  return { type: 'devices', system, mic }
}

function pipFor(width: number, height: number): AttemptInput['pip'] {
  if (!state.draft.cameraEnabled || state.draft.cameraOnly || (sessionLocked && !state.recording.cameraEnabled)) return null
  const id = state.settings.cameraDeviceId
  if (!id) return null
  const basis = Math.max(2, Math.min(width || 1920, height || 1080))
  const sizePx = even(Math.max(96, Math.min(basis * 0.8, (basis * state.draft.pipSize) / 100)))
  const marginPx = even(Math.max(16, basis * 0.02))
  const shape = state.draft.pipShape
  const position = state.draft.pipPosition
  if (process.platform === 'win32' && state.draft.pipCutout) return { type: 'cutout', shape, position, sizePx, marginPx }
  if (process.platform === 'win32') return { type: 'dshow', device: id, shape, position, sizePx, marginPx }
  if (process.platform === 'darwin') return { type: 'avfoundation', device: id, shape, position, sizePx, marginPx }
  if (id.startsWith('/dev/video')) return { type: 'v4l2', device: id, shape, position, sizePx, marginPx }
  return null
}

function cameraInputType(): 'dshow' | 'v4l2' | 'avfoundation' {
  if (process.platform === 'win32') return 'dshow'
  if (process.platform === 'darwin') return 'avfoundation'
  return 'v4l2'
}

async function macPermissionError(): Promise<string | null> {
  if (process.platform !== 'darwin') return null
  const screenStatus = systemPreferences.getMediaAccessStatus('screen')
  if (screenStatus === 'denied' || screenStatus === 'restricted') {
    return '没有屏幕录制权限。请打开「系统设置 → 隐私与安全性 → 屏幕录制」，允许 LightRec，然后完全退出并重新打开应用。'
  }
  if (screenStatus === 'not-determined') {
    try {
      await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 16, height: 16 } })
    } catch {
      /* the OS prompt is enough; recording will fail later with a clearer error if still denied */
    }
  }
  const wantsCamera = state.draft.cameraEnabled || state.draft.cameraOnly
  if (wantsCamera) {
    let camera = systemPreferences.getMediaAccessStatus('camera')
    if (camera === 'not-determined') {
      await systemPreferences.askForMediaAccess('camera')
      camera = systemPreferences.getMediaAccessStatus('camera')
    }
    if (camera === 'denied' || camera === 'restricted') {
      return '没有摄像头权限。请打开「系统设置 → 隐私与安全性 → 摄像头」，允许 LightRec 后重试。'
    }
  }
  if (state.draft.micEnabled) {
    let mic = systemPreferences.getMediaAccessStatus('microphone')
    if (mic === 'not-determined') {
      await systemPreferences.askForMediaAccess('microphone')
      mic = systemPreferences.getMediaAccessStatus('microphone')
    }
    if (mic === 'denied' || mic === 'restricted') {
      return '没有麦克风权限。请打开「系统设置 → 隐私与安全性 → 麦克风」，允许 LightRec 后重试。'
    }
  }
  return null
}

function stamp(date = new Date()): { id: string; filename: string } {
  const p = (value: number) => String(value).padStart(2, '0')
  const day = `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`
  const hm = `${p(date.getHours())}-${p(date.getMinutes())}`
  return { id: `${day}_${hm}-${p(date.getSeconds())}`, filename: `${day}_${hm}.mp4` }
}

interface SegmentPrepTiming {
  backend: string
  prepareAudioMs: number
  chooseQualityMs: number
  cameraModesMs: number
  failedAttempts: number
  failedAttemptsMs: number
  ffmpegStartupMs: number
  segmentTotalMs: number
}

async function startSegment(): Promise<SegmentPrepTiming> {
  const segPrepStart = Date.now()
  const geo = geometry()
  if (!geo && !(state.draft.mode === 'window' && state.draft.windowTitle)) throw new Error('找不到可录制的屏幕区域')
  const audioStart = Date.now()
  const audio = await prepareAudio()
  const prepareAudioMs = Date.now() - audioStart
  const width = geo?.width ?? 0
  const height = geo?.height ?? 0
  const cameraOnly = state.draft.cameraOnly
  if (cameraOnly && !state.settings.cameraDeviceId) throw new Error('没有可用的摄像头')
  const output = path.join(session!.dir, `seg-${String(session!.segments.length).padStart(3, '0')}.mp4`)
  const display = geo?.display ?? activeDisplay()
  let chooseQualityMs = 0
  if (!session!.quality) {
    const qStart = Date.now()
    session!.quality = await chooseQuality(width, height, display?.refreshRate ?? 0, cameraOnly)
    chooseQualityMs = Date.now() - qStart
  }
  const { fps, chroma444, cameraMaxPixels } = session!.quality
  let pip: AttemptInput['pip'] = cameraOnly
    ? {
        type: cameraInputType(),
        device: state.settings.cameraDeviceId,
        shape: state.draft.pipShape,
        position: state.draft.pipPosition,
        sizePx: 320,
        marginPx: 24,
      }
    : (state.recording.cameraEnabled ? pipFor(width, height) : null)
  if (pip?.type === 'cutout') {
    try {
      const feed = await ensureCutout(pip.sizePx)
      pip = { ...pip, pipe: { path: feed.path, size: feed.size, fps: CUTOUT_FPS } }
    } catch (error) {
      stopPump()
      throw error
    }
  } else {
    stopCutout()
  }
  let cameraModesMs = 0
  if (pip?.type === 'dshow') {
    const camStart = Date.now()
    // Camera-only records the camera at its full size; a picture-in-picture is scaled down, so 1080p is plenty.
    const mode = pickCameraMode(
      await cameraModes(pip.device ?? ''),
      cameraOnly ? { wantFps: fps } : { wantFps: Math.min(fps, 30), maxPixels: cameraMaxPixels },
    )
    cameraModesMs = Date.now() - camStart
    pip = { ...pip, mode }
  }
  const input: AttemptInput = {
    platform: process.platform,
    mode: cameraOnly ? 'camera' : state.draft.mode,
    fps,
    chroma444,
    absoluteX: geo?.absoluteX ?? 0,
    absoluteY: geo?.absoluteY ?? 0,
    relativeX: geo?.relativeX ?? 0,
    relativeY: geo?.relativeY ?? 0,
    width,
    height,
    outputIndex: process.platform === 'darwin' ? Number(avfoundationScreenId(catalog.screens, geo?.outputIndex ?? 0)) || 0 : geo?.outputIndex ?? 0,
    windowTitle: state.draft.windowTitle ?? '',
    display: process.env.DISPLAY || ':0',
    drawMouse: true,
    pip,
    audio,
    output,
    caps,
  }
  const all = buildAttempts(input)
  if (!all.length) throw new Error('当前环境没有可用的屏幕采集后端')
  const locked = session!.backend
  const attempts = locked ? all.filter((attempt) => attempt.backend === locked) : preferBackend(all, lastBackend)
  if (!attempts.length) throw new Error(`本次录制使用的 ${locked} 已不可用，无法继续录制`)
  let lastError: Error | null = null
  const deadSources = new Set<string>()
  let failedAttempts = 0
  let failedAttemptsMs = 0
  for (const attempt of attempts) {
    const video = attempt.request.video
    const sourceKey = video.type === 'ddagrab' ? `ddagrab:${video.adapterIndex ?? 0}` : video.type
    if (deadSources.has(sourceKey)) continue
    const live = new LiveEncode()
    const attemptStart = Date.now()
    try {
      await live.start(ffmpegBin, attempt.request, pump, log, {
        onUnexpectedExit: (code, stderr) => {
          if (encode !== live) return
          const detail = compactError(stderr) || `ffmpeg 意外退出 (${code ?? 'null'})`
          logEvent('record', 'recording_interrupted', { code, detail }, 'error')
          if (state.recording.status === 'recording') {
            const summary = detail.split('\n').pop() ?? detail
            addWarnings([`录制进程意外中断：${summary}`])
            void stopRecording()
          }
        },
      })
      const ffmpegStartupMs = Date.now() - attemptStart
      encode = live
      session!.segments.push(output)
      session!.backend = attempt.backend
      // Screen and region captures map 1:1 to screen pixels, so the cursor path can be placed on the video.
      if (!session!.captureRect && geo && !cameraOnly && state.draft.mode !== 'window') {
        session!.captureRect = { x: geo.absoluteX, y: geo.absoluteY, width: geo.width, height: geo.height }
      }
      if (lastBackend !== attempt.backend) {
        lastBackend = attempt.backend
        persist()
      }
      state.recording.backend = backendLabel(attempt.backend)
      const req = attempt.request
      logEvent('record', 'segment_start', {
        sessionId: session!.id,
        segmentIndex: session!.segments.length - 1,
        backend: attempt.backend,
        encoder: req.encoder,
        capture: req.video.type,
        width: req.video.width,
        height: req.video.height,
        fps: req.fps,
        chroma444: Boolean(req.chroma444),
        hasPip: Boolean(req.pip),
        pipShape: req.pip?.shape ?? null,
        pipCutout: req.pip?.type === 'cutout',
        hasSystem: session!.hasSystem,
        hasMic: session!.hasMic,
        startupMs: ffmpegStartupMs,
      })
      const notes = [...attempt.notes]
      if (process.platform === 'win32' && attempt.backend.startsWith('gdigrab') && !captureExclusion) {
        notes.push('正在使用 GDI 采集。录制条可能被拍进画面；ddagrab（Desktop Duplication）才会排除已设置内容保护的窗口。')
      }
      if (process.platform === 'darwin' && !cameraOnly) {
        notes.push('macOS 的 avfoundation 采集不能排除窗口，录制条和提词器可能出现在画面里。')
        if (state.draft.mode === 'window') notes.push('macOS 暂不支持按窗口捕获，本次改为录制所选显示器。')
      }
      if (display?.hdr && !cameraOnly) notes.push(HDR_NOTE)
      addWarnings(notes)
      segmentStartedAt = Date.now()
      sessionLocked = true
      return {
        backend: attempt.backend,
        prepareAudioMs,
        chooseQualityMs,
        cameraModesMs,
        failedAttempts,
        failedAttemptsMs,
        ffmpegStartupMs,
        segmentTotalMs: Date.now() - segPrepStart,
      }
    } catch (error) {
      const attemptElapsedMs = Date.now() - attemptStart
      failedAttempts += 1
      failedAttemptsMs += attemptElapsedMs
      lastError = error instanceof Error ? error : new Error(String(error))
      logEvent('record', 'segment_attempt_failed', {
        backend: attempt.backend,
        capture: video.type,
        elapsedMs: attemptElapsedMs,
        error: lastError.message,
      }, 'warn')
      if (video.type === 'ddagrab' && /Parsed_ddagrab|Failed to create D3D11VA|Failed to enumerate DXGI|init_hw_device/i.test(lastError.message)) {
        deadSources.add(sourceKey)
      }
      await live.stop()
    }
  }
  stopPump()
  const raw = lastError?.message ?? '录制启动失败'
  throw new Error(explainMacCaptureFailure(raw) ?? raw)
}

function currentElapsed(): number {
  if (state.recording.status === 'recording' && segmentStartedAt) return elapsedBase + (Date.now() - segmentStartedAt)
  return elapsedBase
}

async function checkRecordingDiskSpace(activeSession: NonNullable<typeof session>): Promise<void> {
  diskCheckInFlight = true
  try {
    const free = await freeDiskBytesAsync(activeSession.dir)
    if (session !== activeSession || state.recording.status !== 'recording') return
    const level = classifyDiskSpace(free)
    if (level === 'critical' && free !== null) {
      if (!diskAutoStopping) {
        diskAutoStopping = true
        const remain = formatDiskSize(free)
        logEvent('disk', 'disk_critical', { freeBytes: free, remain, phase: 'recording' }, 'warn')
        addWarnings([`磁盘剩余空间不足 ${formatDiskSize(DISK_CRITICAL_BYTES)}（仅剩 ${remain}），已自动安全停止录制`])
        state.recording.diskWarning = `空间告急（仅剩 ${remain}），正在停止`
        broadcast()
        void stopRecording()
      }
      return
    }
    if (level === 'low' && free !== null) {
      const label = `磁盘空间偏低（仅剩 ${formatDiskSize(free)}）`
      let changed = false
      if (!activeSession.diskLowWarned) {
        activeSession.diskLowWarned = true
        logEvent('disk', 'disk_low', { freeBytes: free, remain: formatDiskSize(free), phase: 'recording' }, 'warn')
        addWarnings(['录制期间磁盘剩余空间偏低，建议及时停止并清理空间'])
        changed = true
      }
      if (state.recording.diskWarning !== label) {
        state.recording.diskWarning = label
        changed = true
      }
      if (changed) broadcast()
      return
    }
    if (level === 'ok' && state.recording.diskWarning) {
      state.recording.diskWarning = null
      broadcast()
    }
  } finally {
    diskCheckInFlight = false
  }
}

function startTicks(): void {
  stopTicks()
  lastDiskCheckAt = 0
  tickTimer = setInterval(() => {
    const elapsed = currentElapsed()
    state.recording.elapsedMs = elapsed
    if (barWindow && !barWindow.isDestroyed()) {
      barWindow.webContents.send('rec:tick', elapsed)
      if (process.platform === 'linux') {
        try {
          barWindow.webContents.invalidate()
        } catch {
          /* transparent windows on some Linux setups ignore this */
        }
      }
    }
    const now = Date.now()
    if (session && !diskCheckInFlight && !diskAutoStopping && now - lastDiskCheckAt >= DISK_CHECK_INTERVAL_MS) {
      lastDiskCheckAt = now
      void checkRecordingDiskSpace(session)
    }
  }, 200)
}

function stopTicks(): void {
  if (tickTimer) clearInterval(tickTimer)
  tickTimer = null
}

function virtualBounds(): { x: number; y: number; width: number; height: number } {
  if (!state.displays.length) return { x: 0, y: 0, width: 1280, height: 720 }
  const x = Math.min(...state.displays.map((item) => item.bounds.x))
  const y = Math.min(...state.displays.map((item) => item.bounds.y))
  const right = Math.max(...state.displays.map((item) => item.bounds.x + item.bounds.width))
  const bottom = Math.max(...state.displays.map((item) => item.bounds.y + item.bounds.height))
  return { x, y, width: right - x, height: bottom - y }
}

function regionInitPayload(): RegionInit {
  const bounds = virtualBounds()
  return {
    origin: { x: bounds.x, y: bounds.y },
    size: { width: bounds.width, height: bounds.height },
    displays: state.displays,
    lockAspect: state.draft.lockAspect,
    region: state.draft.region,
  }
}

function createMainWindow(): void {
  mainWindow = buildMainWindow()
  // A new window starts visible to capture; exclude it at once if a recording is running.
  mainCaptureExcluded = false
  syncMainCaptureExclusion()
  const syncMaximized = () => {
    state.windowMaximized = Boolean(mainWindow?.isMaximized())
    broadcast()
  }
  mainWindow.on('maximize', syncMaximized)
  mainWindow.on('unmaximize', syncMaximized)
  mainWindow.on('close', (event) => {
    if (quitting) return
    const busy = state.recording.status === 'recording' || state.recording.status === 'paused' || state.recording.status === 'countdown'
    if (!busy) return
    event.preventDefault()
    void (async () => {
      if (state.recording.status === 'countdown') await cancelCountdown()
      else await stopRecording()
      quitting = true
      mainWindow?.close()
    })()
  })
}

function openRegion(startAfter: boolean): void {
  pendingStart = startAfter
  regionConfirmed = false
  if (regionWindow && !regionWindow.isDestroyed()) {
    regionWindow.focus()
    return
  }
  regionWindow = createRegionWindow(virtualBounds())
  mainWindow?.minimize()
  regionWindow.on('closed', () => {
    regionWindow = null
    if (!regionConfirmed) pendingStart = false
  })
}

function closeRegion(): void {
  regionWindow = closeWindow(regionWindow)
}

function showCountdown(): void {
  countdownWindow = createCountdownWindow(activeDisplay()?.bounds ?? virtualBounds())
}

function closeCountdown(): void {
  countdownWindow = closeWindow(countdownWindow)
}

/** Linux and macOS capture cannot exclude windows, so give the compositor a moment to drop the countdown. */
async function closeCountdownBeforeCapture(): Promise<void> {
  const win = countdownWindow
  countdownWindow = null
  await closeWindowAndWait(win, process.platform === 'win32' ? 0 : 150)
}

/** Length of each A/B listening clip. */
const DENOISE_CLIP_SECONDS = 8

/** The last cover image captured for the current recording, so the export page can show it. */
let lastThumbnailPath: string | null = null

/** The raw and denoised A/B clips live next to the preview, inside the session folder. */
function denoiseClipPaths(previewPath: string): [string, string] {
  const dir = path.dirname(previewPath)
  return [path.join(dir, 'mic-raw.wav'), path.join(dir, 'mic-denoised.wav')]
}

/** Measured mic noise floor per preview file, so export and A/B clips share one measurement. */
const noiseFloorCache = new Map<string, Promise<number>>()

function micNoiseFloor(result: RecordingResult, micIndex: number): Promise<number> {
  let pending = noiseFloorCache.get(result.previewPath)
  if (!pending) {
    pending = runCommand(ffmpegBin, buildNoiseFloorArgs(result.previewPath, micIndex), 60000)
      .then((run) => {
        const floor = parseNoiseFloor(run.stderr) ?? DEFAULT_NOISE_FLOOR_DB
        log(`mic noise floor ${floor.toFixed(1)} dB`)
        return floor
      })
      .catch(() => DEFAULT_NOISE_FLOOR_DB)
    noiseFloorCache.set(result.previewPath, pending)
  }
  return pending
}

/** Mic denoising for an export, or null when it is off or the recording has no mic track. */
async function exportMicDenoise(result: RecordingResult): Promise<{ streamIndex: number; level: DenoiseLevel; noiseFloorDb: number } | null> {
  const streamIndex = micStreamIndex(result.hasSystemAudio, result.hasMicAudio)
  const level = state.settings.micDenoise
  if (streamIndex === null || level === 'off') return null
  return { streamIndex, level, noiseFloorDb: await micNoiseFloor(result, streamIndex) }
}

function hasPrompterText(): boolean {
  return state.settings.prompter.text.trim().length > 0
}

/** Saved prompter bounds if they are still on a connected display, else a column on the left of the recorded display. */
function prompterBounds(): { x: number; y: number; width: number; height: number } {
  const saved = state.settings.prompter.bounds
  if (saved) {
    const visible = screen.getAllDisplays().some((display) => {
      const area = display.workArea
      return saved.x < area.x + area.width - 40 && saved.x + saved.width > area.x + 40 && saved.y >= area.y - 10 && saved.y < area.y + area.height - 40
    })
    if (visible) return saved
  }
  return defaultPrompterBounds(screen.getDisplayMatching(activeDisplay()?.bounds ?? virtualBounds()).workArea)
}

function showPrompter(): void {
  if (!state.settings.prompter.enabled || !hasPrompterText()) return
  if (prompterWindow && !prompterWindow.isDestroyed()) {
    setPrompterVisible(prompterWindow, true)
  } else {
    prompterWindow = createPrompterWindow(prompterBounds())
    const remember = () => {
      if (!prompterWindow || prompterWindow.isDestroyed()) return
      state.settings.prompter = { ...state.settings.prompter, bounds: prompterWindow.getBounds() }
      persist()
    }
    prompterWindow.on('moved', remember)
    prompterWindow.on('resized', remember)
    prompterWindow.on('closed', () => {
      prompterWindow = null
    })
  }
  state.recording.prompterVisible = true
}

function hidePrompter(): void {
  if (prompterWindow && !prompterWindow.isDestroyed()) setPrompterVisible(prompterWindow, false)
  state.recording.prompterVisible = false
}

function closePrompter(): void {
  prompterWindow = closeWindow(prompterWindow)
  state.recording.prompterVisible = false
}

function showBar(): void {
  barWindow = createBarWindow(activeDisplay()?.bounds ?? virtualBounds())
}

function closeBar(): void {
  barWindow = closeWindow(barWindow)
}

/** Cursor samples are kept at most this often (ms); clicks are always kept. */
const CURSOR_SAMPLE_MS = 33

/**
 * Starts the cursor tracker for the whole recording: it feeds the click-effect overlay (when that
 * option is on) and records the cursor path used by "follow the mouse" Shorts.
 */
function showCursor(): void {
  if (state.draft.cursorEffects) cursorWindow = createCursorWindow(activeDisplay()?.bounds ?? virtualBounds())
  const recordPath = Boolean(session?.captureRect)
  if (!cursorWindow && !recordPath) return
  let lastSample = 0
  cursorCtl = startCursorTracker({
    platform: process.platform,
    helperPath,
    emit: (event) => {
      if (cursorWindow && !cursorWindow.isDestroyed()) {
        const dip = typeof screen.screenToDipPoint === 'function' ? screen.screenToDipPoint({ x: event.x, y: event.y }) : event
        cursorWindow.webContents.send('cursor', { ...event, x: dip.x, y: dip.y })
      }
      if (!recordPath || !session || state.recording.status !== 'recording') return
      const now = Date.now()
      if (event.type === 'down') session.cursorClicks.push(now, event.x, event.y)
      if (event.type === 'move' && now - lastSample < CURSOR_SAMPLE_MS) return
      lastSample = now
      session.cursorSamples.push(now, event.x, event.y)
    },
    // Keep physical pixels: the overlay converts for itself, the path needs screen pixels.
    toDip: (x, y) => ({ x, y }),
    locate: process.platform === 'darwin'
      ? () => {
        const dip = screen.getCursorScreenPoint()
        return typeof screen.dipToScreenPoint === 'function' ? screen.dipToScreenPoint(dip) : dip
      }
      : undefined,
  })
}

function closeCursor(): void {
  cursorCtl?.stop()
  cursorCtl = null
  cursorWindow = closeWindow(cursorWindow)
}

function registerHotkeys(): void {
  globalShortcut.unregisterAll()
  if (!hotkeysOn) return
  const map: Array<[string, () => void]> = [
    [state.settings.hotkeys.toggle, () => void onToggleHotkey()],
    [state.settings.hotkeys.stop, () => void onStopHotkey()],
    [state.settings.hotkeys.region, () => void onRegionHotkey()],
  ]
  for (const [accelerator, handler] of map) {
    if (!accelerator) continue
    const ok = globalShortcut.register(accelerator, handler)
    if (!ok) log(`无法注册热键 ${accelerator}`)
  }
}

async function onToggleHotkey(): Promise<void> {
  if (state.recording.status === 'idle') await beginRecording()
  else if (state.recording.status === 'countdown') await cancelCountdown()
  else if (state.recording.status === 'recording') await pauseRecording()
  else if (state.recording.status === 'paused') await resumeRecording()
}

async function onStopHotkey(): Promise<void> {
  if (state.recording.status === 'countdown') await cancelCountdown()
  else if (state.recording.status === 'recording' || state.recording.status === 'paused') await stopRecording()
}

async function onRegionHotkey(): Promise<void> {
  if (state.recording.status !== 'idle') return
  state.draft.mode = 'region'
  persist()
  broadcast()
  openRegion(false)
}

async function beginRecording(): Promise<void> {
  const clickAt = Date.now()
  // A hotkey pressed right after launch must not record before capture backends are known.
  await ready
  const waitReadyMs = Date.now() - clickAt
  if (state.recording.status !== 'idle') return
  state.error = null
  state.warning = null
  if (!state.draft.cameraOnly && state.draft.mode === 'region' && !state.draft.region) {
    openRegion(true)
    return
  }
  if (!state.draft.cameraOnly && state.draft.mode === 'window' && !state.draft.windowTitle) {
    state.error = '请先选择要录制的窗口'
    broadcast()
    return
  }
  if (state.draft.cameraOnly && !state.settings.cameraDeviceId) {
    state.error = '没有可用的摄像头'
    broadcast()
    return
  }
  const permissionError = await macPermissionError()
  if (permissionError) {
    state.error = permissionError
    broadcast()
    return
  }
  const diskStart = Date.now()
  const free = freeDiskBytes(state.settings.saveDir)
  const diskCheckMs = Date.now() - diskStart
  const diskLevel = classifyDiskSpace(free)
  if (diskLevel === 'critical' && free !== null) {
    logEvent('disk', 'disk_critical', { freeBytes: free, phase: 'begin' }, 'warn')
    state.error = `保存路径所在磁盘空间严重不足（仅剩 ${formatDiskSize(free)}），请清理空间或更换保存位置后再录制`
    broadcast()
    return
  }
  if (diskLevel === 'low' && free !== null) {
    logEvent('disk', 'disk_low', { freeBytes: free, phase: 'begin' }, 'warn')
    addWarnings([`保存路径所在磁盘空间偏低（仅剩 ${formatDiskSize(free)}），建议清理空间以免录满中断`])
  }
  if (state.draft.cameraEnabled && !state.draft.cameraOnly && !state.settings.cameraDeviceId) {
    addWarnings(['未检测到摄像头，将只录制屏幕'])
  }
  recordClickAt = clickAt
  state.recording = {
    status: 'countdown',
    elapsedMs: 0,
    backend: null,
    micEnabled: state.draft.micEnabled,
    cameraEnabled: state.draft.cameraEnabled && !state.draft.cameraOnly && Boolean(state.settings.cameraDeviceId),
    paused: false,
    diskWarning: diskLevel === 'low' && free !== null ? `磁盘空间偏低（仅剩 ${formatDiskSize(free)}）` : null,
  }
  if (state.draft.cameraOnly) state.recording.cameraEnabled = true
  broadcast()
  const winStart = Date.now()
  mainWindow?.minimize()
  showCountdown()
  // The model and the camera take a moment to start, so use the countdown. startSegment retries and reports errors.
  const area = geometry()
  const pip = pipFor(area?.width ?? 0, area?.height ?? 0)
  if (pip?.type === 'cutout') void ensureCutout(pip.sizePx).catch((error) => log(String(error), 'warn'))
  // Shown during the countdown so the first line can be read before recording starts.
  showPrompter()
  const countdownWindowMs = Date.now() - winStart
  if (state.settings.prompter.enabled && hasPrompterText() && !captureExclusion) {
    addWarnings(['当前系统不支持从录像中排除窗口，提词器会被录进画面。可以把它放到录制区域之外，或从录制条隐藏'])
  }
  logEvent('record', 'begin_timing', {
    mode: state.draft.cameraOnly ? 'camera' : state.draft.mode,
    waitReadyMs,
    diskCheckMs,
    countdownWindowMs,
    totalMs: Date.now() - clickAt,
  })
}

function finishCountdown(): Promise<void> {
  return serializeRec(async () => {
    if (state.recording.status !== 'countdown') return
    const countdownDoneAt = Date.now()
    await closeCountdownBeforeCapture()
    if (state.recording.status !== 'countdown') return
    const named = stamp()
    const requestedDir = state.settings.saveDir
    let saveDir = requestedDir
    try {
      ensureDir(saveDir)
    } catch {
      saveDir = ensureDir(path.join(app.getPath('videos'), 'LightRec'))
      state.settings.saveDir = saveDir
      state.warning = `无法创建 ${requestedDir}，已改用 ${saveDir}`
    }
    session = {
      dir: ensureDir(path.join(sessionsRoot(saveDir), named.id)),
      id: named.id,
      filename: named.filename,
      segments: [],
      hasSystem: state.draft.systemAudioEnabled,
      hasMic: state.draft.micEnabled,
      micVolume: state.draft.micVolume,
      backend: null,
      quality: null,
      captureRect: null,
      cursorSamples: [],
      cursorClicks: [],
      segmentStops: [],
      diskLowWarned: false,
    }
    sessionLocked = false
    elapsedBase = 0
    diskAutoStopping = false
    try {
      const free = freeDiskBytes(saveDir)
      const diskLevel = classifyDiskSpace(free)
      if (diskLevel === 'critical' && free !== null) {
        throw new Error(`保存路径所在磁盘空间严重不足（仅剩 ${formatDiskSize(free)}），请清理空间或更换保存位置后再录制`)
      }
      if (diskLevel === 'low' && free !== null) {
        session.diskLowWarned = true
        state.recording.diskWarning = `磁盘空间偏低（仅剩 ${formatDiskSize(free)}）`
        addWarnings([`保存路径所在磁盘空间偏低（仅剩 ${formatDiskSize(free)}），建议清理空间以免录满中断`])
      }
      const dirAndDiskMs = Date.now() - countdownDoneAt
      state.recording.status = 'recording'
      const prep = await startSegment()
      const overlaysStart = Date.now()
      showBar()
      showCursor()
      // Keep the floating bar and the prompter above the cursor overlay.
      if (barWindow && !barWindow.isDestroyed()) barWindow.moveTop()
      if (prompterWindow && !prompterWindow.isDestroyed() && prompterWindow.isVisible()) prompterWindow.moveTop()
      startTicks()
      const overlaysMs = Date.now() - overlaysStart
      broadcast()
      logEvent('record', 'prepare_timing', {
        sessionId: session.id,
        segmentIndex: 0,
        reason: 'start',
        dirAndDiskMs,
        ...prep,
        overlaysMs,
        afterCountdownMs: Date.now() - countdownDoneAt,
        fromClickMs: recordClickAt ? Date.now() - recordClickAt : null,
      })
      recordClickAt = 0
    } catch (error) {
      const errMsg = error instanceof Error ? compactError(error.message) : '录制失败'
      logEvent('record', 'prepare_failed', {
        reason: 'start',
        elapsedMs: Date.now() - countdownDoneAt,
        error: errMsg,
      }, 'error')
      recordClickAt = 0
      stopPump()
      stopCutout()
      closeBar()
      closeCursor()
      closePrompter()
      if (session && !session.segments.length) removeDir(session.dir, log)
      session = null
      sessionLocked = false
      state.recording.status = 'idle'
      state.error = errMsg
      mainWindow?.restore()
      mainWindow?.show()
      broadcast()
    }
  })
}

async function cancelCountdown(): Promise<void> {
  if (state.recording.status !== 'countdown') return
  recordClickAt = 0
  closeCountdown()
  stopCutout()
  closePrompter()
  state.recording.status = 'idle'
  mainWindow?.restore()
  mainWindow?.show()
  broadcast()
}

/** Stops the running segment's capture, noting when, so the cursor path can be aligned to it. */
async function stopEncode(startedAt = segmentStartedAt): Promise<void> {
  if (!encode) return
  const live = encode
  const segDurMs = startedAt ? Date.now() - startedAt : 0
  session?.segmentStops.push(Date.now())
  await live.stop()
  const segStats = parseFfmpegStats(live.stderr)
  logEvent('record', 'segment_stop', {
    sessionId: session?.id ?? null,
    durationMs: segDurMs,
    ...segStats,
  })
  encode = null
}

function pauseRecording(): Promise<void> {
  return serializeRec(async () => {
    if (state.recording.status !== 'recording') return
    elapsedBase = currentElapsed()
    const startedAt = segmentStartedAt
    segmentStartedAt = 0
    stopTicks()
    await stopEncode(startedAt)
    stopPump()
    stopCutout()
    state.recording.status = 'paused'
    state.recording.paused = true
    state.recording.elapsedMs = elapsedBase
    broadcast()
  })
}

function resumeRecording(): Promise<void> {
  return serializeRec(async () => {
    if (state.recording.status !== 'paused' || !session) return
    try {
      state.recording.status = 'recording'
      state.recording.paused = false
      const prep = await startSegment()
      startTicks()
      broadcast()
      logEvent('record', 'prepare_timing', {
        sessionId: session.id,
        segmentIndex: session.segments.length - 1,
        reason: 'resume',
        ...prep,
      })
    } catch (error) {
      state.recording.status = 'paused'
      state.recording.paused = true
      state.error = error instanceof Error ? compactError(error.message) : '继续录制失败'
      broadcast()
    }
  })
}

function rotateSegment(): Promise<void> {
  return serializeRec(async () => {
    if (state.recording.status !== 'recording') return
    const elapsed = currentElapsed()
    elapsedBase = elapsed
    const startedAt = segmentStartedAt
    segmentStartedAt = 0
    stopTicks()
    await stopEncode(startedAt)
    stopPump()
    try {
      const prep = await startSegment()
      startTicks()
      broadcast()
      logEvent('record', 'prepare_timing', {
        sessionId: session?.id ?? null,
        segmentIndex: session ? session.segments.length - 1 : 0,
        reason: 'rotate',
        ...prep,
      })
    } catch (error) {
      state.recording.status = 'paused'
      state.recording.paused = true
      state.recording.elapsedMs = elapsedBase
      broadcast()
      throw error
    }
  })
}

/** Name of the follow-the-mouse crop commands, written next to the preview (ffmpeg runs there). */
const FOLLOW_COMMANDS_FILE = 'shorts-follow.cmd'

function readCursorPath(result: RecordingResult): CursorPath | null {
  if (!result.hasCursorPath) return null
  try {
    return JSON.parse(fs.readFileSync(cursorPathFile(result.previewPath), 'utf8')) as CursorPath
  } catch {
    return null
  }
}

/**
 * Shorts framing for an export. "Follow" turns the cursor path into a crop track and writes it as
 * an ffmpeg sendcmd script; without a path it falls back to a centred crop.
 */
function shortsExportOptions(result: RecordingResult, requested: ShortsOptions | undefined) {
  const mode: ShortsOptions['mode'] = requested?.mode === 'fit' || requested?.mode === 'follow' ? requested.mode : 'crop'
  const position = Math.min(1, Math.max(0, Number(requested?.position ?? 0.5) || 0))
  const base = { width: result.width, height: result.height, position }
  if (mode !== 'follow') return { ...base, mode }
  const cursor = readCursorPath(result)
  if (!cursor) {
    log('follow: no cursor path, falling back to a centred crop')
    return { ...base, mode: 'crop' as const, position: 0.5 }
  }
  const crop = shortsCrop(result.width, result.height, 0.5)
  const track = followTrack(cursor, { cropWidth: crop.width, durationSec: result.durationSec })
  fs.writeFileSync(path.join(path.dirname(result.previewPath), FOLLOW_COMMANDS_FILE), followCommands(track))
  return { ...base, mode, follow: { commandsFile: FOLLOW_COMMANDS_FILE, startX: track[0] ?? crop.x } }
}

const ZOOM_COMMANDS_FILE = 'auto-zoom.cmd'

/**
 * Auto zoom for a landscape export, when the switch is on and the recording has clicks: the zoom
 * track goes to a sendcmd script next to the preview. Null means a plain export.
 */
function autoZoomExportOptions(result: RecordingResult, preset: ExportPreset): { commandsFile: string; width: number; height: number; zooms: number } | null {
  if (preset !== 'high' && preset !== 'source') return null
  const zoom = autoZoomTrack(result)
  if (!zoom) return null
  fs.writeFileSync(path.join(path.dirname(result.previewPath), ZOOM_COMMANDS_FILE), zoomCommands(zoom.track, result.width, result.height))
  return { commandsFile: ZOOM_COMMANDS_FILE, width: result.width, height: result.height, zooms: zoom.zooms }
}

/** The whole recording's zoom track, when the switch is on and the recording has clicks to zoom to. */
function autoZoomTrack(result: RecordingResult): { track: Float32Array; zooms: number } | null {
  if (!state.settings.autoZoom) return null
  const cursor = readCursorPath(result)
  if (!cursor?.clicks?.length) {
    log('auto zoom: no clicks recorded, exporting without zoom')
    return null
  }
  const zooms = zoomSpans(cursor.clicks, { durationSec: result.durationSec }).length
  if (!zooms) return null
  // The track is in the cursor path's pixels, which are the master's.
  return { track: zoomTrack(cursor, { durationSec: result.durationSec }), zooms }
}

const GIF_ZOOM_COMMANDS_FILE = 'gif-zoom.cmd'

/** The renderer's GIF request, clamped to the recording and to the offered sizes and rates. */
function sanitizeGif(result: RecordingResult, requested: Partial<GifOptions> | undefined): GifOptions | null {
  const duration = result.durationSec
  const start = Math.min(Math.max(0, Number(requested?.start) || 0), Math.max(0, duration - GIF_MIN_SECONDS))
  const end = Math.min(duration, Math.max(start + GIF_MIN_SECONDS, Number(requested?.end) || 0))
  if (!(end - start >= GIF_MIN_SECONDS - 1e-6) || end - start > GIF_MAX_SECONDS + 1e-6) return null
  const width = (GIF_WIDTHS as readonly number[]).includes(Number(requested?.width)) ? Number(requested?.width) : 720
  const fps = (GIF_FPS as readonly number[]).includes(Number(requested?.fps)) ? Number(requested?.fps) : 15
  // Never upscale: a narrow region recording keeps its own width.
  return { start, end, width: Math.min(width, even(result.width)), fps }
}

/** The 'gif' preset: one stretch of the recording as a looping GIF, with the auto zoom when it is on. */
async function exportGif(result: RecordingResult, requested: Partial<GifOptions> | undefined): Promise<void> {
  const preset: ExportPreset = 'gif'
  const gif = sanitizeGif(result, requested)
  if (!gif) {
    state.exportJob = { status: 'error', progress: 0, preset, outputPath: null, error: `GIF 片段需在 ${GIF_MIN_SECONDS} 秒到 ${GIF_MAX_SECONDS} 秒之间` }
    broadcast()
    return
  }
  try {
    ensureDir(state.settings.saveDir)
  } catch (error) {
    state.exportJob = { status: 'error', progress: 0, preset, outputPath: null, error: error instanceof Error ? error.message : '无法创建保存目录' }
    broadcast()
    return
  }
  const base = `${result.filename.replace(/\.mp4$/i, '')}-GIF-${fileTimeLabel(gif.start)}`
  let output = path.join(state.settings.saveDir, `${base}.gif`)
  for (let n = 2; fs.existsSync(output); n += 1) output = path.join(state.settings.saveDir, `${base}-${n}.gif`)
  state.exportJob = { status: 'running', progress: 0, preset, outputPath: output, error: null }
  broadcast()
  const sessionDir = path.dirname(result.previewPath)
  const zoom = autoZoomTrack(result)
  if (zoom) {
    const clipTrack = sliceZoomTrack(zoom.track, gif.start, gif.end)
    fs.writeFileSync(path.join(sessionDir, GIF_ZOOM_COMMANDS_FILE), zoomCommands(clipTrack, result.width, result.height))
  }
  const startedAt = Date.now()
  logEvent('export', 'export_start', { preset, ...gif, autoZoom: Boolean(zoom), inputDurationSec: result.durationSec })
  const job = startGifExport({
    ffmpeg: ffmpegBin,
    input: result.previewPath,
    output,
    palette: path.join(sessionDir, 'gif-palette.png'),
    ...gif,
    zoom: zoom ? { commandsFile: GIF_ZOOM_COMMANDS_FILE, width: result.width, height: result.height } : null,
    cwd: sessionDir,
    onProgress: (progress: number) => {
      state.exportJob.progress = progress
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('export:progress', progress)
    },
    log,
  })
  exportJob = job
  const outcome = await job.done
  exportJob = null
  logEvent('export', 'export_done', {
    preset,
    status: outcome.status,
    elapsedMs: Date.now() - startedAt,
    clipSec: Number((gif.end - gif.start).toFixed(2)),
    outputBytes: outcome.status === 'done' && fs.existsSync(output) ? fs.statSync(output).size : 0,
    error: outcome.status === 'error' ? outcome.error : null,
  }, outcome.status === 'error' ? 'error' : 'info')
  if (outcome.status === 'done') {
    state.exportJob = { ...state.exportJob, status: 'done', progress: 1, error: null }
  } else if (outcome.status === 'cancelled') {
    state.exportJob = { ...state.exportJob, status: 'idle', progress: 0, outputPath: null, error: '已取消导出' }
  } else {
    state.exportJob = { ...state.exportJob, status: 'error', outputPath: null, error: outcome.error }
  }
  broadcast()
}

/** Where a recording's cursor path is stored: next to its preview. */
function cursorPathFile(previewPath: string): string {
  return path.join(path.dirname(previewPath), 'cursor.json')
}

/**
 * Places the recorded cursor samples on the preview's timeline and saves them. Needs each
 * segment's real length, so it runs before the segments are deleted. Returns whether a path exists.
 */
async function saveCursorPath(
  current: NonNullable<typeof session>,
  info: { width: number; height: number; durationSec: number },
  previewPath: string,
  renamedFrom?: string,
): Promise<boolean> {
  try {
    if (!current.captureRect || current.cursorSamples.length < 3) return false
    if (current.segmentStops.length !== current.segments.length) {
      log(`cursor path skipped: ${current.segments.length} segments, ${current.segmentStops.length} stop times`)
      return false
    }
    const timings: SegmentTiming[] = []
    for (const [index, segment] of current.segments.entries()) {
      const target = renamedFrom && samePath(segment, renamedFrom) ? previewPath : segment
      if (!fs.existsSync(target) || fs.statSync(target).size === 0) continue
      const durationSec = target === previewPath ? info.durationSec : (await probeMedia(ffprobeBin, target)).durationSec
      timings.push({ stopWallMs: current.segmentStops[index], durationSec })
    }
    if (!timings.length) return false
    const cursorPath = mapCursorSamples(current.cursorSamples, timings, current.captureRect, { width: info.width, height: info.height })
    if (!cursorPath.samples.length) return false
    cursorPath.clicks = mapCursorSamples(current.cursorClicks, timings, current.captureRect, { width: info.width, height: info.height }).samples
    fs.writeFileSync(cursorPathFile(previewPath), JSON.stringify(cursorPath))
    log(`cursor path: ${cursorPath.samples.length / 3} samples, ${cursorPath.clicks.length / 3} clicks`)
    return true
  } catch (error) {
    log(`cursor path failed ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

function stopRecording(): Promise<void> {
  return serializeRec(async () => {
    if (state.recording.status !== 'recording' && state.recording.status !== 'paused') return
    if (state.recording.status === 'recording') elapsedBase = currentElapsed()
    state.recording.status = 'finalizing'
    state.recording.elapsedMs = elapsedBase
    broadcast()
    stopTicks()
    await stopEncode()
    stopPump()
    stopCutout()
    closeCursor()
    closeBar()
    closePrompter()
    const current = session
    session = null
    sessionLocked = false
    segmentStartedAt = 0
    elapsedBase = 0
    diskAutoStopping = false
    try {
      if (!current || !current.segments.length) {
        if (current) removeDir(current.dir, log)
        throw new Error('没有写到磁盘的片段')
      }
      const previewPath = path.join(current.dir, 'preview.mp4')
      const remuxStart = Date.now()
      const remuxed = await remuxPreview(ffmpegBin, current.segments, previewPath)
      const remuxMs = Date.now() - remuxStart
      if (remuxed.mode === 'rename') {
        logEvent('disk', 'remux_zero_copy', { sessionId: current.id, freeBytes: freeDiskBytes(current.dir) }, 'warn')
        addWarnings(['磁盘剩余空间不足，已采用零拷贝模式直接保存录像（拖动进度条可能略慢，可导出为新文件）'])
      }
      const probeStart = Date.now()
      const info = await probeMedia(ffprobeBin, previewPath)
      const probeMs = Date.now() - probeStart
      const hasCursorPath = await saveCursorPath(current, info, previewPath, remuxed.renamedFrom)
      // The preview now holds everything; the raw segments would only double the disk use.
      dropSegments(current.segments, current.dir, log)
      releaseResult()
      const hasSystemAudio = current.hasSystem && info.audioStreams > 0
      const hasMicAudio = current.hasMic && info.audioStreams > (current.hasSystem ? 1 : 0)
      let previewMicPath: string | undefined
      if (hasSystemAudio && hasMicAudio) {
        const micOut = path.join(current.dir, 'preview-mic.m4a')
        const extracted = await runCommand(
          ffmpegBin,
          ['-hide_banner', '-y', '-i', previewPath, '-map', '0:a:1', '-c', 'copy', '-movflags', '+faststart', micOut],
          30000,
        )
        if (extracted.code === 0 && fs.existsSync(micOut) && fs.statSync(micOut).size > 0) previewMicPath = micOut
      }
      const result: RecordingResult = {
        id: current.id,
        filename: current.filename,
        previewPath,
        previewUrl: mediaUrl(previewPath),
        previewMicPath,
        previewMicUrl: previewMicPath ? mediaUrl(previewMicPath) : undefined,
        directory: state.settings.saveDir,
        width: info.width,
        height: info.height,
        fps: info.fps || resolveFps(state.draft.fps, activeDisplay()?.refreshRate),
        videoCodec: info.videoCodec ?? 'h264',
        chroma444: /444/.test(info.pixFmt ?? ''),
        durationSec: info.durationSec,
        sizeBytes: info.sizeBytes,
        hasSystemAudio,
        hasMicAudio,
        createdAt: new Date().toISOString(),
        hasCursorPath,
      }
      state.result = result
      state.view = 'export'
      state.exportJob = { status: 'idle', progress: 0, preset: null, outputPath: null, error: null }
      state.error = null
      logEvent('record', 'recording_done', {
        sessionId: current.id,
        segments: current.segments.length,
        remuxMode: remuxed.mode,
        remuxMs,
        probeMs,
        durationSec: info.durationSec,
        sizeBytes: info.sizeBytes,
        width: info.width,
        height: info.height,
        fps: info.fps,
        videoCodec: info.videoCodec,
        chroma444: result.chroma444,
        audioStreams: info.audioStreams,
        hasSystemAudio,
        hasMicAudio,
        hasCursorPath,
        freeDiskBytes: freeDiskBytes(current.dir),
      })
    } catch (error) {
      state.error = error instanceof Error ? compactError(error.message) : '封装录像失败'
      logEvent('record', 'recording_error', { error: state.error }, 'error')
      state.view = 'setup'
    }
    state.recording = {
      status: 'idle', elapsedMs: 0, backend: state.recording.backend, micEnabled: state.draft.micEnabled, cameraEnabled: state.draft.cameraEnabled, paused: false, diskWarning: null,
    }
    mainWindow?.restore()
    mainWindow?.show()
    mainWindow?.focus()
    broadcast()
  })
}

/**
 * One WAV per recorded track, named after the recording ("<name>-系统声音.wav", "<name>-麦克风.wav").
 * Both files share one -2, -3 … suffix, picked so neither exists yet.
 */
function trackExportPaths(result: RecordingResult): { streamIndex: number; output: string; title: string }[] {
  const base = result.filename.replace(/\.mp4$/i, '')
  const tracks: { streamIndex: number; title: string }[] = []
  if (result.hasSystemAudio) tracks.push({ streamIndex: 0, title: '系统声音' })
  const mic = micStreamIndex(result.hasSystemAudio, result.hasMicAudio)
  if (mic !== null) tracks.push({ streamIndex: mic, title: '麦克风' })
  const named = (n: number) => tracks.map((track) => ({
    ...track,
    output: path.join(state.settings.saveDir, `${base}-${track.title}${n > 1 ? `-${n}` : ''}.wav`),
  }))
  let n = 1
  while (named(n).some((track) => fs.existsSync(track.output))) n += 1
  return named(n)
}

/** The 'tracks' preset: system audio and microphone each to its own WAV, mic denoising applied. */
async function exportTracks(result: RecordingResult): Promise<void> {
  const preset: ExportPreset = 'tracks'
  if (!result.hasSystemAudio && !result.hasMicAudio) {
    state.exportJob = { status: 'error', progress: 0, preset, outputPath: null, error: '这段录像没有音轨' }
    broadcast()
    return
  }
  try {
    ensureDir(state.settings.saveDir)
  } catch (error) {
    state.exportJob = { status: 'error', progress: 0, preset, outputPath: null, error: error instanceof Error ? error.message : '无法创建保存目录' }
    broadcast()
    return
  }
  const paths = trackExportPaths(result)
  const outputs = paths.map((track) => track.output)
  state.exportJob = { status: 'running', progress: 0, preset, outputPath: outputs[0], outputPaths: outputs, error: null }
  broadcast()
  const micDenoise = await exportMicDenoise(result)
  const tracks = paths.map((track) => ({
    streamIndex: track.streamIndex,
    output: track.output,
    filter: micDenoise && track.streamIndex === micDenoise.streamIndex ? denoiseFilter(micDenoise.level, micDenoise.noiseFloorDb) : null,
  }))
  const startedAt = Date.now()
  logEvent('export', 'export_start', { preset, tracks: paths.map((track) => track.title), micDenoise: micDenoise?.level ?? 'off', inputDurationSec: result.durationSec })
  const job = startTrackExport({
    ffmpeg: ffmpegBin,
    input: result.previewPath,
    tracks,
    durationSec: result.durationSec,
    onProgress: (progress: number) => {
      state.exportJob.progress = progress
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('export:progress', progress)
    },
    log,
  })
  exportJob = job
  const outcome = await job.done
  exportJob = null
  const outputBytes = outcome.status === 'done' ? outputs.reduce((sum, file) => sum + (fs.existsSync(file) ? fs.statSync(file).size : 0), 0) : 0
  logEvent('export', 'export_done', {
    preset,
    status: outcome.status,
    elapsedMs: Date.now() - startedAt,
    inputDurationSec: result.durationSec,
    outputBytes,
    error: outcome.status === 'error' ? outcome.error : null,
  }, outcome.status === 'error' ? 'error' : 'info')
  if (outcome.status === 'done') {
    state.exportJob = { ...state.exportJob, status: 'done', progress: 1, error: null }
  } else if (outcome.status === 'cancelled') {
    state.exportJob = { ...state.exportJob, status: 'idle', progress: 0, outputPath: null, outputPaths: undefined, error: '已取消导出' }
  } else {
    state.exportJob = { ...state.exportJob, status: 'error', outputPath: null, outputPaths: undefined, error: outcome.error }
  }
  broadcast()
}

function pickExportEncoder(result: RecordingResult, preset: ExportPreset): EncoderKind {
  const high = preset === 'high' || preset === 'shorts'
  const keep444 = !high && Boolean(result.chroma444)
  const wide = preset !== 'shorts' && (result.width > H264_HW_MAX || result.height > H264_HW_MAX)
  if (wide) return 'libx264'
  if (keep444) return caps.nvenc && state.machine?.nvenc444 ? 'nvenc' : 'libx264'
  return caps.nvenc ? 'nvenc' : caps.qsv ? 'qsv' : caps.amf ? 'amf' : 'libx264'
}

function registerIpc(): void {
  ipcMain.handle('state:get', () => state)
  ipcMain.handle('state:update-draft', (_event, patch: Partial<DraftConfig>) => {
    if (state.recording.status !== 'idle') return state
    state.draft = { ...state.draft, ...patch }
    if (patch.mode === 'region') state.draft.mode = 'region'
    persist()
    broadcast()
    return state
  })
  ipcMain.handle('state:update-settings', (_event, patch: Partial<Settings>) => {
    state.settings = {
      ...state.settings,
      ...patch,
      hotkeys: { ...state.settings.hotkeys, ...patch.hotkeys },
      prompter: { ...state.settings.prompter, ...patch.prompter },
    }
    if (patch.saveDir) {
      try {
        ensureDir(patch.saveDir)
      } catch (error) {
        state.error = error instanceof Error ? error.message : '无法创建目录'
      }
    }
    persist()
    registerHotkeys()
    broadcast()
    return state
  })
  ipcMain.handle('devices:refresh', async () => {
    await ready
    await refreshDevices()
    broadcast()
    return state
  })
  ipcMain.handle('windows:list', async () => {
    const sources = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 480, height: 270 },
      fetchWindowIcons: true,
    })
    const hidden = new Set(['LightRec', 'LightRec-region', 'LightRec-bar', 'LightRec-countdown', 'LightRec-cursor'])
    return sources
      .filter((source) => source.name && !hidden.has(source.name) && !source.name.startsWith('LightRec'))
      .map((source) => ({
        id: source.id,
        name: source.name,
        thumbnail: source.thumbnail.isEmpty() ? '' : `data:image/jpeg;base64,${source.thumbnail.toJPEG(70).toString('base64')}`,
        appIcon: source.appIcon && !source.appIcon.isEmpty() ? source.appIcon.toDataURL() : undefined,
      }))
  })
  ipcMain.handle('dialog:directory', async () => {
    const parent = mainWindow ?? undefined
    const result = await dialog.showOpenDialog(parent!, { properties: ['openDirectory', 'createDirectory'], defaultPath: state.settings.saveDir })
    if (result.canceled || !result.filePaths[0]) return null
    state.settings.saveDir = result.filePaths[0]
    ensureDir(state.settings.saveDir)
    persist()
    broadcast()
    return state.settings.saveDir
  })
  ipcMain.handle('region:open', () => {
    state.draft.mode = 'region'
    persist()
    broadcast()
    openRegion(false)
  })
  ipcMain.handle('region:init', () => regionInitPayload())
  ipcMain.handle('region:confirm', async (_event, region: RegionRect) => {
    regionConfirmed = true
    state.draft.mode = 'region'
    state.draft.region = region
    state.draft.displayId = region.displayId
    persist()
    const startAfter = pendingStart
    pendingStart = false
    closeRegion()
    broadcast()
    if (startAfter) await beginRecording()
    else {
      mainWindow?.restore()
      mainWindow?.show()
    }
  })
  ipcMain.handle('region:cancel', () => {
    pendingStart = false
    regionConfirmed = true
    closeRegion()
    mainWindow?.restore()
    mainWindow?.show()
  })
  ipcMain.handle('region:lock', (_event, lock: boolean) => {
    state.draft.lockAspect = lock
    persist()
  })
  ipcMain.handle('rec:start', () => beginRecording())
  ipcMain.handle('rec:pause', () => pauseRecording())
  ipcMain.handle('rec:resume', () => resumeRecording())
  ipcMain.handle('rec:stop', () => stopRecording())
  ipcMain.handle('rec:toggle-mic', async () => {
    if (state.recording.status === 'recording' || state.recording.status === 'paused') {
      if (session && !session.hasMic) {
        state.warning = '这次录制没有麦克风轨。停止后可以在主界面打开麦克风。'
        broadcast()
        return
      }
      state.recording.micEnabled = !state.recording.micEnabled
      broadcast()
      if (state.recording.status === 'recording') {
        try {
          await rotateSegment()
        } catch (error) {
          state.error = error instanceof Error ? compactError(error.message) : '切换麦克风失败'
        }
      }
      broadcast()
      return
    }
    state.draft.micEnabled = !state.draft.micEnabled
    persist()
    broadcast()
  })
  ipcMain.handle('rec:toggle-camera', async () => {
    if (state.recording.status === 'recording' || state.recording.status === 'paused') {
      if (state.draft.cameraOnly) return
      state.recording.cameraEnabled = !state.recording.cameraEnabled
      broadcast()
      if (state.recording.status === 'recording') {
        try {
          await rotateSegment()
        } catch (error) {
          state.error = error instanceof Error ? compactError(error.message) : '切换摄像头失败'
        }
      }
      broadcast()
      return
    }
    state.draft.cameraEnabled = !state.draft.cameraEnabled
    persist()
    broadcast()
  })
  ipcMain.on('cutout:frame', (event, frame: unknown) => {
    if (!cutout || cutout.win.isDestroyed() || event.sender !== cutout.win.webContents || !(frame instanceof Uint8Array)) return
    cutout.pump.push(Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength))
  })
  ipcMain.on('cutout:failed', (event, message: unknown) => {
    if (!cutout || cutout.win.isDestroyed() || event.sender !== cutout.win.webContents) return
    log(`cutout failed: ${String(message)}`, 'error')
    cutout.pump.fail(new Error(String(message)))
  })
  ipcMain.handle('countdown:done', () => finishCountdown())
  ipcMain.handle('countdown:cancel', () => cancelCountdown())
  ipcMain.handle('export:start', async (_event, preset: ExportPreset, shorts?: ShortsOptions, gif?: Partial<GifOptions>) => {
    const result = state.result
    if (!result || exportJob) return
    if (preset === 'tracks') return exportTracks(result)
    if (preset === 'gif') return exportGif(result, gif)
    const base = result.filename.replace(/\.mp4$/i, '')
    const suffix = preset === 'source' ? '-原画质' : preset === 'shorts' ? '-Shorts' : ''
    let output = path.join(state.settings.saveDir, `${base}${suffix}.mp4`)
    let n = 2
    while (fs.existsSync(output)) {
      output = path.join(state.settings.saveDir, `${base}${suffix}-${n}.mp4`)
      n += 1
    }
    try {
      ensureDir(state.settings.saveDir)
    } catch (error) {
      state.exportJob = { status: 'error', progress: 0, preset, outputPath: null, error: error instanceof Error ? error.message : '无法创建保存目录' }
      broadcast()
      return
    }
    state.exportJob = { status: 'running', progress: 0, preset, outputPath: output, error: null }
    broadcast()
    const exportOptions = {
      ffmpeg: ffmpegBin,
      input: result.previewPath,
      output,
      preset,
      hasAudio: result.hasSystemAudio || result.hasMicAudio,
      fps: result.fps,
      chroma444: result.chroma444,
      shorts: preset === 'shorts' ? shortsExportOptions(result, shorts) : undefined,
      zoom: autoZoomExportOptions(result, preset),
      cwd: path.dirname(result.previewPath),
      micDenoise: await exportMicDenoise(result),
      mixAudio: Boolean(state.settings.mixAudio && result.hasSystemAudio && result.hasMicAudio),
      durationSec: result.durationSec,
      onProgress: (progress: number) => {
        state.exportJob.progress = progress
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('export:progress', progress)
      },
      log,
    }
    const preferred = pickExportEncoder(result, preset)
    const exportStartedAt = Date.now()
    logEvent('export', 'export_start', {
      preset,
      encoder: preferred,
      mixAudio: exportOptions.mixAudio,
      micDenoise: exportOptions.micDenoise?.level ?? 'off',
      shortsMode: shorts?.mode ?? null,
      autoZoom: exportOptions.zoom ? exportOptions.zoom.zooms : 0,
      inputDurationSec: result.durationSec,
      width: result.width,
      height: result.height,
      fps: result.fps,
    })
    let usedEncoder = preferred
    let job = startExport({ ...exportOptions, encoder: preferred })
    exportJob = job
    let outcome = await job.done
    if (outcome.status === 'error' && preferred !== 'libx264') {
      logEvent('export', 'export_fallback', { from: preferred, to: 'libx264', error: outcome.error }, 'warn')
      usedEncoder = 'libx264'
      state.exportJob.progress = 0
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('export:progress', 0)
      job = startExport({ ...exportOptions, encoder: 'libx264' })
      exportJob = job
      outcome = await job.done
    }
    exportJob = null
    const elapsedMs = Date.now() - exportStartedAt
    const outputBytes = outcome.status === 'done' && fs.existsSync(output) ? fs.statSync(output).size : 0
    const realtimeFactor = elapsedMs > 0 && result.durationSec > 0 ? Number((result.durationSec / (elapsedMs / 1000)).toFixed(2)) : null
    logEvent('export', 'export_done', {
      preset,
      encoder: usedEncoder,
      status: outcome.status,
      elapsedMs,
      inputDurationSec: result.durationSec,
      realtimeFactor,
      outputBytes,
      error: outcome.status === 'error' ? outcome.error : null,
    }, outcome.status === 'error' ? 'error' : 'info')
    if (outcome.status === 'done') {
      resultExported = true
      state.exportJob = { ...state.exportJob, status: 'done', progress: 1, error: null }
    } else if (outcome.status === 'cancelled') {
      state.exportJob = { ...state.exportJob, status: 'idle', progress: 0, outputPath: null, error: '已取消导出' }
    } else {
      state.exportJob = { ...state.exportJob, status: 'error', outputPath: null, error: outcome.error }
    }
    broadcast()
  })
  // Renders a few seconds of the mic track, raw or denoised, so the user can compare before exporting.
  ipcMain.handle('export:denoise-clip', async (_event, request: { start: number; level: DenoiseLevel }) => {
    const result = state.result
    const micIndex = result ? micStreamIndex(result.hasSystemAudio, result.hasMicAudio) : null
    if (!result || micIndex === null) return null
    const [rawClip, denoisedClip] = denoiseClipPaths(result.previewPath)
    const output = request.level === 'off' ? rawClip : denoisedClip
    const args = buildDenoisePreviewArgs({
      input: result.previewPath,
      output,
      micIndex,
      start: Math.min(Math.max(0, request.start), Math.max(0, result.durationSec - 1)),
      seconds: DENOISE_CLIP_SECONDS,
      level: request.level,
      noiseFloorDb: request.level === 'off' ? undefined : await micNoiseFloor(result, micIndex),
    })
    const run = await runCommand(ffmpegBin, args, 30000)
    if (run.code !== 0) {
      log(`降噪试听生成失败 ${compactError(run.stderr)}`)
      return null
    }
    // A query string defeats the media cache, since the same file name is reused for each clip.
    return `${mediaUrl(output)}?t=${Date.now()}`
  })
  // Saves the frame at `time` as a 1280×720 PNG cover image next to the exports.
  ipcMain.handle('export:thumbnail', async (_event, time: number): Promise<ThumbnailResult> => {
    const result = state.result
    if (!result) return { error: '还没有可截取的录像' }
    // Stay on a real frame and floor to milliseconds so -ss cannot round past the end.
    const at = clampThumbnailTime(time, result.durationSec, result.fps)
    try {
      ensureDir(state.settings.saveDir)
    } catch (error) {
      return { error: error instanceof Error ? error.message : '无法创建保存目录' }
    }
    const base = `${result.filename.replace(/\.mp4$/i, '')}${thumbnailSuffix(at)}`
    let output = path.join(state.settings.saveDir, `${base}.png`)
    for (let n = 2; fs.existsSync(output); n += 1) output = path.join(state.settings.saveDir, `${base}-${n}.png`)
    const startedAt = Date.now()
    const run = await runCommand(ffmpegBin, buildThumbnailArgs({ input: result.previewPath, output, time: at, width: result.width, height: result.height }), 30000)
      .catch((error: unknown) => ({ code: -1, stderr: error instanceof Error ? error.message : String(error) }))
    if (run.code !== 0 || !fs.existsSync(output)) {
      fs.rmSync(output, { force: true })
      const error = compactError(run.stderr) || '截取封面失败'
      logEvent('export', 'thumbnail_done', { status: 'error', timeSec: at, error }, 'error')
      return { error }
    }
    lastThumbnailPath = output
    logEvent('export', 'thumbnail_done', { status: 'done', timeSec: at, elapsedMs: Date.now() - startedAt, outputBytes: fs.statSync(output).size })
    return { path: output, url: `${mediaUrl(output)}?t=${Date.now()}`, time: at }
  })
  ipcMain.handle('export:cursor-path', () => (state.result ? readCursorPath(state.result) : null))
  ipcMain.handle('export:cancel', async () => {
    // The export:start handler records the outcome and broadcasts it.
    await exportJob?.cancel()
  })
  ipcMain.handle('shell:reveal', (_event, target: string) => {
    if (target && fs.existsSync(target)) shell.showItemInFolder(target)
    else shell.openPath(state.settings.saveDir)
  })
  ipcMain.handle('logs:open', async () => {
    ensureDir(logDir)
    await shell.openPath(logDir)
  })
  ipcMain.on('logs:event', (_event, payload: { category?: LogCategory; event?: string; data?: Record<string, unknown>; level?: LogLevel } | undefined) => {
    if (!payload || typeof payload.event !== 'string' || !payload.event || payload.event.length > 64) return
    const validCategories = new Set<LogCategory>(['app', 'record', 'audio', 'export', 'preview', 'disk', 'ui'])
    if (!payload.category || !validCategories.has(payload.category)) return
    const level: LogLevel = payload.level === 'warn' || payload.level === 'error' ? payload.level : 'info'
    logEvent(payload.category, payload.event, payload.data, level)
  })
  ipcMain.handle('nav:setup', () => {
    // Leaving the export page while an export runs would orphan it; keep the page.
    if (state.view === 'export' && exportJob) return
    if (state.view === 'export' && resultExported) {
      releaseResult()
      state.result = null
      state.exportJob = { status: 'idle', progress: 0, preset: null, outputPath: null, error: null }
    }
    state.view = 'setup'
    state.error = null
    broadcast()
  })
  ipcMain.handle('prompter:toggle', () => {
    const busy = state.recording.status === 'countdown' || state.recording.status === 'recording' || state.recording.status === 'paused'
    if (!busy) return
    if (state.recording.prompterVisible) hidePrompter()
    else showPrompter()
    broadcast()
  })
  ipcMain.handle('prompter:resize', (_event, size: { width: number; height: number }) => {
    if (!prompterWindow || prompterWindow.isDestroyed()) return
    const current = prompterWindow.getBounds()
    const area = screen.getDisplayMatching(current).workArea
    const width = Math.round(Math.min(area.width, Math.max(PROMPTER_MIN.width, size.width)))
    const height = Math.round(Math.min(area.height, Math.max(PROMPTER_MIN.height, size.height)))
    if (width === current.width && height === current.height) return
    prompterWindow.setBounds({ x: current.x, y: current.y, width, height })
    state.settings.prompter = { ...state.settings.prompter, bounds: { ...current, width, height } }
    persist()
  })
  ipcMain.handle('prompter:hide', () => {
    hidePrompter()
    broadcast()
  })
  ipcMain.handle('machine:detect', async () => {
    await ensureMachine(true)
  })
  ipcMain.handle('nav:settings', async () => {
    state.view = 'settings'
    state.error = null
    await ready
    await refreshDevices()
    broadcast()
  })
  ipcMain.handle('window:control', (_event, action: 'minimize' | 'maximize' | 'close') => {
    if (!mainWindow) return
    if (action === 'minimize') mainWindow.minimize()
    else if (action === 'maximize') {
      if (mainWindow.isMaximized()) mainWindow.unmaximize()
      else mainWindow.maximize()
    } else mainWindow.close()
  })
}

/** Probes what the ffmpeg build supports and lists audio/video devices. Never rejects. */
async function loadCapabilities(): Promise<void> {
  let probeCapsMs = 0
  let listDevicesMs = 0
  try {
    const capStart = Date.now()
    caps = await probeCaps(ffmpegBin)
    if (caps.videotoolbox) {
      try {
        const probe = await runCommand(
          ffmpegBin,
          ['-hide_banner', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-frames:v', '4', '-c:v', 'h264_videotoolbox', '-f', 'null', '-'],
          15000,
        )
        caps = { ...caps, videotoolbox: probe.code === 0 }
      } catch {
        caps = { ...caps, videotoolbox: false }
      }
    }
    probeCapsMs = Date.now() - capStart
    compiledCaps = { ...caps }
    log(`ffmpeg=${ffmpegBin} caps=${JSON.stringify(caps)} helper=${helperPath ?? 'none'}`)
  } catch (error) {
    log(`ffmpeg 能力探测失败 ${error instanceof Error ? error.message : String(error)}`, 'error')
    state.error = 'ffmpeg 无法运行，暂时不能录制。请重新安装 LightRec。'
  }
  try {
    const devStart = Date.now()
    await refreshDevices()
    listDevicesMs = Date.now() - devStart
  } catch (error) {
    log(`设备列表读取失败 ${error instanceof Error ? error.message : String(error)}`, 'warn')
  } finally {
    state.devicesLoading = false
    logEvent('app', 'ready', {
      totalMs: Date.now() - processStartAt,
      probeCapsMs,
      listDevicesMs,
      caps,
      displays: state.displays.map((d) => ({ width: d.bounds.width, height: d.bounds.height, scale: d.scaleFactor, hz: d.refreshRate, hdr: d.hdr })),
      devices: { system: state.devices.system.length, mic: state.devices.mic.length, camera: state.devices.camera.length },
    })
    broadcast()
  }
}

/**
 * Work that saturates the CPU or touches the disk heavily waits until the window has been
 * on screen for a moment, so it neither slows the first paint nor skews the benchmark.
 * Recording earlier simply starts detection itself (see chooseQuality).
 */
function scheduleIdleWork(): void {
  let started = false
  const run = () => {
    if (started) return
    started = true
    log('idle work started')
    const purged = purgeStaleSessions(sessionsRoot(state.settings.saveDir), { log })
    if (purged.length) log(`清理了 ${purged.length} 个过期的临时录制目录`)
    void ensureMachine()
  }
  mainWindow?.webContents.once('did-finish-load', () => {
    logEvent('app', 'window_loaded', {
      totalMs: Date.now() - processStartAt,
      loadMs: windowCreatedAt ? Date.now() - windowCreatedAt : null,
    })
  })
  mainWindow?.once('ready-to-show', () => {
    logEvent('app', 'window_ready', {
      totalMs: Date.now() - processStartAt,
      electronReadyMs: bootTimings.electronReadyMs,
      resolveBinariesMs: bootTimings.resolveBinariesMs,
      loadStoreMs: bootTimings.loadStoreMs,
      createWindowMs: bootTimings.createWindowMs,
      windowShowDelayMs: windowCreatedAt ? Date.now() - windowCreatedAt : null,
    })
    setTimeout(run, IDLE_DELAY_MS)
  })
  // Fallback in case the window never reports ready (e.g. a renderer crash).
  setTimeout(run, 15000)
}

async function boot(): Promise<void> {
  const bootStart = Date.now()
  const electronReadyMs = bootStart - processStartAt
  ffmpegBin = resolveFfmpeg()
  ffprobeBin = resolveFfprobe()
  helperPath = process.platform === 'win32' ? resolveAudioHelper(process.resourcesPath, app.getAppPath()) : null
  const resolveBinariesMs = Date.now() - bootStart
  storeFile = path.join(app.getPath('userData'), 'settings.json')
  logDir = path.join(app.getPath('userData'), 'logs')
  logger = createLogger(logDir)
  logEvent('app', 'boot', {
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    cpuCores: os.cpus().length,
    memGb: Math.round(os.totalmem() / (1024 ** 3)),
    logDir,
    electronReadyMs,
    resolveBinariesMs,
  })
  const storeStart = Date.now()
  const persisted = loadPersisted(storeFile, process.platform, app.getPath('videos'))
  lastBackend = persisted.lastBackend ?? null
  state = {
    view: 'setup',
    draft: persisted.draft,
    settings: persisted.settings,
    devices: { system: [], mic: [], camera: [] },
    displays: displaysNow(),
    recording: { status: 'idle', elapsedMs: 0, backend: null, micEnabled: persisted.draft.micEnabled, cameraEnabled: persisted.draft.cameraEnabled, paused: false },
    result: null,
    exportJob: { status: 'idle', progress: 0, preset: null, outputPath: null, error: null },
    error: null,
    warning: null,
    platform: process.platform,
    logDir,
    machine: persisted.machine ?? null,
    machineDetecting: false,
    devicesLoading: true,
    captureExclusion,
    windowMaximized: false,
  }
  try {
    ensureDir(state.settings.saveDir)
  } catch {
    state.settings.saveDir = ensureDir(path.join(app.getPath('videos'), 'LightRec'))
    state.warning = '默认的 D:\\Videos\\LightRec 不可用，已改用视频文件夹'
  }
  ensureRegion()
  const loadStoreMs = Date.now() - storeStart
  const { session: electronSession } = await import('electron')
  const ses = electronSession.defaultSession
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'media' || permission === 'display-capture')
  })
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'media' || permission === 'display-capture')
  handleMediaProtocol(
    () =>
      state.result
        ? [
            state.result.previewPath,
            ...(state.result.previewMicPath ? [state.result.previewMicPath] : []),
            ...denoiseClipPaths(state.result.previewPath),
            ...(lastThumbnailPath ? [lastThumbnailPath] : []),
          ]
        : [],
    log,
  )
  registerIpc()
  // The window opens first; capability probing and device listing fill in behind it.
  const winStart = Date.now()
  windowCreatedAt = winStart
  createMainWindow()
  const createWindowMs = Date.now() - winStart
  bootTimings = { electronReadyMs, resolveBinariesMs, loadStoreMs, createWindowMs }
  registerHotkeys()
  ready = loadCapabilities()
  scheduleIdleWork()
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })
  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
    cursorCtl?.stop()
    logger?.flushSync()
  })
  app.on('before-quit', () => {
    quitting = true
    if (encode?.proc && encode.proc.exitCode === null && !encode.proc.signalCode) {
      try {
        encode.proc.kill('SIGKILL')
      } catch {
        /* already gone */
      }
    }
    encode = null
    stopPump()
    stopCutout()
    void exportJob?.cancel()
    releaseResult()
    saver.flush()
    logger?.flushSync()
  })
}

process.on('uncaughtException', (error) => {
  logEvent('app', 'uncaught_exception', { message: error.message, stack: error.stack }, 'error')
  logger?.flushSync()
})

process.on('unhandledRejection', (reason) => {
  logEvent('app', 'unhandled_rejection', { reason: reason instanceof Error ? reason.stack ?? reason.message : String(reason) }, 'error')
  logger?.flushSync()
})

app.whenReady().then(() => {
  if (!gotLock) return
  boot().catch((error) => {
    log(error instanceof Error ? error.stack ?? error.message : String(error), 'error')
    logger?.flushSync()
    dialog.showErrorBox('LightRec 无法启动', error instanceof Error ? error.message : String(error))
    app.quit()
  })
})

app.on('window-all-closed', () => {
  app.quit()
})
