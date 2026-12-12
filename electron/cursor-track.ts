import { spawn, type ChildProcess } from 'child_process'
import readline from 'readline'
import type { CursorEvent } from '../shared/types'

export function startCursorTracker(options: {
  platform: string
  helperPath: string | null
  emit: (event: CursorEvent) => void
  toDip: (x: number, y: number) => { x: number; y: number }
}): { stop: () => void } {
  if (options.platform === 'win32' && options.helperPath) {
    const child: ChildProcess = spawn(options.helperPath, ['mouse'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    })
    child.on('error', () => {
      /* helper failed to start; keep main process alive */
    })
    const rl = readline.createInterface({ input: child.stdout! })
    rl.on('line', (line) => {
      try {
        const parsed = JSON.parse(line) as { t?: string; x?: number; y?: number; b?: number }
        if (typeof parsed.x !== 'number' || typeof parsed.y !== 'number') return
        const dip = options.toDip(parsed.x, parsed.y)
        const type = parsed.t === 'down' || parsed.t === 'up' ? parsed.t : 'move'
        options.emit({ x: dip.x, y: dip.y, type, button: parsed.b ?? 0 })
      } catch {
        /* ignore malformed lines */
      }
    })
    return {
      stop() {
        rl.close()
        try {
          child.kill()
        } catch {
          /* already gone */
        }
      },
    }
  }

  let stopped = false
  let last = ''
  const timer = setInterval(() => {
    const child = spawn('xdotool', ['getmouselocation', '--shell'], { stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    child.stdout?.on('data', (buf: Buffer) => {
      out += buf.toString()
    })
    child.on('close', () => {
      if (stopped) return
      const x = Number(out.match(/X=(-?\d+)/)?.[1])
      const y = Number(out.match(/Y=(-?\d+)/)?.[1])
      if (!Number.isFinite(x) || !Number.isFinite(y)) return
      const key = `${x},${y}`
      if (key === last) return
      last = key
      options.emit({ x, y, type: 'move', button: 0 })
    })
  }, 32)
  return {
    stop() {
      stopped = true
      clearInterval(timer)
    },
  }
}
