import { useEffect, useState } from 'react'
import { IconCamera, IconMic, IconPause, IconPlay, IconStop } from '../components/icons'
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
  return (
    <div className="bar-root">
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
      </div>
    </div>
  )
}
