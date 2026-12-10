import os from 'os'
import { runCommand } from './proc'
import { tierFor, type HwEncoder, type MachineProfile } from '../shared/quality'

const HW_ORDER: HwEncoder[] = ['nvenc', 'qsv', 'amf']

/** Frames encoded according to ffmpeg's last progress line, or 0. */
export function encodedFrames(stderr: string): number {
  const matches = [...stderr.matchAll(/frame=\s*(\d+)/g)]
  return matches.length ? Number(matches[matches.length - 1][1]) : 0
}

/**
 * Encodes a few frames with `codecArgs`. An encoder that is compiled in but has no
 * usable GPU behind it fails here, which is the only reliable way to know.
 */
async function canEncode(ffmpeg: string, codecArgs: string[], size = '1280x720'): Promise<boolean> {
  try {
    const result = await runCommand(
      ffmpeg,
      ['-hide_banner', '-nostdin', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=30`, '-frames:v', '8', ...codecArgs, '-f', 'null', '-'],
      15000,
    )
    return result.code === 0 && encodedFrames(result.stderr) > 0 && !/Nothing was written/i.test(result.stderr)
  } catch {
    return false
  }
}

/** libx264 ultrafast frames per second at 1080p, the same settings recording uses. */
async function benchmarkX264(ffmpeg: string): Promise<number> {
  const frames = 120
  const started = Date.now()
  try {
    const result = await runCommand(
      ffmpeg,
      [
        '-hide_banner', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=60', '-frames:v', String(frames),
        '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '14', '-pix_fmt', 'yuv420p', '-f', 'null', '-',
      ],
      30000,
    )
    if (result.code !== 0) return 0
    const done = encodedFrames(result.stderr) || frames
    return Math.round((done / Math.max(1, Date.now() - started)) * 1000)
  } catch {
    return 0
  }
}

const ENCODER_ARGS: Record<HwEncoder, { h264: string[]; hevc: string[] }> = {
  nvenc: { h264: ['-c:v', 'h264_nvenc'], hevc: ['-c:v', 'hevc_nvenc'] },
  qsv: { h264: ['-c:v', 'h264_qsv', '-pix_fmt', 'nv12'], hevc: ['-c:v', 'hevc_qsv', '-pix_fmt', 'nv12'] },
  amf: { h264: ['-c:v', 'h264_amf'], hevc: ['-c:v', 'hevc_amf'] },
}

export function machineFingerprint(gpuName: string, ffmpeg: string): string {
  const cpu = os.cpus()
  return [cpu[0]?.model?.trim() ?? '', cpu.length, gpuName, ffmpeg].join('|')
}

export async function detectMachine(options: {
  ffmpeg: string
  gpuName: string
  compiled: Record<HwEncoder, boolean>
  log: (line: string) => void
}): Promise<MachineProfile> {
  const cpus = os.cpus()
  const candidates = HW_ORDER.filter((encoder) => options.compiled[encoder])
  // Hardware probes run together; the CPU benchmark runs alone afterwards so it is not disturbed.
  const [h264Works, hevcWorks, nvenc444] = await Promise.all([
    Promise.all(candidates.map((encoder) => canEncode(options.ffmpeg, ENCODER_ARGS[encoder].h264))),
    // HEVC is only used for screens wider than 4096 px, so it has to work at that size; a 720p pass proves nothing.
    Promise.all(candidates.map((encoder) => canEncode(options.ffmpeg, ENCODER_ARGS[encoder].hevc, '5120x1440'))),
    options.compiled.nvenc
      ? canEncode(options.ffmpeg, ['-c:v', 'h264_nvenc', '-profile:v', 'high444p', '-pix_fmt', 'yuv444p'])
      : Promise.resolve(false),
  ])
  const h264 = candidates.filter((_, index) => h264Works[index])
  const hevc = candidates.filter((_, index) => hevcWorks[index])
  const x264Fps1080 = await benchmarkX264(options.ffmpeg)
  const base = {
    cpuModel: cpus[0]?.model?.trim() || '未知处理器',
    threads: cpus.length,
    memoryGb: Math.round(os.totalmem() / 1024 ** 3),
    gpuName: options.gpuName || '未知显卡',
    h264,
    hevc,
    nvenc444: nvenc444 && h264.includes('nvenc'),
    x264Fps1080,
  }
  const profile: MachineProfile = {
    ...base,
    tier: tierFor(base),
    fingerprint: machineFingerprint(options.gpuName, options.ffmpeg),
    detectedAt: new Date().toISOString(),
  }
  options.log(`machine ${JSON.stringify(profile)}`)
  return profile
}

/** Best-effort GPU name from Chromium, e.g. "Intel(R) UHD Graphics 630". */
export function gpuNameFrom(info: unknown): string {
  const aux = (info as { auxAttributes?: { glRenderer?: string } })?.auxAttributes
  const renderer = aux?.glRenderer ?? ''
  // ANGLE (Intel, Intel(R) UHD Graphics 630 (0x00003E92) Direct3D11 vs_5_0 ps_5_0, D3D11)
  const angle = /ANGLE \([^,]+,\s*([^,(]+(?:\([^)]*\)[^,(]*)*?)\s*(?:\(0x[0-9a-f]+\))?\s*Direct3D/i.exec(renderer)
  if (angle) return angle[1].trim()
  return renderer.replace(/^ANGLE \(|\)$/g, '').split(',')[1]?.trim() || renderer.trim()
}
