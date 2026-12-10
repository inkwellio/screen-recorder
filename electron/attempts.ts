import type { PipPosition, PipShape } from '../shared/types'
import type { AudioRequest, EncoderKind, RecordRequest, VideoSource } from './plan'

export interface CaptureCaps {
  nvenc: boolean
  qsv: boolean
  amf: boolean
  ddagrab: boolean
  gdigrab: boolean
  x11grab: boolean
}

export interface AttemptInput {
  platform: string
  mode: 'screen' | 'region' | 'window' | 'camera'
  fps: number
  absoluteX: number
  absoluteY: number
  relativeX: number
  relativeY: number
  width: number
  height: number
  outputIndex: number
  windowTitle?: string
  display: string
  drawMouse: boolean
  pip: {
    type: 'dshow' | 'v4l2' | 'lavfi'
    device?: string
    spec?: string
    shape: PipShape
    position: PipPosition
    sizePx: number
    marginPx: number
  } | null
  audio: AudioRequest
  output: string
  caps: CaptureCaps
}

function encoderOrder(input: AttemptInput): EncoderKind[] {
  if (input.platform !== 'win32') return ['libx264']
  const order: EncoderKind[] = []
  if (input.caps.nvenc) order.push('nvenc')
  if (input.caps.qsv) order.push('qsv')
  if (input.caps.amf) order.push('amf')
  order.push('libx264')
  return order
}

function videoSources(input: AttemptInput): VideoSource[] {
  if (input.mode === 'camera') {
    if (!input.pip) return []
    return [{ type: input.pip.type === 'lavfi' ? 'lavfi' : input.pip.type, device: input.pip.device, spec: input.pip.spec }]
  }
  if (input.platform === 'win32' && input.mode === 'window') {
    return [{ type: 'gdigrab-window', title: input.windowTitle ?? '', drawMouse: input.drawMouse }]
  }
  if (input.platform === 'win32') {
    const sources: VideoSource[] = []
    if (input.caps.ddagrab) {
      sources.push({
        type: 'ddagrab',
        outputIndex: input.outputIndex,
        offsetX: input.relativeX,
        offsetY: input.relativeY,
        width: input.width,
        height: input.height,
        drawMouse: input.drawMouse,
      })
    }
    sources.push({
      type: 'gdigrab',
      offsetX: input.absoluteX,
      offsetY: input.absoluteY,
      width: input.width,
      height: input.height,
      drawMouse: input.drawMouse,
    })
    return sources
  }
  if (input.caps.x11grab || input.platform === 'linux') {
    return [{
      type: 'x11grab',
      display: input.display,
      offsetX: input.absoluteX,
      offsetY: input.absoluteY,
      width: input.width,
      height: input.height,
      drawMouse: input.drawMouse,
    }]
  }
  return []
}

export function buildAttempts(input: AttemptInput): Array<{ request: RecordRequest; backend: string }> {
  const videos = videoSources(input)
  const encoders = encoderOrder(input)
  const attempts: Array<{ request: RecordRequest; backend: string }> = []
  for (const video of videos) {
    for (const encoder of encoders) {
      const cameraOnly = input.mode === 'camera'
      attempts.push({
        backend: `${video.type}${encoder === 'libx264' ? '' : `+${encoder}`}`,
        request: {
          fps: input.fps,
          video,
          pip: cameraOnly ? null : input.pip,
          audio: input.audio,
          encoder,
          output: input.output,
          fragment: true,
        },
      })
      if (input.platform !== 'win32') break
    }
  }
  return attempts
}

export function backendLabel(backend: string): string {
  if (backend.startsWith('ddagrab')) return 'ddagrab'
  if (backend.startsWith('gdigrab-window')) return 'gdigrab-window'
  if (backend.startsWith('gdigrab')) return 'gdigrab'
  if (backend.startsWith('x11grab')) return 'x11grab'
  if (backend.startsWith('dshow')) return 'dshow'
  if (backend.startsWith('v4l2')) return 'v4l2'
  return backend
}

/** Moves the attempt whose backend matches `preferred` to the front, keeping the rest in order. */
export function preferBackend<T extends { backend: string }>(attempts: T[], preferred: string | null | undefined): T[] {
  if (!preferred) return attempts
  const hit = attempts.find((attempt) => attempt.backend === preferred)
  if (!hit) return attempts
  return [hit, ...attempts.filter((attempt) => attempt !== hit)]
}
