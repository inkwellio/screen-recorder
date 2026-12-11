import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { PROMPTER_FONT, prompterPxPerSecond, type PrompterSettings } from '../../shared/types'
import { IconClose, IconPause, IconPlay } from '../components/icons'
import { useAppState } from '../hooks'

/** Where the reading line sits, as a share of the text area height. */
const READ_LINE = 0.3
/** Background opacity steps the panel button cycles through. */
const OPACITY_STEPS = [0, 25, 45, 70, 90]

function nextOpacity(current: number): number {
  return OPACITY_STEPS.find((step) => step > current) ?? OPACITY_STEPS[0]
}

export function PrompterScreen() {
  const state = useAppState()
  const scrollRef = useRef<HTMLDivElement>(null)
  const resizeRef = useRef<{ x: number; y: number; width: number; height: number; frame: number } | null>(null)
  const [playing, setPlaying] = useState(true)
  const [atEnd, setAtEnd] = useState(false)
  const prompter = state?.settings.prompter
  const status = state?.recording.status
  const pxPerSecond = prompter ? prompterPxPerSecond(prompter.speed, prompter.fontSize) : 0
  const running = playing && status === 'recording' && pxPerSecond > 0

  // Auto-scroll only while actually recording, so the countdown and pauses keep the text still.
  useEffect(() => {
    if (!running) return undefined
    let frame = 0
    let last = performance.now()
    // Fractional pixels accumulate here; scrollTop only takes whole pixels.
    let carry = 0
    const step = (now: number) => {
      const node = scrollRef.current
      if (node) {
        carry += ((now - last) / 1000) * pxPerSecond
        const whole = Math.floor(carry)
        if (whole > 0) {
          node.scrollTop += whole
          carry -= whole
        }
        setAtEnd(node.scrollTop + node.clientHeight >= node.scrollHeight - 1)
      }
      last = now
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [running, pxPerSecond])

  if (!state || !prompter) return <div className="prompter" />

  const update = (patch: Partial<PrompterSettings>) => void window.lightrec.updateSettings({ prompter: { ...prompter, ...patch } })
  const font = (delta: number) => update({ fontSize: Math.max(PROMPTER_FONT.min, Math.min(PROMPTER_FONT.max, prompter.fontSize + delta)) })
  const speed = (delta: number) => update({ speed: Math.max(0, Math.min(100, prompter.speed + delta)) })
  const opacity = prompter.opacity ?? 45

  // The window is transparent, which Windows cannot resize natively; the corner grip resizes it over IPC.
  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    resizeRef.current = { x: event.screenX, y: event.screenY, width: window.innerWidth, height: window.innerHeight, frame: 0 }
  }
  const moveResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = resizeRef.current
    if (!drag) return
    const width = drag.width + (event.screenX - drag.x)
    const height = drag.height + (event.screenY - drag.y)
    // One resize per frame keeps IPC traffic low while dragging.
    cancelAnimationFrame(drag.frame)
    drag.frame = requestAnimationFrame(() => void window.lightrec.resizePrompter(width, height))
  }
  const endResize = () => {
    resizeRef.current = null
  }

  return (
    <div
      className={opacity === 0 ? 'prompter clear' : 'prompter'}
      style={{
        ['--read-line' as string]: `${READ_LINE * 100}%`,
        ['--panel-alpha' as string]: String(opacity / 100),
        // The title bar stays readable even when the panel itself is fully transparent.
        ['--bar-alpha' as string]: String(Math.max(0.6, opacity / 100)),
      }}
    >
      <header className="prompter-bar" title="拖动这里移动提词器">
        <span className="prompter-title">
          <svg className="prompter-grip" viewBox="0 0 10 16" aria-hidden>
            {[3, 8, 13].flatMap((y) => [2, 8].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.3" />))}
          </svg>
          提词器 · 只有你看得到
        </span>
        <div className="prompter-tools">
          <button type="button" title="缩小字号" onClick={() => font(-2)}>A−</button>
          <button type="button" title="放大字号" onClick={() => font(2)}>A+</button>
          <span className="prompter-sep" />
          <button type="button" title="减慢滚动" onClick={() => speed(-10)}>慢</button>
          <span className="prompter-speed" title="滚动速度（0 为手动）">{prompter.speed}</span>
          <button type="button" title="加快滚动" onClick={() => speed(10)}>快</button>
          <span className="prompter-sep" />
          <button type="button" className="prompter-opacity" title={`背景不透明度 ${opacity}%（点击切换）`} onClick={() => update({ opacity: nextOpacity(opacity) })}>
            <svg viewBox="0 0 16 16" aria-hidden>
              <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d={`M8 2a6 6 0 0 1 0 12z`} fill="currentColor" opacity={0.25 + (opacity / 100) * 0.75} />
            </svg>
            {opacity}%
          </button>
          <button
            type="button"
            className="prompter-play"
            title={playing ? '暂停滚动' : '继续滚动'}
            aria-label={playing ? '暂停滚动' : '继续滚动'}
            onClick={() => setPlaying((value) => !value)}
          >
            {playing ? <IconPause /> : <IconPlay />}
          </button>
          <button type="button" className="prompter-close" title="隐藏提词器（可在录制条重新打开）" aria-label="隐藏提词器" onClick={() => void window.lightrec.hidePrompter()}>
            <IconClose />
          </button>
        </div>
      </header>
      {/* Font size lives on the body so the reading band (sized in em) matches the text. */}
      <div className="prompter-body" style={{ fontSize: prompter.fontSize }}>
        <div
          ref={scrollRef}
          className="prompter-scroll"
          onScroll={(event) => {
            const node = event.currentTarget
            setAtEnd(node.scrollTop + node.clientHeight >= node.scrollHeight - 1)
          }}
        >
          <div className="prompter-lead" />
          <div className="prompter-text">{prompter.text}</div>
          <div className="prompter-end">{atEnd ? '— 结束 —' : ''}</div>
        </div>
        <div className="prompter-line" aria-hidden />
        <div className="prompter-status">
          {status === 'countdown' && '倒计时结束后开始滚动'}
          {status === 'paused' && '录制已暂停'}
          {status === 'recording' && pxPerSecond === 0 && '手动模式 · 用滚轮翻页'}
          {status === 'recording' && pxPerSecond > 0 && !playing && '滚动已暂停'}
        </div>
      </div>
      <div
        className="prompter-resize"
        title="拖动调整大小"
        onPointerDown={startResize}
        onPointerMove={moveResize}
        onPointerUp={endResize}
        onPointerCancel={endResize}
      >
        <svg viewBox="0 0 12 12" aria-hidden><path d="M11 3 3 11M11 7 7 11" /></svg>
      </div>
    </div>
  )
}
