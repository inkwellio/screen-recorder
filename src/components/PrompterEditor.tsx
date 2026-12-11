import { useEffect, useRef, useState } from 'react'
import { PROMPTER_FONT, type PrompterSettings } from '../../shared/types'
import { Slider, Toggle } from './chrome'
import { IconClose } from './icons'
import { ThemeSwatches } from './ThemeSwatches'

/** Characters, ignoring whitespace; Chinese scripts are counted per character, not per word. */
export function scriptLength(text: string): number {
  return text.replace(/\s/g, '').length
}

/** Rough speaking time at ~220 Chinese characters per minute. */
function speakingTime(text: string): string {
  const seconds = Math.round((scriptLength(text) / 220) * 60)
  if (seconds < 60) return `约 ${seconds} 秒`
  return `约 ${Math.round(seconds / 60)} 分钟`
}

export function PrompterEditor({
  prompter,
  captureExclusion,
  onClose,
}: {
  prompter: PrompterSettings
  captureExclusion: boolean
  onClose: () => void
}) {
  const [text, setText] = useState(prompter.text)
  const latest = useRef(text)
  const timer = useRef<number | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)

  const save = (patch: Partial<PrompterSettings>) => void window.lightrec.updateSettings({ prompter: { ...prompter, text: latest.current, ...patch } })

  // Typing is saved after a short pause rather than on every keystroke.
  const onText = (value: string) => {
    setText(value)
    latest.current = value
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => save({ text: value }), 400)
  }

  const close = () => {
    if (timer.current) window.clearTimeout(timer.current)
    save({ text: latest.current })
    onClose()
  }

  useEffect(() => {
    area.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  return (
    <div className="modal-back" onClick={close}>
      <div className="modal prompter-editor" onClick={(event) => event.stopPropagation()}>
        <div className="modal-h">
          <div>
            <h2>提词器</h2>
            <p className="modal-sub">录制时以悬浮窗显示在屏幕左侧（可拖动），只有你看得到，不会被录进视频</p>
          </div>
          <button type="button" className="icon-btn" onClick={close} aria-label="关闭"><IconClose /></button>
        </div>
        {!captureExclusion && (
          <div className="banner warn" role="status">
            <i />当前系统版本不支持从录像中排除窗口（需要 Windows 10 2004 或更新版本），提词器会被录进画面。可以把它拖到录制区域之外。
          </div>
        )}
        <textarea
          ref={area}
          className="script-input"
          value={text}
          placeholder={'在这里写下解说词…\n\n空行分段，录制时会自动滚动。'}
          onChange={(event) => onText(event.target.value)}
          spellCheck={false}
        />
        <div className="script-meta">
          <span>{scriptLength(text)} 字 · 朗读{speakingTime(text)}</span>
        </div>
        <div className="rows prompter-options">
          <div className="row">
            <span className="row-label">字号</span>
            <div className="slider-row bare">
              <input
                type="range"
                min={PROMPTER_FONT.min}
                max={PROMPTER_FONT.max}
                step={2}
                value={prompter.fontSize}
                aria-label="提词器字号"
                style={{ ['--pct' as string]: `${((prompter.fontSize - PROMPTER_FONT.min) / (PROMPTER_FONT.max - PROMPTER_FONT.min)) * 100}%` }}
                onChange={(event) => save({ fontSize: Number(event.target.value) })}
              />
              <em>{prompter.fontSize}px</em>
            </div>
          </div>
          <div className="row">
            <span className="row-label">
              滚动速度
              <small>0 为手动，用滚轮翻页</small>
            </span>
            <Slider label="滚动速度" showLabel={false} value={prompter.speed} onChange={(speed) => save({ speed })} />
          </div>
          <div className="row">
            <span className="row-label">主题</span>
            <ThemeSwatches value={prompter.theme ?? 'ink'} onChange={(theme) => save({ theme })} />
          </div>
          <div className="row">
            <span className="row-label">
              背景不透明度
              <small>0 为全透明，只显示文字</small>
            </span>
            <Slider label="背景不透明度" showLabel={false} value={prompter.opacity ?? 45} onChange={(opacity) => save({ opacity })} />
          </div>
          <div className="row">
            <span className="row-label">录制时显示</span>
            <Toggle label="录制时显示提词器" on={prompter.enabled} onChange={(enabled) => save({ enabled })} />
          </div>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn-primary" onClick={close}>完成</button>
        </div>
      </div>
    </div>
  )
}
