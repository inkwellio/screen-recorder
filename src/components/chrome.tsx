import type { ReactNode } from 'react'
import { IconBack, IconClose, IconGear, IconMinus, IconSquare } from './icons'

export function TitleBar({ title, back = false, gear = false }: { title: string; back?: boolean; gear?: boolean }) {
  return (
    <header className="titlebar">
      <div className="titlebar-side">
        {back ? (
          <button className="icon-btn" aria-label="返回" onClick={() => void window.lightrec.backToSetup()}>
            <IconBack />
          </button>
        ) : (
          <span className="logo-dot" aria-hidden />
        )}
        <span className="titlebar-name">{title}</span>
      </div>
      <div className="titlebar-side">
        {gear && (
          <button className="icon-btn" aria-label="设置" onClick={() => void window.lightrec.openSettings()}>
            <IconGear />
          </button>
        )}
        <button className="icon-btn" aria-label="最小化" onClick={() => void window.lightrec.windowControl('minimize')}>
          <IconMinus />
        </button>
        <button className="icon-btn" aria-label="最大化" onClick={() => void window.lightrec.windowControl('maximize')}>
          <IconSquare />
        </button>
        <button className="icon-btn close" aria-label="关闭" onClick={() => void window.lightrec.windowControl('close')}>
          <IconClose />
        </button>
      </div>
    </header>
  )
}

export function Toggle({ on, label, onChange }: { on: boolean; label: string; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      className={on ? 'switch on' : 'switch'}
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
    >
      <i />
    </button>
  )
}

export function Slider({
  value,
  onChange,
  label,
}: {
  value: number
  onChange: (value: number) => void
  label: string
}) {
  return (
    <div className="slider-row">
      <span>{label}</span>
      <input
        type="range"
        min={0}
        max={100}
        value={value}
        aria-label={label}
        style={{ ['--pct' as string]: `${value}%` }}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <em>{value}%</em>
    </div>
  )
}

export function Banner({ error, warning }: { error?: string | null; warning?: string | null }) {
  if (error) return <div className="banner error">{error}</div>
  if (warning) return <div className="banner warn">{warning}</div>
  return null
}

export function Shell({ children }: { children: ReactNode }) {
  return <div className="app">{children}</div>
}
