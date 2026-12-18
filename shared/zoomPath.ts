/**
 * "Auto zoom": the landscape export zooms in towards where the user clicks, pans with the
 * cursor while they keep working there, and eases back out once they stop clicking. Pure
 * functions, shared by the main process (export) and the renderer (preview), so the preview
 * moves exactly like the exported video.
 */
import type { CursorPath } from './cursorPath'

export const ZOOM_FPS = 30
/** How far in the export zooms: 1.8× keeps 1080p text sharp enough while clearly focusing. */
export const AUTO_ZOOM_SCALE = 1.8

export interface ZoomOptions {
  durationSec: number
  /** Zoom factor while zoomed in. */
  scale?: number
  /** Track resolution; the export updates the zoom this often. */
  fps?: number
  /** Seconds a zoom in or out takes. */
  ramp?: number
  /** Fully zoomed this long before the first click of a run, so the click itself is seen up close. */
  lead?: number
  /** Stay zoomed this long after the last click of a run. */
  hold?: number
  /** Runs of clicks closer than this (gap between one zoom-out and the next zoom-in) merge into one zoom. */
  mergeGap?: number
  /** While zoomed, the cursor may move this share of the view's half-size before the view pans. */
  deadZone?: number
  /** Pan easing time constant in seconds: larger is calmer. */
  smoothing?: number
}

/** One zoom: eases in over [start, full], holds until release, eases out over [release, end]. */
export interface ZoomSpan {
  start: number
  full: number
  release: number
  end: number
  /** Where the first click of the run happened; the zoom heads there before the click. */
  focusX: number
  focusY: number
  /** Time of the first click. */
  firstClick: number
  clicks: number
}

const DEFAULTS = { scale: AUTO_ZOOM_SCALE, fps: ZOOM_FPS, ramp: 0.8, lead: 0.15, hold: 2.5, mergeGap: 0.6, deadZone: 0.4, smoothing: 0.45 }

/** Groups the clicks (flat [t, x, y, …], sorted) into zoom spans on the video timeline. */
export function zoomSpans(clicks: number[], options: ZoomOptions): ZoomSpan[] {
  const o = { ...DEFAULTS, ...options }
  const spans: ZoomSpan[] = []
  for (let i = 0; i + 2 < clicks.length; i += 3) {
    const c = clicks[i]
    if (!(c >= 0) || c > o.durationSec) continue
    // Fully zoomed just before the click; near the very start there is less room, so it zooms faster.
    const full = Math.max(c - o.lead, Math.min(c, o.ramp))
    const start = Math.max(0, full - o.ramp)
    const release = c + o.hold
    const last = spans[spans.length - 1]
    if (last && start <= last.end + o.mergeGap) {
      last.release = Math.max(last.release, release)
      last.end = last.release + o.ramp
      last.clicks += 1
      continue
    }
    // A new zoom in the last second would only flash in and straight back out.
    if (c > o.durationSec - 1) continue
    spans.push({ start, full, release, end: release + o.ramp, focusX: clicks[i + 1], focusY: clicks[i + 2], firstClick: c, clicks: 1 })
  }
  // Zoom back out a few frames before the video ends, so it finishes on the whole screen.
  const lastEnd = o.durationSec - 0.1
  for (const span of spans) {
    span.release = Math.max(span.full, Math.min(span.release, lastEnd - o.ramp))
    span.end = Math.max(span.release, Math.min(span.release + o.ramp, lastEnd))
  }
  return spans
}

const ease = (p: number) => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2)

/** Zoom progress 0…1 at time t inside a span. */
function spanProgress(span: ZoomSpan, t: number): number {
  if (t <= span.start || t >= span.end) return 0
  if (t < span.full) return ease((t - span.start) / Math.max(1e-6, span.full - span.start))
  if (t <= span.release) return 1
  return ease(1 - (t - span.release) / Math.max(1e-6, span.end - span.release))
}

/** Cursor position at time t, interpolated between samples (held at the ends). */
function cursorAt(samples: number[], t: number, hint: { index: number }): [number, number] | null {
  const count = samples.length / 3
  if (!count) return null
  if (t <= samples[0]) return [samples[1], samples[2]]
  while (hint.index + 1 < count && samples[(hint.index + 1) * 3] <= t) hint.index += 1
  const i = hint.index * 3
  if (hint.index + 1 >= count) return [samples[i + 1], samples[i + 2]]
  const t0 = samples[i]
  const t1 = samples[i + 3]
  const k = t1 > t0 ? (t - t0) / (t1 - t0) : 0
  return [samples[i + 1] + (samples[i + 4] - samples[i + 1]) * k, samples[i + 2] + (samples[i + 5] - samples[i + 2]) * k]
}

/** The visible part of the frame at one track step: zoom factor and the view's top-left, in video pixels. */
export interface ZoomView {
  z: number
  x: number
  y: number
}

/**
 * Zoom track, flat [z, x, y, …] per step (1 / fps seconds). The view is the frame divided by z,
 * kept inside the frame. Its centre heads for the first click while zooming in, then follows
 * the cursor with a dead zone and easing, and holds still while zooming out.
 */
export function zoomTrack(path: CursorPath, options: ZoomOptions): Float32Array {
  const o = { ...DEFAULTS, ...options }
  const { width: W, height: H } = path
  const spans = zoomSpans(path.clicks ?? [], o)
  const steps = Math.max(1, Math.ceil(o.durationSec * o.fps))
  const out = new Float32Array(steps * 3)
  const alpha = 1 - Math.exp(-1 / o.fps / o.smoothing)
  const hint = { index: 0 }
  let spanIndex = 0
  let cx = W / 2
  let cy = H / 2
  let active: ZoomSpan | null = null
  for (let step = 0; step < steps; step += 1) {
    const t = step / o.fps
    while (spanIndex < spans.length && spans[spanIndex].end <= t) spanIndex += 1
    const span = spans[spanIndex] && spans[spanIndex].start <= t ? spans[spanIndex] : null
    const cursor = cursorAt(path.samples, t, hint)
    let z = 1
    if (span) {
      if (span !== active) {
        // A new zoom starts aimed at its first click.
        active = span
        cx = span.focusX
        cy = span.focusY
      }
      z = 1 + (o.scale - 1) * spanProgress(span, t)
      if (t >= span.firstClick && t <= span.release && cursor) {
        const hw = W / z / 2
        const hh = H / z / 2
        const [px, py] = cursor
        let tx = cx
        let ty = cy
        if (px > cx + hw * o.deadZone) tx = px - hw * o.deadZone
        else if (px < cx - hw * o.deadZone) tx = px + hw * o.deadZone
        if (py > cy + hh * o.deadZone) ty = py - hh * o.deadZone
        else if (py < cy - hh * o.deadZone) ty = py + hh * o.deadZone
        cx += (tx - cx) * alpha
        cy += (ty - cy) * alpha
      }
    } else {
      active = null
    }
    const vw = W / z
    const vh = H / z
    out[step * 3] = z
    out[step * 3 + 1] = Math.min(W - vw, Math.max(0, cx - vw / 2))
    out[step * 3 + 2] = Math.min(H - vh, Math.max(0, cy - vh / 2))
  }
  return out
}

/** The view at video time t. */
export function zoomViewAt(track: Float32Array, t: number, fps = ZOOM_FPS): ZoomView {
  const steps = track.length / 3
  if (!steps) return { z: 1, x: 0, y: 0 }
  // The epsilon keeps frame times like 85/30 (2.8333…) from flooring to the previous step.
  const i = Math.min(steps - 1, Math.max(0, Math.floor(t * fps + 1e-6))) * 3
  return { z: track[i], x: track[i + 1], y: track[i + 2] }
}

/**
 * The part of a zoom track from start to end (seconds), re-timed to begin at 0: a clip exported
 * on its own (a GIF) starts its own timeline at 0, so its zoom commands must too.
 */
export function sliceZoomTrack(track: Float32Array, start: number, end: number, fps = ZOOM_FPS): Float32Array {
  const steps = track.length / 3
  const from = Math.min(steps, Math.max(0, Math.floor(start * fps + 1e-6)))
  const to = Math.min(steps, Math.max(from + 1, Math.ceil(end * fps - 1e-6)))
  return track.slice(from * 3, to * 3)
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2)

/**
 * The export's scale-then-crop for one view: the whole frame is scaled up by z, then a window
 * of the original size is cut out, so the output size never changes (ffmpeg's crop cannot
 * change its size mid-stream).
 */
export function zoomScaleCrop(view: ZoomView, width: number, height: number): { w: number; h: number; x: number; y: number } {
  if (view.z <= 1.0005) return { w: width, h: height, x: 0, y: 0 }
  const w = Math.max(width, even(width * view.z))
  const h = Math.max(height, even(height * view.z))
  const x = Math.round(Math.min(w - width, Math.max(0, (view.x * w) / width)))
  const y = Math.round(Math.min(h - height, Math.max(0, (view.y * h) / height)))
  return { w, h, x, y }
}

/**
 * ffmpeg sendcmd script driving `scale` (the zoom) and `crop` (the pan) along the track. Only
 * changes are written: every scale command rebuilds the scaler, so a pan at a steady zoom moves
 * just the crop, and stretches without zoom cost nothing.
 */
export function zoomCommands(track: Float32Array, width: number, height: number, fps = ZOOM_FPS): string {
  const lines: string[] = []
  let last = { w: 0, h: 0, x: -1, y: -1 }
  for (let step = 0; step < track.length / 3; step += 1) {
    const view = { z: track[step * 3], x: track[step * 3 + 1], y: track[step * 3 + 2] }
    const next = zoomScaleCrop(view, width, height)
    const cmds: string[] = []
    if (next.w !== last.w || next.h !== last.h) cmds.push(`scale w ${next.w}`, `scale h ${next.h}`)
    // After a scale change the crop re-reads its input size, so its position is always sent with it.
    if (cmds.length || next.x !== last.x || next.y !== last.y) cmds.push(`crop x ${next.x}`, `crop y ${next.y}`)
    if (!cmds.length) continue
    last = next
    lines.push(`${(step / fps).toFixed(3)} ${cmds.join(', ')};`)
  }
  return lines.join('\n') + '\n'
}

/** CSS object-view-box for the preview: the same view, as insets of the video's own size. */
export function zoomViewBox(view: ZoomView, width: number, height: number): string {
  if (view.z <= 1.0005) return 'none'
  const pct = (n: number) => `${Math.max(0, n * 100).toFixed(3)}%`
  const vw = width / view.z
  const vh = height / view.z
  return `inset(${pct(view.y / height)} ${pct(1 - (view.x + vw) / width)} ${pct(1 - (view.y + vh) / height)} ${pct(view.x / width)})`
}
