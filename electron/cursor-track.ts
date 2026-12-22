import { spawn, type ChildProcess } from 'child_process'
import readline from 'readline'
import type { CursorEvent } from '../shared/types'

export function startCursorTracker(options: {
  platform: string
  helperPath: string | null
  emit: (event: CursorEvent) => void
  toDip: (x: number, y: number) => { x: number; y: number }
  /** Optional pointer locator; macOS uses Electron's cursor position instead of xdotool. */
  locate?: () => { x: number; y: number } | null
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
  let clickQueue = Promise.resolve()
  const locate = options.locate
    ? async () => options.locate?.() ?? null
    : mouseLocation
  const clicks = options.platform === 'linux'
    ? startXinputClicks((type, button) => {
      // The 32 ms poll can lag a fast move-then-click, so read the position the click happened at.
      clickQueue = clickQueue.then(async () => {
        const pos = await locate()
        if (!stopped && pos) options.emit({ x: pos.x, y: pos.y, type, button })
      })
    })
    : { stop: () => undefined }
  const timer = setInterval(() => {
    void locate().then((pos) => {
      if (stopped || !pos) return
      const key = `${pos.x},${pos.y}`
      if (key === last) return
      last = key
      options.emit({ x: pos.x, y: pos.y, type: 'move', button: 0 })
    })
  }, 32)
  return {
    stop() {
      stopped = true
      clearInterval(timer)
      clicks.stop()
    },
  }
}

function mouseLocation(): Promise<{ x: number; y: number } | null> {
  return new Promise((resolve) => {
    const child = spawn('xdotool', ['getmouselocation', '--shell'], { stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    child.stdout?.on('data', (buf: Buffer) => {
      out += buf.toString()
    })
    child.on('error', () => resolve(null))
    child.on('close', () => {
      const x = Number(out.match(/X=(-?\d+)/)?.[1])
      const y = Number(out.match(/Y=(-?\d+)/)?.[1])
      resolve(Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null)
    })
  })
}

/** X11 buttons 1 (left) and 3 (right), in the helper's layout (1 = left, 2 = right); wheel and middle are ignored. */
const X11_BUTTONS: Record<number, number> = { 1: 1, 3: 2 }

/**
 * Parses `xinput test-xi2 --root` output line by line: an `EVENT type 15 (RawButtonPress)` or
 * `16 (RawButtonRelease)` header followed by `detail: <button>`.
 */
export function createXinputParser(onClick: (type: 'down' | 'up', button: number) => void): (line: string) => void {
  let pending: 'down' | 'up' | null = null
  return (line) => {
    const header = line.match(/^EVENT type \d+ \((\w+)\)/)
    if (header) {
      pending = header[1] === 'RawButtonPress' ? 'down' : header[1] === 'RawButtonRelease' ? 'up' : null
      return
    }
    if (!pending) return
    const detail = line.match(/^\s*detail:\s*(\d+)/)
    if (!detail) return
    const button = X11_BUTTONS[Number(detail[1])]
    if (button) onClick(pending, button)
    pending = null
  }
}

/** Global clicks on Linux come from xinput; without it the tracker still records movement. */
function startXinputClicks(onClick: (type: 'down' | 'up', button: number) => void): { stop: () => void } {
  let child: ChildProcess
  try {
    child = spawn('xinput', ['test-xi2', '--root'], { stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return { stop: () => undefined }
  }
  child.on('error', () => {
    /* xinput not installed */
  })
  const rl = readline.createInterface({ input: child.stdout! })
  rl.on('line', createXinputParser(onClick))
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
