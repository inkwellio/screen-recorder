import { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, protocol, screen, shell, type BrowserWindowConstructorOptions } from 'electron'
import fs from 'fs'
import path from 'path'
import { Readable } from 'stream'
import type { ChildProcess } from 'child_process'
import { spawn } from 'child_process'
import type { AttemptInput } from './attempts'
import { backendLabel, buildAttempts } from './attempts'
import { startAudioPump, type PumpHandle } from './audio-feed'
import { resolveAudioHelper, resolveFfmpeg, resolveFfprobe } from './binaries'
import { startCursorTracker } from './cursor-track'
import { isLoopbackName, listDevices, type DeviceCatalog } from './devices'
import { compactError, LiveEncode, remuxPreview } from './engine'
import { probeCaps, probeMedia } from './media-info'
import { buildExportArgs, even } from './plan'
import { ensureDir, loadPersisted, savePersisted } from './store'
import type { AudioRequest } from './plan'
import type {
  AppState,
  DeviceInfo,
  DisplayInfo,
  DraftConfig,
  ExportPreset,
  RecordingResult,
  RegionInit,
  RegionRect,
  Settings,
} from '../shared/types'

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true, corsEnabled: true },
  },
])

if (process.platform === 'linux') app.commandLine.appendSwitch('enable-transparent-visuals')
app.setName('LightRec')
app.setAppUserModelId('io.inkwell.qinglu')

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) app.quit()

let ffmpegBin = ''
let ffprobeBin = ''
let helperPath: string | null = null
let caps: AttemptInput['caps'] = {
  nvenc: false, qsv: false, amf: false, ddagrab: false, gdigrab: false, x11grab: false,
}
let catalog: DeviceCatalog = { system: [], mic: [], camera: [], dshowAudio: [] }
let state: AppState
let storeFile = ''
let logFile = ''
let mainWindow: BrowserWindow | null = null
let regionWindow: BrowserWindow | null = null
let countdownWindow: BrowserWindow | null = null
let barWindow: BrowserWindow | null = null
let cursorWindow: BrowserWindow | null = null
let pendingStart = false
let regionConfirmed = false
let encode: LiveEncode | null = null
let pump: PumpHandle | null = null
let cursorCtl: { stop: () => void } | null = null
let exportProc: ChildProcess | null = null
let tickTimer: NodeJS.Timeout | null = null
let segmentStartedAt = 0
let elapsedBase = 0
let sessionLocked = false
let quitting = false
let hotkeysOn = true
let session: {
  dir: string
  id: string
  filename: string
  segments: string[]
  hasSystem: boolean
  hasMic: boolean
  micVolume: number
} | null = null

function log(line: string): void {
  const text = `[${new Date().toISOString()}] ${line}`
  console.log(text)
  if (!logFile) return
  fs.appendFile(logFile, `${text}\n`, () => undefined)
}

function prefs(): BrowserWindowConstructorOptions['webPreferences'] {
  return {
    preload: path.join(__dirname, 'preload.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    backgroundThrottling: false,
  }
}

function protect(win: BrowserWindow): void {
  try {
    win.setContentProtection(true)
  } catch {
    /* Windows 10 2004+ only; Linux capture cannot exclude windows. */
  }
}

function load(win: BrowserWindow, view: string): void {
  const dev = process.env.QINGLU_DEV_SERVER
  if (dev) void win.loadURL(`${dev}?view=${encodeURIComponent(view)}`)
  else void win.loadFile(path.join(__dirname, '../../dist/index.html'), { query: { view } })
}

function broadcast(): void {
  const snapshot = structuredClone(state)
  for (const win of [mainWindow, barWindow]) {
    if (win && !win.isDestroyed()) win.webContents.send('state', snapshot)
  }
}

function persist(): void {
  if (!storeFile) return
  savePersisted(storeFile, { settings: state.settings, draft: state.draft })
}

function displaysNow(): DisplayInfo[] {
  return screen.getAllDisplays().map((display, index) => ({
    id: display.id,
    label: display.label || `显示器 ${index + 1}`,
    bounds: display.bounds,
    scaleFactor: display.scaleFactor,
    primary: display.id === screen.getPrimaryDisplay().id,
  }))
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
  const pick = (current: string, list: DeviceInfo[]) => (current && list.some((item) => item.id === current) ? current : list[0]?.id ?? '')
  state.settings.systemDeviceId = pick(state.settings.systemDeviceId, state.devices.system)
  state.settings.micDeviceId = pick(state.settings.micDeviceId, state.devices.mic)
  state.settings.cameraDeviceId = pick(state.settings.cameraDeviceId, state.devices.camera)
}

async function refreshDevices(): Promise<void> {
  catalog = await listDevices({ platform: process.platform, ffmpeg: ffmpegBin, helperPath })
  state.devices = { system: catalog.system, mic: catalog.mic, camera: catalog.camera }
  state.displays = displaysNow()
  ensureDevices()
  ensureRegion()
  persist()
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
  const phys = toPhysical(dip)
  const origin = toPhysical(display.bounds)
  return {
    display,
    outputIndex,
    absoluteX: even(phys.x),
    absoluteY: even(phys.y),
    relativeX: Math.max(0, even(phys.x - origin.x)),
    relativeY: Math.max(0, even(phys.y - origin.y)),
    width: Math.max(2, even(phys.width)),
    height: Math.max(2, even(phys.height)),
  }
}

function looseMatch(candidate: string, friendly: string): boolean {
  const left = candidate.toLowerCase().replace(/[()]/g, ' ')
  const right = friendly.toLowerCase().replace(/[()]/g, ' ')
  if (!left.trim() || !right.trim()) return false
  return left.includes(right.trim()) || right.includes(left.trim())
}

function deviceAudio(kind: 'system' | 'mic', volume: number): { kind: 'dshow' | 'pulse'; device: string; volume: number } | null {
  const id = kind === 'system' ? state.settings.systemDeviceId : state.settings.micDeviceId
  if (process.platform !== 'win32') {
    if (!id) return null
    return { kind: 'pulse', device: id, volume }
  }
  let name = id.startsWith('dshow:') ? id.slice('dshow:'.length) : ''
  if (!name) {
    const friendly = (kind === 'system' ? state.devices.system : state.devices.mic).find((item) => item.id === id)?.name ?? ''
    name = catalog.dshowAudio.find((candidate) => looseMatch(candidate, friendly))
      ?? catalog.dshowAudio.find((candidate) => (kind === 'system' ? isLoopbackName(candidate) : !isLoopbackName(candidate)))
      ?? ''
  }
  if (!name) return null
  return { kind: 'dshow', device: name, volume }
}

function stopPump(): void {
  pump?.stop()
  pump = null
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
    if (wantSystem || wantMic) state.warning = '没有可用的音频设备，本次只录制画面'
    return { type: 'none' }
  }
  if ((wantSystem && !system) || (wantMic && !mic)) state.warning = '有一路音频不可用，已录制能打开的那一路'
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
  if (process.platform === 'win32') return { type: 'dshow', device: id, shape, position, sizePx, marginPx }
  if (id.startsWith('/dev/video')) return { type: 'v4l2', device: id, shape, position, sizePx, marginPx }
  return null
}

function stamp(date = new Date()): { id: string; filename: string } {
  const p = (value: number) => String(value).padStart(2, '0')
  const day = `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`
  const hm = `${p(date.getHours())}-${p(date.getMinutes())}`
  return { id: `${day}_${hm}-${p(date.getSeconds())}`, filename: `${day}_${hm}.mp4` }
}

function mediaUrl(file: string): string {
  const normalized = file.replace(/\\/g, '/')
  const prefixed = normalized.startsWith('/') ? normalized : `/${normalized}`
  return `media://local${encodeURI(prefixed)}`
}

async function startSegment(): Promise<void> {
  const geo = geometry()
  if (!geo && !(state.draft.mode === 'window' && state.draft.windowTitle)) throw new Error('找不到可录制的屏幕区域')
  const audio = await prepareAudio()
  const width = geo?.width ?? 0
  const height = geo?.height ?? 0
  const cameraOnly = state.draft.cameraOnly
  if (cameraOnly && !state.settings.cameraDeviceId) throw new Error('没有可用的摄像头')
  const output = path.join(session!.dir, `seg-${String(session!.segments.length).padStart(3, '0')}.mp4`)
  const input: AttemptInput = {
    platform: process.platform,
    mode: cameraOnly ? 'camera' : state.draft.mode,
    fps: state.draft.fps,
    absoluteX: geo?.absoluteX ?? 0,
    absoluteY: geo?.absoluteY ?? 0,
    relativeX: geo?.relativeX ?? 0,
    relativeY: geo?.relativeY ?? 0,
    width,
    height,
    outputIndex: geo?.outputIndex ?? 0,
    windowTitle: state.draft.windowTitle ?? '',
    display: process.env.DISPLAY || ':0',
    drawMouse: true,
    pip: cameraOnly
      ? {
          type: process.platform === 'win32' ? 'dshow' : 'v4l2',
          device: state.settings.cameraDeviceId,
          shape: state.draft.pipShape,
          position: state.draft.pipPosition,
          sizePx: 320,
          marginPx: 24,
        }
      : (state.recording.cameraEnabled ? pipFor(width, height) : null),
    audio,
    output,
    caps,
  }
  const attempts = buildAttempts(input)
  if (!attempts.length) throw new Error('当前环境没有可用的屏幕采集后端')
  let lastError: Error | null = null
  for (const attempt of attempts) {
    const live = new LiveEncode()
    try {
      await live.start(ffmpegBin, attempt.request, pump, log)
      encode = live
      session!.segments.push(output)
      state.recording.backend = backendLabel(attempt.backend)
      if (process.platform === 'win32' && attempt.backend.startsWith('gdigrab')) {
        state.warning = '正在使用 GDI 采集。录制条可能被拍进画面；ddagrab（Desktop Duplication）才会排除已设置内容保护的窗口。'
      }
      segmentStartedAt = Date.now()
      sessionLocked = true
      return
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
      log(lastError.message)
      await live.stop()
    }
  }
  stopPump()
  throw lastError ?? new Error('录制启动失败')
}

function currentElapsed(): number {
  if (state.recording.status === 'recording' && segmentStartedAt) return elapsedBase + (Date.now() - segmentStartedAt)
  return elapsedBase
}

function startTicks(): void {
  stopTicks()
  tickTimer = setInterval(() => {
    const elapsed = currentElapsed()
    state.recording.elapsedMs = elapsed
    if (barWindow && !barWindow.isDestroyed()) {
      barWindow.webContents.send('rec:tick', elapsed)
      try {
        barWindow.webContents.invalidate()
      } catch {
        /* transparent windows on some Linux setups ignore this */
      }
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
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 980,
    minHeight: 680,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    autoHideMenuBar: true,
    title: 'LightRec',
    icon: path.join(app.getAppPath(), 'build', 'icon.png'),
    webPreferences: prefs(),
  })
  protect(mainWindow)
  load(mainWindow, 'main')
  mainWindow.once('ready-to-show', () => mainWindow?.show())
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
  const bounds = virtualBounds()
  regionWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    hasShadow: false,
    title: 'LightRec-region',
    webPreferences: prefs(),
  })
  protect(regionWindow)
  regionWindow.setAlwaysOnTop(true, 'screen-saver')
  regionWindow.once('ready-to-show', () => regionWindow?.setBounds(bounds))
  load(regionWindow, 'region')
  mainWindow?.minimize()
  regionWindow.on('closed', () => {
    regionWindow = null
    if (!regionConfirmed) pendingStart = false
  })
}

function closeRegion(): void {
  if (regionWindow && !regionWindow.isDestroyed()) regionWindow.close()
  regionWindow = null
}

function showCountdown(): void {
  const bounds = activeDisplay()?.bounds ?? virtualBounds()
  countdownWindow = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    hasShadow: false,
    focusable: true,
    title: 'LightRec-countdown',
    webPreferences: prefs(),
  })
  protect(countdownWindow)
  countdownWindow.setAlwaysOnTop(true, 'screen-saver')
  load(countdownWindow, 'countdown')
  countdownWindow.once('ready-to-show', () => countdownWindow?.focus())
}

function closeCountdown(): void {
  if (countdownWindow && !countdownWindow.isDestroyed()) countdownWindow.close()
  countdownWindow = null
}

function showBar(): void {
  const bounds = activeDisplay()?.bounds ?? virtualBounds()
  const width = 520
  const height = 96
  barWindow = new BrowserWindow({
    width,
    height,
    x: Math.round(bounds.x + (bounds.width - width) / 2),
    y: Math.round(bounds.y + bounds.height - height - 72),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    title: 'LightRec-bar',
    webPreferences: prefs(),
  })
  protect(barWindow)
  barWindow.setAlwaysOnTop(true, 'screen-saver')
  barWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  load(barWindow, 'bar')
}

function closeBar(): void {
  if (barWindow && !barWindow.isDestroyed()) barWindow.close()
  barWindow = null
}

function showCursor(): void {
  if (!state.draft.cursorEffects) return
  const bounds = activeDisplay()?.bounds ?? virtualBounds()
  cursorWindow = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    resizable: false,
    movable: false,
    hasShadow: false,
    title: 'LightRec-cursor',
    webPreferences: prefs(),
  })
  cursorWindow.setIgnoreMouseEvents(true, { forward: true })
  cursorWindow.setAlwaysOnTop(true, 'screen-saver')
  load(cursorWindow, 'cursor')
  cursorCtl = startCursorTracker({
    platform: process.platform,
    helperPath,
    emit: (event) => {
      if (cursorWindow && !cursorWindow.isDestroyed()) cursorWindow.webContents.send('cursor', event)
    },
    toDip: (x, y) => (typeof screen.screenToDipPoint === 'function' ? screen.screenToDipPoint({ x, y }) : { x, y }),
  })
}

function closeCursor(): void {
  cursorCtl?.stop()
  cursorCtl = null
  if (cursorWindow && !cursorWindow.isDestroyed()) cursorWindow.close()
  cursorWindow = null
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
  if (state.recording.status !== 'idle') return
  state.error = null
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
  if (state.draft.cameraEnabled && !state.draft.cameraOnly && !state.settings.cameraDeviceId) {
    state.warning = '未检测到摄像头，将只录制屏幕'
  }
  state.recording = {
    status: 'countdown',
    elapsedMs: 0,
    backend: null,
    micEnabled: state.draft.micEnabled,
    cameraEnabled: state.draft.cameraEnabled && !state.draft.cameraOnly && Boolean(state.settings.cameraDeviceId),
    paused: false,
  }
  if (state.draft.cameraOnly) state.recording.cameraEnabled = true
  broadcast()
  mainWindow?.minimize()
  showCountdown()
}

async function finishCountdown(): Promise<void> {
  if (state.recording.status !== 'countdown') return
  closeCountdown()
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
    dir: ensureDir(path.join(saveDir, '.qinglu', 'sessions', named.id)),
    id: named.id,
    filename: named.filename,
    segments: [],
    hasSystem: state.draft.systemAudioEnabled,
    hasMic: state.draft.micEnabled,
    micVolume: state.draft.micVolume,
  }
  sessionLocked = false
  elapsedBase = 0
  try {
    state.recording.status = 'recording'
    await startSegment()
    showBar()
    showCursor()
    // Keep the floating bar above the cursor overlay.
    if (barWindow && !barWindow.isDestroyed()) barWindow.moveTop()
    startTicks()
    broadcast()
  } catch (error) {
    log(error instanceof Error ? error.message : String(error))
    stopPump()
    closeBar()
    closeCursor()
    session = null
    sessionLocked = false
    state.recording.status = 'idle'
    state.error = error instanceof Error ? compactError(error.message) : '录制失败'
    mainWindow?.restore()
    mainWindow?.show()
    broadcast()
  }
}

async function cancelCountdown(): Promise<void> {
  if (state.recording.status !== 'countdown') return
  closeCountdown()
  state.recording.status = 'idle'
  mainWindow?.restore()
  mainWindow?.show()
  broadcast()
}

async function pauseRecording(): Promise<void> {
  if (state.recording.status !== 'recording') return
  elapsedBase = currentElapsed()
  segmentStartedAt = 0
  stopTicks()
  await encode?.stop()
  encode = null
  stopPump()
  state.recording.status = 'paused'
  state.recording.paused = true
  state.recording.elapsedMs = elapsedBase
  broadcast()
}

async function resumeRecording(): Promise<void> {
  if (state.recording.status !== 'paused' || !session) return
  try {
    state.recording.status = 'recording'
    state.recording.paused = false
    await startSegment()
    startTicks()
    broadcast()
  } catch (error) {
    state.recording.status = 'paused'
    state.recording.paused = true
    state.error = error instanceof Error ? compactError(error.message) : '继续录制失败'
    broadcast()
  }
}

async function rotateSegment(): Promise<void> {
  if (state.recording.status !== 'recording') return
  const elapsed = currentElapsed()
  elapsedBase = elapsed
  segmentStartedAt = 0
  await encode?.stop()
  encode = null
  stopPump()
  await startSegment()
}

async function stopRecording(): Promise<void> {
  if (state.recording.status !== 'recording' && state.recording.status !== 'paused') return
  if (state.recording.status === 'recording') elapsedBase = currentElapsed()
  state.recording.status = 'finalizing'
  state.recording.elapsedMs = elapsedBase
  broadcast()
  stopTicks()
  await encode?.stop()
  encode = null
  stopPump()
  closeCursor()
  closeBar()
  const current = session
  session = null
  sessionLocked = false
  segmentStartedAt = 0
  elapsedBase = 0
  try {
    if (!current || !current.segments.length) throw new Error('没有写到磁盘的片段')
    const previewPath = path.join(current.dir, 'preview.mp4')
    await remuxPreview(ffmpegBin, current.segments, previewPath)
    const info = await probeMedia(ffprobeBin, previewPath)
    const result: RecordingResult = {
      id: current.id,
      filename: current.filename,
      previewPath,
      previewUrl: mediaUrl(previewPath),
      directory: state.settings.saveDir,
      width: info.width,
      height: info.height,
      fps: info.fps || state.draft.fps,
      durationSec: info.durationSec,
      sizeBytes: info.sizeBytes,
      hasSystemAudio: current.hasSystem && info.audioStreams > 0,
      hasMicAudio: current.hasMic && info.audioStreams > (current.hasSystem ? 1 : 0),
      createdAt: new Date().toISOString(),
    }
    state.result = result
    state.view = 'export'
    state.exportJob = { status: 'idle', progress: 0, preset: null, outputPath: null, error: null }
    state.error = null
  } catch (error) {
    state.error = error instanceof Error ? compactError(error.message) : '封装录像失败'
    state.view = 'setup'
  }
  state.recording = {
    status: 'idle', elapsedMs: 0, backend: state.recording.backend, micEnabled: state.draft.micEnabled, cameraEnabled: state.draft.cameraEnabled, paused: false,
  }
  mainWindow?.restore()
  mainWindow?.show()
  mainWindow?.focus()
  broadcast()
}

function allowedMedia(file: string): boolean {
  const resolved = path.resolve(file)
  const roots = [state.settings.saveDir, app.getPath('temp'), app.getPath('videos'), app.getPath('home')]
  return roots.some((root) => {
    const base = path.resolve(root)
    return resolved === base || resolved.startsWith(base + path.sep)
  })
}

function registerProtocol(): void {
  protocol.handle('media', async (request) => {
    try {
      const url = new URL(request.url)
      let filePath = decodeURIComponent(url.pathname)
      if (process.platform === 'win32' && /^\/[A-Za-z]:\//.test(filePath)) filePath = filePath.slice(1)
      if (!allowedMedia(filePath) || !fs.existsSync(filePath)) return new Response('forbidden', { status: 403 })
      const stat = fs.statSync(filePath)
      const range = request.headers.get('range')
      const contentType = 'video/mp4'
      if (range) {
        const match = /bytes=(\d+)-(\d*)/.exec(range)
        if (!match) return new Response('bad range', { status: 416 })
        const start = Number(match[1])
        const end = match[2] ? Number(match[2]) : stat.size - 1
        if (start > end || start >= stat.size) return new Response('bad range', { status: 416 })
        const stream = fs.createReadStream(filePath, { start, end })
        return new Response(Readable.toWeb(stream) as ReadableStream, {
          status: 206,
          headers: {
            'Content-Type': contentType,
            'Content-Length': String(end - start + 1),
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
          },
        })
      }
      const stream = fs.createReadStream(filePath)
      return new Response(Readable.toWeb(stream) as ReadableStream, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(stat.size),
          'Accept-Ranges': 'bytes',
        },
      })
    } catch (error) {
      log(`media protocol ${error instanceof Error ? error.message : String(error)}`)
      return new Response('error', { status: 500 })
    }
  })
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
    const hidden = new Set(['LightRec', 'LightRec-region', 'LightRec-bar', 'LightRec-countdown', 'LightRec-cursor', '轻录', '轻录-region', '轻录-bar', '轻录-countdown', '轻录-cursor'])
    return sources
      .filter((source) => source.name && !hidden.has(source.name) && !source.name.startsWith('LightRec') && !source.name.startsWith('轻录'))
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
  ipcMain.handle('countdown:done', () => finishCountdown())
  ipcMain.handle('countdown:cancel', () => cancelCountdown())
  ipcMain.handle('export:start', async (_event, preset: ExportPreset) => {
    if (!state.result || state.exportJob.status === 'running') return
    const base = state.result.filename.replace(/\.mp4$/i, '')
    const suffix = preset === 'source' ? '-原画质' : ''
    let output = path.join(state.settings.saveDir, `${base}${suffix}.mp4`)
    let n = 2
    while (fs.existsSync(output)) {
      output = path.join(state.settings.saveDir, `${base}${suffix}-${n}.mp4`)
      n += 1
    }
    ensureDir(state.settings.saveDir)
    state.exportJob = { status: 'running', progress: 0, preset, outputPath: output, error: null }
    broadcast()
    const hasAudio = state.result.hasSystemAudio || state.result.hasMicAudio
    const args = buildExportArgs({ input: state.result.previewPath, output, preset, hasAudio })
    log(`export ${args.join(' ')}`)
    const proc = spawn(ffmpegBin, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    exportProc = proc
    let stderr = ''
    proc.stderr.on('data', (buf: Buffer) => {
      stderr = (stderr + buf.toString()).slice(-4000)
    })
    proc.stdout.on('data', (buf: Buffer) => {
      const duration = state.result?.durationSec ?? 0
      for (const line of buf.toString().split(/\r?\n/)) {
        const match = line.match(/^out_time=(\d+):(\d+):(\d+(?:\.\d+)?)/)
        if (match && duration > 0) {
          const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
          state.exportJob.progress = Math.max(0, Math.min(0.99, seconds / duration))
          mainWindow?.webContents.send('export:progress', state.exportJob.progress)
        }
        if (line.startsWith('progress=end')) {
          state.exportJob.progress = 1
          mainWindow?.webContents.send('export:progress', 1)
        }
      }
    })
    proc.once('exit', (code) => {
      exportProc = null
      if (code === 0) {
        state.exportJob.status = 'done'
        state.exportJob.progress = 1
        state.exportJob.error = null
      } else if (state.exportJob.status === 'running') {
        state.exportJob.status = 'error'
        state.exportJob.error = compactError(stderr) || `导出失败 (${code ?? 'null'})`
      }
      broadcast()
    })
  })
  ipcMain.handle('export:cancel', async () => {
    if (exportProc) {
      await new Promise<void>((resolve) => {
        exportProc?.once('exit', () => resolve())
        try {
          exportProc?.kill('SIGKILL')
        } catch {
          resolve()
        }
      })
    }
    if (state.exportJob.status === 'running') state.exportJob = { ...state.exportJob, status: 'idle', error: '已取消导出' }
    broadcast()
  })
  ipcMain.handle('shell:reveal', (_event, target: string) => {
    if (target && fs.existsSync(target)) shell.showItemInFolder(target)
    else shell.openPath(state.settings.saveDir)
  })
  ipcMain.handle('nav:setup', () => {
    state.view = 'setup'
    state.error = null
    broadcast()
  })
  ipcMain.handle('nav:settings', async () => {
    state.view = 'settings'
    state.error = null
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

async function boot(): Promise<void> {
  ffmpegBin = resolveFfmpeg()
  ffprobeBin = resolveFfprobe()
  helperPath = resolveAudioHelper(process.resourcesPath, app.getAppPath())
  storeFile = path.join(app.getPath('userData'), 'settings.json')
  logFile = path.join(app.getPath('userData'), 'qinglu.log')
  const persisted = loadPersisted(storeFile, process.platform, app.getPath('videos'))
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
  }
  try {
    ensureDir(state.settings.saveDir)
  } catch {
    state.settings.saveDir = ensureDir(path.join(app.getPath('videos'), 'LightRec'))
    state.warning = '默认的 D:\\Videos\\LightRec 不可用，已改用视频文件夹'
  }
  ensureRegion()
  caps = await probeCaps(ffmpegBin)
  log(`ffmpeg=${ffmpegBin} caps=${JSON.stringify(caps)} helper=${helperPath ?? 'none'}`)
  await refreshDevices()
  const { session: electronSession } = await import('electron')
  const ses = electronSession.defaultSession
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'media' || permission === 'display-capture')
  })
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'media' || permission === 'display-capture')
  registerProtocol()
  registerIpc()
  createMainWindow()
  registerHotkeys()
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })
  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
    cursorCtl?.stop()
  })
  app.on('before-quit', () => {
    quitting = true
    stopPump()
    exportProc?.kill('SIGKILL')
  })
}

app.whenReady().then(() => {
  if (!gotLock) return
  boot().catch((error) => {
    log(error instanceof Error ? error.stack ?? error.message : String(error))
    dialog.showErrorBox('LightRec 无法启动', error instanceof Error ? error.message : String(error))
    app.quit()
  })
})

app.on('window-all-closed', () => {
  app.quit()
})
