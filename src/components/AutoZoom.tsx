import { useEffect } from 'react'
import { Toggle } from './chrome'
import { zoomViewAt, zoomViewBox } from '../../shared/zoomPath'

/**
 * The auto zoom switch on the export page. Off by default; when on, the landscape export zooms in
 * where the user clicked and follows the cursor.
 */
export function AutoZoomControl({
  on,
  available,
  zooms,
}: {
  on: boolean
  /** Why it cannot work for this recording, or null when it can. */
  available: string | null
  /** Number of zooms the export will contain (when on and available). */
  zooms: number
}) {
  let note = '点击时画面放大到鼠标附近并跟随移动，停止点击后缩回'
  if (available) note = available
  else if (on) note = zooms ? `共 ${zooms} 处放大，预览里可直接看到效果` : '录制期间没有点击，导出时不会放大'
  return (
    <div className="denoise">
      <div className="denoise-h">
        <span className="row-label">
          自动跟随放大
          <small>{note}</small>
        </span>
        {!available && <Toggle on={on} label="自动跟随放大" onChange={(next) => void window.lightrec.updateSettings({ autoZoom: next })} />}
      </div>
    </div>
  )
}

/**
 * Shows the auto zoom in the preview: each frame the video's object-view-box is set to the view the
 * export will show at that moment (same track, so preview and file match).
 */
export function useZoomPreview(video: () => HTMLVideoElement | null, track: Float32Array | null, width: number, height: number): void {
  useEffect(() => {
    const el = video()
    if (!el) return undefined
    const style = el.style as CSSStyleDeclaration & { objectViewBox?: string }
    if (!track) {
      style.objectViewBox = ''
      return undefined
    }
    let frame = 0
    const sync = () => {
      style.objectViewBox = zoomViewBox(zoomViewAt(track, el.currentTime), width, height)
    }
    const step = () => {
      sync()
      frame = !el.paused && !el.ended ? requestAnimationFrame(step) : 0
    }
    const start = () => {
      if (!frame) frame = requestAnimationFrame(step)
    }
    const stop = () => {
      cancelAnimationFrame(frame)
      frame = 0
      sync()
    }
    sync()
    if (!el.paused && !el.ended) start()
    el.addEventListener('play', start)
    el.addEventListener('pause', stop)
    el.addEventListener('ended', stop)
    el.addEventListener('seeked', sync)
    el.addEventListener('timeupdate', sync)
    return () => {
      stop()
      el.removeEventListener('play', start)
      el.removeEventListener('pause', stop)
      el.removeEventListener('ended', stop)
      el.removeEventListener('seeked', sync)
      el.removeEventListener('timeupdate', sync)
      style.objectViewBox = ''
    }
  }, [video, track, width, height])
}
