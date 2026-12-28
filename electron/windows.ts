import { app, BrowserWindow, type BrowserWindowConstructorOptions } from 'electron'
import fs from 'fs'
import path from 'path'

export type Bounds = { x: number; y: number; width: number; height: number }

function prefs(): BrowserWindowConstructorOptions['webPreferences'] {
  return {
    preload: path.join(__dirname, 'preload.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    backgroundThrottling: false,
  }
}

/**
 * Hides the window from screen capture (WDA_EXCLUDEFROMCAPTURE, Windows 10 2004+). That hides it
 * from every capture, screenshots and screen sharing included, not only from our own recording, so
 * windows that are on screen outside a recording must not keep it on.
 */
export function setCaptureExcluded(win: BrowserWindow, excluded: boolean): void {
  try {
    win.setContentProtection(excluded)
  } catch {
    /* Windows 10 2004+ only; Linux x11grab and macOS avfoundation cannot exclude windows. */
  }
}

function protect(win: BrowserWindow): void {
  setCaptureExcluded(win, true)
}

function load(win: BrowserWindow, view: string, params: Record<string, string> = {}): void {
  const dev = process.env.LIGHTREC_DEV_SERVER
  if (dev) void win.loadURL(`${dev}?${new URLSearchParams({ view, ...params })}`)
  else void win.loadFile(path.join(__dirname, '../../dist/index.html'), { query: { view, ...params } })
}

/** Frameless, transparent, always-on-top window shared by every overlay. */
function overlay(view: string, title: string, options: BrowserWindowConstructorOptions, contentProtected = true): BrowserWindow {
  const win = new BrowserWindow({
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    hasShadow: false,
    title,
    webPreferences: prefs(),
    ...options,
  })
  if (contentProtected) protect(win)
  win.setAlwaysOnTop(true, 'screen-saver')
  load(win, view)
  return win
}

function appIconPath(): string {
  const dev = path.join(app.getAppPath(), 'build', 'icon.png')
  if (fs.existsSync(dev)) return dev
  return path.join(__dirname, '../../dist/icon.png')
}

export function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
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
    icon: appIconPath(),
    webPreferences: prefs(),
  })
  // Not excluded from capture here: outside a recording the main window must show up in
  // screenshots and screen sharing. main.ts excludes it only while a recording runs.
  load(win, 'main')
  win.once('ready-to-show', () => win.show())
  return win
}

/** Never shown: segments the camera picture and sends the person's frames to the main process. */
export function createCutoutWindow(device: string, size: number): BrowserWindow {
  const win = new BrowserWindow({ show: false, width: 320, height: 240, skipTaskbar: true, title: 'LightRec-cutout', webPreferences: prefs() })
  load(win, 'cutout', { device, size: String(size) })
  return win
}

/** Only open while idle (it closes before recording starts), so it stays visible to screenshots. */
export function createRegionWindow(bounds: Bounds): BrowserWindow {
  const win = overlay('region', 'LightRec-region', { ...bounds }, false)
  win.once('ready-to-show', () => win.setBounds(bounds))
  return win
}

export function createCountdownWindow(bounds: Bounds): BrowserWindow {
  const win = overlay('countdown', 'LightRec-countdown', { ...bounds, focusable: true })
  win.once('ready-to-show', () => win.focus())
  return win
}

export function createBarWindow(display: Bounds): BrowserWindow {
  const width = 560
  const height = 96
  const win = overlay('bar', 'LightRec-bar', {
    width,
    height,
    x: Math.round(display.x + (display.width - width) / 2),
    y: Math.round(display.y + display.height - height - 72),
    movable: true,
  })
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  return win
}

/** The click-ripple overlay must stay visible in the recording, so it is not content-protected. */
export function createCursorWindow(bounds: Bounds): BrowserWindow {
  const win = overlay('cursor', 'LightRec-cursor', { ...bounds, focusable: false }, false)
  win.setIgnoreMouseEvents(true, { forward: true })
  return win
}

/**
 * Teleprompter: a transparent window whose panel opacity the user picks, content-protected
 * so it never shows up in the recording (verified for transparent windows with both ddagrab
 * and gdigrab), and non-focusable so clicking it leaves focus with the app being recorded.
 * Windows cannot resize transparent windows natively, so the page resizes it through IPC.
 */
export function createPrompterWindow(bounds: Bounds): BrowserWindow {
  const win = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: true,
    focusable: false,
    hasShadow: false,
    show: false,
    title: 'LightRec-prompter',
    webPreferences: prefs(),
  })
  protect(win)
  win.setAlwaysOnTop(true, 'screen-saver')
  load(win, 'prompter')
  win.once('ready-to-show', () => win.showInactive())
  return win
}

/**
 * Shows or hides the prompter without hide()/show(). On Windows this transparent, non-activating
 * window stops receiving any mouse input after hide() + showInactive() (reproduced with real OS
 * clicks: the OS still targets the window, but the page never gets the events). Fading it out and
 * making it click-through keeps input working, and it is raised again when shown.
 */
export function setPrompterVisible(win: BrowserWindow, visible: boolean): void {
  win.setIgnoreMouseEvents(!visible)
  win.setOpacity(visible ? 1 : 0)
  if (visible) {
    win.setAlwaysOnTop(true, 'screen-saver')
    win.moveTop()
  }
}

export function closeWindow(win: BrowserWindow | null): null {
  if (win && !win.isDestroyed()) win.close()
  return null
}

/**
 * Closes the window and resolves once it is gone and the compositor has had `settleMs` to
 * repaint, so a capture started afterwards does not pick up its last frame.
 */
export async function closeWindowAndWait(win: BrowserWindow | null, settleMs: number): Promise<null> {
  if (!win || win.isDestroyed()) return null
  const closed = new Promise<void>((resolve) => {
    win.once('closed', () => resolve())
    setTimeout(resolve, 1000)
  })
  win.hide()
  win.close()
  await closed
  if (settleMs > 0) await new Promise((resolve) => setTimeout(resolve, settleMs))
  return null
}
