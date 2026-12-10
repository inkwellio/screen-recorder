/**
 * Automatic quality: picks frame rate, chroma and camera resolution from what the
 * machine measurably can do. Shared by the main process (which records with it)
 * and the renderer (which shows the same choice before recording).
 */

export type HwEncoder = 'nvenc' | 'qsv' | 'amf'
export type MachineTier = 'high' | 'medium' | 'low'

export interface MachineProfile {
  cpuModel: string
  threads: number
  memoryGb: number
  gpuName: string
  /** Hardware H.264 encoders that actually encoded test frames, best first. */
  h264: HwEncoder[]
  /** Hardware HEVC encoders that encoded 5120x1440 test frames (HEVC is only used above 4096 px), best first. */
  hevc: HwEncoder[]
  /** NVENC accepted a 4:4:4 test encode. */
  nvenc444: boolean
  /** Frames per second libx264 (ultrafast) encoded at 1080p in the benchmark. */
  x264Fps1080: number
  tier: MachineTier
  /** Changes when the CPU, GPU or ffmpeg build changes, which triggers a new detection. */
  fingerprint: string
  detectedAt: string
}

export interface AutoQuality {
  fps: number
  chroma444: boolean
  /** Upper bound for the picture-in-picture camera mode, in pixels. */
  cameraMaxPixels: number
  /** Short Chinese explanations of why these values were chosen. */
  reasons: string[]
}

const PIXELS_1080P = 1920 * 1080
/** H.264 hardware encoders reject frames wider or taller than this. */
const H264_HW_MAX = 4096
/** Highest frame rate automatic quality records at. */
const AUTO_MAX_FPS = 120
/** Share of the benchmark speed we plan to use, leaving room for capture, audio and the UI. */
const SOFTWARE_HEADROOM = 0.6

export const ENCODER_NAMES: Record<HwEncoder, string> = {
  nvenc: 'NVIDIA NVENC',
  qsv: 'Intel Quick Sync',
  amf: 'AMD AMF',
}

export const TIER_NAMES: Record<MachineTier, string> = { high: '高', medium: '中', low: '低' }

/**
 * NVENC and AMF live on discrete GPUs; Quick Sync is usually the integrated GPU, which shares
 * power and memory with the CPU, so it only counts as discrete on Intel Arc cards.
 */
export function hasDiscreteEncoder(profile: Pick<MachineProfile, 'h264' | 'gpuName'>): boolean {
  return profile.h264.includes('nvenc') || profile.h264.includes('amf') || (profile.h264.includes('qsv') && /\barc\b/i.test(profile.gpuName))
}

export function tierFor(profile: Pick<MachineProfile, 'h264' | 'gpuName' | 'threads' | 'x264Fps1080'>): MachineTier {
  const hardware = profile.h264.length > 0
  // Every frame is also colour-converted on the CPU, so a high tier needs a capable CPU as well.
  if (hasDiscreteEncoder(profile) && profile.threads >= 8 && profile.x264Fps1080 >= 120) return 'high'
  // A fast CPU can carry 1080p60 in software even without a usable GPU encoder.
  if (hardware || profile.x264Fps1080 >= 180) return 'medium'
  return 'low'
}

/** Frame rate libx264 can sustain at this size, with headroom. */
function softwareFps(profile: MachineProfile, pixels: number): number {
  return (profile.x264Fps1080 * PIXELS_1080P * SOFTWARE_HEADROOM) / Math.max(1, pixels)
}

export function autoQuality(
  profile: MachineProfile | null,
  capture: { width: number; height: number; refreshRate: number },
): AutoQuality {
  const hz = Math.round(capture.refreshRate) || 60
  const width = capture.width || 1920
  const height = capture.height || 1080
  const pixels = width * height
  if (!profile) {
    return { fps: Math.min(60, Math.max(30, hz)), chroma444: false, cameraMaxPixels: PIXELS_1080P, reasons: ['正在检测本机配置，暂按 60 fps 录制'] }
  }

  const wide = width > H264_HW_MAX || height > H264_HW_MAX
  const hardware = wide ? profile.hevc : profile.h264
  const reasons: string[] = []
  let fps: number

  if (hardware.length) {
    reasons.push(`${ENCODER_NAMES[hardware[0]]} 硬件编码${wide ? '（HEVC）' : ''}`)
    if (profile.tier === 'high' && hz > 60) {
      fps = Math.min(hz, AUTO_MAX_FPS)
      reasons.push(`屏幕 ${hz}Hz，跟随刷新率`)
    } else {
      fps = Math.min(60, Math.max(30, hz))
      if (hz > 60) reasons.push(`屏幕 ${hz}Hz，按本机性能限制在 60 fps`)
    }
  } else {
    const sustainable = softwareFps(profile, pixels)
    fps = sustainable >= 60 ? 60 : 30
    reasons.push(sustainable >= 60 ? '软件编码，可稳定 60 fps' : '软件编码性能有限，改为 30 fps 保证不掉帧')
    fps = Math.min(fps, Math.max(30, hz))
  }

  // Full chroma costs most; only the strongest setups get it automatically.
  const chroma444 = profile.tier === 'high' && profile.nvenc444 && hardware[0] === 'nvenc' && pixels * fps <= 2560 * 1440 * 120
  if (chroma444) reasons.push('NVENC 支持 4:4:4，文字更锐利')

  const cameraMaxPixels = profile.tier === 'low' ? 1280 * 720 : PIXELS_1080P
  if (profile.tier === 'low') reasons.push('摄像头画中画限制在 720p')

  return { fps, chroma444, cameraMaxPixels, reasons }
}
