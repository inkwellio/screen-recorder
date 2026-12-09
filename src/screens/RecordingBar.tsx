import { useEffect, useState } from 'react'
import { IconCamera, IconMic, IconPause, IconPlay, IconStop } from '../components/icons'
import { formatClock } from '../lib/format'
import { useAppState } from '../hooks'

export function RecordingBar() {
  const state = useAppState()
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const stop = window.qinglu.onTick(setElapsed)
    const poll = window.setInterval(() => {
      void window.qinglu.getState().then((next) => setElapsed(next.recording.elapsedMs))
    }, 250)
    return () => {
      stop()
      window.clearInterval(poll)
    }
  }, [])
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
        <button type="button" className="bar-pause" onClick={() => void (paused ? window.qinglu.resumeRecording() : window.qinglu.pauseRecording())}>
          {paused ? <IconPlay /> : <IconPause />}
          {paused ? '继续' : '暂停'}
        </button>
        <button type="button" className="bar-stop" onClick={() => void window.qinglu.stopRecording()}>
          <IconStop />
          停止
        </button>
        <button type="button" className={micOn ? 'bar-icon on' : 'bar-icon'} aria-label="麦克风" onClick={() => void window.qinglu.toggleMic()}>
          <IconMic />
        </button>
        <button type="button" className={camOn ? 'bar-icon on' : 'bar-icon'} aria-label="摄像头" onClick={() => void window.qinglu.toggleCamera()}>
          <IconCamera />
        </button>
      </div>
    </div>
  )
}
