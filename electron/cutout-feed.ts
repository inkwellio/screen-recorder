import net from 'net'

/** Largest square the cutout renderer produces; ffmpeg scales it up if the picture-in-picture is bigger. */
export const CUTOUT_MAX_SIZE = 720
export const CUTOUT_FPS = 30
/** After this long without a new frame the person is hidden instead of left frozen on screen. */
const STALE_MS = 2000

export interface CutoutPump {
  /** Side of the square RGBA frames, in pixels. */
  size: number
  path: string
  push(frame: Buffer): void
  /** Resolves with the first frame; rejects on `fail` or after `timeoutMs`. */
  waitFirstFrame(timeoutMs: number): Promise<void>
  fail(error: Error): void
  stop(): void
}

/**
 * Serves the newest RGBA cutout frame to ffmpeg over a named pipe at a steady rate. The rate never
 * depends on the camera: ffmpeg's overlay waits for this input, so a gap would stall the recording.
 * ffmpeg stamps frames on arrival, so a frame skipped while the pipe is full does no harm.
 */
export async function startCutoutPump(size: number, log: (line: string) => void): Promise<CutoutPump> {
  const pipePath = `\\\\.\\pipe\\lightrec-cutout-${process.pid}-${Date.now()}`
  const frameBytes = size * size * 4
  const blank = Buffer.alloc(frameBytes)
  let latest: Buffer | null = null
  let latestAt = 0
  let stale = false
  let socket: net.Socket | null = null
  let corked = false
  let settle: { resolve: () => void; reject: (error: Error) => void } | null = null
  const first = new Promise<void>((resolve, reject) => {
    settle = { resolve, reject }
  })
  first.catch(() => undefined)

  const write = () => {
    if (!socket || corked || !latest) return
    const old = Date.now() - latestAt > STALE_MS
    if (old && !stale) log('cutout: no new camera frames, hiding the person')
    stale = old
    const target = socket
    if (!target.write(old ? blank : latest)) {
      corked = true
      target.once('drain', () => {
        if (socket === target) corked = false
      })
    }
  }

  const server = net.createServer((accepted) => {
    // A new connection is the next capture attempt or segment; the previous ffmpeg is gone.
    socket?.destroy()
    socket = accepted
    corked = false
    accepted.on('error', () => {
      /* ffmpeg closed the pipe */
    })
    accepted.on('close', () => {
      if (socket === accepted) socket = null
    })
    write()
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(pipePath, () => resolve())
  })
  const timer = setInterval(write, 1000 / CUTOUT_FPS)

  return {
    size,
    path: pipePath,
    push(frame) {
      if (frame.length !== frameBytes) return
      latest = frame
      latestAt = Date.now()
      settle?.resolve()
    },
    async waitFirstFrame(timeoutMs) {
      let timeout: NodeJS.Timeout | undefined
      try {
        await Promise.race([
          first,
          new Promise<never>((_resolve, reject) => {
            timeout = setTimeout(() => reject(new Error('等待摄像头画面超时')), timeoutMs)
          }),
        ])
      } finally {
        clearTimeout(timeout)
      }
    },
    fail(error) {
      settle?.reject(error)
    },
    stop() {
      clearInterval(timer)
      settle?.reject(new Error('已取消'))
      socket?.destroy()
      socket = null
      server.close()
    },
  }
}
