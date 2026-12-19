import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { DisplayInfo, RegionInit, RegionRect } from '../../shared/types'
import { IconCheck, IconLock } from '../components/icons'
import { Toggle } from '../components/chrome'

type Drag = 'move' | 'draw' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

const handles: Drag[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

export function RegionScreen() {
  const [init, setInit] = useState<RegionInit | null>(null)
  const [rect, setRect] = useState<RegionRect | null>(null)
  const [lock, setLock] = useState(true)
  const drag = useRef<{ mode: Drag; anchor: RegionRect; pointer: { x: number; y: number } } | null>(null)

  useEffect(() => {
    void window.lightrec.getRegionInit().then((payload) => {
      setInit(payload)
      setLock(payload.lockAspect)
      setRect(payload.region ?? centered(payload))
    })
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') void window.lightrec.cancelRegion()
      if (event.key === 'Enter' && rect) void window.lightrec.confirmRegion(withDisplay(rect, init?.displays ?? []))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [rect, init])

  if (!init || !rect) return <div className="region-root" />

  const local = {
    left: rect.x - init.origin.x,
    top: rect.y - init.origin.y,
    width: rect.width,
    height: rect.height,
  }
  const display = displayAt(rect, init.displays)
  const scale = display?.scaleFactor ?? 1
  // Same rounding as captureRect in the main process: physical edges, then the size down to even.
  const physical = (from: number, length: number, origin: number) => {
    const size = Math.round((from + length - origin) * scale) - Math.round((from - origin) * scale)
    const v = Math.max(2, size)
    return v - (v % 2)
  }
  const pw = physical(rect.x, rect.width, display?.bounds.x ?? 0)
  const ph = physical(rect.y, rect.height, display?.bounds.y ?? 0)
  const aspect = Math.abs(rect.width / rect.height - 16 / 9) < 0.035 ? '16:9' : '自由'
  const tool = toolbarPoint(display, init)

  const screenPoint = (event: ReactPointerEvent) => ({ x: init.origin.x + event.clientX, y: init.origin.y + event.clientY })

  const onPointerDown = (event: ReactPointerEvent, mode: Drag) => {
    event.preventDefault()
    event.stopPropagation()
    ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
    drag.current = { mode, anchor: rect, pointer: screenPoint(event) }
  }

  const onPointerMove = (event: ReactPointerEvent) => {
    const current = drag.current
    if (!current) return
    const point = screenPoint(event)
    setRect(applyDrag(current.mode, current.anchor, current.pointer, point, lock))
  }

  const onPointerUp = () => {
    drag.current = null
  }

  const onBackdropDown = (event: ReactPointerEvent) => {
    const point = screenPoint(event)
    const next = { ...rect, x: point.x, y: point.y, width: 2, height: 2 }
    drag.current = { mode: 'draw', anchor: next, pointer: point }
    setRect(next)
  }

  return (
    <div className="region-root" onPointerMove={onPointerMove} onPointerUp={onPointerUp}>
      <div className="region-shade" onPointerDown={onBackdropDown} />
      <div
        className="marquee"
        style={{ left: local.left, top: local.top, width: local.width, height: local.height }}
        onPointerDown={(event) => onPointerDown(event, 'move')}
      >
        <div className="size-badge">{pw} × {ph} · {aspect}</div>
        {handles.map((handle) => (
          <i key={handle} className={`handle ${handle}`} onPointerDown={(event) => onPointerDown(event, handle)} />
        ))}
      </div>
      <div className="region-bar" style={{ left: tool.x, top: tool.y }}>
        <span className="lock-label"><IconLock /> 锁定 16:9</span>
        <Toggle
          label="锁定 16:9"
          on={lock}
          onChange={(next) => {
            setLock(next)
            void window.lightrec.setAspectLock(next)
            if (next) setRect((prev) => (prev ? enforceAspect(prev) : prev))
          }}
        />
        <button type="button" className="ghost" onClick={() => void window.lightrec.cancelRegion()}>取消</button>
        <button type="button" className="confirm" onClick={() => void window.lightrec.confirmRegion(withDisplay(rect, init.displays))}>
          <IconCheck /> 确认区域
        </button>
      </div>
    </div>
  )
}

function centered(init: RegionInit): RegionRect {
  const display = init.displays.find((item) => item.primary) ?? init.displays[0]
  if (!display) return { x: 100, y: 100, width: 1280, height: 720, displayId: 0 }
  const width = Math.round(display.bounds.width * 0.72)
  const height = Math.round((width * 9) / 16)
  return {
    x: Math.round(display.bounds.x + (display.bounds.width - width) / 2),
    y: Math.round(display.bounds.y + (display.bounds.height - height) / 2),
    width,
    height,
    displayId: display.id,
  }
}

function displayAt(rect: RegionRect, displays: DisplayInfo[]): DisplayInfo | undefined {
  const cx = rect.x + rect.width / 2
  const cy = rect.y + rect.height / 2
  return displays.find((item) => cx >= item.bounds.x && cx < item.bounds.x + item.bounds.width && cy >= item.bounds.y && cy < item.bounds.y + item.bounds.height)
    ?? displays[0]
}

function withDisplay(rect: RegionRect, displays: DisplayInfo[]): RegionRect {
  const display = displayAt(rect, displays)
  return { ...rect, width: Math.round(rect.width), height: Math.round(rect.height), x: Math.round(rect.x), y: Math.round(rect.y), displayId: display?.id ?? rect.displayId }
}

function toolbarPoint(display: DisplayInfo | undefined, init: RegionInit): { x: number; y: number } {
  if (!display) return { x: init.size.width / 2, y: init.size.height - 80 }
  return {
    x: display.bounds.x - init.origin.x + display.bounds.width / 2,
    y: display.bounds.y - init.origin.y + display.bounds.height - 84,
  }
}

function enforceAspect(rect: RegionRect): RegionRect {
  const height = Math.max(90, Math.round((rect.width * 9) / 16))
  return { ...rect, height }
}

function applyDrag(mode: Drag, anchor: RegionRect, start: { x: number; y: number }, point: { x: number; y: number }, lock: boolean): RegionRect {
  if (mode === 'move') {
    return { ...anchor, x: anchor.x + (point.x - start.x), y: anchor.y + (point.y - start.y) }
  }
  if (mode === 'draw') {
    let width = Math.abs(point.x - start.x)
    let height = Math.abs(point.y - start.y)
    if (lock) {
      if (width / 16 > height / 9) height = (width * 9) / 16
      else width = (height * 16) / 9
    }
    return {
      ...anchor,
      x: point.x < start.x ? start.x - width : start.x,
      y: point.y < start.y ? start.y - height : start.y,
      width: Math.max(80, width),
      height: Math.max(45, height),
    }
  }
  const right = anchor.x + anchor.width
  const bottom = anchor.y + anchor.height
  let x = anchor.x
  let y = anchor.y
  let width = anchor.width
  let height = anchor.height
  if (mode.includes('w')) {
    x = Math.min(point.x, right - 80)
    width = right - x
  }
  if (mode.includes('e')) width = Math.max(80, point.x - anchor.x)
  if (mode.includes('n')) {
    y = Math.min(point.y, bottom - 45)
    height = bottom - y
  }
  if (mode.includes('s')) height = Math.max(45, point.y - anchor.y)
  if (lock && mode !== 'n' && mode !== 's' && mode !== 'e' && mode !== 'w') {
    height = (width * 9) / 16
    if (mode.includes('n')) y = bottom - height
  } else if (lock && (mode === 'e' || mode === 'w')) {
    height = (width * 9) / 16
  } else if (lock && (mode === 'n' || mode === 's')) {
    width = (height * 16) / 9
    if (mode === 'n') x = anchor.x
  }
  return { ...anchor, x, y, width: Math.max(80, width), height: Math.max(45, height) }
}
