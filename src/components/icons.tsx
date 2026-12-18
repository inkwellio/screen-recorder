import type { SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement>

function base(props: IconProps) {
  return {
    width: 18,
    height: 18,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    ...props,
  }
}

export const IconMonitor = (props: IconProps) => (
  <svg {...base(props)}><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></svg>
)
export const IconRegion = (props: IconProps) => (
  <svg {...base(props)}><path d="M8 4H5a1 1 0 0 0-1 1v3M16 4h3a1 1 0 0 1 1 1v3M8 20H5a1 1 0 0 1-1-1v-3M16 20h3a1 1 0 0 0 1-1v-3" /></svg>
)
export const IconWindow = (props: IconProps) => (
  <svg {...base(props)}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 9h18" /></svg>
)
export const IconAudio = (props: IconProps) => (
  <svg {...base(props)}><path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2" /></svg>
)
export const IconSpeaker = (props: IconProps) => (
  <svg {...base(props)}><path d="M4 10v4h3l4 3V7L7 10H4z" /><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11" /></svg>
)
export const IconMic = (props: IconProps) => (
  <svg {...base(props)}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M6 11a6 6 0 0 0 12 0M12 17v4M8 21h8" /></svg>
)
export const IconCamera = (props: IconProps) => (
  <svg {...base(props)}><path d="M4 8h3l2-2h6l2 2h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" /><circle cx="12" cy="13" r="3.2" /></svg>
)
export const IconMouse = (props: IconProps) => (
  <svg {...base(props)}><rect x="7" y="3" width="10" height="18" rx="5" /><path d="M12 7v3" /></svg>
)
export const IconClose = (props: IconProps) => <svg {...base(props)}><path d="M6 6l12 12M18 6 6 18" /></svg>
export const IconFolder = (props: IconProps) => (
  <svg {...base(props)}><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" /></svg>
)
export const IconPlay = (props: IconProps) => <svg {...base(props)} fill="currentColor" stroke="currentColor" strokeWidth={1.2}><path d="M8.5 6v12l10-6-10-6z" /></svg>
export const IconPause = (props: IconProps) => <svg {...base(props)} strokeWidth={2.6}><path d="M8.5 6v12M15.5 6v12" /></svg>
export const IconStop = (props: IconProps) => <svg {...base(props)} fill="currentColor" stroke="none"><rect x="7" y="7" width="10" height="10" rx="1.5" /></svg>
export const IconCheck = (props: IconProps) => <svg {...base(props)}><path d="M5 12.5 9.2 17 19 7" /></svg>
export const IconLock = (props: IconProps) => (
  <svg {...base(props)}><rect x="6" y="11" width="12" height="8" rx="2" /><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3" /></svg>
)
export const IconHotkey = (props: IconProps) => (
  <svg {...base(props)}><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 10h.01M12 10h.01M17 10h.01M8 14h8" /></svg>
)
export const IconSave = (props: IconProps) => (
  <svg {...base(props)}><path d="M6 4h9l3 3v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" /><path d="M8 4v5h7M8 20v-6h8v6" /></svg>
)
export const IconImage = (props: IconProps) => (
  <svg {...base(props)}><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="m4 17 5-4.5 3.5 3 3-2.5L20 17" /></svg>
)
export const IconExport = (props: IconProps) => (
  <svg {...base(props)}><path d="M12 4v10M8 8l4-4 4 4" /><path d="M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" /></svg>
)
export const IconText = (props: IconProps) => (
  <svg {...base(props)}><path d="M5 7V5h14v2M12 5v14M9 19h6" /></svg>
)
export const IconChip = (props: IconProps) => (
  <svg {...base(props)}><rect x="6" y="6" width="12" height="12" rx="2" /><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3M10 10h4v4h-4z" /></svg>
)
export const IconScript = (props: IconProps) => (
  <svg {...base(props)}><path d="M7 4h10a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" /><path d="M9 8h6M9 12h6M9 16h3" /></svg>
)
export const IconLog = (props: IconProps) => (
  <svg {...base(props)}><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M7.5 9.5 10 12l-2.5 2.5M12.5 14.5h4" /></svg>
)
export const IconMoveHorizontal = (props: IconProps) => (
  <svg {...base(props)}><path d="M5 12h14M9 8l-4 4 4 4M15 8l4 4-4 4" /></svg>
)
export const IconChevronDown = (props: IconProps) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" {...props}>
    <path d="M4 6l4 4 4-4" />
  </svg>
)
export const IconGrip = (props: IconProps) => (
  <svg viewBox="0 0 10 16" {...props}>
    {[3, 8, 13].flatMap((y) => [2, 8].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.3" />))}
  </svg>
)
export const IconContrast = (props: IconProps) => (
  <svg viewBox="0 0 16 16" {...props}>
    <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth={1.5} />
    <path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor" />
  </svg>
)
export const IconResizeCorner = (props: IconProps) => (
  <svg viewBox="0 0 12 12" {...props}><path d="M11 3 3 11M11 7 7 11" /></svg>
)
