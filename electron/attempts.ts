import type { PipPosition, PipShape } from '../shared/types'
import type { AudioRequest, CameraMode, EncoderKind, RecordRequest, VideoSource } from './plan'

export interface CaptureCaps {
  nvenc: boolean
  qsv: boolean
  amf: boolean
  ddagrab: boolean
  gdigrab: boolean
  x11grab: boolean
  avfoundation?: boolean
  videotoolbox?: boolean
  hevc_nvenc?: boolean
  hevc_qsv?: boolean
  hevc_amf?: boolean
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
    type: 'dshow' | 'v4l2' | 'avfoundation' | 'lavfi'
    device?: string
    spec?: string
    mode?: CameraMode | null
    shape: PipShape
    position: PipPosition
    sizePx: number
    marginPx: number
  } | null
  audio: AudioRequest
  output: string
  caps: CaptureCaps
  /** Ask for 4:4:4 chroma; falls back to 4:2:0 when no encoder can keep up. */
  chroma444?: boolean
}

export interface Attempt {
  request: RecordRequest
  /**
   * Capture source + encoder + chroma + frame rate. Segments of one recording must share it,
   * since the stream-copy concat needs identical streams. Camera variants do not change it.
   */
  backend: string
  /** User-facing notes about compromises this attempt makes (shown as a warning). */
  notes: string[]
}

/** H.264 hardware encoders reject frames wider or taller than this. */
export const H264_HW_MAX = 4096
/** Software encoding cannot sustain more than this, so higher rates drop to it. */
export const SOFTWARE_MAX_FPS = 60
/** Measured: libx264 4:4:4 ultrafast keeps up to roughly 1440p60 on a 6-core CPU. */
const X264_444_MAX_RATE = 2560 * 1440 * 60

interface EncoderPlan {
  encoder: EncoderKind
  chroma444: boolean
  fps: number
  notes: string[]
}

/** Width/height of what is actually encoded (the camera mode for camera-only recordings). */
function frameSize(input: AttemptInput): { width: number; height: number } {
  if (input.mode === 'camera' && input.pip?.mode) return { width: input.pip.mode.width, height: input.pip.mode.height }
  return { width: input.width, height: input.height }
}

export function encoderPlans(input: AttemptInput): EncoderPlan[] {
  const { width, height } = frameSize(input)
  const wide = width > H264_HW_MAX || height > H264_HW_MAX
  const softFps = Math.min(input.fps, SOFTWARE_MAX_FPS)
  const softNote = input.fps > SOFTWARE_MAX_FPS ? `硬件编码不可用，软件编码无法稳定录制 ${input.fps} fps，本次改为 ${SOFTWARE_MAX_FPS} fps` : null
  const want444 = Boolean(input.chroma444)
  const x264For444 = width * height * softFps <= X264_444_MAX_RATE
  const downNote = want444 ? '当前设备无法实时录制 4:4:4，本次以 4:2:0 录制' : null
  const notes = (...items: Array<string | null>) => items.filter((item): item is string => Boolean(item))

  if (input.platform === 'darwin') {
    const plans: EncoderPlan[] = []
    // VideoToolbox is H.264 4:2:0 only, and rejects frames wider or taller than 4096 px.
    if (input.caps.videotoolbox && !wide) {
      plans.push({ encoder: 'videotoolbox', chroma444: false, fps: input.fps, notes: notes(downNote) })
    }
    if (want444 && x264For444) plans.push({ encoder: 'libx264', chroma444: true, fps: softFps, notes: notes(softNote) })
    plans.push({ encoder: 'libx264', chroma444: false, fps: softFps, notes: notes(downNote, softNote) })
    return plans
  }

  if (input.platform !== 'win32') {
    const plans: EncoderPlan[] = []
    if (want444 && x264For444) plans.push({ encoder: 'libx264', chroma444: true, fps: softFps, notes: notes(softNote) })
    plans.push({ encoder: 'libx264', chroma444: false, fps: softFps, notes: notes(downNote, softNote) })
    return plans
  }

  // Above 4096 px the H.264 hardware paths fail, so each vendor switches to HEVC.
  const hardware: EncoderKind[] = []
  if (input.caps.nvenc) {
    if (!wide) hardware.push('nvenc')
    else if (input.caps.hevc_nvenc ?? true) hardware.push('hevc_nvenc')
  }
  if (input.caps.qsv) {
    if (!wide) hardware.push('qsv')
    else if (input.caps.hevc_qsv ?? true) hardware.push('hevc_qsv')
  }
  if (input.caps.amf) {
    if (!wide) hardware.push('amf')
    else if (input.caps.hevc_amf ?? true) hardware.push('hevc_amf')
  }

  const plans: EncoderPlan[] = []
  if (want444) {
    // Only NVENC encodes 4:4:4 among the hardware encoders.
    for (const encoder of hardware) {
      if (encoder === 'nvenc' || encoder === 'hevc_nvenc') plans.push({ encoder, chroma444: true, fps: input.fps, notes: [] })
    }
    if (x264For444) plans.push({ encoder: 'libx264', chroma444: true, fps: softFps, notes: notes(softNote) })
  }
  for (const encoder of hardware) plans.push({ encoder, chroma444: false, fps: input.fps, notes: notes(downNote) })
  plans.push({ encoder: 'libx264', chroma444: false, fps: softFps, notes: notes(downNote, softNote) })
  return plans
}

function videoSources(input: AttemptInput): VideoSource[] {
  if (input.mode === 'camera') {
    if (!input.pip) return []
    const base: VideoSource = {
      type: input.pip.type === 'lavfi' ? 'lavfi' : input.pip.type,
      device: input.pip.device,
      spec: input.pip.spec,
      screen: input.pip.type === 'avfoundation' ? false : undefined,
    }
    // Try the camera's best mode first, then let the driver choose if that mode is refused.
    return input.pip.mode ? [{ ...base, mode: input.pip.mode }, { ...base, mode: null }] : [base]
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
      // On dual-GPU laptops the display may sit on DXGI adapter 1 rather than adapter 0.
      sources.push({
        type: 'ddagrab',
        outputIndex: input.outputIndex,
        adapterIndex: 1,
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
  if (input.platform === 'darwin' || input.caps.avfoundation) {
    return [{
      type: 'avfoundation',
      device: String(input.outputIndex),
      screen: true,
      offsetX: input.relativeX,
      offsetY: input.relativeY,
      width: input.width,
      height: input.height,
      drawMouse: input.drawMouse,
    }]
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

function pipVariants(input: AttemptInput): Array<AttemptInput['pip']> {
  if (input.mode === 'camera' || !input.pip) return [null]
  return input.pip.mode ? [input.pip, { ...input.pip, mode: null }] : [input.pip]
}

export function backendKey(video: VideoSource, plan: { encoder: EncoderKind; chroma444: boolean; fps: number }): string {
  const source = video.type === 'ddagrab' && video.adapterIndex !== undefined ? `ddagrab:${video.adapterIndex}` : video.type
  return [source, plan.encoder === 'libx264' ? '' : plan.encoder, plan.chroma444 ? '444' : '', `${plan.fps}fps`].filter(Boolean).join('+')
}

export function buildAttempts(input: AttemptInput): Attempt[] {
  const videos = videoSources(input)
  const plans = encoderPlans(input)
  const attempts: Attempt[] = []
  // Camera fallbacks (driver default mode) come last so every encoder is tried with the best camera mode first.
  for (const pip of pipVariants(input)) {
    for (const video of videos) {
      for (const plan of plans) {
        attempts.push({
          backend: backendKey(video, plan),
          notes: plan.notes,
          request: {
            fps: plan.fps,
            video,
            pip,
            audio: input.audio,
            encoder: plan.encoder,
            output: input.output,
            fragment: true,
            chroma444: plan.chroma444,
          },
        })
        if (input.platform !== 'win32' && input.platform !== 'darwin' && !plan.chroma444) break
      }
    }
  }
  return attempts
}

export function backendLabel(backend: string): string {
  const [source, ...rest] = backend.split('+')
  const encoder = rest.find((part) => part.includes('nvenc') || part.includes('qsv') || part.includes('amf') || part.includes('videotoolbox'))
  const parts = [source.replace(/:\d+$/, '')]
  if (encoder) parts.push(encoder.startsWith('hevc_') ? `HEVC ${encoder.slice(5).toUpperCase()}` : encoder === 'videotoolbox' ? 'VideoToolbox' : encoder.toUpperCase())
  if (rest.includes('444')) parts.push('4:4:4')
  return parts.join(' · ')
}

/** Moves the attempts whose backend matches `preferred` to the front, keeping the rest in order. */
export function preferBackend<T extends { backend: string }>(attempts: T[], preferred: string | null | undefined): T[] {
  if (!preferred) return attempts
  const hits = attempts.filter((attempt) => attempt.backend === preferred)
  if (!hits.length) return attempts
  return [...hits, ...attempts.filter((attempt) => attempt.backend !== preferred)]
}
