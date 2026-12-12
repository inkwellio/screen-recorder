import { useEffect, useState } from 'react'
import { IconCamera, IconMic, IconPause, IconPlay, IconScript, IconStop } from '../components/icons'
import { formatClock } from '../lib/format'
import { useAppState } from '../hooks'

export function RecordingBar() {
  const state = useAppState()
  const [elapsed, setElapsed] = useState(0)
  // Ticks arrive while recording; state broadcasts carry the frozen value while paused.
  useEffect(() => window.lightrec.onTick(setElapsed), [])
  const stateElapsed = state?.recording.elapsedMs
  useEffect(() => {
    if (stateElapsed !== undefined) setElapsed(stateElapsed)
  }, [stateElapsed])
  const paused = Boolean(state?.recording.paused || state?.recording.status === 'paused')
  const micOn = state?.recording.micEnabled ?? false
  const camOn = state?.recording.cameraEnabled ?? false
  const hasScript = Boolean(state?.settings.prompter.text.trim())
  const prompterOn = state?.recording.prompterVisible ?? false
  const diskWarning = state?.recording.diskWarning ?? null
  return (
    <div className="bar-root">
      {diskWarning && <div className="bar-disk-warn" role="status">{diskWarning}</div>}
      <div className={paused ? 'recbar paused' : 'recbar'}>
        <div className="rec-time">
          <i className={paused ? 'dot paused' : 'dot'} />
          <span>{formatClock(elapsed)}</span>
        </div>
        <button type="button" className="bar-pause" onClick={() => void (paused ? window.lightrec.resumeRecording() : window.lightrec.pauseRecording())}>
          {paused ? <IconPlay /> : <IconPause />}
          {paused ? '继续' : '暂停'}
        </button>
        <button type="button" className="bar-stop" onClick={() => void window.lightrec.stopRecording()}>
          <IconStop />
          停止
        </button>
        <button type="button" className={micOn ? 'bar-icon on' : 'bar-icon'} aria-label="麦克风" title="麦克风：录制中切换会重启采集，画面会中断约 1–2 秒" onClick={() => void window.lightrec.toggleMic()}>
          <IconMic />
        </button>
        <button type="button" className={camOn ? 'bar-icon on' : 'bar-icon'} aria-label="摄像头" title="摄像头：录制中切换会重启采集，画面会中断约 1–2 秒" onClick={() => void window.lightrec.toggleCamera()}>
          <IconCamera />
        </button>
        {hasScript && (
          <button type="button" className={prompterOn ? 'bar-icon on' : 'bar-icon'} aria-label="提词器" title={prompterOn ? '隐藏提词器' : '显示提词器'} onClick={() => void window.lightrec.togglePrompter()}>
            <IconScript />
          </button>
        )}
      </div>
    </div>
  )
}
