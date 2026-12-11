import type { ReactNode } from 'react'
import { IconBack, IconClose, IconGear, IconMinus, IconSquare } from './icons'

export function TitleBar({ title, back = false, gear = false }: { title: string; back?: boolean; gear?: boolean }) {
  const [brand, crumb] = title.split(' · ')
  return (
    <header className="titlebar">
      <div className="titlebar-side">
        {back ? (
          <button className="icon-btn" aria-label="返回" onClick={() => void window.lightrec.backToSetup()}>
            <IconBack />
          </button>
        ) : (
          <img className="logo-mark" src="./icon.png" alt="" aria-hidden="true" draggable={false} />
        )}
        <span className="titlebar-name">{brand}</span>
        {crumb && (
          <>
            <span className="titlebar-sep" aria-hidden>/</span>
            <span className="titlebar-crumb">{crumb}</span>
          </>
        )}
      </div>
      <div className="titlebar-side">
        {gear && (
          <button className="icon-btn" aria-label="设置" title="设置" onClick={() => void window.lightrec.openSettings()}>
            <IconGear />
          </button>
        )}
        {gear && <span className="titlebar-divider" aria-hidden />}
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
  showLabel = true,
}: {
  value: number
  onChange: (value: number) => void
  label: string
  showLabel?: boolean
}) {
  return (
    <div className={showLabel ? 'slider-row' : 'slider-row bare'}>
      {showLabel && <span>{label}</span>}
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

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
  size = 'md',
}: {
  value: T
  options: Array<{ id: T; label: ReactNode }>
  onChange: (next: T) => void
  label: string
  size?: 'sm' | 'md'
}) {
  return (
    <div className={`seg ${size}`} role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button
          key={String(option.id)}
          type="button"
          role="radio"
          aria-checked={option.id === value}
          className={option.id === value ? 'on' : ''}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

/** Renders an Electron accelerator such as Ctrl+Alt+R as separate keycaps. */
export function Keys({ accel }: { accel: string }) {
  const parts = accel.split('+').filter(Boolean)
  return (
    <span className="keys">
      {parts.map((part, index) => <kbd key={`${part}-${index}`}>{part}</kbd>)}
    </span>
  )
}

export function Banner({ error, warning }: { error?: string | null; warning?: string | null }) {
  if (error) return <div className="banner error" role="alert"><i />{error}</div>
  if (warning) return <div className="banner warn" role="status"><i />{warning}</div>
  return null
}

export function Shell({ children }: { children: ReactNode }) {
  return <div className="app">{children}</div>
}
