import fs from 'fs'
import type { CaptureCaps } from './attempts'
import { runCommand } from './proc'

export interface MediaInfo {
  durationSec: number
  width: number
  height: number
  fps: number
  audioStreams: number
  sizeBytes: number
  colorRange: string | null
  colorSpace: string | null
  colorTransfer: string | null
  colorPrimaries: string | null
  videoCodec: string | null
  pixFmt: string | null
}

interface ProbeStream {
  codec_type?: string
  codec_name?: string
  pix_fmt?: string
  width?: number
  height?: number
  avg_frame_rate?: string
  r_frame_rate?: string
  color_range?: string
  color_space?: string
  color_transfer?: string
  color_primaries?: string
}

function parseRate(rate: string | undefined): number {
  if (!rate) return 0
  const [num, den] = rate.split('/').map(Number)
  const value = rate.includes('/') ? num / den : num
  return Number.isFinite(value) && value > 0 ? value : 0
}

// avg_frame_rate drifts below the nominal rate after concat (30 fps reads as ~29.4),
// so trust r_frame_rate unless it is clearly a timebase artifact.
export function pickFrameRate(rFrameRate: string | undefined, avgFrameRate: string | undefined): number {
  const r = parseRate(rFrameRate)
  const avg = parseRate(avgFrameRate)
  const usable = r > 0 && r <= 240 && (!avg || r <= avg * 1.5) ? r : avg || r
  return Math.round(usable * 1000) / 1000
}

export async function probeMedia(ffprobe: string, file: string): Promise<MediaInfo> {
  const result = await runCommand(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], 20000)
  if (result.code !== 0) {
    throw new Error(result.stderr || 'ffprobe 失败')
  }
  const parsed = JSON.parse(result.stdout) as { streams?: ProbeStream[]; format?: { duration?: string } }
  const video = (parsed.streams ?? []).find((stream) => stream.codec_type === 'video')
  const audioStreams = (parsed.streams ?? []).filter((stream) => stream.codec_type === 'audio').length
  const fps = pickFrameRate(video?.r_frame_rate, video?.avg_frame_rate)
  const duration = Number(parsed.format?.duration ?? 0)
  const sizeBytes = fs.existsSync(file) ? fs.statSync(file).size : 0
  return {
    durationSec: Number.isFinite(duration) ? duration : 0,
    width: video?.width ?? 0,
    height: video?.height ?? 0,
    fps,
    audioStreams,
    sizeBytes,
    colorRange: video?.color_range ?? null,
    colorSpace: video?.color_space ?? null,
    colorTransfer: video?.color_transfer ?? null,
    colorPrimaries: video?.color_primaries ?? null,
    videoCodec: video?.codec_name ?? null,
    pixFmt: video?.pix_fmt ?? null,
  }
}

export async function probeCaps(ffmpeg: string): Promise<CaptureCaps> {
  const [encoders, filters, devices] = await Promise.all([
    runCommand(ffmpeg, ['-hide_banner', '-encoders'], 15000),
    runCommand(ffmpeg, ['-hide_banner', '-filters'], 15000),
    runCommand(ffmpeg, ['-hide_banner', '-devices'], 15000),
  ])
  const enc = `${encoders.stdout}\n${encoders.stderr}`
  const fil = `${filters.stdout}\n${filters.stderr}`
  const dev = `${devices.stdout}\n${devices.stderr}`
  return {
    nvenc: /\bh264_nvenc\b/.test(enc),
    qsv: /\bh264_qsv\b/.test(enc),
    amf: /\bh264_amf\b/.test(enc),
    ddagrab: /\bddagrab\b/.test(fil),
    gdigrab: /\bgdigrab\b/.test(dev),
    x11grab: /\bx11grab\b/.test(dev),
    avfoundation: /\bavfoundation\b/.test(dev),
    videotoolbox: /\bh264_videotoolbox\b/.test(enc),
    hevc_nvenc: /\bhevc_nvenc\b/.test(enc),
    hevc_qsv: /\bhevc_qsv\b/.test(enc),
    hevc_amf: /\bhevc_amf\b/.test(enc),
  }
}
