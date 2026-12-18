import { spawn } from 'child_process'
import fs from 'fs'
import readline from 'readline'
import { compactError } from './engine'
import { buildExportArgs, buildTrackExportArgs, type EncoderKind, type TrackOutput } from './plan'
import type { DenoiseLevel, ExportPreset, ShortsOptions } from '../shared/types'

export type ExportOutcome =
  | { status: 'done' }
  | { status: 'cancelled' }
  | { status: 'error'; error: string }

export interface ExportHandle {
  done: Promise<ExportOutcome>
  cancel: () => Promise<void>
}

/** Parses one `-progress pipe:1` line into a 0..1 fraction, or null if it carries no progress. */
export function progressFromLine(line: string, durationSec: number): number | null {
  if (line.startsWith('progress=end')) return 1
  const match = /^out_time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(line)
  if (!match || durationSec <= 0) return null
  const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
  return Math.max(0, Math.min(0.99, seconds / durationSec))
}

export function startExport(options: {
  ffmpeg: string
  input: string
  output: string
  preset: Exclude<ExportPreset, 'tracks'>
  hasAudio: boolean
  fps?: number
  chroma444?: boolean
  micDenoise?: { streamIndex: number; level: DenoiseLevel; noiseFloorDb?: number } | null
  mixAudio?: boolean
  encoder?: EncoderKind
  shorts?: { width: number; height: number } & ShortsOptions & { follow?: { commandsFile: string; startX: number } }
  zoom?: { commandsFile: string; width: number; height: number } | null
  /** Working directory for ffmpeg (relative files named in filters, e.g. the follow track). */
  cwd?: string
  durationSec: number
  onProgress: (progress: number) => void
  log: (line: string) => void
}): ExportHandle {
  const args = buildExportArgs({
    input: options.input,
    output: options.output,
    preset: options.preset,
    hasAudio: options.hasAudio,
    fps: options.fps,
    chroma444: options.chroma444,
    micDenoise: options.micDenoise,
    mixAudio: options.mixAudio,
    encoder: options.encoder,
    shorts: options.shorts,
    zoom: options.zoom,
  })
  return runFfmpegJob({ ...options, args, outputs: [options.output] })
}

/** Exports each audio track of the master to its own WAV (system audio and microphone apart). */
export function startTrackExport(options: {
  ffmpeg: string
  input: string
  tracks: TrackOutput[]
  durationSec: number
  onProgress: (progress: number) => void
  log: (line: string) => void
}): ExportHandle {
  const args = buildTrackExportArgs(options.input, options.tracks)
  return runFfmpegJob({ ...options, args, outputs: options.tracks.map((track) => track.output) })
}

/** Runs one ffmpeg export with progress and cancel; on failure or cancel every output is removed. */
function runFfmpegJob(options: {
  ffmpeg: string
  args: string[]
  outputs: string[]
  cwd?: string
  durationSec: number
  onProgress: (progress: number) => void
  log: (line: string) => void
}): ExportHandle {
  const { args } = options
  options.log(`export ${args.join(' ')}`)
  const proc = spawn(options.ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, cwd: options.cwd })
  let cancelled = false
  let stderr = ''
  proc.stderr.on('data', (buf: Buffer) => {
    stderr = (stderr + buf.toString()).slice(-4000)
  })
  // readline keeps lines intact when a progress line is split across two chunks.
  readline.createInterface({ input: proc.stdout }).on('line', (line) => {
    const progress = progressFromLine(line, options.durationSec)
    if (progress !== null) options.onProgress(progress)
  })

  const removePartial = () => {
    for (const output of options.outputs) {
      try {
        fs.rmSync(output, { force: true })
      } catch (error) {
        options.log(`无法删除未完成的导出 ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  const done = new Promise<ExportOutcome>((resolve) => {
    proc.once('error', (error) => {
      removePartial()
      resolve({ status: 'error', error: error.message })
    })
    proc.once('close', (code) => {
      if (cancelled) {
        removePartial()
        resolve({ status: 'cancelled' })
      } else if (code === 0) {
        resolve({ status: 'done' })
      } else {
        removePartial()
        resolve({ status: 'error', error: compactError(stderr) || `导出失败 (${code ?? 'null'})` })
      }
    })
  })

  return {
    done,
    async cancel() {
      cancelled = true
      if (proc.exitCode === null && proc.signalCode === null) {
        try {
          proc.kill('SIGKILL')
        } catch {
          /* already gone */
        }
      }
      await done
    },
  }
}
