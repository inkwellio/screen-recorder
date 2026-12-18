import { GIF_FPS, GIF_MAX_SECONDS, GIF_MIN_SECONDS, GIF_WARN_SECONDS, GIF_WIDTHS, type GifOptions } from '../../shared/types'
import { Segmented } from './chrome'
import { IconPlay } from './icons'

/** "1:05.3": GIF clips are short, so tenths of a second matter. */
export function formatClipTime(seconds: number): string {
  const t = Math.max(0, seconds)
  const m = Math.floor(t / 60)
  const s = t - m * 60
  return `${m}:${s.toFixed(1).padStart(4, '0')}`
}

/** Why the GIF cannot be exported as set, or null when it can. */
export function gifProblem(gif: GifOptions): string | null {
  const length = gif.end - gif.start
  if (length < GIF_MIN_SECONDS) return '终点要在起点之后'
  if (length > GIF_MAX_SECONDS + 1e-6) return `GIF 最长 ${GIF_MAX_SECONDS} 秒，请缩短片段`
  return null
}

/**
 * The GIF preset's settings: the stretch to export, taken from the playhead, plus size and frame
 * rate. While this preset is chosen the preview loops over the stretch (see ExportScreen).
 */
export function GifPanel({
  gif,
  onChange,
  currentTime,
  duration,
  maxWidth,
  onPreview,
}: {
  gif: GifOptions
  onChange: (next: GifOptions) => void
  /** The preview's playhead, read when a button is pressed. */
  currentTime: () => number
  duration: number
  /** The recording's width; larger GIF sizes would only upscale. */
  maxWidth: number
  /** Plays the stretch from its start. */
  onPreview: () => void
}) {
  const length = gif.end - gif.start
  const problem = gifProblem(gif)
  const clamp = (t: number) => Math.min(Math.max(0, t), duration)
  const setStart = () => {
    const start = clamp(currentTime())
    // Keep the stretch valid: an end that would now be before the start moves after it.
    const end = gif.end - start < GIF_MIN_SECONDS ? clamp(start + Math.min(5, GIF_MAX_SECONDS)) : gif.end
    onChange({ ...gif, start: Math.min(start, Math.max(0, end - GIF_MIN_SECONDS)), end })
  }
  const setEnd = () => {
    const end = clamp(currentTime())
    const start = end - gif.start < GIF_MIN_SECONDS ? clamp(end - Math.min(5, GIF_MAX_SECONDS)) : gif.start
    onChange({ ...gif, start, end: Math.max(end, Math.min(duration, start + GIF_MIN_SECONDS)) })
  }
  return (
    <div className="gif-panel">
      <div className="gif-range">
        <div className="gif-point">
          <span>起点</span>
          <strong>{formatClipTime(gif.start)}</strong>
          <button type="button" className="btn-ghost" onClick={setStart}>设为当前位置</button>
        </div>
        <div className="gif-point">
          <span>终点</span>
          <strong>{formatClipTime(gif.end)}</strong>
          <button type="button" className="btn-ghost" onClick={setEnd}>设为当前位置</button>
        </div>
      </div>
      <div className="gif-track" aria-hidden>
        <i style={{ left: `${(gif.start / Math.max(duration, 0.001)) * 100}%`, width: `${(Math.max(0, length) / Math.max(duration, 0.001)) * 100}%` }} />
      </div>
      <div className="gif-meta">
        <span>片段 {Math.max(0, length).toFixed(1)} 秒</span>
        <button type="button" className="btn-ghost" onClick={onPreview} disabled={Boolean(problem)}>
          <IconPlay /> 预览片段
        </button>
      </div>
      {problem ? (
        <p className="gif-note warn">{problem}</p>
      ) : length > GIF_WARN_SECONDS ? (
        <p className="gif-note">GIF 越长文件越大，建议控制在 {GIF_WARN_SECONDS} 秒以内，或调小尺寸和帧率</p>
      ) : (
        <p className="gif-note">播放到想要的位置，点「设为当前位置」；选中预设后预览会循环播放这一段</p>
      )}
      <div className="denoise-h">
        <span className="row-label">宽度</span>
        <Segmented<number>
          size="sm"
          label="GIF 宽度"
          value={gif.width}
          onChange={(width) => onChange({ ...gif, width })}
          options={GIF_WIDTHS.filter((w, i) => i === 0 || w <= maxWidth).map((w) => ({ id: w, label: `${w}` }))}
        />
      </div>
      <div className="denoise-h">
        <span className="row-label">帧率</span>
        <Segmented<number>
          size="sm"
          label="GIF 帧率"
          value={gif.fps}
          onChange={(fps) => onChange({ ...gif, fps })}
          options={GIF_FPS.map((fps) => ({ id: fps, label: `${fps} fps` }))}
        />
      </div>
    </div>
  )
}
