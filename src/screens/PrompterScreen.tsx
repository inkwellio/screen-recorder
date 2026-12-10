import { useEffect, useRef, useState } from 'react'
import { PROMPTER_FONT, prompterPxPerSecond, type PrompterSettings } from '../../shared/types'
import { IconClose, IconPause, IconPlay } from '../components/icons'
import { useAppState } from '../hooks'

/** Where the reading line sits, as a share of the text area height. */
const READ_LINE = 0.3

export function PrompterScreen() {
  const state = useAppState()
  const scrollRef = useRef<HTMLDivElement>(null)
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

  return (
    <div className="prompter" style={{ ['--read-line' as string]: `${READ_LINE * 100}%` }}>
      <header className="prompter-bar">
        <span className="prompter-title">
          <i />提词器 · 只有你看得到
        </span>
        <div className="prompter-tools">
          <button type="button" title="缩小字号" onClick={() => font(-4)}>A−</button>
          <button type="button" title="放大字号" onClick={() => font(4)}>A+</button>
          <span className="prompter-sep" />
          <button type="button" title="减慢滚动" onClick={() => speed(-10)}>慢</button>
          <span className="prompter-speed" title="滚动速度（0 为手动）">{prompter.speed}</span>
          <button type="button" title="加快滚动" onClick={() => speed(10)}>快</button>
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
    </div>
  )
}
