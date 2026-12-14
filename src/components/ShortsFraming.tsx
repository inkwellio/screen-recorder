import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { SHORTS_MAX_SECONDS, shortsCrop, type ShortsOptions } from '../../shared/types'
import { Segmented } from './chrome'
import { IconMoveHorizontal } from './icons'
import { formatPlayer } from '../lib/format'
import { followXAt } from '../../shared/cursorPath'

/** Where the video is drawn inside a box with object-fit: contain. */
function containRect(boxWidth: number, boxHeight: number, width: number, height: number) {
  const scale = Math.min(boxWidth / width, boxHeight / height)
  return { scale, left: (boxWidth - width * scale) / 2, top: (boxHeight - height * scale) / 2 }
}

/**
 * The 9:16 crop window drawn over the preview video. Dragging it sideways sets the crop position;
 * what is inside the frame is exactly what the Short will show.
 */
export function ShortsCropOverlay({
  width,
  height,
  options,
  onChange,
  track,
  video,
}: {
  width: number
  height: number
  options: ShortsOptions
  onChange: (next: ShortsOptions) => void
  /** Follow-the-mouse crop track (left edge per 1/30 s), when the recording has a cursor path. */
  track?: Int32Array | null
  /** The preview video, read every frame in follow mode. */
  video?: () => HTMLVideoElement | null
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const following = options.mode === 'follow' && Boolean(track?.length)
  const [followX, setFollowX] = useState<number | null>(null)

  // Follow mode: place the frame where the export will put it at the video's current time.
  useEffect(() => {
    if (!following || !track) return undefined
    let frame = 0
    const sync = () => {
      setFollowX(followXAt(track, video?.()?.currentTime ?? 0))
    }
    const step = () => {
      const el = video?.()
      sync()
      if (el && !el.paused && !el.ended) frame = requestAnimationFrame(step)
      else frame = 0
    }
    const start = () => {
      if (!frame) frame = requestAnimationFrame(step)
    }
    const stop = () => {
      cancelAnimationFrame(frame)
      frame = 0
    }
    sync()
    const el = video?.()
    if (el) {
      if (!el.paused && !el.ended) start()
      el.addEventListener('play', start)
      el.addEventListener('pause', stop)
      el.addEventListener('ended', stop)
      el.addEventListener('seeked', sync)
    }
    return () => {
      stop()
      if (el) {
        el.removeEventListener('play', start)
        el.removeEventListener('pause', stop)
        el.removeEventListener('ended', stop)
        el.removeEventListener('seeked', sync)
      }
    }
  }, [following, track, video])
  const drag = useRef<{ startX: number; startPosition: number } | null>(null)
  const [box, setBox] = useState({ width: 0, height: 0 })

  useEffect(() => {
    const node = boxRef.current
    if (!node) return undefined
    const observer = new ResizeObserver(([entry]) => setBox({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const base = shortsCrop(width, height, options.position)
  const crop = following && followX !== null ? { ...base, x: followX } : base
  const fit = containRect(box.width, box.height, width, height)
  const travel = (width - crop.width) * fit.scale

  // Moves are tracked on the window, so the drag keeps going once the pointer leaves the small handle
  // (pointer capture alone did not hold when the pointer left it).
  const onDown = (event: ReactPointerEvent<HTMLSpanElement>) => {
    event.preventDefault()
    event.stopPropagation()
    if (travel <= 0) return
    const startX = event.clientX
    const startPosition = options.position
    drag.current = { startX, startPosition }
    const onMove = (move: PointerEvent) => {
      onChange({ ...options, position: Math.min(1, Math.max(0, startPosition + (move.clientX - startX) / travel)) })
    }
    const onUp = () => {
      drag.current = null
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  return (
    <div ref={boxRef} className="shorts-overlay">
      {box.width > 0 && (options.mode === 'crop' || following) && (
        // Only the handle drags; clicks inside the frame still reach the video (play / pause).
        <div
          className="shorts-frame"
          style={{
            left: fit.left + crop.x * fit.scale,
            top: fit.top + crop.y * fit.scale,
            width: crop.width * fit.scale,
            height: crop.height * fit.scale,
          }}
        >
          <span className="shorts-frame-tag">{following ? '9:16 · 跟随鼠标' : '9:16'}</span>
          {!following && <span
            className="shorts-frame-grip"
            role="slider"
            aria-label="竖屏画面位置"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(options.position * 100)}
            title="左右拖动选择竖屏画面"
            onPointerDown={onDown}
            onClick={(event) => event.stopPropagation()}
          >
            <IconMoveHorizontal />
          </span>}
        </div>
      )}
      {box.width > 0 && options.mode === 'fit' && <span className="shorts-fit-note">完整画面居中，上下用模糊背景填充</span>}
    </div>
  )
}

/** Shorts framing options shown under the preset list. */
export function ShortsPanel({
  width,
  height,
  durationSec,
  options,
  onChange,
  hasCursorPath,
}: {
  width: number
  height: number
  durationSec: number
  options: ShortsOptions
  onChange: (next: ShortsOptions) => void
  hasCursorPath: boolean
}) {
  const crop = shortsCrop(width, height, options.position)
  const positions: Array<{ label: string; value: number }> = [
    { label: '左', value: 0 },
    { label: '中', value: 0.5 },
    { label: '右', value: 1 },
  ]
  return (
    <div className="shorts-panel">
      <div className="shorts-row">
        <span className="row-label">构图</span>
        <Segmented<ShortsOptions['mode']>
          size="sm"
          label="Shorts 构图"
          value={options.mode}
          onChange={(mode) => onChange({ ...options, mode })}
          options={[
            { id: 'crop', label: '裁切画面' },
            ...(hasCursorPath ? [{ id: 'follow' as const, label: '跟随鼠标' }] : []),
            { id: 'fit', label: '完整画面' },
          ]}
        />
      </div>
      {options.mode === 'crop' && (
        <div className="shorts-row">
          <span className="row-label">
            位置
            <small>也可以在左侧预览里拖动竖框</small>
          </span>
          <div className="shorts-positions">
            {positions.map((item) => (
              <button
                key={item.label}
                type="button"
                className={Math.abs(options.position - item.value) < 0.02 ? 'chip-btn on' : 'chip-btn'}
                onClick={() => onChange({ ...options, position: item.value })}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {options.mode === 'follow' && (
        <p className="shorts-note">竖框按录制时的鼠标位置自动左右移动：鼠标在中间时不动，靠近边缘时平滑跟过去。播放预览可以看到效果。</p>
      )}
      {!hasCursorPath && (
        <p className="shorts-note">这段录像没有鼠标轨迹（窗口模式或旧录像），不能跟随鼠标。</p>
      )}
      <p className={options.mode !== 'fit' && crop.upscale > 1.5 ? 'shorts-note warn' : 'shorts-note'}>
        {options.mode !== 'fit'
          ? `从源画面裁出 ${crop.width}×${crop.height}，放大 ${crop.upscale.toFixed(2)} 倍到 1080×1920${crop.upscale > 1.5 ? '，会变得偏糊；录制时用更高分辨率或更窄的区域效果更好' : ''}`
          : '整幅画面缩放到 1080 宽，文字会比横屏版小'}
      </p>
      {durationSec > SHORTS_MAX_SECONDS && (
        <p className="shorts-note warn">录像时长 {formatPlayer(durationSec)}，超过 3 分钟，YouTube 不会把它识别为 Shorts</p>
      )}
    </div>
  )
}
