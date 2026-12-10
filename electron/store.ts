import fs from 'fs'
import path from 'path'
import type { MachineProfile } from '../shared/quality'
import { DEFAULT_HOTKEYS, defaultDraft, defaultPrompter, type DraftConfig, type Settings } from '../shared/types'

export interface Persisted {
  settings: Settings
  draft: DraftConfig
  /** Capture backend + encoder that last started successfully, tried first next time. */
  lastBackend?: string | null
  /** Cached hardware detection; redone when its fingerprint no longer matches. */
  machine?: MachineProfile | null
}

export function defaultSaveDir(platform: string, videosDir: string): string {
  if (platform === 'win32') return 'D:\Videos\LightRec'
  return path.join(videosDir, 'LightRec')
}

export function loadPersisted(file: string, platform: string, videosDir: string): Persisted {
  const base: Persisted = {
    settings: {
      hotkeys: { ...DEFAULT_HOTKEYS },
      saveDir: defaultSaveDir(platform, videosDir),
      systemDeviceId: '',
      micDeviceId: '',
      cameraDeviceId: '',
      prompter: defaultPrompter(),
    },
    draft: defaultDraft(),
    lastBackend: null,
    machine: null,
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Persisted>
    return {
      settings: {
        ...base.settings,
        ...raw.settings,
        hotkeys: { ...base.settings.hotkeys, ...raw.settings?.hotkeys },
        prompter: { ...base.settings.prompter, ...raw.settings?.prompter },
      },
      draft: { ...base.draft, ...raw.draft },
      lastBackend: typeof raw.lastBackend === 'string' ? raw.lastBackend : null,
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
