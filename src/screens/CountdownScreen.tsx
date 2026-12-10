import { useEffect, useState } from 'react'

export function CountdownScreen() {
  const [value, setValue] = useState(3)
  useEffect(() => {
    const timers = [
      window.setTimeout(() => setValue(2), 1000),
      window.setTimeout(() => setValue(1), 2000),
      window.setTimeout(() => void window.lightrec.finishCountdown(), 3000),
    ]
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') void window.lightrec.cancelCountdown()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer))
      window.removeEventListener('keydown', onKey)
    }
  }, [])
  return (
    <div className="countdown">
      <div className="count-card">
        <div className="count-ring">
          <svg viewBox="0 0 120 120" aria-hidden>
            <circle className="track" cx="60" cy="60" r="54" />
            <circle className="sweep" cx="60" cy="60" r="54" />
          </svg>
          <div key={value} className="count-num">{value}</div>
        </div>
        <div className="count-sub">即将开始录制</div>
        <div className="count-esc"><kbd>Esc</kbd> 取消</div>
      </div>
    </div>
  )
}
