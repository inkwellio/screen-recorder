import type { ReactNode } from 'react'

/**
 * Windows caption glyphs (Segoe Fluent Icons on Windows 11, Segoe MDL2 Assets on Windows 10 share
 * these code points), so the buttons look exactly like the system's own. Elsewhere, matching SVGs.
 */
const GLYPHS = { minimize: '\uE921', maximize: '\uE922', restore: '\uE923', close: '\uE8BB' } as const

function CaptionGlyph({ kind, system }: { kind: keyof typeof GLYPHS; system: boolean }) {
  if (system) return <span className="caption-glyph" aria-hidden>{GLYPHS[kind]}</span>
  const paths: Record<keyof typeof GLYPHS, ReactNode> = {
    minimize: <path d="M0.5 5.5h10" />,
    maximize: <rect x="0.5" y="0.5" width="10" height="10" rx="1" />,
    restore: <><rect x="0.5" y="2.5" width="8" height="8" rx="1" /><path d="M2.5 2.5V1.5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-1" /></>,
    close: <path d="M0.5 0.5l10 10M10.5 0.5l-10 10" />,
  }
  return <svg className="caption-svg" viewBox="0 0 11 11" aria-hidden>{paths[kind]}</svg>
}

/** Minimize / maximize-restore / close, sized and coloured like the Windows 11 caption buttons. */
function CaptionButtons({ maximized, system }: { maximized: boolean; system: boolean }) {
  return (
    <div className="caption-buttons">
      <button type="button" className="caption-btn" aria-label="最小化" title="最小化" onClick={() => void window.lightrec.windowControl('minimize')}>
        <CaptionGlyph kind="minimize" system={system} />
      </button>
      <button
        type="button"
        className="caption-btn"
        aria-label={maximized ? '向下还原' : '最大化'}
        title={maximized ? '向下还原' : '最大化'}
        onClick={() => void window.lightrec.windowControl('maximize')}
      >
        <CaptionGlyph kind={maximized ? 'restore' : 'maximize'} system={system} />
      </button>
      <button type="button" className="caption-btn close" aria-label="关闭" title="关闭" onClick={() => void window.lightrec.windowControl('close')}>
        <CaptionGlyph kind="close" system={system} />
      </button>
    </div>
  )
}

export function TitleBar({
  title,
  back = false,
  gear = false,
  maximized = false,
  platform = 'win32',
}: {
  title: string
  back?: boolean
  gear?: boolean
  maximized?: boolean
  platform?: string
}) {
  const [brand, crumb] = title.split(' · ')
  return (
    <header className="titlebar">
      <div className="titlebar-side">
        {back ? (
          <button type="button" className="icon-btn back-btn" aria-label="返回" title="返回" onClick={() => void window.lightrec.backToSetup()}>
            <img className="back-icon" src="./back-icon.png" alt="" aria-hidden="true" draggable={false} />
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
          <button type="button" className="icon-btn settings-btn" aria-label="设置" title="设置" onClick={() => void window.lightrec.openSettings()}>
            <img className="settings-icon" src="./settings-icon.png" alt="" aria-hidden="true" draggable={false} />
          </button>
        )}
        {gear && <span className="titlebar-divider" aria-hidden />}
        <CaptionButtons maximized={maximized} system={platform === 'win32'} />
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

export function Shell({ children, maximized = false }: { children: ReactNode; maximized?: boolean }) {
  return <div className={maximized ? 'app maximized' : 'app'}>{children}</div>
}
