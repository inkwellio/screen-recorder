import fs from 'fs'
import path from 'path'
import type { MachineProfile } from '../shared/quality'
import { DEFAULT_DEVICE_ID, DEFAULT_HOTKEYS, defaultDraft, defaultPrompter, LEGACY_PROMPTER_FONT, PROMPTER_FONT, type DraftConfig, type Settings } from '../shared/types'

/**
 * Bumped when stored values need a one-time migration.
 * 2: prompter default font went from 34px to 26px.
 * 3: reset auto-picked audio device IDs saved before default-endpoint sorting; add mixAudio.
 * 4: clear cached gdigrab lastBackend saved when ddagrab filter syntax was broken.
 * 5: default Windows audio devices to 'default' (follow OS default endpoint).
 */
export const SETTINGS_VERSION = 5

export interface Persisted {
  version?: number
  settings: Settings
  draft: DraftConfig
  /** Capture backend + encoder that last started successfully, tried first next time. */
  lastBackend?: string | null
  /** Cached hardware detection; redone when its fingerprint no longer matches. */
  machine?: MachineProfile | null
}

export function defaultSaveDir(platform: string, videosDir: string): string {
  if (platform === 'win32') return 'D:\\Videos\\LightRec'
  return path.join(videosDir, 'LightRec')
}

/**
 * Earlier builds wrote the default as 'D:\Videos\LightRec' in source, which JavaScript reads
 * as 'D:VideosLightRec' (a drive-relative path, i.e. D:\VideosLightRec). Restore the intended folder.
 */
export function repairSaveDir(saveDir: string, platform: string, videosDir: string): string {
  if (platform === 'win32' && saveDir === 'D:VideosLightRec') return defaultSaveDir(platform, videosDir)
  return saveDir
}

export function loadPersisted(file: string, platform: string, videosDir: string): Persisted {
  const defaultAudioId = platform === 'win32' ? DEFAULT_DEVICE_ID : ''
  const base: Persisted = {
    version: SETTINGS_VERSION,
    settings: {
      hotkeys: { ...DEFAULT_HOTKEYS },
      saveDir: defaultSaveDir(platform, videosDir),
      systemDeviceId: defaultAudioId,
      micDeviceId: defaultAudioId,
      cameraDeviceId: '',
      prompter: defaultPrompter(),
      micDenoise: 'off',
      mixAudio: true,
      autoZoom: false,
    },
    draft: defaultDraft(),
    lastBackend: null,
    machine: null,
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Persisted>
    const settings = {
      ...base.settings,
      ...raw.settings,
      hotkeys: { ...base.settings.hotkeys, ...raw.settings?.hotkeys },
      prompter: { ...base.settings.prompter, ...raw.settings?.prompter },
    }
    settings.saveDir = repairSaveDir(settings.saveDir, platform, videosDir)
    // Once only: the old 34px default proved too large, so settings saved before v2 that still use it move to the new default.
    // Later saves carry the version, so a size the user picks afterwards (even 34) is kept.
    if ((raw.version ?? 1) < 2 && settings.prompter.fontSize === LEGACY_PROMPTER_FONT) {
      settings.prompter = { ...settings.prompter, fontSize: PROMPTER_FONT.default }
    }
    if (platform === 'win32' && (raw.version ?? 1) < 5) {
      settings.systemDeviceId = DEFAULT_DEVICE_ID
      settings.micDeviceId = DEFAULT_DEVICE_ID
    } else if ((raw.version ?? 1) < 3) {
      settings.systemDeviceId = ''
      settings.micDeviceId = ''
    }
    let lastBackend = typeof raw.lastBackend === 'string' ? raw.lastBackend : null
    if ((raw.version ?? 1) < 4 && lastBackend?.startsWith('gdigrab+')) {
      lastBackend = null
    }
    return {
      version: SETTINGS_VERSION,
      settings,
      draft: { ...base.draft, ...raw.draft },
      lastBackend,
      machine: raw.machine && typeof raw.machine === 'object' && typeof raw.machine.fingerprint === 'string' ? raw.machine : null,
    }
  } catch {
    return base
  }
}

/** Writes through a temp file so a crash mid-write never leaves a truncated settings.json. */
export function savePersisted(file: string, data: Persisted): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2))
  fs.renameSync(tmp, file)
}

/** Coalesces bursts of saves (e.g. dragging a slider) into one write after `delayMs`. */
export function debouncedSaver(write: () => void, delayMs = 300): { schedule: () => void; flush: () => void } {
  let timer: NodeJS.Timeout | null = null
  const flush = () => {
    if (!timer) return
    clearTimeout(timer)
    timer = null
    write()
  }
  return {
    schedule() {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        write()
      }, delayMs)
    },
    flush,
  }
}

export function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
