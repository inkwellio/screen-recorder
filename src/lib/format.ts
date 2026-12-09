import type { DisplayInfo, DraftConfig } from '../../shared/types'

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const part = (value: number) => String(value).padStart(2, '0')
  return `${part(hours)}:${part(minutes)}:${part(seconds)}`
}

export function formatPlayer(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds || 0))
  const minutes = Math.floor(total / 60)
  const remain = total % 60
  const part = (value: number) => String(value).padStart(2, '0')
  if (minutes >= 60) return formatClock(total * 1000)
  return `${part(minutes)}:${part(remain)}`
}

export function formatBytes(bytes: number): string {
  if (!bytes) return '0 MB'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  if (bytes < 1024 * 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function evenDim(value: number): number {
  const rounded = Math.max(0, Math.round(value))
  return rounded - (rounded % 2)
}

export function captureLabel(draft: DraftConfig, displays: DisplayInfo[]): { width: number; height: number; text: string } {
  if (draft.cameraOnly) return { width: 0, height: 0, text: '摄像头原始' }
  if (draft.mode === 'window') return { width: 0, height: 0, text: '随窗口' }
  const display = displays.find((item) => item.id === (draft.mode === 'region' ? draft.region?.displayId : draft.displayId))
    ?? displays.find((item) => item.primary)
    ?? displays[0]
  if (!display) return { width: 0, height: 0, text: '原生' }
  const dip = draft.mode === 'region' && draft.region ? draft.region : display.bounds
  const width = evenDim(dip.width * display.scaleFactor)
  const height = evenDim(dip.height * display.scaleFactor)
  return { width, height, text: resolutionName(width, height) }
}

export function resolutionName(width: number, height: number): string {
  if (width >= 3800 && height >= 2100) return '原生 4K'
  if (width >= 2500 && height >= 1400) return '原生 2K'
  if (width >= 1900 && height >= 1000) return '原生 1080p'
  if (width <= 0 || height <= 0) return '原生'
  return `原生 ${width}×${height}`
}

export function resolutionDetail(width: number, height: number): string {
  if (!width || !height) return '—'
  let tag = ''
  if (width >= 3800 && height >= 2100) tag = ' (4K)'
  else if (width >= 2500 && height >= 1400) tag = ' (2K)'
  else if (width >= 1900 && height >= 1000) tag = ' (1080p)'
  return `${width} × ${height}${tag}`
}

export function acceleratorFromEvent(event: KeyboardEvent): string | null {
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return null
  const mods: string[] = []
  if (event.ctrlKey || event.metaKey) mods.push('Ctrl')
  if (event.altKey) mods.push('Alt')
  if (event.shiftKey) mods.push('Shift')
  if (!mods.length) return null
  let key = event.key
  if (key === ' ') key = 'Space'
  else if (key.length === 1) key = key.toUpperCase()
  else if (key === 'ArrowUp') key = 'Up'
  else if (key === 'ArrowDown') key = 'Down'
  else if (key === 'ArrowLeft') key = 'Left'
  else if (key === 'ArrowRight') key = 'Right'
  else if (key === 'Escape') key = 'Esc'
  return [...mods, key].join('+')
}
