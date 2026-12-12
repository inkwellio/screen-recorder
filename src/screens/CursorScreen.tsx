import { useEffect, useRef, useState } from 'react'

interface Ripple {
  id: number
  x: number
  y: number
}

export function CursorScreen() {
  const ringRef = useRef<HTMLDivElement>(null)
  const [ripples, setRipples] = useState<Ripple[]>([])
  useEffect(() => window.lightrec.onCursor((event) => {
    const x = event.x - window.screenX
    const y = event.y - window.screenY
    if (ringRef.current) {
      ringRef.current.style.transform = `translate3d(${x}px, ${y}px, 0)`
    }
    if (event.type === 'down') {
      setRipples((current) => [...current.slice(-5), { id: Date.now() + Math.random(), x, y }])
    }
  }), [])
  return (
    <div className="cursor-root">
      <div ref={ringRef} className="cursor-ring" style={{ transform: 'translate3d(-200px, -200px, 0)' }} />
      {ripples.map((ripple) => (
        <i
          key={ripple.id}
          className="ripple"
          style={{ left: ripple.x, top: ripple.y }}
          onAnimationEnd={() => setRipples((current) => current.filter((item) => item.id !== ripple.id))}
        />
      ))}
    </div>
  )
}
