import fs from 'fs'
import path from 'path'
import { DEFAULT_HOTKEYS, defaultDraft, type DraftConfig, type Settings } from '../shared/types'

export interface Persisted {
  settings: Settings
  draft: DraftConfig
}

export function defaultSaveDir(platform: string, videosDir: string): string {
  if (platform === 'win32') return 'D:\\Videos\\LightRec'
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
    },
    draft: defaultDraft(),
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Persisted>
    return {
      settings: {
        ...base.settings,
        ...raw.settings,
        hotkeys: { ...base.settings.hotkeys, ...raw.settings?.hotkeys },
      },
      draft: { ...base.draft, ...raw.draft },
    }
  } catch {
    return base
  }
}

export function savePersisted(file: string, data: Persisted): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(data, null, 2))
}

export function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
