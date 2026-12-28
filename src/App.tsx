import { useEffect, useRef } from 'react'
import { CountdownScreen } from './screens/CountdownScreen'
import { CursorScreen } from './screens/CursorScreen'
import { CutoutScreen } from './screens/CutoutScreen'
import { ExportScreen } from './screens/ExportScreen'
import { PrompterScreen } from './screens/PrompterScreen'
import { RecordingBar } from './screens/RecordingBar'
import { RegionScreen } from './screens/RegionScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { SetupScreen } from './screens/SetupScreen'
import { Shell, TitleBar } from './components/chrome'
import { useAppState } from './hooks'

function viewName(): string {
  return new URLSearchParams(window.location.search).get('view') ?? 'main'
}

export function App() {
  const view = viewName()
  if (view === 'region') return <RegionScreen />
  if (view === 'countdown') return <CountdownScreen />
  if (view === 'bar') return <RecordingBar />
  if (view === 'cursor') return <CursorScreen />
  if (view === 'cutout') return <CutoutScreen />
  if (view === 'prompter') return <PrompterScreen />
  return <MainWindow />
}

function MainWindow() {
  const state = useAppState()
  const reportedRef = useRef(false)
  useEffect(() => {
    if (!state || reportedRef.current) return
    reportedRef.current = true
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    const domInteractiveMs = nav && Number.isFinite(nav.domInteractive) ? Math.round(nav.domInteractive) : null
    const domContentLoadedMs = nav && Number.isFinite(nav.domContentLoadedEventEnd) ? Math.round(nav.domContentLoadedEventEnd) : null
    window.lightrec?.logEvent('ui', 'renderer_ready', {
      firstStateMs: Math.round(performance.now()),
      domInteractiveMs,
      domContentLoadedMs,
      devicesLoading: state.devicesLoading,
    })
  }, [state])
  if (!state) return <Shell><div className="booting">LightRec</div></Shell>
  const page = state.view
  return (
    <Shell maximized={state.windowMaximized}>
      {page === 'settings' && <TitleBar title="LightRec · 设置" back maximized={state.windowMaximized} platform={state.platform} />}
      {page === 'export' && <TitleBar title="LightRec · 导出视频" back maximized={state.windowMaximized} platform={state.platform} />}
      {page === 'setup' && <TitleBar title="LightRec" gear maximized={state.windowMaximized} platform={state.platform} />}
      {page === 'setup' && <SetupScreen state={state} />}
      {page === 'settings' && <SettingsScreen state={state} />}
      {page === 'export' && <ExportScreen state={state} />}
    </Shell>
  )
}
