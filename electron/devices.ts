import fs from 'fs'
import type { DeviceInfo } from '../shared/types'
import type { CameraMode } from './plan'
import { runCommand } from './proc'

export interface DeviceCatalog {
  system: DeviceInfo[]
  mic: DeviceInfo[]
  camera: DeviceInfo[]
  dshowAudio: string[]
}

export function parseDshowList(text: string): { video: string[]; audio: string[] } {
  const video: string[] = []
  const audio: string[] = []
  let section: 'video' | 'audio' | null = null
  for (const line of text.split(/\r?\n/)) {
    if (/DirectShow video devices/i.test(line)) {
      section = 'video'
      continue
    }
    if (/DirectShow audio devices/i.test(line)) {
      section = 'audio'
      continue
    }
    if (/Could not enumerate/i.test(line)) {
      section = null
      continue
    }
    if (/alternative name/i.test(line)) continue
    const match = line.match(/"([^"]+)"(?:\s+\(([^)]+)\))?\s*$/)
    if (!match) continue
    const name = match[1]
    const tag = match[2]
    if (tag) {
      if (/\bvideo\b/i.test(tag)) video.push(name)
      if (/\baudio\b/i.test(tag)) audio.push(name)
    } else if (section === 'video') {
      video.push(name)
    } else if (section === 'audio') {
      audio.push(name)
    }
  }
  return { video, audio }
}

export function parseWasapiList(text: string): { system: DeviceInfo[]; mic: DeviceInfo[] } {
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start < 0 || end < start) return { system: [], mic: [] }
  let parsed: Array<{ id?: string; name?: string; flow?: string; default?: boolean }> = []
  try {
    parsed = JSON.parse(text.slice(start, end + 1)) as Array<{ id?: string; name?: string; flow?: string; default?: boolean }>
  } catch {
    return { system: [], mic: [] }
  }
  const system: Array<DeviceInfo & { isDefault: boolean }> = []
  const mic: Array<DeviceInfo & { isDefault: boolean }> = []
  for (const item of parsed) {
    if (!item.id || !item.name) continue
    const info: DeviceInfo & { isDefault: boolean } = {
      id: item.id,
      name: item.name,
      kind: item.flow === 'render' ? 'system' : 'mic',
      isDefault: Boolean(item.default),
    }
    if (item.flow === 'render') system.push(info)
    else if (item.flow === 'capture') mic.push(info)
  }
  const byDefault = (list: Array<DeviceInfo & { isDefault: boolean }>): DeviceInfo[] => [
    ...list.filter((item) => item.isDefault).map(({ isDefault: _, ...info }) => info),
    ...list.filter((item) => !item.isDefault).map(({ isDefault: _, ...info }) => info),
  ]
  return { system: byDefault(system), mic: byDefault(mic) }
}

export function isLoopbackName(name: string): boolean {
  return /stereo mix|loopback|what u hear|wave out|virtual-audio-capturer|混音|立体声混音/i.test(name)
}

async function listDshow(ffmpeg: string): Promise<{ video: string[]; audio: string[] }> {
  const result = await runCommand(ffmpeg, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], 15000)
  return parseDshowList(`${result.stdout}\n${result.stderr}`)
}

async function listWasapi(helper: string): Promise<{ system: DeviceInfo[]; mic: DeviceInfo[] }> {
  const result = await runCommand(helper, ['list'], 15000)
  return parseWasapiList(`${result.stdout}\n${result.stderr}`)
}

function listV4l2(): DeviceInfo[] {
  const found: DeviceInfo[] = []
  for (let i = 0; i < 8; i += 1) {
    const device = `/dev/video${i}`
    if (fs.existsSync(device)) found.push({ id: device, name: device, kind: 'camera' })
  }
  return found
}

export async function listDevices(options: {
  platform: NodeJS.Platform
  ffmpeg: string
  helperPath: string | null
}): Promise<DeviceCatalog> {
  const catalog: DeviceCatalog = { system: [], mic: [], camera: [], dshowAudio: [] }
  if (options.platform === 'win32') {
    if (options.helperPath) {
      try {
        const wasapi = await listWasapi(options.helperPath)
        catalog.system = wasapi.system
        catalog.mic = wasapi.mic
      } catch {
        /* helper optional at listing time */
      }
    }
    try {
      const dshow = await listDshow(options.ffmpeg)
      catalog.camera = dshow.video.map((name) => ({ id: name, name, kind: 'camera' as const }))
      catalog.dshowAudio = dshow.audio
      if (!catalog.mic.length) {
        catalog.mic = dshow.audio.filter((name) => !isLoopbackName(name)).map((name) => ({ id: `dshow:${name}`, name, kind: 'mic' as const }))
      }
      if (!catalog.system.length) {
        catalog.system = dshow.audio.filter(isLoopbackName).map((name) => ({ id: `dshow:${name}`, name, kind: 'system' as const }))
      }
    } catch {
      /* no dshow */
    }
    return catalog
  }

  catalog.camera = listV4l2()
  try {
    const pulse = await runCommand(options.ffmpeg, ['-hide_banner', '-sources', 'pulse'], 8000)
    const text = `${pulse.stdout}\n${pulse.stderr}`
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/\s(\S+\.monitor)\s/)
      if (match) catalog.system.push({ id: match[1], name: match[1], kind: 'system' })
      else if (/alsa_input|microphone|mic/i.test(line)) {
        const id = line.trim().split(/\s+/)[0]
        if (id && id !== 'Auto-detected' && id !== 'Cannot') catalog.mic.push({ id, name: line.trim(), kind: 'mic' })
      }
    }
  } catch {
    /* pulse missing */
  }
  return catalog
}

/**
 * Parses `ffmpeg -f dshow -list_options true -i video=<name>` output. Each line
 * describes one format, e.g.
 *   vcodec=mjpeg  min s=1920x1080 fps=5 max s=1920x1080 fps=30
 *   pixel_format=yuyv422  color_range=tv ... min s=640x480 fps=5 max s=640x480 fps=30.0003
 */
export function parseDshowOptions(text: string): CameraMode[] {
  const modes: CameraMode[] = []
  const seen = new Set<string>()
  for (const line of text.split(/\r?\n/)) {
    const kind = /\b(vcodec|pixel_format)=(\S+)/.exec(line)
    const max = /max s=(\d+)x(\d+) fps=([\d.]+)/.exec(line)
    if (!kind || !max) continue
    const mode: CameraMode = {
      width: Number(max[1]),
      height: Number(max[2]),
      fps: max[3],
      ...(kind[1] === 'vcodec' ? { vcodec: kind[2] } : { pixelFormat: kind[2] }),
    }
    const key = `${mode.width}x${mode.height}@${mode.fps}/${mode.vcodec ?? mode.pixelFormat}`
    if (seen.has(key)) continue
    seen.add(key)
    modes.push(mode)
  }
  return modes
}

/**
 * Picks the largest mode that still reaches `wantFps` (within half a frame).
 * If no mode is that fast, the fastest one wins and size breaks ties.
 * Uncompressed formats beat MJPEG at equal size and speed.
 */
export function pickCameraMode(modes: CameraMode[], options: { wantFps: number; maxPixels?: number }): CameraMode | null {
  const fits = modes.filter((mode) => !options.maxPixels || mode.width * mode.height <= options.maxPixels)
  if (!fits.length) return null
  const area = (mode: CameraMode) => mode.width * mode.height
  const fps = (mode: CameraMode) => Number(mode.fps)
  const raw = (mode: CameraMode) => (mode.pixelFormat ? 1 : 0)
  const fast = fits.filter((mode) => fps(mode) >= options.wantFps - 0.5)
  if (fast.length) {
    return [...fast].sort((a, b) => area(b) - area(a) || raw(b) - raw(a) || fps(b) - fps(a))[0]
  }
  return [...fits].sort((a, b) => fps(b) - fps(a) || area(b) - area(a) || raw(b) - raw(a))[0]
}

export async function probeCameraModes(ffmpeg: string, deviceName: string): Promise<CameraMode[]> {
  const result = await runCommand(ffmpeg, ['-hide_banner', '-f', 'dshow', '-list_options', 'true', '-i', `video=${deviceName}`], 10000)
  return parseDshowOptions(`${result.stdout}\n${result.stderr}`)
}
