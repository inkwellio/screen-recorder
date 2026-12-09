import { useEffect, useState } from 'react'

interface Ripple {
  id: number
  x: number
  y: number
}

export function CursorScreen() {
  const [pos, setPos] = useState({ x: -200, y: -200 })
  const [ripples, setRipples] = useState<Ripple[]>([])
  useEffect(() => window.lightrec.onCursor((event) => {
    const x = event.x - window.screenX
    const y = event.y - window.screenY
    setPos({ x, y })
    if (event.type === 'down') {
      setRipples((current) => [...current.slice(-5), { id: Date.now() + Math.random(), x, y }])
    }
  }), [])
  return (
    <div className="cursor-root">
      <div className="cursor-ring" style={{ left: pos.x, top: pos.y }} />
      {ripples.map((ripple) => (
        <i key={ripple.id} className="ripple" style={{ left: ripple.x, top: ripple.y }} />
      ))}
    </div>
  )
}
