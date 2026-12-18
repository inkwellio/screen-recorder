/**
 * Cursor path recorded alongside a screen recording, and the "follow the mouse" crop track
 * derived from it for vertical Shorts. Pure functions, shared by the main process (export)
 * and the renderer (preview), so the preview moves exactly like the exported Short.
 */

/** Cursor positions on the final (concatenated) video timeline, in video pixels. */
export interface CursorPath {
  width: number
  height: number
  /** Flat [t, x, y, t, x, y, …] with t in seconds, sorted by t. */
  samples: number[]
  /** Mouse-button presses, same layout; drive the auto zoom. Absent in recordings made before it. */
  clicks?: number[]
}

/** One recorded segment: when its capture stopped (wall clock, ms) and how long its video is (s). */
export interface SegmentTiming {
  stopWallMs: number
  durationSec: number
}

/**
 * Places raw samples ([wallMs, screenX, screenY] in physical pixels) on the video timeline.
 * Segments are aligned by their end: capture start is only known approximately (ffmpeg takes a
 * moment to start), but the moment we asked it to stop and the segment's length are exact.
 * Samples taken while paused (between segments) are dropped.
 */
export function mapCursorSamples(
  raw: number[],
  segments: SegmentTiming[],
  rect: { x: number; y: number; width: number; height: number },
  video: { width: number; height: number },
): CursorPath {
  const scaleX = video.width / Math.max(1, rect.width)
  const scaleY = video.height / Math.max(1, rect.height)
  const samples: number[] = []
  let offset = 0
  const windows = segments.map((segment) => {
    const window = { start: segment.stopWallMs - segment.durationSec * 1000, end: segment.stopWallMs, offset }
    offset += segment.durationSec
    return window
  })
  for (let i = 0; i + 2 < raw.length; i += 3) {
    const wall = raw[i]
    const window = windows.find((item) => wall >= item.start && wall <= item.end)
    if (!window) continue
    const t = window.offset + (wall - window.start) / 1000
    const x = Math.min(video.width, Math.max(0, (raw[i + 1] - rect.x) * scaleX))
    const y = Math.min(video.height, Math.max(0, (raw[i + 2] - rect.y) * scaleY))
    samples.push(Math.round(t * 1000) / 1000, Math.round(x), Math.round(y))
  }
  // Segments are in order and so are samples within each, but keep the contract explicit.
  const triples: number[][] = []
  for (let i = 0; i < samples.length; i += 3) triples.push([samples[i], samples[i + 1], samples[i + 2]])
  triples.sort((a, b) => a[0] - b[0])
  return { width: video.width, height: video.height, samples: triples.flat() }
}

/** Cursor x at time t, interpolated between samples (held at the ends). */
function cursorXAt(samples: number[], t: number, hint: { index: number }): number | null {
  const count = samples.length / 3
  if (!count) return null
  if (t <= samples[0]) return samples[1]
  while (hint.index + 1 < count && samples[(hint.index + 1) * 3] <= t) hint.index += 1
  const i = hint.index * 3
  if (hint.index + 1 >= count) return samples[i + 1]
  const t0 = samples[i]
  const t1 = samples[i + 3]
  const k = t1 > t0 ? (t - t0) / (t1 - t0) : 0
  return samples[i + 1] + (samples[i + 4] - samples[i + 1]) * k
}

export interface FollowOptions {
  /** Width of the 9:16 crop window in video pixels. */
  cropWidth: number
  durationSec: number
  /** Track resolution; the export updates the crop this often. */
  fps?: number
  /** The cursor may move this share of the crop width either side of centre before the frame follows. */
  deadZone?: number
  /** Easing time constant in seconds: larger is calmer, smaller keeps up faster. */
  smoothing?: number
}

export const FOLLOW_FPS = 30

/**
 * Left edge of the crop window for each track step (1 / fps seconds), like a camera operator:
 * still while the cursor stays in the middle, easing after it once it nears an edge, never past
 * the frame. Values are even so 4:2:0 chroma stays aligned.
 */
export function followTrack(path: CursorPath, options: FollowOptions): Int32Array {
  const fps = options.fps ?? FOLLOW_FPS
  const width = path.width
  const crop = Math.min(width, options.cropWidth)
  const half = crop / 2
  const deadZone = crop * (options.deadZone ?? 0.25)
  const tau = options.smoothing ?? 0.35
  const steps = Math.max(1, Math.ceil(options.durationSec * fps))
  const out = new Int32Array(steps)
  const clampCenter = (c: number) => Math.min(width - half, Math.max(half, c))
  const hint = { index: 0 }
  let center = clampCenter(cursorXAt(path.samples, 0, hint) ?? width / 2)
  const alpha = 1 - Math.exp(-1 / fps / tau)
  for (let step = 0; step < steps; step += 1) {
    const x = cursorXAt(path.samples, step / fps, hint)
    if (x !== null) {
      let target = center
      if (x > center + deadZone) target = x - deadZone
      else if (x < center - deadZone) target = x + deadZone
      center = clampCenter(center + (target - center) * alpha)
    }
    const left = Math.round(center - half)
    out[step] = Math.min(width - crop, Math.max(0, left - (left % 2)))
  }
  return out
}

/** Crop left edge at video time t from a follow track. */
export function followXAt(track: Int32Array, t: number, fps = FOLLOW_FPS): number {
  if (!track.length) return 0
  // The epsilon keeps frame times like 85/30 (2.8333…) from flooring to the previous step.
  return track[Math.min(track.length - 1, Math.max(0, Math.floor(t * fps + 1e-6)))]
}

/**
 * ffmpeg sendcmd script that moves the crop window along the track; only changes are written,
 * so a still frame costs nothing.
 */
export function followCommands(track: Int32Array, fps = FOLLOW_FPS, target = 'crop'): string {
  const lines: string[] = []
  let last = -1
  for (let step = 0; step < track.length; step += 1) {
    if (track[step] === last) continue
    last = track[step]
    lines.push(`${(step / fps).toFixed(3)} ${target} x ${last};`)
  }
  return lines.join('\n') + '\n'
}
